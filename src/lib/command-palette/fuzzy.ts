export type FuzzyMatch = { score: number; positions: number[] };

const MATCH = 1;
const CONSECUTIVE = 6;
const WORD_START = 8;
const FIRST_CHAR = 6;
const GAP = 2;
const NONE = Number.NEGATIVE_INFINITY;

function foldChar(ch: string): string {
  const c = ch.charCodeAt(0);
  if (c < 128) {
    return c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : ch;
  }
  return ch.normalize("NFD").charAt(0).toLowerCase();
}

function isAsciiSeparator(c: number): boolean {
  return (
    c <= 32 ||
    c === 47 || // /
    c === 95 || // _
    c === 45 || // -
    c === 46 || // .
    c === 58 || // :
    c === 64 || // @
    c === 40 || // (
    c === 123 || // {
    c === 91 // [
  );
}

function isWordStartChar(chars: readonly string[], index: number): boolean {
  if (index === 0) return true;
  const prev = chars[index - 1];
  const ch = chars[index];
  const pc = prev.charCodeAt(0);
  const cc = ch.charCodeAt(0);
  if (pc < 128 && cc < 128) {
    if (isAsciiSeparator(pc)) return true;
    return !(pc >= 65 && pc <= 90) && cc >= 65 && cc <= 90;
  }
  if (/[\s/_\-.:@({[]/.test(prev)) return true;
  return prev === prev.toLowerCase() && ch !== ch.toLowerCase();
}

let sharedScores = new Float64Array(0);
let sharedFrom = new Int32Array(0);
let sharedStarts = new Uint8Array(0);

function ensureScratch(cells: number, m: number) {
  if (sharedScores.length < cells) sharedScores = new Float64Array(cells);
  if (sharedFrom.length < cells) sharedFrom = new Int32Array(cells);
  if (sharedStarts.length < m) sharedStarts = new Uint8Array(m);
}

/**
 * Pure-ASCII fast path: zero allocations on non-matching candidates (the 99% case),
 * and flat reusable scratch buffers on matches. Returns `"unicode"` if either string
 * contains non-ASCII characters.
 */
function fuzzyMatchAscii(query: string, text: string): FuzzyMatch | null | "unicode" {
  const qLen = query.length;
  const m = text.length;
  const needleCodes: number[] = [];
  for (let i = 0; i < qLen; i++) {
    const c = query.charCodeAt(i);
    if (c >= 128) return "unicode";
    if (c <= 32) continue; // skip whitespace
    needleCodes.push(c >= 65 && c <= 90 ? c + 32 : c);
  }
  const n = needleCodes.length;
  if (n === 0) return { score: 0, positions: [] };

  // Quick subsequence pre-check + ASCII verification in a single pass.
  let ni = 0;
  let target = needleCodes[0];
  for (let j = 0; j < m; j++) {
    const c = text.charCodeAt(j);
    if (c >= 128) return "unicode";
    if (ni < n) {
      const low = c >= 65 && c <= 90 ? c + 32 : c;
      if (low === target) {
        ni++;
        if (ni < n) target = needleCodes[ni];
      }
    }
  }
  if (ni < n) return null;

  const cells = n * m;
  ensureScratch(cells, m);
  const scores = sharedScores;
  const from = sharedFrom;
  const starts = sharedStarts;

  starts[0] = 1;
  for (let j = 1; j < m; j++) {
    const pc = text.charCodeAt(j - 1);
    const cc = text.charCodeAt(j);
    starts[j] =
      isAsciiSeparator(pc) || (!(pc >= 65 && pc <= 90) && cc >= 65 && cc <= 90)
        ? 1
        : 0;
  }

  for (let i = 0; i < n; i++) {
    const rowOff = i * m;
    const prevOff = rowOff - m;
    const nc = needleCodes[i];
    let bestPrev = NONE;
    let bestPrevAt = -1;
    for (let j = 0; j < i; j++) {
      scores[rowOff + j] = NONE;
      from[rowOff + j] = -1;
    }
    for (let j = i; j < m; j++) {
      scores[rowOff + j] = NONE;
      from[rowOff + j] = -1;
      if (i > 0 && j >= 2) {
        const candidate = scores[prevOff + j - 2];
        if (candidate > bestPrev) {
          bestPrev = candidate;
          bestPrevAt = j - 2;
        }
      }
      const raw = text.charCodeAt(j);
      const low = raw >= 65 && raw <= 90 ? raw + 32 : raw;
      if (low !== nc) continue;
      const bonus = MATCH + (starts[j] ? WORD_START : 0) + (j === 0 ? FIRST_CHAR : 0);
      if (i === 0) {
        scores[rowOff + j] = bonus - (j < 10 ? j : 10) * 0.25;
        continue;
      }
      const adjacent = scores[prevOff + j - 1] + CONSECUTIVE;
      const gapped = bestPrev - GAP;
      if (adjacent === NONE && gapped === NONE) continue;
      if (adjacent >= gapped) {
        scores[rowOff + j] = bonus + adjacent;
        from[rowOff + j] = j - 1;
      } else {
        scores[rowOff + j] = bonus + gapped;
        from[rowOff + j] = bestPrevAt;
      }
    }
  }

  let end = -1;
  let best = NONE;
  const lastOff = (n - 1) * m;
  for (let j = n - 1; j < m; j++) {
    const val = scores[lastOff + j];
    if (val > best) {
      best = val;
      end = j;
    }
  }
  if (end < 0) return null;

  const positions = new Array<number>(n);
  for (let i = n - 1, j = end; i >= 0; i--) {
    positions[i] = j;
    j = from[i * m + j];
  }
  const prefix = positions[n - 1] === n - 1 ? (n === m ? 20 : 10) : 0;
  return { score: best + prefix - m * 0.01, positions };
}

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const ascii = fuzzyMatchAscii(query, text);
  if (ascii !== "unicode") return ascii;

  const needle = Array.from(query.replace(/\s+/g, ""), foldChar);
  if (needle.length === 0) return { score: 0, positions: [] };
  const chars = Array.from(text);
  const m = chars.length;
  const n = needle.length;
  if (n > m) return null;
  const hay = new Array<string>(m);
  let ni = 0;
  for (let j = 0; j < m; j++) {
    const f = foldChar(chars[j]);
    hay[j] = f;
    if (ni < n && f === needle[ni]) ni++;
  }
  if (ni < n) return null;

  const cells = n * m;
  ensureScratch(cells, m);
  const scores = sharedScores;
  const from = sharedFrom;
  const starts = sharedStarts;
  for (let j = 0; j < m; j++) starts[j] = isWordStartChar(chars, j) ? 1 : 0;

  for (let i = 0; i < n; i++) {
    const rowOff = i * m;
    const prevOff = rowOff - m;
    let bestPrev = NONE;
    let bestPrevAt = -1;
    for (let j = 0; j < i; j++) {
      scores[rowOff + j] = NONE;
      from[rowOff + j] = -1;
    }
    for (let j = i; j < m; j++) {
      scores[rowOff + j] = NONE;
      from[rowOff + j] = -1;
      if (i > 0 && j >= 2) {
        const candidate = scores[prevOff + j - 2];
        if (candidate > bestPrev) {
          bestPrev = candidate;
          bestPrevAt = j - 2;
        }
      }
      if (hay[j] !== needle[i]) continue;
      const bonus = MATCH + (starts[j] ? WORD_START : 0) + (j === 0 ? FIRST_CHAR : 0);
      if (i === 0) {
        scores[rowOff + j] = bonus - Math.min(j, 10) * 0.25;
        continue;
      }
      const adjacent = scores[prevOff + j - 1] + CONSECUTIVE;
      const gapped = bestPrev - GAP;
      if (adjacent === NONE && gapped === NONE) continue;
      if (adjacent >= gapped) {
        scores[rowOff + j] = bonus + adjacent;
        from[rowOff + j] = j - 1;
      } else {
        scores[rowOff + j] = bonus + gapped;
        from[rowOff + j] = bestPrevAt;
      }
    }
  }

  let end = -1;
  let best = NONE;
  const lastOff = (n - 1) * m;
  for (let j = n - 1; j < m; j++) {
    const val = scores[lastOff + j];
    if (val > best) {
      best = val;
      end = j;
    }
  }
  if (end < 0) return null;

  const positions = new Array<number>(n);
  for (let i = n - 1, j = end; i >= 0; i--) {
    positions[i] = j;
    j = from[i * m + j];
  }
  const prefix = positions[n - 1] === n - 1 ? (n === m ? 20 : 10) : 0;
  return { score: best + prefix - m * 0.01, positions };
}
