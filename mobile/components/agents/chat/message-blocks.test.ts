import { describe, expect, it } from 'vitest';

import { parseMarkdown } from '~/components/shared/markdown';

import { messageBlocks } from './message-blocks';

const FENCE = '```';
const MESSAGE = [
  '# Plan',
  '',
  'First line',
  'second line with `code` and **bold**',
  '',
  '1. one',
  '2. two',
  '',
  '3. three',
  '',
  '> quote',
  '',
  '> another',
  '',
  `${FENCE}ts`,
  'const a = 1;',
  '',
  '# not a heading',
  FENCE,
  '',
  '- item',
  `    ${FENCE}`,
  '    nested',
  '',
  'still code',
  `    ${FENCE}`,
  '',
  '---',
  '~~~',
  FENCE,
  '',
  '~~~',
  '',
  '[ref]: https://example.com',
  'end',
].join('\n');

describe('messageBlocks', () => {
  it('parses to the same blocks as the whole message at every streamed length', () => {
    for (let length = 0; length <= MESSAGE.length; length += 1) {
      const source = MESSAGE.slice(0, length);
      expect(messageBlocks(source).flatMap(parseMarkdown)).toEqual(parseMarkdown(source));
    }
    const windows = MESSAGE.replace(/\n/g, '\r\n');
    expect(messageBlocks(windows).flatMap(parseMarkdown)).toEqual(parseMarkdown(windows));
  });

  it('leaves finished blocks unchanged while the last one grows', () => {
    const before = messageBlocks(`one\n\n${FENCE}js\nlet a;\n\nlet b;\n${FENCE}\n\ntai`);
    const after = messageBlocks(`one\n\n${FENCE}js\nlet a;\n\nlet b;\n${FENCE}\n\ntail grows`);
    expect(before).toHaveLength(3);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
  });
});
