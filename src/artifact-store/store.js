// Stand-in for the object store that holds model bundles and pointers.
//
// Two pointers hand a model from one job to the next:
//   latest-model     written by training, after the bundle is uploaded
//   promoted-model   written by the test job, only when the promotion gate passes
// Scoring reads the promoted pointer only. It never falls back to the latest pointer.

export function createArtifactStore() {
  const objects = new Map();

  const store = {
    put(key, value) {
      objects.set(key, JSON.stringify(value));
    },
    get(key) {
      const text = objects.get(key);
      return text === undefined ? null : JSON.parse(text);
    },
    has: (key) => objects.has(key),
    list: (prefix = '') => [...objects.keys()].filter((key) => key.startsWith(prefix)).sort(),
  };

  const registry = {
    writeLatest: (prefix) => store.put('pointers/latest-model', { prefix }),
    writePromoted: (prefix) => store.put('pointers/promoted-model', { prefix }),
    readLatest: () => store.get('pointers/latest-model'),
    readPromoted: () => store.get('pointers/promoted-model'),

    /** Load the bundle that a pointer names. A pointer to a missing bundle is an error, not an absence. */
    loadBundle(pointer) {
      if (!pointer) return null;
      const models = store.get(`${pointer.prefix}/models.json`);
      const thresholds = store.get(`${pointer.prefix}/thresholds.json`);
      if (!models) throw new Error(`The pointer names ${pointer.prefix}, but no model bundle is there.`);
      if (!thresholds) throw new Error(`The bundle at ${pointer.prefix} has no recorded operating point.`);
      return { ...models, thresholds, prefix: pointer.prefix };
    },
  };

  return { store, registry };
}
