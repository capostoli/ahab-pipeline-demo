// The promotion guard.
// The gate compares a new model with a fixed floor. It does not compare it with the model that is
// promoted now. So a weaker model of a different design could pass the gate and replace a better one.
// The guard holds a promotion that would change the architecture, unless the change is allowed.

export function promotionGuard(promotedBundle, candidateBundle, config) {
  if (!promotedBundle) return { allowed: true, reason: 'nothing is promoted yet' };
  if (promotedBundle.architecture === candidateBundle.architecture) {
    return { allowed: true, reason: 'same architecture as the promoted model' };
  }
  if (config.allowArchitectureChange) {
    return { allowed: true, reason: 'architecture change allowed by configuration' };
  }
  return {
    allowed: false,
    reason: `the promoted model is ${promotedBundle.architecture} and the candidate is ${candidateBundle.architecture}`,
  };
}
