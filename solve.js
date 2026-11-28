// A faster drop-in for makefun-diff 1.0.0: run(input) returns exactly the patch makefun-diff 1.0.0
// returns for every { old, new } input, by the rule the competition states:
//
//   Lines are cut after every "\n" (the only separator; a "\r" is part of its line), and a last line
//   with no "\n" is a line too; two lines are equal only when their code units are the same, newline
//   or its absence included. The common prefix of lines is kept, then the common suffix of what is
//   left; between them Myers's greedy search runs from the first lines, keeping on each diagonal the
//   path that reaches furthest into the old text, the deletion winning when a deletion and an
//   insertion reach the same point, never moving past either text's end and pruning no edge
//   diagonal; the first path to reach both ends is the script. The patch is the header line
//   "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then per hunk "@ os ol ns nl" and one
//   line per covered line ("=", "-", "+"); each change run lists deletions before insertions, a hunk
//   shows up to 3 kept lines around its runs, and two runs at most 6 kept lines apart share a hunk.
//   A line ending its text with no newline is written with one and followed by a line "%.".
//
// How this implementation gets the same answer faster than the reference: the reference walks the
// search carrying a linked list of run objects per diagonal and allocates fresh objects for every
// step of every diagonal. Here each text's lines are interned to small integers once (a Map from
// line string to id, fresh for every case), the search keeps only the furthest old-position per
// diagonal in Int32Arrays (one row per edit count d, kept for the walk back), and the winning path
// is recovered by walking the rows back with the same candidate rule the forward search used, so
// the script is the reference's script, not merely an equally short one. No state is kept between
// calls: each case is answered alone.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** One text's lines interned to ids: fills `lines` with the line strings and returns their ids. */
function intern(text, map, lines) {
  const ids = [];
  const len = text.length;
  let pos = 0;
  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    let line;
    if (nl === -1) {
      line = text.slice(pos);
      pos = len;
    } else {
      line = text.slice(pos, nl + 1);
      pos = nl + 1;
    }
    let id = map.get(line);
    if (id === undefined) {
      id = map.size;
      map.set(line, id);
    }
    ids.push(id);
    lines.push(line);
  }
  return Int32Array.from(ids);
}

/**
 * The edit runs of a[0..n) into b[0..m) under the header's rule, as [kind, count] pairs in order.
 * rows[d][j] is the furthest old position (a count of old lines) a path of d edits reaches on the
 * diagonal k = -d + 2j, or -1 when no path of d edits reaches that diagonal.
 */
function editRuns(a, b, n, m) {
  if (n === 0 && m === 0) return [];
  const rows = [];
  // d = 0: the opening snake along diagonal 0.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  rows.push(Int32Array.of(x));
  let endD = -1;
  let endK = 0;
  if (x >= n && x >= m) {
    endD = 0;
  }
  for (let d = 1; endD < 0 && d <= n + m; d++) {
    const prev = rows[d - 1];
    const row = new Int32Array(d + 1).fill(-1);
    rows.push(row);
    for (let j = 0; j <= d; j++) {
      const k = -d + 2 * j;
      // The deletion candidate extends the (d - 1, k - 1) path, stored at prev[j - 1]; it is there
      // when that path exists and one more old line can be consumed (its reach is below n).
      let byDel = -2;
      if (j >= 1) {
        const xp = prev[j - 1];
        if (xp !== -1 && xp < n) byDel = xp;
      }
      // The insertion candidate extends the (d - 1, k + 1) path, stored at prev[j]; it is there
      // when that path exists and the new position it lands on stays within the new text.
      let byIns = -2;
      if (j <= d - 1) {
        const xp = prev[j];
        if (xp !== -1 && xp - 1 - k < m) byIns = xp - 1;
      }
      if (byDel === -2 && byIns === -2) continue;
      // The candidate further into the old text wins; the deletion when both reach one point. The
      // stored reach of a deletion is its predecessor's reach plus one old line; of an insertion,
      // its predecessor's reach unchanged.
      let cx;
      if (byDel >= byIns) cx = prev[j - 1] + 1;
      else cx = prev[j];
      let cy = cx - k;
      while (cx < n && cy < m && a[cx] === b[cy]) {
        cx++;
        cy++;
      }
      row[j] = cx;
      if (cx >= n && cy >= m) {
        endD = d;
        endK = k;
        break;
      }
    }
  }
  if (endD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the rows back from (endD, endK): at each level the same candidate rule names the move the
  // forward search took, and the rest of the step is the snake that followed it. Steps collect in
  // reverse order (last step first) and are merged into runs as they are read back.
  const steps = [];
  let d = endD;
  let k = endK;
  let px = rows[d][(k + d) / 2];
  while (d > 0) {
    const prev = rows[d - 1];
    const j = (k + d) / 2;
    let byDel = -2;
    if (j >= 1) {
      const xp = prev[j - 1];
      if (xp !== -1 && xp < n) byDel = xp;
    }
    let byIns = -2;
    if (j <= d - 1) {
      const xp = prev[j];
      if (xp !== -1 && xp - 1 - k < m) byIns = xp - 1;
    }
    if (byDel >= byIns) {
      const xp = prev[j - 1];
      const snake = px - (xp + 1);
      if (snake > 0) steps.push([KEEP, snake]);
      steps.push([DEL, 1]);
      px = xp;
      k = k - 1;
    } else {
      const xp = prev[j];
      const snake = px - xp;
      if (snake > 0) steps.push([KEEP, snake]);
      steps.push([INS, 1]);
      px = xp;
      k = k + 1;
    }
    d--;
  }
  if (px > 0) steps.push([KEEP, px]);
  const runs = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const kind = steps[i][0];
    const count = steps[i][1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** A line as the patch writes it: op, the line, and "%" on its own line when it had no newline. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const oldLines = [];
  const newLines = [];
  const A = intern(input.old, map, oldLines);
  const B = intern(input.new, map, newLines);
  const n = A.length;
  const m = B.length;

  // The common prefix, then the common suffix of what is left.
  let pre = 0;
  const maxPre = n < m ? n : m;
  while (pre < maxPre && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && A[n - 1 - suf] === B[m - 1 - suf]) suf++;

  const mid = editRuns(A.subarray(pre, n - suf), B.subarray(pre, m - suf), n - pre - suf, m - pre - suf);
  const runs = [];
  if (pre > 0) runs.push([KEEP, pre]);
  for (const r of mid) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  if (suf > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === KEEP) last[1] += suf;
    else runs.push([KEEP, suf]);
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c[0] + c[2] !== o || c[1] + c[3] !== p) {
      c = [o, p, 0, 0];
      changes.push(c);
    }
    if (kind === DEL) {
      c[2] += count;
      o += count;
      deleted += count;
    } else {
      c[3] += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c[0] - (prev[0] + prev[2]) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first[0] - CONTEXT);
    const newStart = first[1] - (first[0] - oldStart);
    const after = Math.min(CONTEXT, n - (last[0] + last[2]));
    const oldEnd = last[0] + last[2] + after;
    const newEnd = last[1] + last[3] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c[0]; at++) out.push(written('=', oldLines[at]));
      for (let i = 0; i < c[2]; i++) out.push(written('-', oldLines[c[0] + i]));
      for (let i = 0; i < c[3]; i++) out.push(written('+', newLines[c[1] + i]));
      at = c[0] + c[2];
    }
    for (; at < oldEnd; at++) out.push(written('=', oldLines[at]));
  }
  return out.join('');
}
