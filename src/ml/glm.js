// Small generalized linear models, fitted with Newton steps.
// Production used gradient-boosted trees. These models are much simpler, but they keep the
// three properties the pipeline depends on: a probability head, a value head fitted on raw dollars,
// and a log-scale value head for comparison.
//
// In every function, X is an array of rows. Each row is an array of numbers with no bias term.
// The fitted weight vector has the bias in the last position.

const dotBias = (weights, row) => {
  let sum = weights[weights.length - 1];
  for (let j = 0; j < row.length; j += 1) sum += weights[j] * row[j];
  return sum;
};

/** Solve A x = b for a small symmetric positive-definite matrix. A and b are changed. */
function solve(A, b) {
  const n = b.length;
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
    }
    if (Math.abs(A[pivot][col]) < 1e-12) throw new Error('The model matrix is singular. A feature has no variation.');
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    for (let row = col + 1; row < n; row += 1) {
      const factor = A[row][col] / A[col][col];
      if (factor === 0) continue;
      for (let k = col; k < n; k += 1) A[row][k] -= factor * A[col][k];
      b[row] -= factor * b[col];
    }
  }
  const x = new Array(n).fill(0);
  for (let row = n - 1; row >= 0; row -= 1) {
    let sum = b[row];
    for (let k = row + 1; k < n; k += 1) sum -= A[row][k] * x[k];
    x[row] = sum / A[row][row];
  }
  return x;
}

/**
 * One weighted least-squares system: (X' W X + l2 I) w = X' W z.
 * The bias is not penalized.
 */
function weightedLeastSquares(X, rowWeights, targets, l2) {
  const p = X[0].length + 1;
  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const b = new Array(p).fill(0);
  for (let i = 0; i < X.length; i += 1) {
    const row = X[i];
    const w = rowWeights[i];
    if (w === 0) continue;
    for (let j = 0; j < p; j += 1) {
      const xj = j === p - 1 ? 1 : row[j];
      b[j] += w * xj * targets[i];
      for (let k = j; k < p; k += 1) {
        const xk = k === p - 1 ? 1 : row[k];
        A[j][k] += w * xj * xk;
      }
    }
  }
  for (let j = 0; j < p; j += 1) {
    for (let k = 0; k < j; k += 1) A[j][k] = A[k][j];
    if (j < p - 1) A[j][j] += l2;
  }
  return solve(A, b);
}

function requireRows(X, y) {
  if (X.length === 0) throw new Error('The model has no rows to fit.');
  if (X.length !== y.length) throw new Error('X and y have a different number of rows.');
}

/** Least squares with a ridge penalty. */
export function fitLinear(X, y, { l2 = 1 } = {}) {
  requireRows(X, y);
  return weightedLeastSquares(X, new Array(X.length).fill(1), y, l2);
}

/** Logistic regression: P(y = 1). */
export function fitLogistic(X, y, { l2 = 1, iterations = 25 } = {}) {
  requireRows(X, y);
  const p = X[0].length + 1;
  let weights = new Array(p).fill(0);
  const mean = Math.min(Math.max(y.reduce((a, v) => a + v, 0) / y.length, 1e-4), 1 - 1e-4);
  weights[p - 1] = Math.log(mean / (1 - mean));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const rowWeights = new Array(X.length);
    const working = new Array(X.length);
    for (let i = 0; i < X.length; i += 1) {
      const eta = Math.max(-30, Math.min(30, dotBias(weights, X[i])));
      const mu = 1 / (1 + Math.exp(-eta));
      const variance = Math.max(mu * (1 - mu), 1e-6);
      rowWeights[i] = variance;
      working[i] = eta + (y[i] - mu) / variance;
    }
    const next = weightedLeastSquares(X, rowWeights, working, l2);
    const change = Math.max(...next.map((v, j) => Math.abs(v - weights[j])));
    weights = next;
    if (change < 1e-8) break;
  }
  return weights;
}

/**
 * Poisson regression with a log link, fitted on raw dollars.
 * The prediction estimates the MEAN of y. This is what a price must be.
 */
export function fitPoisson(X, y, { l2 = 1, iterations = 40 } = {}) {
  requireRows(X, y);
  const p = X[0].length + 1;
  let weights = new Array(p).fill(0);
  const mean = Math.max(y.reduce((a, v) => a + v, 0) / y.length, 1e-6);
  weights[p - 1] = Math.log(mean);
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const rowWeights = new Array(X.length);
    const working = new Array(X.length);
    for (let i = 0; i < X.length; i += 1) {
      const eta = Math.max(-30, Math.min(12, dotBias(weights, X[i])));
      const mu = Math.max(Math.exp(eta), 1e-8);
      rowWeights[i] = mu;
      working[i] = eta + (y[i] - mu) / mu;
    }
    const next = weightedLeastSquares(X, rowWeights, working, l2);
    // Limit the step. A Newton step from a bad start can overshoot with a log link.
    const limited = next.map((v, j) => weights[j] + Math.max(-2, Math.min(2, v - weights[j])));
    const change = Math.max(...limited.map((v, j) => Math.abs(v - weights[j])));
    weights = limited;
    if (change < 1e-8) break;
  }
  return weights;
}

export const predictLinear = (weights, row) => dotBias(weights, row);
export const predictLogistic = (weights, row) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, dotBias(weights, row)))));
export const predictPoisson = (weights, row) => Math.exp(Math.max(-30, Math.min(12, dotBias(weights, row))));

/** Mean log loss of a probability head. Lower is better. */
export function logLoss(weights, X, y) {
  let sum = 0;
  for (let i = 0; i < X.length; i += 1) {
    const p = Math.min(Math.max(predictLogistic(weights, X[i]), 1e-9), 1 - 1e-9);
    sum -= y[i] * Math.log(p) + (1 - y[i]) * Math.log(1 - p);
  }
  return sum / Math.max(X.length, 1);
}
