/** Guarded access to localStorage: reading the property throws when site data is blocked. */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function safeStorage(): KeyValueStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** Calls back when another tab has written this key (or emptied the storage). Returns what stops it. */
export function onOtherTab(key: string, changed: () => void): () => void {
  const heard = (event: Event) => {
    const k = (event as StorageEvent).key;
    if (k === key || k === null) changed();
  };
  globalThis.addEventListener?.('storage', heard);
  return () => globalThis.removeEventListener?.('storage', heard);
}

/** Parse stored JSON, keeping only a non-null, non-array object. */
export function parseStoredObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
