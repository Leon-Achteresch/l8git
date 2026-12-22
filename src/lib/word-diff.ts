export type WordDiffSegment = {
  text: string;
  changed: boolean;
};

export type WordDiffPair = {
  del: WordDiffSegment[];
  add: WordDiffSegment[];
};

const TOKEN_RE = /[\p{L}\p{N}_]+|\s+|[^\s]/gu;

const MAX_TOKENS = 400;
const MIN_SIMILARITY = 0.25;

function isAsciiWord(c: number): boolean {
  return (
    (c >= 65 && c <= 90) || // A-Z
    (c >= 97 && c <= 122) || // a-z
    (c >= 48 && c <= 57) || // 0-9
    c === 95 // _
  );
}

function isAsciiSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
}

/**
 * Fast ASCII tokenizer matching TOKEN_RE (`[\p{L}\p{N}_]+|\s+|[^\s]`).
 * Returns null if a non-ASCII character is encountered (falls back to TOKEN_RE)
 * or if `maxTokens > 0` and the token budget is exceeded (`overflow` flag).
 */
function tokenizeAscii(line: string, maxTokens: number): string[] | null | "unicode" {
  const len = line.length;
  const tokens: string[] = [];
  let i = 0;
  while (i < len) {
    const c = line.charCodeAt(i);
    if (c >= 128) return "unicode";
    if (maxTokens > 0 && tokens.length === maxTokens) return null;
    if (isAsciiWord(c)) {
      const start = i++;
      while (i < len) {
        const nc = line.charCodeAt(i);
        if (nc >= 128) return "unicode";
        if (!isAsciiWord(nc)) break;
        i++;
      }
      tokens.push(line.slice(start, i));
    } else if (isAsciiSpace(c)) {
      const start = i++;
      while (i < len) {
        const nc = line.charCodeAt(i);
        if (nc >= 128) return "unicode";
        if (!isAsciiSpace(nc)) break;
        i++;
      }
      tokens.push(line.slice(start, i));
    } else {
      tokens.push(line[i++]);
    }
  }
  return tokens;
}

export function tokenizeLine(line: string): string[] {
  if (line.length === 0) return [];
  const ascii = tokenizeAscii(line, 0);
  if (ascii !== "unicode") return ascii ?? [];
  return line.match(TOKEN_RE) ?? [];
}

// Long generated lines can contain millions of tokens. Stop as soon as the
// highlighting budget is exhausted, before materializing the whole line.
function tokensForDiff(line: string): string[] | null {
  if (line.length === 0) return [];
  const ascii = tokenizeAscii(line, MAX_TOKENS);
  if (ascii !== "unicode") return ascii;
  if (line.length <= MAX_TOKENS) return line.match(TOKEN_RE) ?? [];
  const tokens: string[] = [];
  for (const match of line.matchAll(TOKEN_RE)) {
    if (tokens.length === MAX_TOKENS) return null;
    tokens.push(match[0]);
  }
  return tokens;
}

function isWhitespace(token: string): boolean {
  const c = token.charCodeAt(0);
  if (c < 128) return isAsciiSpace(c);
  return token.trim().length === 0;
}

function weight(tokens: readonly string[]): number {
  let total = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!isWhitespace(token)) total += token.length;
  }
  return total;
}

let sharedLcsTable = new Int32Array(0);

function lcsTable(
  a: readonly string[],
  b: readonly string[],
  aStart: number,
  aLen: number,
  bStart: number,
  bLen: number,
): Int32Array {
  const width = bLen + 1;
  const needed = (aLen + 1) * width;
  if (sharedLcsTable.length < needed) {
    sharedLcsTable = new Int32Array(needed);
  }
  const table = sharedLcsTable;
  // Clear only the bottom row and rightmost column; every interior cell is overwritten.
  table.fill(0, aLen * width, needed);
  for (let i = 0; i < aLen; i++) {
    table[i * width + bLen] = 0;
  }
  for (let i = aLen - 1; i >= 0; i--) {
    const ai = a[aStart + i];
    const row = i * width;
    const nextRow = row + width;
    for (let j = bLen - 1; j >= 0; j--) {
      if (ai === b[bStart + j]) {
        table[row + j] = table[nextRow + j + 1] + 1;
      } else {
        const down = table[nextRow + j];
        const right = table[row + j + 1];
        table[row + j] = down >= right ? down : right;
      }
    }
  }
  return table;
}

function pushSegment(out: WordDiffSegment[], text: string, changed: boolean): void {
  if (text.length === 0) return;
  const last = out[out.length - 1];
  if (last && last.changed === changed) {
    last.text += text;
  } else {
    out.push({ text, changed });
  }
}

/**
 * Zero-allocation ASCII fast path for diffWords.
 * Scans matching prefix and suffix tokens in place without creating strings,
 * then tokenizes only the differing middle spans.
 * Returns `"fallback"` if a non-ASCII character is encountered.
 */
function diffWordsAscii(oldLine: string, newLine: string): WordDiffPair | null | "fallback" {
  const oldLen = oldLine.length;
  const newLen = newLine.length;

  // Verify ASCII while scanning; bail out to Unicode path on any char >= 128.
  let p = 0;
  let prefixTokens = 0;
  let common = 0;

  while (p < oldLen && p < newLen) {
    const oc = oldLine.charCodeAt(p);
    const nc = newLine.charCodeAt(p);
    if (oc >= 128 || nc >= 128) return "fallback";
    if (oc !== nc) break;

    if (isAsciiWord(oc)) {
      let oEnd = p + 1;
      while (oEnd < oldLen) {
        const c = oldLine.charCodeAt(oEnd);
        if (c >= 128) return "fallback";
        if (!isAsciiWord(c)) break;
        oEnd++;
      }
      let nEnd = p + 1;
      while (nEnd < newLen) {
        const c = newLine.charCodeAt(nEnd);
        if (c >= 128) return "fallback";
        if (!isAsciiWord(c)) break;
        nEnd++;
      }
      if (oEnd !== nEnd) break;
      let same = true;
      for (let k = p + 1; k < oEnd; k++) {
        if (oldLine.charCodeAt(k) !== newLine.charCodeAt(k)) {
          same = false;
          break;
        }
      }
      if (!same) break;
      prefixTokens++;
      if (prefixTokens > MAX_TOKENS) return null;
      common += oEnd - p;
      p = oEnd;
    } else if (isAsciiSpace(oc)) {
      let oEnd = p + 1;
      while (oEnd < oldLen) {
        const c = oldLine.charCodeAt(oEnd);
        if (c >= 128) return "fallback";
        if (!isAsciiSpace(c)) break;
        oEnd++;
      }
      let nEnd = p + 1;
      while (nEnd < newLen) {
        const c = newLine.charCodeAt(nEnd);
        if (c >= 128) return "fallback";
        if (!isAsciiSpace(c)) break;
        nEnd++;
      }
      if (oEnd !== nEnd) break;
      let same = true;
      for (let k = p + 1; k < oEnd; k++) {
        if (oldLine.charCodeAt(k) !== newLine.charCodeAt(k)) {
          same = false;
          break;
        }
      }
      if (!same) break;
      prefixTokens++;
      if (prefixTokens > MAX_TOKENS) return null;
      p = oEnd;
    } else {
      prefixTokens++;
      if (prefixTokens > MAX_TOKENS) return null;
      common += 1;
      p++;
    }
  }

  let oEnd = oldLen;
  let nEnd = newLen;
  let suffixTokens = 0;

  while (oEnd > p && nEnd > p) {
    const oc = oldLine.charCodeAt(oEnd - 1);
    const nc = newLine.charCodeAt(nEnd - 1);
    if (oc >= 128 || nc >= 128) return "fallback";
    if (oc !== nc) break;

    if (isAsciiWord(oc)) {
      let oStart = oEnd - 1;
      while (oStart > p) {
        const c = oldLine.charCodeAt(oStart - 1);
        if (c >= 128) return "fallback";
        if (!isAsciiWord(c)) break;
        oStart--;
      }
      let nStart = nEnd - 1;
      while (nStart > p) {
        const c = newLine.charCodeAt(nStart - 1);
        if (c >= 128) return "fallback";
        if (!isAsciiWord(c)) break;
        nStart--;
      }
      const tokLen = oEnd - oStart;
      if (tokLen !== nEnd - nStart) break;
      let same = true;
      for (let k = 0; k < tokLen - 1; k++) {
        if (oldLine.charCodeAt(oStart + k) !== newLine.charCodeAt(nStart + k)) {
          same = false;
          break;
        }
      }
      if (!same) break;
      suffixTokens++;
      if (prefixTokens + suffixTokens > MAX_TOKENS) return null;
      common += tokLen;
      oEnd = oStart;
      nEnd = nStart;
    } else if (isAsciiSpace(oc)) {
      let oStart = oEnd - 1;
      while (oStart > p) {
        const c = oldLine.charCodeAt(oStart - 1);
        if (c >= 128) return "fallback";
        if (!isAsciiSpace(c)) break;
        oStart--;
      }
      let nStart = nEnd - 1;
      while (nStart > p) {
        const c = newLine.charCodeAt(nStart - 1);
        if (c >= 128) return "fallback";
        if (!isAsciiSpace(c)) break;
        nStart--;
      }
      const tokLen = oEnd - oStart;
      if (tokLen !== nEnd - nStart) break;
      let same = true;
      for (let k = 0; k < tokLen - 1; k++) {
        if (oldLine.charCodeAt(oStart + k) !== newLine.charCodeAt(nStart + k)) {
          same = false;
          break;
        }
      }
      if (!same) break;
      suffixTokens++;
      if (prefixTokens + suffixTokens > MAX_TOKENS) return null;
      oEnd = oStart;
      nEnd = nStart;
    } else {
      suffixTokens++;
      if (prefixTokens + suffixTokens > MAX_TOKENS) return null;
      common += 1;
      oEnd--;
      nEnd--;
    }
  }

  const fixedTokens = prefixTokens + suffixTokens;
  const maxMid = MAX_TOKENS - fixedTokens;
  const aMid = oEnd > p ? tokenizeAscii(oldLine.slice(p, oEnd), maxMid) : [];
  if (aMid === "unicode") return "fallback";
  if (aMid === null) return null;
  const bMid = nEnd > p ? tokenizeAscii(newLine.slice(p, nEnd), maxMid) : [];
  if (bMid === "unicode") return "fallback";
  if (bMid === null) return null;

  const aTotalTokens = fixedTokens + aMid.length;
  const bTotalTokens = fixedTokens + bMid.length;
  if (aTotalTokens === 0 || bTotalTokens === 0) return null;

  // Ensure the untouched prefix/suffix didn't hide non-ASCII chars? Already checked
  // every byte in prefix and suffix above, and tokenizeAscii checked both middles!
  const del: WordDiffSegment[] = [];
  const add: WordDiffSegment[] = [];
  let hasChanged = false;

  if (p > 0) {
    const prefixText = oldLine.slice(0, p);
    del.push({ text: prefixText, changed: false });
    add.push({ text: prefixText, changed: false });
  }

  let aMidWeight = 0;
  for (let i = 0; i < aMid.length; i++) {
    const tok = aMid[i];
    if (!isAsciiSpace(tok.charCodeAt(0))) aMidWeight += tok.length;
  }
  let bMidWeight = 0;
  for (let i = 0; i < bMid.length; i++) {
    const tok = bMid[i];
    if (!isAsciiSpace(tok.charCodeAt(0))) bMidWeight += tok.length;
  }

  const baseCommon = common;
  if (aMid.length === 0) {
    if (bMid.length > 0) {
      pushSegment(add, newLine.slice(p, nEnd), true);
      hasChanged = true;
    }
  } else if (bMid.length === 0) {
    pushSegment(del, oldLine.slice(p, oEnd), true);
    hasChanged = true;
  } else if (aMid.length === 1 && bMid.length === 1) {
    pushSegment(del, aMid[0], true);
    pushSegment(add, bMid[0], true);
    hasChanged = true;
  } else {
    const width = bMid.length + 1;
    const table = lcsTable(aMid, bMid, 0, aMid.length, 0, bMid.length);
    let i = 0;
    let j = 0;
    while (i < aMid.length && j < bMid.length) {
      const ai = aMid[i];
      const bj = bMid[j];
      if (ai === bj) {
        pushSegment(del, ai, false);
        pushSegment(add, bj, false);
        if (!isAsciiSpace(ai.charCodeAt(0))) common += ai.length;
        i++;
        j++;
      } else if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
        pushSegment(del, ai, true);
        hasChanged = true;
        i++;
      } else {
        pushSegment(add, bj, true);
        hasChanged = true;
        j++;
      }
    }
    while (i < aMid.length) {
      pushSegment(del, aMid[i], true);
      hasChanged = true;
      i++;
    }
    while (j < bMid.length) {
      pushSegment(add, bMid[j], true);
      hasChanged = true;
      j++;
    }
  }

  if (oEnd < oldLen) {
    const suffixText = oldLine.slice(oEnd);
    pushSegment(del, suffixText, false);
    pushSegment(add, suffixText, false);
  }

  if (!hasChanged) return null;
  const total = 2 * baseCommon + aMidWeight + bMidWeight;
  if (total === 0) return null;
  if ((2 * common) / total < MIN_SIMILARITY) return null;

  return { del, add };
}

export function diffWords(oldLine: string, newLine: string): WordDiffPair | null {
  if (oldLine === newLine) return null;
  if (oldLine.length === 0 || newLine.length === 0) return null;

  const fast = diffWordsAscii(oldLine, newLine);
  if (fast !== "fallback") return fast;

  const a = tokensForDiff(oldLine);
  if (!a?.length) return null;
  const b = tokensForDiff(newLine);
  if (!b?.length) return null;

  // Trim equal leading and trailing tokens before building the DP table.
  let prefix = 0;
  const minLen = a.length < b.length ? a.length : b.length;
  let prefixChars = 0;
  let common = 0;
  while (prefix < minLen && a[prefix] === b[prefix]) {
    const tok = a[prefix];
    prefixChars += tok.length;
    if (!isWhitespace(tok)) common += tok.length;
    prefix++;
  }

  let suffix = 0;
  const maxSuffix = minLen - prefix;
  let suffixChars = 0;
  while (
    suffix < maxSuffix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    const tok = a[a.length - 1 - suffix];
    suffixChars += tok.length;
    if (!isWhitespace(tok)) common += tok.length;
    suffix++;
  }

  const aMidLen = a.length - prefix - suffix;
  const bMidLen = b.length - prefix - suffix;

  const del: WordDiffSegment[] = [];
  const add: WordDiffSegment[] = [];
  let hasChanged = false;

  if (prefixChars > 0) {
    const prefixText = oldLine.slice(0, prefixChars);
    del.push({ text: prefixText, changed: false });
    add.push({ text: prefixText, changed: false });
  }

  if (aMidLen === 0) {
    if (bMidLen > 0) {
      pushSegment(add, newLine.slice(prefixChars, newLine.length - suffixChars), true);
      hasChanged = true;
    }
  } else if (bMidLen === 0) {
    pushSegment(del, oldLine.slice(prefixChars, oldLine.length - suffixChars), true);
    hasChanged = true;
  } else if (aMidLen === 1 && bMidLen === 1) {
    // Single replaced token: skip LCS allocation completely.
    pushSegment(del, a[prefix], true);
    pushSegment(add, b[prefix], true);
    hasChanged = true;
  } else {
    const width = bMidLen + 1;
    const table = lcsTable(a, b, prefix, aMidLen, prefix, bMidLen);
    let i = 0;
    let j = 0;
    while (i < aMidLen && j < bMidLen) {
      const ai = a[prefix + i];
      const bj = b[prefix + j];
      if (ai === bj) {
        pushSegment(del, ai, false);
        pushSegment(add, bj, false);
        if (!isWhitespace(ai)) common += ai.length;
        i++;
        j++;
      } else if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
        pushSegment(del, ai, true);
        hasChanged = true;
        i++;
      } else {
        pushSegment(add, bj, true);
        hasChanged = true;
        j++;
      }
    }
    while (i < aMidLen) {
      pushSegment(del, a[prefix + i], true);
      hasChanged = true;
      i++;
    }
    while (j < bMidLen) {
      pushSegment(add, b[prefix + j], true);
      hasChanged = true;
      j++;
    }
  }

  if (suffixChars > 0) {
    const suffixText = oldLine.slice(oldLine.length - suffixChars);
    pushSegment(del, suffixText, false);
    pushSegment(add, suffixText, false);
  }

  if (!hasChanged) return null;
  const total = weight(a) + weight(b);
  if (total === 0) return null;
  if ((2 * common) / total < MIN_SIMILARITY) return null;

  return { del, add };
}

export function pairChangedLines(kinds: readonly string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  let i = 0;

  while (i < kinds.length) {
    if (kinds[i] !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (i < kinds.length && kinds[i] === "del") i++;
    const delEnd = i;
    const addStart = i;
    while (i < kinds.length && kinds[i] === "add") i++;
    const addEnd = i;

    const delCount = delEnd - delStart;
    const addCount = addEnd - addStart;
    if (delCount > 0 && delCount === addCount) {
      for (let k = 0; k < delCount; k++) {
        pairs.set(delStart + k, addStart + k);
        pairs.set(addStart + k, delStart + k);
      }
    }
  }

  return pairs;
}
