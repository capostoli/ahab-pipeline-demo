// Training: fit the heads on the train block, tune on the dev block, and describe the result.
// This module is the stand-in for the Python model package. The job host starts it as a
// separate step and reads back its result. It reads feature rows only. It writes nothing to the warehouse.

import { CONTRACT_VERSION, FEATURE_NAMES, FEATURES } from './contract.js';
import { fitLinear, fitLogistic, fitPoisson, logLoss } from './glm.js';
import { scoreRows } from './score.js';
import { tuneOperatingPoint, scorecard } from './evaluate.js';
import { contentId } from '../lib/hash.js';

const L2_GRID = [0.3, 3, 30];

/** Join model scores with the label and the two baseline rankings of each row. */
export function withLabels(scores, rows) {
  return scores.map((score, i) => ({
    ...score,
    d7: rows[i].label_d7_ltv,
    activity: rows[i].raw.events_in_window,
    early_revenue: rows[i].raw.early_revenue,
    campaignId: rows[i].campaignId,
  }));
}

/**
 * A feature that has values in the train block but is nearly all zero in a later block
 * usually means that a source table did not load. The fit refuses it.
 */
export function structuralZeros(trainRows, laterRows) {
  const findings = [];
  const zeroShare = (rows, j) => rows.filter((row) => row.rawVector[j] === 0).length / Math.max(rows.length, 1);
  FEATURES.forEach((feature, j) => {
    if (feature.kind === 'raw') return;
    const before = zeroShare(trainRows, j);
    const after = zeroShare(laterRows, j);
    if (before <= 0.95 && after >= 0.995) findings.push(feature.name);
  });
  return findings;
}

export function train({ rows, config, runId, datasetId }) {
  const fitRows = rows.filter((row) => row.split === 'train' && !row.holdout);
  const devRows = rows.filter((row) => row.split === 'dev' && !row.holdout);
  const laterRows = rows.filter((row) => row.split !== 'train');
  if (fitRows.length < 200) throw new Error(`Only ${fitRows.length} rows to fit. The model needs 200 or more.`);

  const zeros = structuralZeros(fitRows, laterRows);
  if (zeros.length > 0) {
    throw new Error(`Structural zero in [${zeros.join(', ')}]. A source is missing in the later period. The fit is refused.`);
  }

  const X = fitRows.map((row) => row.x);
  const worth = fitRows.map((row) => (row.label_d7_ltv >= config.valueFloor ? 1 : 0));
  const isEarner = fitRows.map((row) => (row.label_d7_ltv > 0 ? 1 : 0));
  const earnerRows = fitRows.filter((row) => row.label_d7_ltv > 0);

  // The penalty of the selection head is chosen on the dev block.
  const devX = devRows.map((row) => row.x);
  const devWorth = devRows.map((row) => (row.label_d7_ltv >= config.valueFloor ? 1 : 0));
  let best = null;
  for (const l2 of L2_GRID) {
    const weights = fitLogistic(X, worth, { l2 });
    const loss = logLoss(weights, devX, devWorth);
    if (!best || loss < best.loss) best = { l2, weights, loss };
  }

  // Weights are stored with nine decimals. A last-digit difference between two JavaScript
  // engines then gives the same bundle and the same model id.
  const stored = (weights) => weights.map((weight) => Math.round(weight * 1e9) / 1e9);
  const heads = {
    select: stored(best.weights),
    earner: stored(fitLogistic(X, isEarner, { l2: best.l2 })),
    value: stored(
      fitPoisson(
        earnerRows.map((row) => row.x),
        earnerRows.map((row) => row.label_d7_ltv),
        { l2: best.l2 }
      )
    ),
    value_log: stored(
      fitLinear(
        X,
        fitRows.map((row) => Math.log1p(row.label_d7_ltv)),
        { l2: best.l2 }
      )
    ),
  };

  const models = {
    architecture: 'glm_hurdle_minrisk',
    contract: CONTRACT_VERSION,
    features: [...FEATURE_NAMES],
    heads,
    l2: best.l2,
    fitRows: fitRows.length,
    devRows: devRows.length,
    run: runId,
    dataset: datasetId,
  };
  models.model_id = contentId(models);

  const devScored = withLabels(scoreRows(models, devRows), devRows);
  const thresholds = tuneOperatingPoint(devScored, config);
  const devCard = scorecard(devScored, thresholds, config);

  return {
    models,
    thresholds,
    metrics: {
      fitRows: fitRows.length,
      devRows: devRows.length,
      earnersInFit: earnerRows.length,
      worthFloorInFitPct: (100 * worth.reduce((a, v) => a + v, 0)) / worth.length,
      l2: best.l2,
      devLogLoss: best.loss,
      dev: devCard,
    },
  };
}
