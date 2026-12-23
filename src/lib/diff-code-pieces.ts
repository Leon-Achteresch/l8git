import type { AgentCodeToken } from "@/lib/agents/agent-code-types";
import type { WordDiffSegment } from "@/lib/word-diff";

export type CodePiece = {
  text: string;
  light?: string;
  dark?: string;
  changed: boolean;
};

export function codePieces(
  tokens: readonly AgentCodeToken[],
  segments: readonly WordDiffSegment[] | null,
): CodePiece[] {
  const pieces: CodePiece[] = [];
  const ranges: [number, number][] = [];
  if (segments) {
    let at = 0;
    for (const segment of segments) {
      if (segment.changed) ranges.push([at, at + segment.text.length]);
      at += segment.text.length;
    }
  }

  if (ranges.length === 0) {
    for (const { content, light, dark } of tokens) {
      if (content) pieces.push({ text: content, light, dark, changed: false });
    }
    return pieces;
  }

  let pos = 0;
  for (const token of tokens) {
    const cuts = new Set([0, token.content.length]);
    for (const [from, to] of ranges) {
      if (from > pos && from < pos + token.content.length) cuts.add(from - pos);
      if (to > pos && to < pos + token.content.length) cuts.add(to - pos);
    }
    const bounds = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < bounds.length - 1; i++) {
      const start = bounds[i] as number;
      const end = bounds[i + 1] as number;
      const absolute = pos + start;
      pieces.push({
        text: token.content.slice(start, end),
        light: token.light,
        dark: token.dark,
        changed: ranges.some(([from, to]) => absolute >= from && absolute < to),
      });
    }
    pos += token.content.length;
  }
  return pieces;
}
