const FENCE = /^\s*(```+|~~~+)\s*[\w+-]*\s*$/;

export function messageBlocks(source: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;

  const flush = () => {
    if (current.length > 0) {
      blocks.push(current.join('\n'));
      current = [];
    }
  };

  for (const line of source.replace(/\r\n/g, '\n').split('\n')) {
    if (fence) {
      current.push(line);
      if (line.trimStart().startsWith(fence)) {
        fence = null;
      }
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    fence = FENCE.exec(line)?.[1] ?? null;
    current.push(line);
  }

  flush();
  return blocks;
}
