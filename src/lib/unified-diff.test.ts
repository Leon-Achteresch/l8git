import { expect, it } from 'vitest';
import { flattenParsedDiff, parseDiffWithHunks, parseUnifiedDiff } from './unified-diff';

it('classifies and numbers every line of a multi-file patch', () => {
  const lines = parseUnifiedDiff([
    'diff --git a/x b/x', 'index 1..2 100644', '--- a/x', '+++ b/x',
    '@@ -3,3 +5,4 @@ fn', ' same', '-- old heading', '++ new heading', '+', '', '\\ No newline at end of file',
    'diff --git a/y b/z', 'similarity index 90%', 'rename from y', 'new file mode 100644', '--- a/y', '+++ b/z', '@@ bad', '@x',
  ].join('\n'));
  expect(lines.map(({ kind, text, oldLineNo, newLineNo }) => [kind, text, oldLineNo, newLineNo])).toEqual([
    ['meta', 'diff --git a/x b/x', undefined, undefined],
    ['meta', 'index 1..2 100644', undefined, undefined],
    ['meta', '--- a/x', undefined, undefined],
    ['meta', '+++ b/x', undefined, undefined],
    ['hunk', '@@ -3,3 +5,4 @@ fn', undefined, undefined],
    ['ctx', 'same', 3, 5],
    ['del', '- old heading', 4, undefined],
    ['add', '+ new heading', undefined, 6],
    ['add', '', undefined, 7],
    ['ctx', '', undefined, undefined],
    ['meta', '\\ No newline at end of file', undefined, undefined],
    ['meta', 'diff --git a/y b/z', undefined, undefined],
    ['meta', 'similarity index 90%', undefined, undefined],
    ['meta', 'rename from y', undefined, undefined],
    ['meta', 'new file mode 100644', undefined, undefined],
    ['meta', '--- a/y', undefined, undefined],
    ['meta', '+++ b/z', undefined, undefined],
    ['hunk', '@@ bad', undefined, undefined],
    ['ctx', '@x', undefined, undefined],
  ]);
});

it('keeps the empty line after a final newline, and carriage returns', () => {
  expect(parseUnifiedDiff('')).toEqual([{ kind: 'ctx', text: '' }]);
  expect(parseUnifiedDiff('@@ -1 +1 @@\n-a\r\n+b\r\n')).toEqual([
    { kind: 'hunk', text: '@@ -1 +1 @@' },
    { kind: 'del', text: 'a\r', oldLineNo: 1 },
    { kind: 'add', text: 'b\r', newLineNo: 1 },
    { kind: 'ctx', text: '' },
  ]);
});

it('numbers interactive rows on both sides and keeps raw headers out of them', () => {
  const rows = flattenParsedDiff(parseDiffWithHunks([
    'diff --git a/x b/x', 'old mode 100644', 'new mode 100755', 'index 1..2', '--- a/x', '+++ b/x',
    '@@ -3,3 +5,3 @@ fn', ' same', '-old', '+new', '\\ No newline at end of file', '',
  ].join('\n')));
  expect(rows.map(row => [row.kind, row.text, 'oldLineNo' in row ? row.oldLineNo : undefined, 'newLineNo' in row ? row.newLineNo : undefined])).toEqual([
    ['meta', '', undefined, undefined],
    ['hunk', '@@ -3,3 +5,3 @@ fn', undefined, undefined],
    ['ctx', 'same', 3, 5],
    ['del', 'old', 4, undefined],
    ['add', 'new', undefined, 6],
    ['ctx', '\\ No newline at end of file', undefined, undefined],
  ]);
  expect(rows[0]).toMatchObject({ header: { notes: [{ kind: 'mode', before: '100644', after: '100755' }] } });
});
