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

  it('tells a missing field from an undefined one', () => {
    type Row = { a?: number; b?: number };
    const known: Row = { a: undefined };
    const cache = new WeakMap<object, Row>();
    const owner = {};
    stableRow(cache, owner, known);
    expect(stableRow(cache, owner, { a: undefined })).toBe(known);
    expect(stableRow(cache, owner, { b: undefined })).not.toBe(known);
    expect(stableRow(cache, owner, { a: 1, b: 2 })).toEqual({ a: 1, b: 2 });
    expect(stableRow(cache, owner, { a: NaN })).toEqual({ a: NaN });
    expect(stableRow(cache, owner, { a: NaN })).toBe(cache.get(owner));
  });
});
