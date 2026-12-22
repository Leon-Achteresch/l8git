import { shallow } from 'zustand/shallow';

export function stableRow<K extends object, R extends object>(
  cache: WeakMap<K, R>,
  owner: K,
  row: R
): R {
  const known = cache.get(owner);
  if (known && shallow(known, row)) {
    return known;
  }
  cache.set(owner, row);
  return row;
}
