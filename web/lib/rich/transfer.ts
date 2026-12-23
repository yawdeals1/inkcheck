// Put the look of a text on a rewrite of it. The engine keeps the lines of the source (fit_layout in hz_core.py) and is
// asked to keep the formatted phrases word for word, so most of this is a lookup. The rest finds the phrase that took
// the place of a reworded one. A phrase that cannot be found is reported, never guessed.

import type { FormatSpan, LineFormat, TextFormat } from "./format";

export interface Transfer {
  format?: TextFormat;
  /** formatted phrases of the source that have no place in the rewrite */
  lost: string[];
}

interface Word {
  start: number;
  end: number;
  key: string;
}

const MAX_CELLS = 1_000_000;

function wordsOf(s: string): Word[] {
  return [...s.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length, key: m[0].toLowerCase().replace("’", "'") }));
}

/** Pairs of equal words in order (longest common subsequence): match[i] = index in b, or -1. */
function align(a: Word[], b: Word[]): number[] {
  const match = new Array<number>(a.length).fill(-1);
  const n = a.length;
  const m = b.length;
  if (!n || !m || n * m > MAX_CELLS) return match;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i * w + j] = a[i].key === b[j].key ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i].key === b[j].key) match[i++] = j++;
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return match;
}

function sentences(s: string): [number, number][] {
  const out: [number, number][] = [];
  let last = 0;
  for (const m of s.matchAll(/[.!?…]+["'”’)\]]*\s+(?=["'“‘(\[]*[\p{Lu}\p{N}])/gu)) {
    out.push([last, m.index + m[0].trimEnd().length]);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push([last, s.trimEnd().length]);
  return out;
}

const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** The place of `phrase` in `out` nearest to the relative position `near` (0-1). */
function locate(phrase: string, out: string, near: number): [number, number] | null {
  const norm = (t: string) => t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  // Lower case can change the length of a few letters; offsets must stay those of `out`.
  const lower = (t: string) => Array.from(norm(t), (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("");
  const p = lower(phrase);
  const hay = lower(out);
  let best: [number, number] | null = null;
  let bestD = Infinity;
  for (let i = hay.indexOf(p); p && i >= 0; i = hay.indexOf(p, i + 1)) {
    const e = i + p.length;
    if ((isWord(p[0]) && isWord(hay[i - 1])) || (isWord(p[p.length - 1]) && isWord(hay[e]))) continue;
    const d = Math.abs(i / Math.max(1, out.length) - near);
    if (d < bestD) {
      bestD = d;
      best = [i, e];
    }
  }
  return best;
}

/** The range of `out` that carries the formatted range [s, e) of `src` (two versions of one line). */
function mapRange(src: string, out: string, s: number, e: number, words: { a: Word[]; b: Word[]; match: number[] }): [number, number] | null {
  while (s < e && /\s/.test(src[s])) s++;
  while (e > s && /\s/.test(src[e - 1])) e--;
  if (s >= e || !out.trim()) return null;
  const outStart = out.length - out.trimStart().length;
  const outEnd = out.trimEnd().length;
  // 1. the whole line
  if (!src.slice(0, s).trim() && !src.slice(e).trim()) return [outStart, outEnd];
  // 2. the same words
  const near = s / src.length;
  const exact = locate(src.slice(s, e), out, near);
  if (exact) return exact;
  const core = src.slice(s, e).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const inner = core && core.length < e - s ? locate(core, out, near) : null;
  if (inner) {
    const after = src.slice(s, e).slice(src.slice(s, e).lastIndexOf(core) + core.length);
    return [inner[0], after && out.startsWith(after[0], inner[1]) ? inner[1] + 1 : inner[1]];
  }
  // 3. a label at the start of the line ("Speed: ...")
  if (!src.slice(0, s).trim() && (src[e - 1] === ":" || src[e] === ":")) {
    const c = out.indexOf(":");
    if (c > outStart && c - outStart <= 2 * (e - s) + 20) return [outStart, src[e - 1] === ":" ? c + 1 : c];
  }
  // 4. whole sentences
  const from = sentences(src);
  const to = sentences(out);
  const first = from.findIndex(([a]) => Math.abs(a - s) <= 1);
  const last = from.findIndex(([, b]) => Math.abs(b - e) <= 1);
  if (first >= 0 && last >= first && from.length === to.length) return [to[first][0], to[last][1]];
  // 5. the words between the same neighbours, or the words of the phrase that are still there
  const { a, b, match } = words;
  const i0 = a.findIndex((w) => w.end > s);
  let i1 = a.length - 1;
  while (i1 >= 0 && a[i1].start >= e) i1--;
  if (i0 < 0 || i1 < i0) return null;
  const size = i1 - i0 + 1;
  const left = i0 === 0 ? -1 : match[i0 - 1];
  const right = i1 === a.length - 1 ? b.length : match[i1 + 1];
  if ((i0 === 0 || left >= 0) && right >= 0) {
    const gap = right - left - 1;
    if (gap >= 1 && gap <= 2 * size + 1) return [b[left + 1].start, b[right - 1].end];
  }
  const hits = match.slice(i0, i1 + 1).filter((j) => j >= 0);
  if (hits.length * 2 >= size) {
    let lo = hits[0];
    let hi = hits[hits.length - 1];
    // the first or last words were reworded: go on to the neighbour that is still there
    const before = match.slice(i0, i1 + 1).findIndex((j) => j >= 0);
    const after = size - 1 - match.slice(i0, i1 + 1).findLastIndex((j) => j >= 0);
    if (before > 0 && left >= -1 && (i0 === 0 || left >= 0) && lo - left - 1 <= before + 1) lo = left + 1;
    if (after > 0 && right >= 0 && right - hi - 1 <= after + 1) hi = right - 1;
    if (hi - lo + 1 <= 2 * size) return [b[lo].start, b[hi].end];
  }
  return null;
}

interface Row {
  index: number;
  start: number;
  text: string;
}

function rowsOf(text: string): Row[] {
  let start = 0;
  const out: Row[] = [];
  text.split("\n").forEach((t, index) => {
    if (t.trim()) out.push({ index, start, text: t });
    start += t.length + 1;
  });
  return out;
}

/** For each line of the rewrite, the source line it comes from (or -1), in order. */
function pairRows(a: Row[], b: Row[]): number[] {
  if (a.length === b.length) return b.map((_, i) => i);
  const none = b.map(() => -1);
  if (a.length * b.length > 40_000) return none;
  const bag = (r: Row) => new Set(wordsOf(r.text).map((w) => w.key));
  const A = a.map(bag);
  const B = b.map(bag);
  const sim = (i: number, j: number) => {
    let n = 0;
    for (const w of B[j]) if (A[i].has(w)) n++;
    const s = (2 * n) / Math.max(1, A[i].size + B[j].size);
    return s >= 0.25 ? s : 0;
  };
  const w = b.length + 1;
  const dp = new Float64Array((a.length + 1) * w);
  const sims = a.map((_, i) => b.map((__, j) => sim(i, j)));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i * w + j] = Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1], sims[i][j] ? dp[(i + 1) * w + j + 1] + sims[i][j] : 0);
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (sims[i][j] && dp[i * w + j] === dp[(i + 1) * w + j + 1] + sims[i][j]) none[j++] = i++;
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return none;
}

/** The format of `src` on `out`, a rewrite of `src`. */
export function transferFormat(src: string, format: TextFormat | undefined, out: string): Transfer {
  if (!format) return { lost: [] };
  if (src === out) return { format, lost: [] };
  const a = rowsOf(src);
  const b = rowsOf(out);
  const pairs = pairRows(a, b);
  const kinds = new Map(format.lines.map((l) => [l.line, l]));
  const lines: LineFormat[] = [];
  const target = new Map<number, Row>(); // source line index -> line of the rewrite
  pairs.forEach((i, j) => {
    if (i < 0) return;
    target.set(a[i].index, b[j]);
    const k = kinds.get(a[i].index);
    if (k) lines.push({ ...k, line: b[j].index });
  });
  const spans: FormatSpan[] = [];
  const lost: string[] = [];
  const cache = new Map<number, { a: Word[]; b: Word[]; match: number[] }>();
  let r = 0;
  for (const s of [...format.spans].sort((x, y) => x.start - y.start)) {
    while (r + 1 < a.length && a[r + 1].start <= s.start) r++;
    const row = a[r];
    const phrase = src.slice(s.start, s.end);
    if (!row || !phrase.trim()) continue;
    const to = target.get(row.index);
    let hit: [number, number] | null = null;
    if (to) {
      let w = cache.get(row.index);
      if (!w) {
        const x = wordsOf(row.text);
        const y = wordsOf(to.text);
        cache.set(row.index, (w = { a: x, b: y, match: align(x, y) }));
      }
      const m = mapRange(row.text, to.text, s.start - row.start, s.end - row.start, w);
      if (m) hit = [m[0] + to.start, m[1] + to.start];
    } else hit = locate(phrase.trim(), out, s.start / Math.max(1, src.length));
    if (hit && hit[1] > hit[0]) spans.push({ ...s, start: hit[0], end: hit[1] });
    else if (!lost.includes(phrase.trim())) lost.push(phrase.trim());
  }
  return { format: lines.length || spans.length ? { lines, spans } : undefined, lost };
}

/** Short formatted phrases that a rewrite should keep word for word (sent to the engine as `keep`). */
export function keepPhrases(text: string, format: TextFormat | undefined): string[] {
  const out = new Set<string>();
  for (const s of format?.spans ?? []) {
    const p = text.slice(s.start, s.end).trim().replace(/[\s.,;:!?]+$/, "");
    const from = text.lastIndexOf("\n", s.start - 1) + 1;
    const nl = text.indexOf("\n", s.start);
    const line = text.slice(from, nl < 0 ? undefined : nl).trim();
    if (p && /[\p{L}\p{N}]/u.test(p) && p.length <= 120 && !p.includes('"') && p.split(/\s+/).length <= 8 && line.length > p.length + 1) out.add(p);
  }
  return [...out].slice(0, 60);
}
