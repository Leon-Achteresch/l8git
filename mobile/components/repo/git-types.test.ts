import { describe, expect, it } from 'vitest';

import { expandCommit, expandRefs, type CommitReply, type RepoRefsReply } from './git-types';

const HASH = 'a1b2c3d4e5'.repeat(4);

describe('expandCommit', () => {
  it('reads the short rows of a current host and the full commits of an older one alike', () => {
    const older = {
      hash: HASH,
      short_hash: 'a1b2c3d4',
      author: 'Ada',
      email: 'ada@example.com',
      date: '2026-12-01T10:00:00+01:00',
      subject: 'join side',
      body: 'a body nobody reads here',
      parents: ['p1', 'p2'],
      tags: ['v1'],
      author_avatar: null,
    };
    const row: CommitReply = [HASH, 8, 'Ada', older.date, 'join side', true, ['v1']];
    const expected = {
      hash: HASH,
      short_hash: 'a1b2c3d4',
      author: 'Ada',
      date: older.date,
      subject: 'join side',
      merge: true,
      tags: ['v1'],
    };
    expect(expandCommit(row)).toEqual(expected);
    expect(expandCommit(older)).toEqual({ ...expected, author_avatar: null });
    expect(expandCommit({ ...older, parents: ['p1'] }).merge).toBe(false);
  });
});

describe('expandRefs', () => {
  const tags = [{ name: 'v1', commit: HASH, kind: 'lightweight' as const, message: null, tagger: null }];

  it('turns the branch rows of a current host into branches with dates', () => {
    const reply: RepoRefsReply = {
      branch: 'main',
      branches: [],
      tags,
      upstream_sync: { ahead: 2, behind: 0 },
      branch_rows: [
        ['main', 1, HASH, null, 1_766_000_000],
        ['origin/main', 2, HASH, null, null],
        ['side', 0, HASH, 4, 0],
      ],
    };
    expect(expandRefs(reply)).toEqual({
      branch: 'main',
      tags,
      upstream_sync: { ahead: 2, behind: 0 },
      branches: [
        { name: 'main', is_current: true, is_remote: false, tip: HASH, behind: null, committed_at: 1_766_000_000_000 },
        { name: 'origin/main', is_current: false, is_remote: true, tip: HASH, behind: null, committed_at: null },
        { name: 'side', is_current: false, is_remote: false, tip: HASH, behind: 4, committed_at: 0 },
      ],
    });
  });

  it('keeps the branches of an older host and drops the commits it still sends', () => {
    const branches = [{ name: 'main', is_current: true, is_remote: false, tip: HASH, behind: null }];
    const reply = { path: '/r', branch: 'main', commits: [{ hash: HASH }], branches, tags };
    expect(expandRefs(reply)).toEqual({ branch: 'main', branches, tags });
  });
});
