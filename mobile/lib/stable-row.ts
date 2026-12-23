function sameFields<R extends object>(known: R, row: R): boolean {
  const keys = Object.keys(row) as (keyof R)[];
  return (
    keys.length === Object.keys(known).length &&
    keys.every((key) => key in known && Object.is(known[key], row[key]))
  );
}

export function stableRow<K extends object, R extends object>(
  cache: WeakMap<K, R>,
  owner: K,
  row: R
): R {
  const known = cache.get(owner);
  if (known && sameFields(known, row)) {
    return known;
  }
  cache.set(owner, row);
  return row;
}
