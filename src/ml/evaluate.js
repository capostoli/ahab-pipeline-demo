// Evaluation: the operating point (tuned on dev) and the scorecard (read on any block).
//
// Three numbers describe a selection. `floor` is config.valueFloor, in dollars.
//   Missed      of the users whose real seven-day value reached the floor, the share that was not selected
//   Over        of the users that were selected, the share whose real seven-day value did not reach the floor
//   Told/earned the dollars told to the ad network divided by the dollars those users really earned

const pct = (part, whole) => (whole > 0 ? (100 * part) / whole : NaN);
const sum = (items, valueOf) => items.reduce((total, item) => total + valueOf(item), 0);

/**
 * Tune the operating point on the dev block.
 *   cut         the highest probability cut that misses at most missTargetPct of the users worth the floor
 *   priceScale  the factor that makes told/earned equal to toldEarnedTarget on the selected dev users
 * Telling less than was earned is the safe side: a bidder that is told too much bids too much.
 */
export function tuneOperatingPoint(scored, config) {
  const worth = scored.filter((s) => s.d7 >= config.valueFloor).sort((a, b) => a.p_select - b.p_select);
  if (worth.length === 0) throw new Error('No dev user reached the value floor. The operating point cannot be tuned.');
  const allowedMisses = Math.floor((config.missTargetPct / 100) * worth.length);
  const cut = worth[allowedMisses].p_select;

  const selected = scored.filter((s) => s.p_select >= cut);
  const rawTold = sum(selected, (s) => s.raw_value);
  const earned = sum(selected, (s) => s.d7);
  if (!(rawTold > 0)) throw new Error('The selected dev users have no predicted value. The price cannot be tuned.');
  const priceScale = (config.toldEarnedTarget * earned) / rawTold;

  return { cut, priceScale, valueFloor: config.valueFloor, tunedOn: 'dev' };
}

/** Share of the block's revenue held by the top `count` users of a ranking. */
function capture(scored, count, rankOf) {
  const total = sum(scored, (s) => s.d7);
  if (!(total > 0) || count === 0) return NaN;
  const top = [...scored].sort((a, b) => rankOf(b) - rankOf(a)).slice(0, count);
  return pct(sum(top, (s) => s.d7), total);
}

/**
 * Read a block with a fixed operating point.
 * Each item of `scored` has the model scores plus d7 (real value), activity and early_revenue (baselines).
 */
export function scorecard(scored, thresholds, config) {
  const floor = config.valueFloor;
  const selected = scored.filter((s) => s.p_select >= thresholds.cut);
  const worth = scored.filter((s) => s.d7 >= floor);
  const selectedWorth = selected.filter((s) => s.d7 >= floor);
  const told = sum(selected, (s) => s.raw_value * thresholds.priceScale);
  const earned = sum(selected, (s) => s.d7);

  return {
    users: scored.length,
    worthFloor: worth.length,
    selected: selected.length,
    selectedSharePct: pct(selected.length, scored.length),
    missedPct: pct(worth.length - selectedWorth.length, worth.length),
    overPct: pct(selected.length - selectedWorth.length, selected.length),
    told,
    earned,
    toldEarned: earned > 0 ? told / earned : NaN,
    // The two value heads before any price scale: predicted dollars divided by real dollars.
    // Read on the selected users, because those are the users that get a price.
    meanHeadRatio: earned > 0 ? sum(selected, (s) => s.raw_value) / earned : NaN,
    logHeadRatio: earned > 0 ? sum(selected, (s) => s.log_head_value) / earned : NaN,
    // Revenue captured at the same number of selected users, for the model and the two baselines.
    captureModelPct: capture(scored, selected.length, (s) => s.p_select),
    captureEarlyRevenuePct: capture(scored, selected.length, (s) => s.early_revenue),
    captureActivityPct: capture(scored, selected.length, (s) => s.activity),
  };
}

/** The promotion gate. A missing number fails. */
export function gateChecks(card, gate) {
  const within = (value, lo, hi) => Number.isFinite(value) && value >= lo && value <= hi;
  return [
    {
      name: 'Over',
      value: card.overPct,
      unit: '%',
      rule: `at most ${gate.maxOverPct}%`,
      passed: within(card.overPct, 0, gate.maxOverPct),
    },
    {
      name: 'Missed',
      value: card.missedPct,
      unit: '%',
      rule: `at most ${gate.maxMissedPct}%`,
      passed: within(card.missedPct, 0, gate.maxMissedPct),
    },
    {
      name: 'Told / earned',
      value: card.toldEarned,
      unit: '',
      rule: `from ${gate.minToldEarned} to ${gate.maxToldEarned}`,
      passed: within(card.toldEarned, gate.minToldEarned, gate.maxToldEarned),
    },
  ];
}
