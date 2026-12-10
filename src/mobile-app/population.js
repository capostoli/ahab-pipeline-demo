// Stand-in for the mobile apps and their users.
// It invents users, the events of their first day, and the revenue of their first eight days.
// Nothing here comes from a real person. Each value is drawn from the seeded random generator.

import { DAY, HOUR } from '../config.js';
import { createRng, sigmoid } from '../lib/rng.js';
import { sampleBucket } from '../lib/hash.js';

export const CAMPAIGNS = Object.freeze([
  { id: 'C-101', name: 'Search, broad', quality: -0.15, share: 0.34, bidsOnAhab: false },
  { id: 'C-102', name: 'Display, lookalike', quality: 0.0, share: 0.3, bidsOnAhab: false },
  { id: 'C-103', name: 'Video, reach', quality: -0.45, share: 0.2, bidsOnAhab: false },
  { id: 'C-104', name: 'Value bidding', quality: 0.4, share: 0.16, bidsOnAhab: true },
]);

/** Event sources. The rank breaks ties when two events have the same second. */
export const SOURCE_RANK = Object.freeze({ app: 0, push: 1, search: 2, ads: 3 });

const round6 = (value) => Math.round(value * 1e6) / 1e6;

/**
 * Create the synthetic world.
 * @returns {{users: object[], events: object[], revenue: object[]}}
 */
export function createPopulation(config) {
  const rng = createRng(config.seed);
  const users = [];
  const events = [];
  const revenue = [];
  let sequence = 0;

  for (let day = 0; day <= config.buildDay; day += 1) {
    const count = Math.max(1, config.usersPerDay + Math.round(Math.sqrt(config.usersPerDay) * 0.5 * rng.normal()));
    for (let i = 0; i < count; i += 1) {
      const campaign = rng.pickWeighted(CAMPAIGNS, (c) => c.share);
      const uuid = rng.hex(32);
      const installTs = day * DAY + Math.floor(rng.next() * DAY);

      // Hidden traits. The pipeline never reads them. It can only see what they cause.
      const engagement = 0.6 * campaign.quality + rng.normal();
      const intent = 0.6 * campaign.quality + 0.35 * engagement + 0.9 * rng.normal();
      const isWhale = rng.bernoulli(0.02);
      // How much one action of this user is worth. The spread is wide: a few users are worth far more than most.
      const money = Math.exp(1.25 * intent) * (isWhale ? 4 : 1);
      const opened = rng.bernoulli(0.86);

      const user = {
        uuid,
        // The ad network knows the app instance, not the uuid. About 4% of users never get one.
        appInstanceId: rng.bernoulli(0.96) ? `inst-${rng.hex(16)}` : null,
        campaignId: campaign.id,
        installTs,
        installDay: day,
        bucket: sampleBucket(uuid),
      };
      users.push(user);
      if (!opened) continue;

      // Each paid event is also a revenue row of day 0. The partner reports it with a delay.
      const emit = (ts, source, event, value = 0) => {
        sequence += 1;
        const amount = round6(value);
        events.push({ uuid, ts, source, event, value: amount, seq: sequence });
        if (amount > 0) revenue.push({ uuid, ts, dayOffset: 0, amount });
      };

      // First day: sessions separated by long gaps.
      let setDefault = false;
      const sessionCount = Math.min(12, 1 + rng.poisson(Math.exp(0.15 + 0.55 * engagement)));
      // About one user in seventeen, more often a less active one, opens the app for the first time after the feature window is closed.
      // The model sees nothing for these users. The realized-revenue heal exists for them.
      const opensLate = rng.bernoulli(sigmoid(-2.9 - 0.4 * engagement));
      const firstOpenDelay = opensLate ? 4 * HOUR + rng.next() * 10 * HOUR : 20 + rng.exponential(90);
      let t = installTs + Math.floor(firstOpenDelay);
      for (let s = 0; s < sessionCount && t < installTs + DAY; s += 1) {
        if (s > 0 && rng.bernoulli(0.3)) emit(t - 2, 'push', 'push_open');
        emit(t, 'app', 'app_open');
        if (s === 0 && rng.bernoulli(sigmoid(-1.0 + 1.1 * engagement))) {
          t += 30 + Math.floor(rng.exponential(60));
          emit(t, 'app', 'set_default');
          setDefault = true;
        }
        const actions = rng.poisson(Math.exp(1.3 + 0.45 * engagement));
        for (let a = 0; a < actions; a += 1) {
          t += 5 + Math.floor(rng.exponential(40));
          if (rng.bernoulli(sigmoid(-1.1 + 0.9 * intent))) {
            const paid = rng.bernoulli(0.4) ? 0.035 * money * rng.lognormalUnitMean(0.4) : 0;
            emit(t, 'search', 'search', paid);
          } else {
            const paid = 0.003 * money * rng.lognormalUnitMean(0.3);
            emit(t, 'ads', 'ad_impression', paid);
            if (rng.bernoulli(0.06)) {
              // The ad kit reports the click in the same second as the impression.
              const clickPaid = 0.025 * money * rng.lognormalUnitMean(0.4);
              emit(t, 'ads', 'ad_click', clickPaid);
            }
          }
        }
        t += 35 * 60 + Math.floor(rng.exponential(3 * HOUR * Math.exp(-0.3 * engagement)));
      }

      // Days 1 to 7: one row for each day on which the user came back.
      const dailyRate = 0.022 * money * Math.exp(0.45 * engagement);
      for (let k = 1; k <= 7; k += 1) {
        const cameBack = rng.bernoulli(sigmoid(0.2 + 1.1 * engagement + 0.9 * (setDefault ? 1 : 0) - 0.3 * k));
        if (!cameBack) continue;
        const amount = round6(dailyRate * rng.lognormalUnitMean(0.5));
        if (amount > 0) revenue.push({ uuid, ts: installTs + k * DAY + 12 * HOUR, dayOffset: k, amount });
      }
    }
  }

  return { users, events, revenue };
}
