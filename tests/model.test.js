import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRng, sigmoid } from '../src/lib/rng.js';
import { fitLinear, fitLogistic, fitPoisson, predictLogistic, predictPoisson, predictLinear } from '../src/ml/glm.js';
import { tuneOperatingPoint, scorecard, gateChecks } from '../src/ml/evaluate.js';
import { assertContract, FEATURE_NAMES } from '../src/ml/contract.js';
import { promotionGuard } from '../src/arms/promotion-guard.js';
import { resolveConfig } from '../src/config.js';

const config = resolveConfig();

function sample(n, seed, draw) {
  const rng = createRng(seed);
  const X = [];
  const y = [];
  for (let i = 0; i < n; i += 1) {
    const row = [rng.normal(), rng.normal()];
    X.push(row);
    y.push(draw(row, rng));
  }
  return { X, y };
}

test('the logistic head finds a known signal', () => {
  const { X, y } = sample(4000, 1, ([a, b], rng) => (rng.bernoulli(sigmoid(-0.5 + 1.5 * a - 1.0 * b)) ? 1 : 0));
  const w = fitLogistic(X, y, { l2: 0.01 });
  assert.ok(Math.abs(w[0] - 1.5) < 0.15, `weight a = ${w[0]}`);
  assert.ok(Math.abs(w[1] + 1.0) < 0.15, `weight b = ${w[1]}`);
  assert.ok(Math.abs(w[2] + 0.5) < 0.15, `bias = ${w[2]}`);
});

test('the dollar head predicts the mean, and the log head predicts less than the mean', () => {
  // Skewed dollars: the mean is far above the typical value.
  const { X, y } = sample(6000, 2, ([a], rng) => Math.exp(0.2 + 0.8 * a) * rng.lognormalUnitMean(1.2));
  const total = y.reduce((s, v) => s + v, 0);

  const dollars = fitPoisson(X, y, { l2: 0.01 });
  const dollarTotal = X.reduce((s, row) => s + predictPoisson(dollars, row), 0);
  assert.ok(Math.abs(dollarTotal / total - 1) < 0.02, `dollar head ratio ${dollarTotal / total}`);

  const logs = fitLinear(
    X,
    y.map((v) => Math.log1p(v)),
    { l2: 0.01 }
  );
  const logTotal = X.reduce((s, row) => s + Math.expm1(predictLinear(logs, row)), 0);
  assert.ok(logTotal / total < 0.85, `log head ratio ${logTotal / total} must be clearly under 1`);
});

test('a feature with no variation is refused with a clear message', () => {
  const X = [[1], [1], [1], [1]];
  assert.throws(() => fitLinear(X, [1, 2, 3, 4], { l2: 0 }), /singular/);
  assert.throws(() => fitLogistic([], []), /no rows/);
});

test('the operating point misses at most the target share of dev users', () => {
  const rng = createRng(3);
  const scored = [];
  for (let i = 0; i < 2000; i += 1) {
    const quality = rng.normal();
    const d7 = Math.max(0, 0.2 + 0.25 * quality + 0.1 * rng.normal());
    scored.push({ p_select: sigmoid(2 * quality), raw_value: Math.max(0.01, 0.2 + 0.25 * quality), d7, early_revenue: d7, activity: quality });
  }
  const thresholds = tuneOperatingPoint(scored, config);
  const card = scorecard(scored, thresholds, config);
  assert.ok(card.missedPct <= config.missTargetPct, `missed ${card.missedPct}`);
  assert.ok(card.missedPct > config.missTargetPct - 1, 'the cut is the highest one that meets the target');
  assert.ok(Math.abs(card.toldEarned - config.toldEarnedTarget) < 1e-9, 'the price is scaled to the target on dev');
});

test('the scorecard counts Missed and Over from real values', () => {
  const scored = [
    { p_select: 0.9, raw_value: 1.0, log_head_value: 0.5, d7: 1.0, early_revenue: 3, activity: 1 }, // selected, worth
    { p_select: 0.8, raw_value: 0.5, log_head_value: 0.2, d7: 0.0, early_revenue: 2, activity: 2 }, // selected, not worth
    { p_select: 0.2, raw_value: 0.1, log_head_value: 0.1, d7: 0.6, early_revenue: 1, activity: 3 }, // not selected, worth
    { p_select: 0.1, raw_value: 0.0, log_head_value: 0.0, d7: 0.0, early_revenue: 0, activity: 4 }, // not selected, not worth
  ];
  const card = scorecard(scored, { cut: 0.5, priceScale: 0.8 }, config);
  assert.equal(card.selected, 2);
  assert.equal(card.missedPct, 50);
  assert.equal(card.overPct, 50);
  assert.ok(Math.abs(card.told - 1.2) < 1e-12);
  assert.ok(Math.abs(card.toldEarned - 1.2) < 1e-12);
  assert.ok(Math.abs(card.captureModelPct - 62.5) < 1e-9);
  assert.ok(Math.abs(card.captureActivityPct - 37.5) < 1e-9);
});

test('the gate fails on a limit and on a missing number', () => {
  const pass = gateChecks({ overPct: 20, missedPct: 10, toldEarned: 0.8 }, config.gate);
  assert.ok(pass.every((check) => check.passed));
  const over = gateChecks({ overPct: 60, missedPct: 10, toldEarned: 0.8 }, config.gate);
  assert.deepEqual(
    over.map((check) => check.passed),
    [false, true, true]
  );
  const missing = gateChecks({ overPct: NaN, missedPct: 10, toldEarned: NaN }, config.gate);
  assert.deepEqual(
    missing.map((check) => check.passed),
    [false, true, false]
  );
});

test('a model refuses a feature table with a different column list', () => {
  const bundle = { features: [...FEATURE_NAMES] };
  assert.doesNotThrow(() => assertContract(bundle, FEATURE_NAMES));
  assert.throws(() => assertContract(bundle, FEATURE_NAMES.slice(1)), /Contract mismatch/);
});

test('the promotion guard holds a change of architecture', () => {
  const promoted = { architecture: 'tree_blend' };
  const candidate = { architecture: 'glm_hurdle_minrisk' };
  assert.equal(promotionGuard(null, candidate, {}).allowed, true);
  assert.equal(promotionGuard(candidate, candidate, {}).allowed, true);
  assert.equal(promotionGuard(promoted, candidate, {}).allowed, false);
  assert.equal(promotionGuard(promoted, candidate, { allowArchitectureChange: true }).allowed, true);
});

test('predictLogistic stays inside 0 and 1 for extreme inputs', () => {
  assert.ok(predictLogistic([1000, 0], [1]) <= 1);
  assert.ok(predictLogistic([-1000, 0], [1]) >= 0);
});
