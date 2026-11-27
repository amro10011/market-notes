// Lane (d) — Bright Data Web Unlocker (residential tier, surgical use).
// Free tier: 5,000 requests/month, recurring, no card. Residential IPs —
// the only recurring-free capacity that actually beats Amazon's bot wall,
// so it is spent ONLY on (1) products blocked on ALL datacenter lanes
// (direct + Worker + ScrapingAnt) and (2) verifying a suspected 30%+
// drop before an alert is emitted. Never a bulk lane.
//
// API (verified 2026-11-27 from Bright Data docs):
//   POST https://api.brightdata.com/request
//   Authorization: Bearer <BRIGHTDATA_API_KEY>
//   {"zone": "<zone name>", "url": "<amazon.eg URL>", "format": "raw"}
// The zone is the Web Unlocker zone name from the Bright Data dashboard;
// set it with BRIGHTDATA_ZONE (default 'web_unlocker'). The key alone is
// not enough — the zone must exist in the account.
// Returns the target page HTML (format 'raw'); the price is extracted
// with the same buy-box patterns as worker.js / scrapingant.js.
//
// VERIFIED LIVE 2026-11-27 ~19:56 EET: zone "web_unlocker" (created
// via Web Access > Add API after Amr added a card — the Create Proxy
// wizard has no Web Unlocker option; card deleted right after, billing
// shows "No payment methods yet", zone stayed Active, usage limit
// $20/day with "Suspend zone and Alert"). First live call on test ASIN
// B0971GRKGP: HTTP 200 in 3.4 s, EGP 19,500.00 exact baseline match.
// $5 promo credit received on card add (balance $7); free credits
// 5,000/5,000 renewing 01.12.26. Surgical use only (see header).

const API = 'https://api.brightdata.com/request';

export function hasKey() {
  return !!process.env.BRIGHTDATA_API_KEY;
}

export function zone() {
  return process.env.BRIGHTDATA_ZONE || 'web_unlocker';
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
 * Try Bright Data for one product. Returns null when no key is configured
 * (skip silently). Otherwise returns the normalised lane result:
 * {priceEgp|null, error|null, unavailable:bool, blocked:bool,
 *  matched:string|null, source:'brightdata'}.
 */
export async function fetchPriceViaBrightData(product, timeoutMs = 60000) {
  const key = process.env.BRIGHTDATA_API_KEY;
  if (!key) return null;
  const asin = asinOf(product);
  if (!asin) {
    return { priceEgp: null, error: 'no ASIN in amazonUrl', unavailable: false, blocked: false, matched: null, source: 'brightdata' };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ zone: zone(), url: `https://www.amazon.eg/dp/${asin}`, format: 'raw' }),
      signal: ctrl.signal,
    });
    const body = await res.text();
    if (!res.ok) {
      return { priceEgp: null, error: `brightdata HTTP ${res.status}`, unavailable: false, blocked: false, matched: null, source: 'brightdata' };
    }
    if (isBlocked(body)) return { priceEgp: null, error: 'blocked', unavailable: false, blocked: true, matched: null, source: 'brightdata' };
    if (isUnavailable(body)) return { priceEgp: null, error: null, unavailable: true, blocked: false, matched: null, source: 'brightdata' };
    const found = extractPrice(body);
    if (!found) return { priceEgp: null, error: 'selling price not found in page', unavailable: false, blocked: false, matched: null, source: 'brightdata' };
    return { priceEgp: found.price, error: null, unavailable: false, blocked: false, matched: found.matched, source: 'brightdata' };
  } catch (err) {
    return { priceEgp: null, error: String(err?.message || err), unavailable: false, blocked: false, matched: null, source: 'brightdata' };
  } finally {
    clearTimeout(timer);
  }
}

function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}
