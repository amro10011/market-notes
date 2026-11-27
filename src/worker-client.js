// Layer 1 — Cloudflare Workers fetch proxy client.
// Calls the production price worker (worker.js, deployed as amz-fetch-test),
// which fetches the amazon.eg product page from Cloudflare's edge IPs and
// returns compact JSON: {asin, priceEgp|null, currency, inStock, blocked,
// error, matched}. We never see the page HTML here — the Worker returns
// only the extracted price, so a full sweep of 4,000 products moves
// kilobytes, not hundreds of megabytes.
//
// Retries ONCE on a transient failure (network error / Worker HTTP error /
// Worker 502). A Worker "blocked" or "selling price not found" answer is
// NOT retried here — the checker routes those to the ScrapingAnt fallback.
import { loadSettings } from './config.js';

export function workerUrl() {
  return process.env.AMAZON_WORKER_URL
    || loadSettings().scraper?.workerUrl
    || 'https://amz-fetch-test.roqia78323.workers.dev';
}

export function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}

async function callOnce(product, timeoutMs) {
  const asin = asinOf(product);
  if (!asin) return { priceEgp: null, error: 'no ASIN in amazonUrl', blocked: false, inStock: false, transient: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  // Auth (2026-11-27 — repo is public): the Worker rejects requests
  // without X-Amz-Auth matching its WORKER_AUTH_SECRET binding. The
  // secret comes from .env locally (loadEnv in config.js) and from the
  // repo secret WORKER_AUTH_SECRET on GitHub runners. Without it the
  // Worker answers 401 and the checker falls through to other lanes.
  const headers = {};
  if (process.env.WORKER_AUTH_SECRET) headers['X-Amz-Auth'] = process.env.WORKER_AUTH_SECRET;
  try {
    const res = await fetch(`${workerUrl()}/?asin=${asin}`, { signal: ctrl.signal, headers });
    // Transport failure (Worker down / 5xx): retryable. A 401 means the
    // auth secret is missing or wrong — not transient, do not retry.
    if (res.status === 401) return { priceEgp: null, error: 'worker HTTP 401 (auth secret missing/wrong)', blocked: false, inStock: false, transient: false };
    if (!res.ok) return { priceEgp: null, error: `worker HTTP ${res.status}`, blocked: false, inStock: false, transient: true };
    // A parsed Worker answer is FINAL for this layer, whatever it says:
    // priced, blocked, unavailable, or no-price. Only the checker decides
    // whether the ScrapingAnt fallback applies.
    return { ...(await res.json()), transient: false };
  } catch (err) {
    // Network error / timeout reaching the Worker: retryable.
    return { priceEgp: null, error: String(err?.message || err), blocked: false, inStock: false, transient: true };
  } finally {
    clearTimeout(timer);
  }
}

function isTransient(result) {
  return result.transient === true;
}

/**
 * Fetch one product's selling price via the Worker.
 * Returns the Worker's JSON: {asin, priceEgp, currency, inStock, blocked,
 * error, matched}. Retries once on transient failure.
 */
export async function fetchPriceViaWorker(product, { timeoutMs = 30000, maxRetries = 1 } = {}) {
  let last = await callOnce(product, timeoutMs);
  for (let attempt = 0; attempt < maxRetries && isTransient(last); attempt++) {
    await new Promise((r) => setTimeout(r, 2000));
    last = await callOnce(product, timeoutMs);
  }
  return last;
}
