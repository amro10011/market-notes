// Core pricing logic — the heart of the tracker.
// Baseline = actual selling price recorded on the FIRST pull.
// NEVER Amazon's list / was price.
// Alert when current price is >= 30% below baseline.

export const ALERT_THRESHOLD_PCT = 30;

/** Drop % below baseline, e.g. baseline 10000, current 7000 -> 30. */
export function dropPct(baselineEgp, currentEgp) {
  if (baselineEgp == null || currentEgp == null) return null;
  if (typeof baselineEgp !== 'number' || typeof currentEgp !== 'number') return null;
  if (baselineEgp <= 0 || currentEgp < 0) return null;
  return ((baselineEgp - currentEgp) / baselineEgp) * 100;
}

/** True only when the drop is 30% or more below baseline. */
export function shouldAlert(baselineEgp, currentEgp, thresholdPct = ALERT_THRESHOLD_PCT) {
  const drop = dropPct(baselineEgp, currentEgp);
  if (drop === null) return false;
  return drop >= thresholdPct;
}

/** Human-readable status for the dashboard. */
export function priceStatus(baselineEgp, currentEgp) {
  if (baselineEgp == null) return 'no-baseline';
  if (currentEgp == null) return 'no-price';
  if (shouldAlert(baselineEgp, currentEgp)) return 'ALERT';
  const drop = dropPct(baselineEgp, currentEgp);
  if (drop > 0) return 'down';
  if (drop < 0) return 'up';
  return 'same';
}
