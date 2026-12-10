// Scoring: apply a fitted bundle to feature rows.
// The same function scores the dev block, the test block and the live cohort.

import { assertContract, FEATURE_NAMES } from './contract.js';
import { predictLinear, predictLogistic, predictPoisson } from './glm.js';

const round6 = (value) => Math.round(value * 1e6) / 1e6;

/** A projection under half a cent is not a statement about value. It is removed from the shortlist. */
export const MIN_PROJECTED_VALUE = 0.005;

/**
 * @returns one score for each row:
 *   p_select         P(seven-day value is at or above the value floor)
 *   p_earner         P(seven-day value is more than zero)
 *   value_if_earner  expected dollars for an earner (mean-dollar head)
 *   raw_value        p_earner x value_if_earner
 *   log_head_value   expm1 of the log-scale head. Kept for comparison only.
 */
export function scoreRows(bundle, rows, featureNames = FEATURE_NAMES) {
  assertContract(bundle, featureNames);
  const { select, earner, value, value_log: valueLog } = bundle.heads;
  return rows.map((row) => {
    const pEarner = predictLogistic(earner, row.x);
    const valueIfEarner = predictPoisson(value, row.x);
    return {
      uuid: row.uuid,
      p_select: predictLogistic(select, row.x),
      p_earner: pEarner,
      value_if_earner: valueIfEarner,
      raw_value: pEarner * valueIfEarner,
      log_head_value: Math.max(0, Math.expm1(predictLinear(valueLog, row.x))),
    };
  });
}

/** The price told to the ad network. `priceScale` is the min-risk factor tuned on the dev block. */
export const projectedValue = (score, thresholds) => round6(score.raw_value * thresholds.priceScale);

/** The users that the model selects, each with a price. */
export function shortlist(scores, thresholds) {
  const out = [];
  for (const score of scores) {
    if (score.p_select < thresholds.cut) continue;
    const projected = projectedValue(score, thresholds);
    if (projected < MIN_PROJECTED_VALUE) continue;
    out.push({ ...score, projected });
  }
  return out.sort((a, b) => b.projected - a.projected);
}
