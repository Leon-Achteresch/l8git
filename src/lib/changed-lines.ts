export type ChangedLines = { start: number; end: number; text: string };

export function changedLines(current: string, next: string): ChangedLines | null {
  if (current === next) return null;
  const shared = Math.min(current.length, next.length);
  let start = 0;
  while (start < shared && current.charCodeAt(start) === next.charCodeAt(start)) start++;
  start = start === 0 ? 0 : current.lastIndexOf("\n", start - 1) + 1;
  let tail = 0;
  while (tail < shared - start && current.charCodeAt(current.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)) tail++;
  const lineEnd = current.indexOf("\n", current.length - tail);
  const end = tail === 0 || lineEnd < 0 ? current.length : lineEnd + 1;
  return { start, end, text: next.slice(start, next.length - (current.length - end)) };
}
