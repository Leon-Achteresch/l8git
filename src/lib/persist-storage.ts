import { createJSONStorage, type PersistStorage, type StateStorage, type StorageValue } from "zustand/middleware";
import { shallow } from "zustand/shallow";

export function changedOnlyJSONStorage<S>(getStorage: () => StateStorage): PersistStorage<S> | undefined {
  const storage = createJSONStorage<S>(getStorage);
  if (!storage) return undefined;
  let written: S | undefined;
  const remember = (value: StorageValue<S> | null) => {
    written = value?.state;
    return value;
  };
  return {
    getItem: (name) => {
      const value = storage.getItem(name);
      return value !== null && "then" in value ? Promise.resolve(value).then(remember) : remember(value);
    },
    setItem: (name, value) => {
      if (written !== undefined && shallow(written, value.state)) return;
      const result = storage.setItem(name, value);
      if (result instanceof Promise) {
        return result.then(() => {
          written = value.state;
        });
      }
      written = value.state;
    },
    removeItem: (name) => {
      written = undefined;
      return storage.removeItem(name);
    },
  };
}
