// Lane (h) — SerpApi Extract API (markdown router, surgical use only).
// Same free plan as lane (f): 100 searches/month, shared ledger
// (data/serpapi-usage.json) — one call here costs exactly the same as
// one Amazon Product API call, so this lane is NEVER bulk either.
//
// API (verified live 2026-11-27, test ASIN B0971GRKGP):
//   GET https://serpapi.com/search.json?engine=extract
//       &url=<encoded amazon.eg product URL>&api_key=<key>
//   -> { search_metadata: { status: 'Success', credits_consumed: 1 },
//        page_information: { title, final_url, ... },
//        markdown: "... | EGP19,500.00 | ... Only 4 left in stock ..." }
// Live test: HTTP 200 in 3.57 s, markdown 15,958 chars, correct product
// title, selling price EGP 19,500.00 (exact baseline match).
//
// Why a second SerpApi lane when (f) already returns a structured
// price? (f) works off SerpApi's Amazon index by ASIN; (h) fetches ANY
// URL and returns the page as Markdown. It rescues products where (f)
// returns no price, and its Markdown is ~16 KB (vs ~250 KB of HTML),
// so parsing is far less noisy. Price rule: the most frequently
// mentioned EGP amount in the Markdown is the selling price (in the
// live test 19,500.00 appeared 4x; the only other amount was the
// 541.67 installment, 1x); ties break toward the first occurrence.
// Blocked / unavailable markers are checked first, same as the HTML
// lanes. Skipped silently when SERPAPI_API_KEY is not set or the
// shared monthly budget is exhausted.

import { loadUsage, budgetCheck, recordSearch } from './serpapi.js';

const API = 'https://serpapi.com/search.json';

const BLOCKED_MARKERS = [
  'robot check', 'captcha', 'عذرًا', 'عذرا',
  'الوصول الآلي', 'api-services-support',
];

const UNAVAILABLE_MARKERS = [
  'Currently unavailable', 'currently unavailable',
  'out of stock', 'Out of Stock',
];

function toNumber(s) {
  const n = parseFloat(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse Extract-API Markdown into a lane outcome. Pure — unit-tested.
 * Returns { priceEgp|null, blocked:bool, unavailable:bool,
 * error:string|null, matched:string|null }.
 */
export function parseExtractMarkdown(markdown) {
  const md = String(markdown || '');
  const blocked = BLOCKED_MARKERS.find((m) => md.toLowerCase().includes(m.toLowerCase()));
  if (blocked) {
    return { priceEgp: null, blocked: true, unavailable: false, error: 'blocked', matched: null, blockedMarker: blocked };
  }
  if (UNAVAILABLE_MARKERS.some((m) => md.includes(m))) {
    return { priceEgp: null, blocked: false, unavailable: true, error: null, matched: null };
  }
  // Most frequently mentioned EGP amount wins; ties break to the first
  // occurrence. Installments and delivery fees appear once; the selling
  // price repeats through the buy box, so frequency separates them.
  const amounts = [...md.matchAll(/EGP\s*([\d,]+\.\d{2})/g)]
    .map((m) => ({ raw: m[1], value: toNumber(m[1]) }))
    .filter((a) => a.value != null);
  if (amounts.length === 0) {
    return { priceEgp: null, blocked: false, unavailable: false, error: 'selling price not found in page', matched: null };
  }
  const counts = new Map();
  for (const a of amounts) counts.set(a.value, (counts.get(a.value) || 0) + 1);
  let best = amounts[0].value;
  let bestCount = 0;
  for (const a of amounts) {
    const c = counts.get(a.value);
    if (c > bestCount) { best = a.value; bestCount = c; }
  }
  return { priceEgp: best, blocked: false, unavailable: false, error: null, matched: 'extract-markdown.most-frequent' };
}

/**
 * Try SerpApi Extract for one product. Returns null when no key is
 * configured or the shared monthly budget is exhausted (skip
 * silently). Otherwise returns the normalised lane result
 * (source 'serpapi-extract'). Never throws.
 */
export async function fetchPriceViaSerpApiExtract(product, timeoutMs = 60000) {
  const key = process.env.SERPAPI_API_KEY;
  if (!key) return null;
  const url = String(product.amazonUrl || '');
  if (!/\/dp\/[A-Z0-9]{10}/.test(url)) {
    return { priceEgp: null, error: 'no ASIN in amazonUrl', unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
  }
  const usage = loadUsage();
  if (!budgetCheck(usage)) {
    return { priceEgp: null, error: 'monthly budget exhausted (100 searches/month)', unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
  }
  const apiUrl = `${API}?engine=extract&url=${encodeURIComponent(url)}&device=desktop&api_key=${encodeURIComponent(key)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, { signal: ctrl.signal });
    const body = await res.text();
    // Every completed call costs 1 search, success or not.
    recordSearch();
    if (!res.ok) {
      return { priceEgp: null, error: `serpapi-extract HTTP ${res.status}`, unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
    }
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return { priceEgp: null, error: 'serpapi-extract: unreadable response', unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
    }
    const status = data?.search_metadata?.status;
    if (status && status !== 'Success') {
      return { priceEgp: null, error: `serpapi-extract: ${data?.error || status}`, unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
    }
    if (data?.error) {
      return { priceEgp: null, error: `serpapi-extract: ${data.error}`, unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
    }
    if (typeof data?.markdown !== 'string') {
      return { priceEgp: null, error: 'selling price not found in page', unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
    }
    return { ...parseExtractMarkdown(data.markdown), source: 'serpapi-extract' };
  } catch (err) {
    return { priceEgp: null, error: String(err?.message || err), unavailable: false, blocked: false, matched: null, source: 'serpapi-extract' };
  } finally {
    clearTimeout(timer);
  }
}
