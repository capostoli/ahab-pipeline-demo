// PART 4. The feature table.
// Every feature is computed from the steps of the first featureWindowHours after install.
// This is the leakage wall: no feature can read an event at or after the wall, and no label column is an input.
//
// The same function builds the training table (prefix `whale`) and the live table (prefix `whale_live`).
// One code path means that a live user is described with the same arithmetic as a training user.

import { HOUR } from '../../config.js';
import { FEATURES, isScaled, transformRaw } from '../../ml/contract.js';

/** Raw feature values of one user. `steps` are that user's rows of the steps table. */
export function rawFeatures(user, steps, windowSeconds) {
  const inWindow = steps.filter((step) => step.offset >= 0 && step.offset < windowSeconds);
  const count = (name) => inWindow.filter((step) => step.event === name).length;

  const sessions = new Map();
  for (const step of inWindow) {
    const span = sessions.get(step.session) ?? { first: step.ts, last: step.ts };
    span.last = step.ts;
    sessions.set(step.session, span);
  }
  let activeSeconds = 0;
  for (const span of sessions.values()) activeSeconds += span.last - span.first;

  const firstSearch = inWindow.find((step) => step.event === 'search');
  const installHour = (user.installTs % 86400) / HOUR;

  return {
    values: {
      opens: count('app_open'),
      sessions: sessions.size,
      searches: count('search'),
      ad_impressions: count('ad_impression'),
      ad_clicks: count('ad_click'),
      early_revenue: inWindow.reduce((total, step) => total + step.value, 0),
      active_minutes: activeSeconds / 60,
      events_last_hour: inWindow.filter((step) => step.offset >= windowSeconds - HOUR).length,
      minutes_to_first_search: (firstSearch ? firstSearch.offset : windowSeconds) / 60,
      set_default: count('set_default') > 0 ? 1 : 0,
      came_back: sessions.size >= 2 ? 1 : 0,
      install_hour_sin: Math.sin((2 * Math.PI * installHour) / 24),
      install_hour_cos: Math.cos((2 * Math.PI * installHour) / 24),
    },
    eventsInWindow: inWindow.length,
    maxOffsetUsed: inWindow.length > 0 ? inWindow[inWindow.length - 1].offset : -1,
  };
}

/** Mean and spread of each scaled feature. Computed on the train block only, then reused everywhere. */
function computeNorms(rawRows, config) {
  const fitRows = rawRows.filter((row) => row.split === 'train' && !row.holdout);
  return FEATURES.filter((feature) => isScaled(feature.kind)).map((feature) => {
    const values = fitRows.map((row) => transformRaw(feature.kind, row.features.values[feature.name]));
    const mean = values.reduce((a, v) => a + v, 0) / Math.max(values.length, 1);
    const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(values.length, 1);
    return { product: config.productId, feature: feature.name, mean, std: Math.max(Math.sqrt(variance), 1e-6), source: 'train' };
  });
}

/**
 * @param prefix       `whale` for training, `whale_live` for live scoring
 * @param computeNorm  true only for the training build. The live build reads the stored norms.
 */
export function buildFeatures({ warehouse, config, prefix, computeNorm }) {
  const users = warehouse.scan(`${prefix}_users`);
  const rawRows = users.map((user) => ({
    ...user,
    features: rawFeatures(user, warehouse.lookup(`${prefix}_event_steps`, 'uuid', user.uuid), config.featureWindowSeconds),
  }));

  if (computeNorm) warehouse.replace('whale_product_norms', computeNorms(rawRows, config));
  const norms = new Map(
    warehouse.scan('whale_product_norms', (n) => n.product === config.productId).map((n) => [n.feature, n])
  );
  const scaledNames = FEATURES.filter((feature) => isScaled(feature.kind)).map((feature) => feature.name);
  const missing = scaledNames.filter((name) => !norms.has(name));
  if (missing.length > 0) {
    // Without norms a user would be scored against empty constants and no error would be raised.
    const error = new Error(`whale_product_norms holds no rows for [${missing.join(', ')}].`);
    error.code = 'NORMS_MISSING';
    throw error;
  }

  const rows = rawRows.map(({ features, ...user }) => {
    const rawVector = FEATURES.map((feature) => features.values[feature.name]);
    const x = FEATURES.map((feature) => {
      const value = transformRaw(feature.kind, features.values[feature.name]);
      if (!isScaled(feature.kind)) return value;
      const norm = norms.get(feature.name);
      return (value - norm.mean) / norm.std;
    });
    return {
      ...user,
      x,
      rawVector,
      raw: { events_in_window: features.eventsInWindow, early_revenue: features.values.early_revenue },
      max_offset_used: features.maxOffsetUsed,
    };
  });

  warehouse.replace(`${prefix}_features_4h`, rows);
  return { rows: rows.length, norms: norms.size };
}
