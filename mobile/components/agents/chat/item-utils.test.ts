import { describe, expect, it } from 'vitest';

import { outputBlocks } from './item-utils';

const lines = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `line ${from + index}`).join('\n');

describe('outputBlocks', () => {
  it('keeps short output complete', () => {
    const { blocks, clipped } = outputBlocks(lines(70), 40_000, 400);
    expect(clipped).toBe(false);
    expect(blocks.map((block) => block.text.split('\n').length)).toEqual([32, 32, 6]);
    expect(blocks.map((block) => block.text).join('\n')).toBe(lines(70));
  });

  it('never shows more than the line and character limits', () => {
    const byLines = outputBlocks(lines(5000), 1_000_000, 400);
    expect(byLines.clipped).toBe(true);
    const shown = byLines.blocks.flatMap((block) => block.text.split('\n'));
    expect(shown.length).toBeLessThanOrEqual(400);
    expect(shown.length).toBeGreaterThan(400 - 32);
    expect(shown.at(-1)).toBe('line 4999');

    const byChars = outputBlocks('x'.repeat(100_000), 40_000, 400);
    expect(byChars.clipped).toBe(true);
    expect(byChars.blocks[0].text.length).toBeLessThanOrEqual(40_000);
    expect(byChars.blocks[0].text.length).toBeGreaterThan(40_000 - 4096);
  });

  it('only changes the last block while output is appended', () => {
    const before = outputBlocks(lines(1000), 1_000_000, 400).blocks;
    const after = outputBlocks(`${lines(1000)}\nnext`, 1_000_000, 400).blocks;
    expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
  });

  it('keeps one visual row per line and collapses carriage-return progress updates', () => {
    const { blocks } = outputBlocks('a\r\n\n10%\r20%\r30%\u2028x', 40_000, 400);
    expect(blocks[0].text).toBe('a\n \n30%\uFFFDx');
  });
});
