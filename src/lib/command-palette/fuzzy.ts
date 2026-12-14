export type FuzzyMatch = { score: number; positions: number[] };

const MATCH = 1;
const CONSECUTIVE = 6;
const WORD_START = 8;
const FIRST_CHAR = 6;
const GAP = 2;
const NONE = Number.NEGATIVE_INFINITY;

function fold(ch: string): string {
  return ch.normalize("NFD").charAt(0).toLowerCase();
}

function isWordStart(chars: readonly string[], index: number): boolean {
  if (index === 0) return true;
  const prev = chars[index - 1];
  const ch = chars[index];
  if (/[\s/_\-.:@({[]/.test(prev)) return true;
  return prev === prev.toLowerCase() && ch !== ch.toLowerCase();
}

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = Array.from(query.replace(/\s+/g, ""), fold);
  if (needle.length === 0) return { score: 0, positions: [] };
  const chars = Array.from(text);
  const hay = chars.map(fold);
  const n = needle.length;
  const m = hay.length;
  if (n > m) return null;
  const starts = chars.map((_, j) => isWordStart(chars, j));

  const scores: Float64Array[] = [];
  const from: Int32Array[] = [];
  for (let i = 0; i < n; i++) {
    const row = new Float64Array(m).fill(NONE);
    const back = new Int32Array(m).fill(-1);
    let bestPrev = NONE;
    let bestPrevAt = -1;
    for (let j = i; j < m; j++) {
      if (i > 0 && j >= 2) {
        const candidate = scores[i - 1][j - 2];
        if (candidate > bestPrev) {
          bestPrev = candidate;
          bestPrevAt = j - 2;
        }
      }
      if (hay[j] !== needle[i]) continue;
      const bonus = MATCH + (starts[j] ? WORD_START : 0) + (j === 0 ? FIRST_CHAR : 0);
      if (i === 0) {
        row[j] = bonus - Math.min(j, 10) * 0.25;
        continue;
      }
      const adjacent = scores[i - 1][j - 1] + CONSECUTIVE;
      const gapped = bestPrev - GAP;
      if (adjacent === NONE && gapped === NONE) continue;
      if (adjacent >= gapped) {
        row[j] = bonus + adjacent;
        back[j] = j - 1;
      } else {
        row[j] = bonus + gapped;
        back[j] = bestPrevAt;
      }
    }
    scores.push(row);
    from.push(back);
  }

  let end = -1;
  let best = NONE;
  for (let j = 0; j < m; j++) {
    if (scores[n - 1][j] > best) {
      best = scores[n - 1][j];
      end = j;
    }
  }
  if (end < 0) return null;

  const positions = new Array<number>(n);
  for (let i = n - 1, j = end; i >= 0; i--) {
    positions[i] = j;
    j = from[i][j];
  }
  const prefix = positions[n - 1] === n - 1 ? (n === m ? 20 : 10) : 0;
  return { score: best + prefix - m * 0.01, positions };
}
