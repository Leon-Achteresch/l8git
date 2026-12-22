import { describe, expect, it } from 'vitest';

import { stableRow } from './stable-row';

describe('stableRow', () => {
  it('returns the known row while its fields are the same', () => {
    const cache = new WeakMap<object, { last: boolean }>();
    const owner = {};
    const row = stableRow(cache, owner, { last: false });
    expect(stableRow(cache, owner, { last: false })).toBe(row);
    expect(stableRow(cache, owner, { last: true })).not.toBe(row);
    expect(stableRow(cache, {}, { last: true })).not.toBe(row);
  });
});
