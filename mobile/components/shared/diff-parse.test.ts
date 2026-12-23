import { describe, expect, test } from 'vitest';

import {
  groupDiffRows,
  initialCollapsedIds,
  untrackedDiffFile,
  type DiffRow,
} from '~/components/shared/diff-parse';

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

describe('groupDiffRows', () => {
  test('batches contiguous same-kind rows up to maxRunLines and preserves order/indices', () => {
    const rows: DiffRow[] = [
      { kind: 'hunk', text: '@@ -1,2 +1,5 @@', oldNo: null, newNo: null },
      { kind: 'add', text: 'a', oldNo: null, newNo: 1 },
      { kind: 'add', text: 'b', oldNo: null, newNo: 2 },
      { kind: 'add', text: 'c', oldNo: null, newNo: 3 },
      { kind: 'add', text: 'd', oldNo: null, newNo: 4 },
      { kind: 'add', text: 'e', oldNo: null, newNo: 5 },
      { kind: 'del', text: 'x', oldNo: 1, newNo: null },
      { kind: 'ctx', text: 'y', oldNo: 2, newNo: 6 },
    ];
    const runs = groupDiffRows(rows, 3);
    expect(runs.map((r) => [r.kind, r.startIndex, r.rows.length])).toEqual([
      ['hunk', 0, 1],
      ['add', 1, 3],
      ['add', 4, 2],
      ['del', 6, 1],
      ['ctx', 7, 1],
    ]);
  });
});
