// Lane (e) — Rayobyte Scraping API (the ScrapingRobot brand, folded
// into Rayobyte). Free trial: 5,000 scrapes, $9.00 balance, no expiry
// shown; pay only per scrape returned ($1.80 per 1,000). Like Bright
// Data, it is spent ONLY on (1) products blocked on ALL datacenter
// lanes (direct + Worker + ScrapingAnt) and (2) verifying a suspected
// 30%+ drop before an alert is emitted. Never a bulk lane.
//
// VERIFIED 2026-11-27 — TOKEN VALID, LANE BLOCKED BY AMAZON:
// The token (from Amr's Rayobyte dashboard, Products > Scraping API >
// Get Started) is real: /balance returns $9.00 / 4,993 scrapes left,
// and a Bing fetch returns HTTP 200 with the full page. But EVERY
// amazon.eg /dp/ fetch returns Amazon's own "Page Not Found" page
// (httpCode 404, identical 2,296-byte page) — tested on 2 ASINs
// (B0971GRKGP, B0CQ316R5M), GET and POST, with full mobile browser
// headers, plus the Web Unblocker proxy (port 9000): all 404. Amazon
// 404s this service's exits. The residential proxy lane (g) prices
// the same ASINs fine, so the 404 is exit-specific, not the products.
//
// GATE: the lane returns null (skip silently, NO scrape spent) unless
// SCRAPINGROBOT_ENABLED=1 is set in the environment. A 404 costs one
// scrape, so running it in the sweep would burn the 5,000-scrape trial
// on guaranteed failures. Re-enable only after Rayobyte Support gives
// a browser-rendered module name that demonstrably prices amazon.eg
// (docs name only HtmlRequestScraper; browser module names are
// unpublished — "ask Support").
//
// API (verified 2026-11-27 from the live dashboard + docs.rayobyte.com):
//   POST https://api.scraping.rayobyte.com/?token=<key>
//   Body: {"url": "<target>", "module": "HtmlRequestScraper",
//          "headers": {"User-Agent": "...", "Accept-Language": "..."}}
//   The token goes in the QUERY STRING, never in the body (a token in
//   the body returns 401). Target URL must be absolute. Client timeout
//   120 s (docs: a request can legitimately take tens of seconds).
//   Response envelope (observed live): {"status":"SUCCESS",
//   "httpCode":<target status>,"result":"<page html>","taskId":"..."}
//   (Docs describe a second shape {"status":<code>,"content":"<html>",
//   "source_url":...} — both are parsed.) Do NOT add a retry loop:
//   the API retries internally and every call is billed.

const API = 'https://api.scraping.rayobyte.com/';

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
  'Connection': 'keep-alive',
  'Upgrade-Insecure-Requests': '1',
};

export function hasKey() {
  return !!process.env.SCRAPINGROBOT_API_KEY;
}

// The lane is gated off until Rayobyte provides a module that prices
// amazon.eg — see the header comment. Key present alone does not run it.
export function isEnabled() {
  return hasKey() && process.env.SCRAPINGROBOT_ENABLED === '1';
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

function isAmazon404Page(html) {
  return /<title[^>]*>\s*Page Not Found\s*<\/title>/i.test(html);
}

function isUnavailable(html) {
  return html.includes('id="outOfStock"') || html.includes('Currently unavailable')
    || html.includes('غير متوفر حالياً') || html.includes('غير متوفر حاليا');
}

/**
 * Parse one raw API response body into the normalised lane result.
 * Pure (no network) so tests can cover every envelope shape.
 * Returns {priceEgp|null, error|null, unavailable:bool, blocked:bool,
 * matched:string|null, source:'scrapingrobot'}.
 */
export function parseResponse(bodyText) {
  const base = { priceEgp: null, error: null, unavailable: false, blocked: false, matched: null, source: 'scrapingrobot' };
  const trimmed = String(bodyText || '').trim();
  let parsed = null;
  if (trimmed.startsWith('{')) {
    try { parsed = JSON.parse(trimmed); } catch { parsed = null; }
  }
  if (!parsed) {
    // Not JSON at all — treat the body itself as the page HTML.
    return parseHtml(trimmed, base);
  }
  if (typeof parsed.error === 'string' && parsed.error) {
    return { ...base, error: `scrapingrobot: ${parsed.error}` };
  }
  // Observed envelope: {status:'SUCCESS', httpCode, result}
  // Documented envelope: {status:<code>, content, source_url, ...}
  const html = typeof parsed.result === 'string' ? parsed.result
    : typeof parsed.content === 'string' ? parsed.content : null;
  const targetStatus = parsed.httpCode ?? parsed.status;
  if (html == null) return { ...base, error: 'scrapingrobot: empty response' };
  if (targetStatus === 404 || isAmazon404Page(html)) {
    // Amazon refused the scraper's exit (verified 2026-11-27), NOT a
    // deleted product — the same ASINs price fine on other lanes.
    return { ...base, error: 'amazon-404', blocked: true };
  }
  return parseHtml(html, base);
}

function parseHtml(html, base) {
  if (isBlocked(html)) return { ...base, error: 'blocked', blocked: true };
  if (isUnavailable(html)) return { ...base, unavailable: true };
  const found = extractPrice(html);
  if (!found) return { ...base, error: 'selling price not found in page' };
  return { ...base, priceEgp: found.price, matched: found.matched };
}

/**
 * Try the Rayobyte Scraping API for one product. Returns null when the
 * lane is gated off (default) or no key is configured (skip silently,
 * no scrape spent). Otherwise returns the normalised lane result.
 */
export async function fetchPriceViaScrapingRobot(product, timeoutMs = 120000) {
  if (!isEnabled()) return null;
  const key = process.env.SCRAPINGROBOT_API_KEY;
  const asin = asinOf(product);
  if (!asin) {
    return { priceEgp: null, error: 'no ASIN in amazonUrl', unavailable: false, blocked: false, matched: null, source: 'scrapingrobot' };
  }
  // Token in the QUERY STRING (docs); module + headers in the JSON body.
  const url = `${API}?token=${encodeURIComponent(key)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `https://www.amazon.eg/dp/${asin}`,
        module: 'HtmlRequestScraper',
        headers: BROWSER_HEADERS,
      }),
      signal: ctrl.signal,
    });
    const body = await res.text();
    if (!res.ok) {
      return { priceEgp: null, error: `scrapingrobot HTTP ${res.status}`, unavailable: false, blocked: false, matched: null, source: 'scrapingrobot' };
    }
    return parseResponse(body);
  } catch (err) {
    return { priceEgp: null, error: String(err?.message || err), unavailable: false, blocked: false, matched: null, source: 'scrapingrobot' };
  } finally {
    clearTimeout(timer);
  }
}

function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}
