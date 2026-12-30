import { describe, expect, it } from 'vitest';
import { hunkContext, layoutDiff, readDiffFileHeader } from './diff-file-header';
import { parseUnifiedDiff } from './unified-diff';

const shown = (patch: string[], fileIsNamed = true) => {
  const lines = parseUnifiedDiff(patch.join('\n'));
  const { rows, headers } = layoutDiff(lines, fileIsNamed);
  return rows.map(index => headers.get(index) ?? lines[index].text);
};

describe('readDiffFileHeader', () => {
  it.each([
    ['an ordinary change', ['diff --git a/src/x.ts b/src/x.ts', 'index 1..2 100644', '--- a/src/x.ts', '+++ b/src/x.ts'], 'src/x.ts', []],
    ['a new file', ['diff --git a/x b/x', 'new file mode 100644', 'index 0..2', '--- /dev/null', '+++ b/x'], 'x', [{ kind: 'created' }]],
    ['a deleted file', ['diff --git a/x b/x', 'deleted file mode 100644', 'index 1..0', '--- a/x', '+++ /dev/null'], 'x', [{ kind: 'deleted' }]],
    ['a rename with a mode change', ['diff --git a/old name b/new name', 'old mode 100644', 'new mode 100755', 'similarity index 90%', 'rename from old name', 'rename to new name', '--- a/old name\t', '+++ b/new name\t'],
      'new name', [{ kind: 'mode', before: '100644', after: '100755' }, { kind: 'renamed', from: 'old name' }]],
    ['a copy', ['diff --git a/x b/y', 'similarity index 100%', 'copy from x', 'copy to y'], 'y', [{ kind: 'copied', from: 'x' }]],
    ['a binary file with a space in its name', ['diff --git a/a b.png b/a b.png', 'index 1..2', 'Binary files a/a b.png and b/a b.png differ'], 'a b.png', [{ kind: 'binary' }]],
  ])('describes %s', (_name, lines, path, notes) => {
    expect(readDiffFileHeader(lines)).toEqual({ path, notes });
  });
});

describe('layoutDiff', () => {
  it('hides every raw header line of a plain change', () => {
    expect(shown(['diff --git a/x b/x', 'index 1..2 100644', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b'])).toEqual(['@@ -1 +1 @@', 'a', 'b']);
  });

  it('names each file of a patch with several files', () => {
    expect(shown([
      'diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b',
      'diff --git a/y b/y', 'old mode 100644', 'new mode 100755',
      'diff --git a/z b/z', 'new file mode 100644', '--- /dev/null', '+++ b/z', '@@ -0,0 +1 @@', '+c',
    ])).toEqual([
      { path: 'x', notes: [] }, '@@ -1 +1 @@', 'a', 'b',
      { path: 'y', notes: [{ kind: 'mode', before: '100644', after: '100755' }] },
      { path: 'z', notes: [{ kind: 'created' }] }, '@@ -0,0 +1 @@', 'c',
    ]);
  });

  it('names the file when the surrounding view does not', () => {
    expect(shown(['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b'], false)[0]).toEqual({ path: 'x', notes: [] });
  });

  it('keeps patch line indices, removed lines that look like headers and the missing newline marker', () => {
    const lines = parseUnifiedDiff(['--- a/x', '+++ b/x', '@@ -1,2 +1 @@', '--- a/x', '-b', '\\ No newline at end of file'].join('\n'));
    expect(layoutDiff(lines, true).rows).toEqual([2, 3, 4, 5]);
  });
});

it('reads the function context of a hunk header', () => {
  expect(hunkContext('@@ -3,3 +5,4 @@ function save() {')).toBe('function save() {');
  expect(hunkContext('@@ -3,3 +5,4 @@')).toBe('');
  expect(hunkContext('@@@ -1,2 -1,2 +1,3 @@@ class A')).toBe('class A');
});
