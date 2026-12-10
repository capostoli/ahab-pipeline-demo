// Every setting of the demo is in this file.
// The values are demo values. They are tuned for the synthetic data, not copied from production.

export const HOUR = 3600;
export const DAY = 86400;

/** Calendar date of simulated second 0. Only used to print timestamps. */
export const EPOCH_ISO = '2026-01-01T00:00:00Z';

export const defaultConfig = Object.freeze({
  seed: 1841,
  usersPerDay: 120,

  // Rolling training window, in install days. The window ends maturityLagDays before the build:
  // eight days so that days 0 to 7 of every user are complete, plus one day for late revenue reports.
  trainDays: 48,
  devDays: 14,
  testDays: 14,
  maturityLagDays: 9,

  // The leakage wall. No feature can read an event at or after this offset from install.
  featureWindowHours: 4,
  sessionGapMinutes: 30,

  // Live scoring. A user is eligible when the install is between
  // liveWindowCloseHours and liveWindowOpenHours old.
  liveWindowOpenHours: 24,
  liveWindowCloseHours: 5,
  scoreRunHoursUtc: [1, 5, 9, 13, 17, 21],
  healAfterRuns: [2, 4, 6],

  // An upload ping is visible in the warehouse only after this delay.
  // The ledger is the only protection against a second send during the delay.
  pingLagHours: 6,
  eventIngestLagSeconds: 300,
  revenueReportLagHours: 3,

  // Selection. A user is "worth sending" when the real seven-day value reaches valueFloor.
  // The cut is tuned on dev to miss at most missTargetPct of those users.
  valueFloor: 0.2,
  missTargetPct: 14,

  // Price. The price is scaled on dev so that the pipeline tells the ad network toldEarnedTarget
  // dollars for each dollar earned. A predicted price under sendFloor is dropped, not raised.
  toldEarnedTarget: 0.8,
  sendFloor: 0.15,

  // Promotion gate, read on the test block.
  gate: Object.freeze({
    maxOverPct: 32,
    maxMissedPct: 20,
    minToldEarned: 0.6,
    maxToldEarned: 1.0,
  }),

  // Realized-revenue heal for users that the model did not send.
  healMinRevenue: 0.5,

  // Users in buckets at or above this value are never used to fit a model.
  holdoutBucketFrom: 90,

  // Google refuses an event with a timestamp older than this.
  googleFreshnessHours: 72,
  installWindowDays: 7,

  productId: 'weather-app',
  eventName: 'ahab_predicted_d7_value_v1',
  ledgerPrefix: 'gconv:predicted:sentv2',
  uploadBatchSize: 100,
});

export function resolveConfig(overrides = {}) {
  const config = { ...defaultConfig, ...overrides };
  config.gate = Object.freeze({ ...defaultConfig.gate, ...(overrides.gate ?? {}) });
  config.windowDays = config.trainDays + config.devDays + config.testDays;
  // Day index of the nightly build. Installs exist for every day up to and including this day.
  config.buildDay = config.windowDays + config.maturityLagDays;
  config.installStartDay = 0;
  config.trainDevCutoffDay = config.trainDays;
  config.devTestCutoffDay = config.trainDays + config.devDays;
  config.installEndDay = config.windowDays; // exclusive
  config.featureWindowSeconds = config.featureWindowHours * HOUR;
  config.verifyDay = config.buildDay + 1 + config.maturityLagDays;
  validateConfig(config);
  return Object.freeze(config);
}

function validateConfig(c) {
  const fail = (message) => {
    throw new Error(`Invalid configuration: ${message}`);
  };
  if (!Number.isInteger(c.seed)) fail('seed must be an integer.');
  if (!(c.usersPerDay >= 5 && c.usersPerDay <= 400)) fail('usersPerDay must be from 5 to 400.');
  for (const key of ['trainDays', 'devDays', 'testDays']) {
    if (!(Number.isInteger(c[key]) && c[key] >= 1)) fail(`${key} must be a positive integer.`);
  }
  if (c.maturityLagDays < 8) fail('maturityLagDays must be 8 or more. A seven-day value needs days 0 to 7.');
  if (c.liveWindowCloseHours < c.featureWindowHours) {
    fail('liveWindowCloseHours must not be less than featureWindowHours. The feature window must be closed before scoring.');
  }
  if (c.liveWindowOpenHours <= c.liveWindowCloseHours) fail('liveWindowOpenHours must be more than liveWindowCloseHours.');
  for (const key of ['sendFloor', 'valueFloor']) {
    if (c[key] < 0 || c[key] > 100) fail(`${key} must be from 0 to 100 dollars. A larger value is usually an amount in cents.`);
  }
  if (c.gate.minToldEarned > c.gate.maxToldEarned) fail('gate.minToldEarned must not be more than gate.maxToldEarned.');
}

export function formatTime(seconds) {
  const date = new Date(Date.parse(EPOCH_ISO) + seconds * 1000);
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}
