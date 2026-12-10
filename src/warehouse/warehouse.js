// Stand-in for the data warehouse (a column store in production).
// Raw tables are append-only and time-gated: a row with `availableAt` in the future is not returned.
// Derived tables (the `whale_*` tables) are dropped and rebuilt by each job run.

export function createWarehouse(clock) {
  const tables = new Map();
  const indexes = new Map();

  const tableOf = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };

  const visible = (row, now) => row.availableAt === undefined || row.availableAt <= now;

  return {
    insert(name, rows) {
      const table = tableOf(name);
      for (const row of rows) table.push(row);
      for (const key of indexes.keys()) {
        if (key.startsWith(`${name}|`)) indexes.delete(key);
      }
      return rows.length;
    },

    /** DROP and CREATE. The old rows and every index on them are removed. */
    replace(name, rows) {
      tables.set(name, []);
      return this.insert(name, rows);
    },

    drop(name) {
      tables.delete(name);
      for (const key of indexes.keys()) {
        if (key.startsWith(`${name}|`)) indexes.delete(key);
      }
    },

    exists: (name) => tables.has(name),

    /** All rows visible at the current time that match the predicate. */
    scan(name, predicate = null) {
      const now = clock.now();
      const out = [];
      for (const row of tableOf(name)) {
        if (visible(row, now) && (predicate === null || predicate(row))) out.push(row);
      }
      return out;
    },

    /** Rows of one key value, through an index on `column`. Time-gated like scan. */
    lookup(name, column, value) {
      const indexKey = `${name}|${column}`;
      let index = indexes.get(indexKey);
      if (!index) {
        index = new Map();
        for (const row of tableOf(name)) {
          const key = row[column];
          if (!index.has(key)) index.set(key, []);
          index.get(key).push(row);
        }
        indexes.set(indexKey, index);
      }
      const now = clock.now();
      return (index.get(value) ?? []).filter((row) => visible(row, now));
    },

    count(name, predicate = null) {
      return this.scan(name, predicate).length;
    },

    /** Row count without the time gate. Only for reports about the simulation itself. */
    countStored: (name) => tableOf(name).length,

    tableNames: () => [...tables.keys()],
  };
}
