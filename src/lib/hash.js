// Small, stable hashes. They are not for security.

export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Sampling bucket of a user, 0 to 99. It depends only on the uuid, so it never changes. */
export function sampleBucket(uuid) {
  return fnv1a(`bucket:${uuid}`) % 100;
}

/** A short content id for a model bundle. */
export function contentId(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const a = fnv1a(text).toString(16).padStart(8, '0');
  const b = fnv1a(`salt:${text}`).toString(16).padStart(8, '0');
  return a + b;
}

export const isUuid = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
