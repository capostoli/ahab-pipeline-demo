// PART 1. Users, labels, splits and the revenue tier ladder.
// In production each PART is a set of SQL statements that the job host runs in the warehouse.
// Here each PART is a function that reads and writes the stand-in warehouse.

import { DAY, HOUR } from '../../config.js';

/** The revenue ladder. A tier is a percentile band of the PAYING users of the train block. */
export const TIERS = Object.freeze([
  { id: '0_plankton', upToPercentile: 1 },
  { id: '1_krill', upToPercentile: 25 },
  { id: '2_minnow', upToPercentile: 45 },
  { id: '3_sardine', upToPercentile: 55 },
  { id: '4_tuna', upToPercentile: 75 },
  { id: '5_shark', upToPercentile: 93 },
  { id: '6_orca', upToPercentile: 97 },
  { id: '7_whale', upToPercentile: 100 },
]);

const round6 = (value) => Math.round(value * 1e6) / 1e6;

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return NaN;
  const position = (p / 100) * (sortedValues.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sortedValues[lower] + (sortedValues[upper] - sortedValues[lower]) * (position - lower);
}

function splitOf(installDay, config) {
  if (installDay < config.trainDevCutoffDay) return 'train';
  if (installDay < config.devTestCutoffDay) return 'dev';
  return 'test';
}

/**
 * Training users: every install of the window, opened or not, with its value curve and its split.
 * A user who installed and never opened is a real outcome, so that user stays in.
 */
export function buildTrainingUsers({ warehouse, config }) {
  const fromTs = config.installStartDay * DAY;
  const toTs = config.installEndDay * DAY;
  const users = warehouse.scan('users', (u) => u.installTs >= fromTs && u.installTs < toTs);

  const rows = users.map((user) => {
    const revenue = warehouse.lookup('revenue_summary', 'uuid', user.uuid);
    const ltvThrough = (dayOffset) =>
      round6(revenue.reduce((total, r) => (r.ts < user.installTs + (dayOffset + 1) * DAY ? total + r.amount : total), 0));
    const d7 = ltvThrough(7);
    return {
      uuid: user.uuid,
      campaignId: user.campaignId,
      installTs: user.installTs,
      installDay: user.installDay,
      split: splitOf(user.installDay, config),
      // The permanent holdout. These users are never used to fit a model.
      holdout: user.bucket >= config.holdoutBucketFrom,
      label_d0_ltv: ltvThrough(0),
      label_d1_ltv: ltvThrough(1),
      label_d3_ltv: ltvThrough(3),
      label_d7_ltv: d7,
      label_earner: d7 > 0,
      label_matured_at: user.installTs + 8 * DAY + config.revenueReportLagHours * HOUR,
    };
  });

  // The ladder is cut on the paying users of the train block only, then frozen.
  // Users with zero revenue are left out, or every low cut point would be zero.
  const payers = rows
    .filter((row) => row.split === 'train' && !row.holdout && row.label_d7_ltv > 0)
    .map((row) => row.label_d7_ltv)
    .sort((a, b) => a - b);
  const ladder = TIERS.map((tier) => ({
    tier: tier.id,
    upToPercentile: tier.upToPercentile,
    upToDollars: tier.upToPercentile === 100 ? Infinity : percentile(payers, tier.upToPercentile),
  }));
  for (const row of rows) {
    row.label_tier = row.label_d7_ltv > 0 ? ladder.find((step) => row.label_d7_ltv <= step.upToDollars).tier : 'none';
  }

  warehouse.replace('whale_users', rows);
  warehouse.replace('whale_revenue_tiers', ladder);
  return { users: rows.length, payersInTrain: payers.length, ladder };
}

/**
 * PART 7 uses this in place of buildTrainingUsers: the users whose feature window closed
 * between liveWindowCloseHours and liveWindowOpenHours ago. They have no labels yet.
 */
export function buildLiveUsers({ warehouse, config, now, prefix }) {
  const fromTs = now - config.liveWindowOpenHours * HOUR;
  const toTs = now - config.liveWindowCloseHours * HOUR;
  const rows = warehouse
    .scan('users', (u) => u.installTs >= fromTs && u.installTs < toTs)
    .map((user) => ({
      uuid: user.uuid,
      campaignId: user.campaignId,
      installTs: user.installTs,
      installDay: user.installDay,
      split: 'live',
      holdout: false,
    }));
  warehouse.replace(`${prefix}_users`, rows);
  return { users: rows.length, fromTs, toTs };
}
