/** Guarded access to localStorage: reading the property throws when site data is blocked. */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function safeStorage(): KeyValueStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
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
