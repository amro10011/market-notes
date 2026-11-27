// Layer 3 — ScrapingAnt fallback (free tier only).
// Used ONLY when the Worker returns blocked or no-price for a product.
// Free tier: 10,000 credits/month, no card required; a plain fetch costs
// 1 credit. At that rate it can cover ~333 products/day — a fallback, not
// a main engine. If SCRAPINGANT_API_KEY is not set, this module returns
// null (skip silently) and the product is recorded as an error instead.
//
// The price is extracted from the returned HTML with the same buy-box
// patterns as worker.js (mirrored here — the Worker is deployed standalone
// and cannot import this file; keep the two in sync when patterns change).
// Unavailable pages are reported as unavailable, never priced: a-price-whole
// on such pages belongs to OTHER products (recommendations / sponsored).

const API = 'https://api.scrapingant.com/v2/general';

export function hasKey() {
  return !!process.env.SCRAPINGANT_API_KEY;
}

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
  return html.includes('عذرًا') || html.includes('عذرا') || html.includes('Sorry!')
    || html.includes('robot check') || html.includes('الوصول الآلي')
    || html.includes('api-services-support');
}

function isUnavailable(html) {
  return html.includes('id="outOfStock"') || html.includes('Currently unavailable')
    || html.includes('غير متوفر حالياً') || html.includes('غير متوفر حاليا');
}

/**
 * Try ScrapingAnt for one product. Returns null when no key is configured
 * (skip silently). Otherwise returns {priceEgp|null, error|null,
 * unavailable:bool, blocked:bool, matched:string|null, source:'scrapingant'}.
 */
export async function fetchPriceViaScrapingAnt(product, timeoutMs = 60000) {
  const key = process.env.SCRAPINGANT_API_KEY;
  if (!key) return null;
  const target = `https://www.amazon.eg/dp/${asinOf(product)}`;
  const url = `${API}?url=${encodeURIComponent(target)}&x-api-key=${encodeURIComponent(key)}&browser=false`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return { priceEgp: null, error: `scrapingant HTTP ${res.status}`, unavailable: false, blocked: false, matched: null, source: 'scrapingant' };
    const html = await res.text();
    if (isBlocked(html)) return { priceEgp: null, error: 'blocked', unavailable: false, blocked: true, matched: null, source: 'scrapingant' };
    if (isUnavailable(html)) return { priceEgp: null, error: null, unavailable: true, blocked: false, matched: null, source: 'scrapingant' };
    const found = extractPrice(html);
    if (!found) return { priceEgp: null, error: 'selling price not found in page', unavailable: false, blocked: false, matched: null, source: 'scrapingant' };
    return { priceEgp: found.price, error: null, unavailable: false, blocked: false, matched: found.matched, source: 'scrapingant' };
  } catch (err) {
    return { priceEgp: null, error: String(err?.message || err), unavailable: false, blocked: false, matched: null, source: 'scrapingant' };
  } finally {
    clearTimeout(timer);
  }
}

function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}
