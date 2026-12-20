/**
 * Small statistical tests for insights, digest and alerts.
 *
 * At tens of sessions a day a 30% swing is usually noise. These helpers require
 * a minimum sample and a p-value before a finding is treated as real.
 */

export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return sign * y;
}

/** Two-sided p-value from a z score, using a normal approximation. */
export function twoSidedPFromZ(z: number): number {
  return Math.max(0, Math.min(1, 1 - erf(Math.abs(z) / Math.SQRT2)));
}

/**
 * Two-proportion z-test. Returns 1 when either sample is empty.
 * p < 0.05 is the usual significance cut used by callers.
 */
export function twoProportionP(successA: number, nA: number, successB: number, nB: number): number {
  if (nA <= 0 || nB <= 0) return 1;
  const p1 = successA / nA;
  const p2 = successB / nB;
  const pooled = (successA + successB) / (nA + nB);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
  if (!se) return p1 === p2 ? 1 : 0;
  return twoSidedPFromZ((p1 - p2) / se);
}

/** Poisson / chi-square style test for two counts. */
export function countChangeP(current: number, previous: number): number {
  if (current < 0 || previous < 0) return 1;
  const total = current + previous;
  if (total < 10) return 1;
  const expected = total / 2;
  const chi = ((current - expected) ** 2) / expected + ((previous - expected) ** 2) / expected;
  // Survival of chi-square with 1 df: P(X > chi) = erfc(sqrt(chi/2))
  return Math.max(0, Math.min(1, 1 - erf(Math.sqrt(chi / 2))));
}

export function isSignificant(p: number, alpha = 0.05): boolean {
  return p < alpha;
}
