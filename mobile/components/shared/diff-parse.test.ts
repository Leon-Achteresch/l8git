import { describe, expect, test } from 'vitest';

import { initialCollapsedIds, untrackedDiffFile } from '~/components/shared/diff-parse';

const file = (path: string, lines: number) => untrackedDiffFile(path, 'x\n'.repeat(lines));

describe('initialCollapsedIds', () => {
  test('collapses the files after the row budget is used up', () => {
    const files = [file('a', 500), file('b', 500), file('c', 10), file('d', 10)];
    expect([...initialCollapsedIds(files, true)]).toEqual(['untracked:c', 'untracked:d']);
  });

  test('keeps small diffs, single files and fixed layouts expanded', () => {
    expect(initialCollapsedIds([file('a', 10), file('b', 10)], true).size).toBe(0);
    expect(initialCollapsedIds([file('a', 5000)], true).size).toBe(0);
    expect(initialCollapsedIds([file('a', 5000), file('b', 10)], false).size).toBe(0);
  });
});
