import { createJSONStorage, type StateStorage } from "zustand/middleware";

// The rename to El Dorado (ADR-0015, #13) moved what the browser keeps to new localStorage
// keys. This is the storage a persisted store reads through so nothing saved under the old
// key is lost: on the first read, if the new key is missing and the old one is there, the
// value is copied across; the old key is removed either way.

/** localStorage for a zustand persist store whose key was renamed from `oldName`. */
export function renamedLocalStorage(oldName: string) {
  return createJSONStorage(() => {
    const storage = window.localStorage;
    const renamed: StateStorage = {
      getItem: (name) => {
        const old = storage.getItem(oldName);
        if (old !== null) {
          if (storage.getItem(name) === null) storage.setItem(name, old);
          storage.removeItem(oldName);
        }
        return storage.getItem(name);
      },
      setItem: (name, value) => storage.setItem(name, value),
      removeItem: (name) => storage.removeItem(name),
    };
    return renamed;
  });
}
