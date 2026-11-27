// Lane (f) — SerpApi Amazon Product API (independent second source).
// Free tier: 100 searches/month (calendar month), no card. Each call
// costs exactly 1 search, so this is NEVER a bulk lane: it is used ONLY
// to verify a suspected 30%+ drop before an alert is emitted (drop
// candidates are rare, so 100/month is plenty) — the first verifier
// in verifyDrop, ahead of the residential lanes, because it answers
// from SerpApi's own fetch of the amazon.eg product page and returns
// a structured price instead of scraped HTML.
//
// API (verified live 2026-11-27, test ASIN B0971GRKGP):
//   GET https://serpapi.com/search.json?engine=amazon_product
//       &asin=<ASIN>&amazon_domain=amazon.eg&api_key=<key>
//   -> { search_metadata: { status: 'Success' },
//        product_results: { title, price: 'EGP19,500.00', ... } }
// Live test returned EGP 19,500.00 — exactly the store baseline.
// A monthly ledger (data/serpapi-usage.json) caps our own calls at
// 100/month so the quota is never burned by accident. Skipped silently
// when SERPAPI_API_KEY is not set or the month's budget is exhausted.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootDir } from './config.js';

const API = 'https://serpapi.com/search.json';
const MONTHLY_BUDGET = 100;

export function hasKey() {
  return !!process.env.SERPAPI_API_KEY;
}

/** 'YYYY-MM' of the current month (UTC). SerpApi free quota resets monthly. */
export function monthKey(now = new Date()) {
  return now.toISOString().slice(0, 7);
}

function usageFile() {
  return join(rootDir(), 'data', 'serpapi-usage.json');
}

export function loadUsage() {
  try {
    if (!existsSync(usageFile())) return { month: monthKey(), searches: 0 };
    const u = JSON.parse(readFileSync(usageFile(), 'utf8'));
    if (u.month !== monthKey()) return { month: monthKey(), searches: 0 };
    return { month: u.month, searches: Number.isFinite(u.searches) ? u.searches : 0 };
  } catch {
    return { month: monthKey(), searches: 0 };
  }
}

function saveUsage(usage) {
  mkdirSync(join(rootDir(), 'data'), { recursive: true });
  writeFileSync(usageFile(), JSON.stringify(usage, null, 2) + '\n', 'utf8');
}

/** True when one more search this month stays inside the 100/month budget. */
export function budgetCheck(usage) {
  return usage.searches < MONTHLY_BUDGET;
}

/** Record one completed search against the shared monthly ledger. */
export function recordSearch() {
  const usage = loadUsage();
  usage.searches += 1;
  saveUsage(usage);
  return usage;
}

/** Parse a SerpApi amazon_product response into a price. Handles the
 *  price as a string ('EGP19,500.00'), an object with .extracted, or a
 *  prices[] list. Returns { priceEgp|null, matched:string|null }. */
export function parseSerpApiPrice(data) {
  const p = data?.product_results;
  if (!p) return { priceEgp: null, matched: null };
  const toNumber = (s) => {
    const n = parseFloat(String(s).replace(/,/g, '').replace(/[^\d.]/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  if (typeof p.price === 'string') {
    const n = toNumber(p.price);
    if (n != null) return { priceEgp: n, matched: 'product_results.price' };
  }
  if (p.price && typeof p.price === 'object' && typeof p.price.extracted === 'number') {
    return { priceEgp: p.price.extracted, matched: 'product_results.price.extracted' };
  }
  if (Array.isArray(p.prices)) {
    for (const entry of p.prices) {
      const raw = typeof entry === 'string' ? entry : entry?.raw || entry?.price;
      const n = raw != null ? toNumber(raw) : null;
      if (n != null) return { priceEgp: n, matched: 'product_results.prices[0]' };
    }
  }
  return { priceEgp: null, matched: null };
}

/**
 * Try SerpApi for one product. Returns null when no key is configured
 * or the month's budget is exhausted (skip silently). Otherwise returns
 * the normalised lane result: {priceEgp|null, error|null,
 * unavailable:bool, blocked:bool, matched:string|null, source:'serpapi'}.
 */
export async function fetchPriceViaSerpApi(product, timeoutMs = 60000) {
  const key = process.env.SERPAPI_API_KEY;
  if (!key) return null;
  const asin = asinOf(product);
  if (!asin) {
    return { priceEgp: null, error: 'no ASIN in amazonUrl', unavailable: false, blocked: false, matched: null, source: 'serpapi' };
  }
  const usage = loadUsage();
  if (!budgetCheck(usage)) {
    return { priceEgp: null, error: 'monthly budget exhausted (100 searches/month)', unavailable: false, blocked: false, matched: null, source: 'serpapi' };
  }
  const url = `${API}?engine=amazon_product&asin=${encodeURIComponent(asin)}&amazon_domain=amazon.eg&api_key=${encodeURIComponent(key)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const body = await res.text();
    // Every completed call costs 1 search, success or not.
    recordSearch();
    if (!res.ok) {
      return { priceEgp: null, error: `serpapi HTTP ${res.status}`, unavailable: false, blocked: false, matched: null, source: 'serpapi' };
    }
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return { priceEgp: null, error: 'serpapi: unreadable response', unavailable: false, blocked: false, matched: null, source: 'serpapi' };
    }
    const status = data?.search_metadata?.status;
    if (status && status !== 'Success') {
      return { priceEgp: null, error: `serpapi: ${data?.error || status}`, unavailable: false, blocked: false, matched: null, source: 'serpapi' };
    }
    if (data?.error) {
      return { priceEgp: null, error: `serpapi: ${data.error}`, unavailable: false, blocked: false, matched: null, source: 'serpapi' };
    }
    const found = parseSerpApiPrice(data);
    if (!found.priceEgp) {
      return { priceEgp: null, error: 'selling price not found in page', unavailable: false, blocked: false, matched: null, source: 'serpapi' };
    }
    return { priceEgp: found.priceEgp, error: null, unavailable: false, blocked: false, matched: found.matched, source: 'serpapi' };
  } catch (err) {
    return { priceEgp: null, error: String(err?.message || err), unavailable: false, blocked: false, matched: null, source: 'serpapi' };
  } finally {
    clearTimeout(timer);
  }
}

function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}
