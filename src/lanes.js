// Lane plumbing for the multi-lane checker (src/check.js).
// Pure functions — no network, no I/O — so the lane-fallback rules are
// unit-testable (test/test-lanes.js).
//
// Lane order per product: (a) VM direct plain fetch -> (b) Cloudflare
// Worker price API -> (c) ScrapingAnt fallback (key required).
// Every lane returns the SAME normalised shape:
//   { priceEgp|null, blocked:bool, unavailable:bool, error:string|null,
//     matched:string|null, source:'direct'|'worker'|'scrapingant' }
// The direct lane already returns it. The Worker returns its own JSON
// ({asin, priceEgp, currency, inStock, blocked, error, matched}) and
// ScrapingAnt returns {priceEgp, error, unavailable, blocked, matched,
// source} — both are normalised here before the checker decides.

/**
 * Normalise a Worker JSON answer to the shared lane shape.
 * Worker contract (worker.js): priced => priceEgp set, error null;
 * blocked => blocked true, error 'blocked'; unavailable (out of stock) =>
 * priceEgp null, blocked false, error null; no-price => error
 * 'selling price not found in page'; transport/HTTP failure => error
 * string, transient flag set by worker-client.js.
 */
export function normalizeWorkerResult(r) {
  const unavailable = r.priceEgp == null && !r.blocked && !r.error;
  return {
    priceEgp: r.priceEgp ?? null,
    blocked: !!r.blocked,
    unavailable,
    error: r.error ?? null,
    matched: r.matched ?? null,
    source: 'worker',
  };
}

/** Normalise a ScrapingAnt answer (already near the shared shape). */
export function normalizeScrapingAntResult(r) {
  return {
    priceEgp: r.priceEgp ?? null,
    blocked: !!r.blocked,
    unavailable: !!r.unavailable,
    error: r.error ?? null,
    matched: r.matched ?? null,
    source: 'scrapingant',
  };
}

/**
 * What does a lane result mean for the checker?
 *   'priced'      — priceEgp is set; record it, stop.
 *   'unavailable' — page loaded, item out of stock; FINAL, do NOT try
 *                   another lane (all arms agreed on unavailable in the
 *                   2026-11-27 A/B test).
 *   'try-next'    — blocked / no-price / transport error; the next lane
 *                   may succeed from a different IP.
 */
export function laneOutcome(result) {
  if (result.priceEgp != null) return 'priced';
  if (result.unavailable) return 'unavailable';
  return 'try-next';
}

/** True when the checker should try the next lane for this product. */
export function shouldTryNextLane(result) {
  return laneOutcome(result) === 'try-next';
}

/**
 * Conservation budget for metered lanes (Amr, 2026-11-27 — the
 * limited-count lanes must not be spent in bulk). A budget caps how
 * many calls a lane may make in one sweep; allowed() returns false
 * once the cap is hit, and used() reports the count so far. Caps are
 * per RUN, not per month — the monthly ledgers (e.g. SerpApi
 * 100/month) are enforced inside the lanes themselves. Lanes with no
 * cap in the table are always allowed. Pure, no I/O.
 */
export function createMeteredBudget(caps) {
  const used = {};
  for (const name of Object.keys(caps)) used[name] = 0;
  return {
    used(name) { return used[name] ?? 0; },
    allowed(name) {
      const cap = caps[name];
      if (cap == null) return true;
      if ((used[name] ?? 0) >= cap) return false;
      used[name] = (used[name] ?? 0) + 1;
      return true;
    },
  };
}
