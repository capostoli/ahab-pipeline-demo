// Stand-in for the key-value store that holds delivery state (a Redis-compatible store in production).
// The uploader uses three single-key commands:
//   setNx     take a reservation only if the key does not exist
//   setIfEq   settle a reservation only if it still holds this attempt's token
//   delIfEq   release a reservation only if it still holds this attempt's token
// Each command touches one key, so each is atomic by itself.

export function createLedger(clock) {
  const store = new Map();

  const live = (key) => {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= clock.now()) {
      store.delete(key);
      return null;
    }
    return entry;
  };

  const expiry = (ttlSeconds) => (ttlSeconds ? clock.now() + ttlSeconds : null);

  return {
    get: (key) => live(key)?.value ?? null,

    set(key, value, ttlSeconds = 0) {
      store.set(key, { value, expiresAt: expiry(ttlSeconds) });
    },

    setNx(key, value, ttlSeconds = 0) {
      if (live(key)) return false;
      store.set(key, { value, expiresAt: expiry(ttlSeconds) });
      return true;
    },

    setIfEq(key, expected, value, ttlSeconds = 0) {
      const entry = live(key);
      if (!entry || entry.value !== expected) return false;
      store.set(key, { value, expiresAt: expiry(ttlSeconds) });
      return true;
    },

    delIfEq(key, expected) {
      const entry = live(key);
      if (!entry || entry.value !== expected) return false;
      store.delete(key);
      return true;
    },

    keys(prefix = '') {
      const out = [];
      for (const key of store.keys()) {
        if (key.startsWith(prefix) && live(key)) out.push(key);
      }
      return out;
    },
  };
}
