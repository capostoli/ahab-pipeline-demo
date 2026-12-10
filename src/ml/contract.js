// The data contract between the feature build (job host) and the model code.
// Both sides import this list. A model refuses a feature table with a different list.

export const CONTRACT_VERSION = 'demo-4h-1.0.0';

// kind:
//   count  a count or duration. Stored as log(1 + x), then scaled with the product norms.
//   money  dollars. Stored as log(1 + cents), then scaled with the product norms.
//   flag   0 or 1. Stored as it is.
//   raw    already on a fixed scale. Stored as it is.
export const FEATURES = Object.freeze([
  { name: 'opens', kind: 'count', label: 'App opens' },
  { name: 'sessions', kind: 'count', label: 'Sessions' },
  { name: 'searches', kind: 'count', label: 'Searches' },
  { name: 'ad_impressions', kind: 'count', label: 'Ad impressions' },
  { name: 'ad_clicks', kind: 'count', label: 'Ad clicks' },
  { name: 'early_revenue', kind: 'money', label: 'Revenue already seen' },
  { name: 'active_minutes', kind: 'count', label: 'Active minutes' },
  { name: 'events_last_hour', kind: 'count', label: 'Events in the last hour of the window' },
  { name: 'minutes_to_first_search', kind: 'count', label: 'Minutes to the first search' },
  { name: 'set_default', kind: 'flag', label: 'Made the app the default' },
  { name: 'came_back', kind: 'flag', label: 'Came back after a gap' },
  { name: 'install_hour_sin', kind: 'raw', label: 'Install hour (sine)' },
  { name: 'install_hour_cos', kind: 'raw', label: 'Install hour (cosine)' },
]);

export const FEATURE_NAMES = Object.freeze(FEATURES.map((feature) => feature.name));

export function transformRaw(kind, value) {
  if (kind === 'count') return Math.log1p(value);
  if (kind === 'money') return Math.log1p(value * 100);
  return value;
}

export const isScaled = (kind) => kind === 'count' || kind === 'money';

export function assertContract(bundle, featureNames) {
  const expected = bundle.features.join(',');
  const actual = featureNames.join(',');
  if (expected !== actual) {
    throw new Error(
      `Contract mismatch. The model was fitted on [${expected}] but the table has [${actual}]. Rebuild the table or train a new model.`
    );
  }
}
