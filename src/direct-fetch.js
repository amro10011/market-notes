// Lane (a) — VM direct plain fetch of amazon.eg/dp/<ASIN>.
// Zero dependencies: Node's built-in fetch (undici), same Chrome headers
// as the 2026-11-27 A/B test (scripts/ab-test.py), which priced 36/100
// at evening peak — statistically identical to curl_cffi (33/100), so TLS
// impersonation buys nothing on amazon.eg and is NOT used here.
//
// Price extraction + block/unavailable markers mirror worker.js and
// src/scrapingant.js exactly (same patterns, same priority order), so all
// lanes agree on what a price is. Keep the three in sync when patterns change.
//
// Returned shape matches the Worker result shape, normalised:
//   { priceEgp|null, blocked:bool, unavailable:bool, error:string|null,
//     matched:string|null, source:'direct' }
//   - priced:      priceEgp set, error null
//   - blocked:     Amazon served a robot-check / automated-access page
//   - unavailable: page loaded and says the item is out of stock (final —
//                  the checker must NOT try another lane for it)
//   - no-price:    page loaded, not blocked, not unavailable, but no
//                  selling-price pattern matched (error 'selling price not
//                  found in page')
//   - error:       HTTP non-200 / network / timeout — retryable by the
//                  next lane, not a verdict about the product.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  'Accept-Language': 'en-EG,en;q=0.9,ar;q=0.8',
  Accept: 'text/html,application/xhtml+xml',
};

const BLOCKED_MARKERS = [
  'عذرًا', 'عذرا', 'Sorry!', 'robot check',
  'الوصول الآلي', 'api-services-support',
];

const UNAVAILABLE_MARKERS = [
  'id="outOfStock"',
  'Currently unavailable',
  'غير متوفر حالياً',
  'غير متوفر حاليا',
];

function toNumber(s) {
  const n = parseFloat(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function extractPrice(html) {
  let m = html.match(/id="apex-pricetopay-accessibility-label"[^>]*>\s*EGP\s*([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'apex-pricetopay-label' };
  m = html.match(/"priceToPay"\s*:\s*\{[^}]{0,400}?"amount"\s*:\s*([\d.]+)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'priceToPay.amount' };
  m = html.match(/"priceToPay"\s*:\s*\{[^}]{0,400}?"displayPrice"\s*:\s*"[^0-9]*([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'priceToPay.displayPrice' };
  m = html.match(/priceToPay[^0-9]{0,200}([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'priceToPay.loose' };
  m = html.match(/"corePriceDisplayString"\s*:\s*"[^0-9]*([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'corePriceDisplayString' };
  return null;
}

function isBlocked(html) {
  return BLOCKED_MARKERS.find((m) => html.includes(m)) || null;
}

function isUnavailable(html) {
  return UNAVAILABLE_MARKERS.some((m) => html.includes(m));
}

export function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}

/**
 * Fetch one product's selling price by direct HTTP from this machine.
 * Returns the normalised lane result (see header). Never throws.
 */
export async function fetchPriceViaDirect(product, { timeoutMs = 30000 } = {}) {
  const asin = asinOf(product);
  if (!asin) {
    return { priceEgp: null, blocked: false, unavailable: false, error: 'no ASIN in amazonUrl', matched: null, source: 'direct' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`https://www.amazon.eg/dp/${asin}`, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) {
      return { priceEgp: null, blocked: false, unavailable: false, error: `HTTP ${res.status}`, matched: null, source: 'direct' };
    }
    const html = await res.text();
    const marker = isBlocked(html);
    if (marker) {
      return { priceEgp: null, blocked: true, unavailable: false, error: 'blocked', matched: null, source: 'direct', blockedMarker: marker };
    }
    if (isUnavailable(html)) {
      return { priceEgp: null, blocked: false, unavailable: true, error: null, matched: null, source: 'direct' };
    }
    const found = extractPrice(html);
    if (!found) {
      return { priceEgp: null, blocked: false, unavailable: false, error: 'selling price not found in page', matched: null, source: 'direct' };
    }
    return { priceEgp: found.price, blocked: false, unavailable: false, error: null, matched: found.matched, source: 'direct' };
  } catch (err) {
    return { priceEgp: null, blocked: false, unavailable: false, error: String(err?.message || err), matched: null, source: 'direct' };
  } finally {
    clearTimeout(timer);
  }
}
