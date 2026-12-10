// PART 6. Data-quality checks. They run after every rebuild.
// A silent data error in a training table does not report itself. It gives a model that is wrong
// with confidence, months later. So the build assumes the tables are wrong until each check passes.

import { DAY } from '../../config.js';
import { FEATURES, isScaled } from '../../ml/contract.js';
import { compareEvents } from './part2-events.js';

const n = (value) => value.toLocaleString('en-US');

const duration = (seconds) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h} h ${m} min ${s} s`;
};

export function runChecks({ warehouse, config, now }) {
  const users = warehouse.scan('whale_users');
  const features = warehouse.scan('whale_features_4h');
  const steps = warehouse.scan('whale_event_steps');
  const norms = warehouse.scan('whale_product_norms');
  const ladder = warehouse.scan('whale_revenue_tiers');
  const checks = [];
  const add = (id, name, passed, detail) => checks.push({ id, name, passed: Boolean(passed), detail });

  // 1. Row parity.
  const distinct = new Set(features.map((row) => row.uuid)).size;
  add(
    'row_parity',
    'One feature row for each user',
    features.length === users.length && distinct === features.length,
    `${n(users.length)} users, ${n(features.length)} feature rows, ${n(distinct)} distinct.`
  );

  // 2. The leakage wall.
  const newest = features.reduce((max, row) => Math.max(max, row.max_offset_used), -1);
  add(
    'leakage_wall',
    'No feature reads past the wall',
    newest < config.featureWindowSeconds,
    `Newest event read by a feature: ${duration(Math.max(newest, 0))} after install. Wall: ${config.featureWindowHours} h.`
  );

  // 3. Rows exist past the wall, so check 2 is a real test and not an empty one.
  const pastWall = steps.filter((step) => step.offset >= config.featureWindowSeconds).length;
  add(
    'wall_has_something_to_stop',
    'Events exist after the wall',
    pastWall > 0,
    `${n(pastWall)} of ${n(steps.length)} event steps are after the wall. No feature read them.`
  );

  // 4. Label maturity.
  const immature = users.filter((row) => row.label_matured_at > now).length;
  add('labels_mature', 'Every seven-day value is complete', immature === 0, `${n(immature)} users have an incomplete value.`);

  // 5. Split order.
  const days = (split) => users.filter((row) => row.split === split).map((row) => row.installDay);
  const maxOf = (values) => values.reduce((a, v) => Math.max(a, v), -Infinity);
  const minOf = (values) => values.reduce((a, v) => Math.min(a, v), Infinity);
  const ordered = maxOf(days('train')) < minOf(days('dev')) && maxOf(days('dev')) < minOf(days('test'));
  add(
    'split_order',
    'Train, dev and test do not overlap in time',
    ordered,
    `Train ends on day ${maxOf(days('train'))}. Dev is days ${minOf(days('dev'))} to ${maxOf(days('dev'))}. Test starts on day ${minOf(days('test'))}.`
  );

  // 6. The permanent holdout is the expected size.
  const holdoutShare = (100 * users.filter((row) => row.holdout).length) / Math.max(users.length, 1);
  const expected = 100 - config.holdoutBucketFrom;
  add(
    'holdout_share',
    'The permanent holdout is the expected size',
    Math.abs(holdoutShare - expected) <= 5,
    `${holdoutShare.toFixed(1)}% of users are held out. Expected about ${expected}%.`
  );

  // 7. The order key is unique, and the stored order follows it.
  const keys = new Set();
  let duplicateKeys = 0;
  let sameSecond = 0;
  let outOfOrder = 0;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const key = `${step.uuid}|${step.ts}|${step.source}|${step.seq}`;
    if (keys.has(key)) duplicateKeys += 1;
    keys.add(key);
    const previous = steps[i - 1];
    if (previous && previous.uuid === step.uuid) {
      if (previous.ts === step.ts) sameSecond += 1;
      if (compareEvents(previous, step) >= 0) outOfOrder += 1;
    }
  }
  add(
    'order_key_unique',
    'The event order key is unique',
    duplicateKeys === 0 && outOfOrder === 0,
    `${n(duplicateKeys)} duplicate keys. ${n(sameSecond)} steps share a second with the step before. The key decides their order the same way on every run.`
  );

  // 8. The value curve never goes down.
  const nonMonotone = users.filter(
    (row) => !(row.label_d0_ltv <= row.label_d1_ltv && row.label_d1_ltv <= row.label_d3_ltv && row.label_d3_ltv <= row.label_d7_ltv)
  ).length;
  add('ltv_monotone', 'The value curve never goes down', nonMonotone === 0, `${n(nonMonotone)} users have a curve that goes down.`);

  // 9. Two sources agree on day-0 money: the paid events and the revenue summary.
  const eventMoney = steps.reduce((total, step) => (step.offset < DAY ? total + step.value : total), 0);
  const summaryMoney = users.reduce((total, row) => total + row.label_d0_ltv, 0);
  const gap = Math.abs(eventMoney - summaryMoney);
  add(
    'revenue_reconciles',
    'Day-0 revenue agrees between two sources',
    gap <= 1e-6 * Math.max(summaryMoney, 1) + 1e-3,
    `Paid events: $${n(Math.round(eventMoney * 100) / 100)}. Revenue summary: $${n(Math.round(summaryMoney * 100) / 100)}.`
  );

  // 10. Norms exist for each scaled feature and come from the train block.
  const scaled = FEATURES.filter((feature) => isScaled(feature.kind)).length;
  add(
    'norms_from_train',
    'Product norms come from the train block only',
    norms.length === scaled && norms.every((norm) => norm.source === 'train' && norm.std > 0),
    `${norms.length} norm rows for ${scaled} scaled features.`
  );

  // 11. The tier ladder goes up.
  const cuts = ladder.map((step) => step.upToDollars);
  const increasing = cuts.every((cut, i) => i === 0 || cut >= cuts[i - 1]);
  add(
    'ladder_increasing',
    'The revenue ladder goes up',
    increasing && Number.isFinite(cuts[0]),
    `Cut points: ${cuts.slice(0, -1).map((cut) => `$${cut.toFixed(3)}`).join(', ')}.`
  );

  return checks;
}
