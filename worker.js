// Production price worker for the Amazon-4000 tracker (amz-fetch-test).
// GET /?u=<amazon.eg product URL>  or  /?asin=<ASIN>
// Fetches the amazon.eg product page from Cloudflare's edge (a different
// egress IP than the VM, so Amazon's per-IP throttling does not apply),
// extracts the SELLING price with the same logic as the original tracker's
// src/scraper.js, and returns compact JSON only — never the page HTML.
//
// Response: {asin, priceEgp|null, currency:'EGP', inStock, blocked, error, matched}
//   priceEgp — actual selling price (priceToPay), never list/was price.
//   inStock  — true only when a price was found (buyable right now).
//   blocked  — Amazon served a robot-check / automated-access page.
//   error    — null, or 'selling price not found in page', or an HTTP/fetch error.
//   matched  — which extraction pattern produced the price (null when none).
// Unavailable (out-of-stock) pages: priceEgp null, inStock false, error null —
// a clear state, not an error, exactly like the original scraper.
// Only amazon.eg URLs are fetched; anything else is rejected with 400.
//
// AUTH (2026-11-27 — the repo is public, so the Worker URL is public
// too): when the WORKER_AUTH_SECRET binding is set, every request must
// carry header X-Amz-Auth with the same value, or it gets 401. The
// checker sends it from .env locally and from the repo secret
// WORKER_AUTH_SECRET on GitHub runners. Without the secret, the
// Worker's 100k req/day free quota could be burned by anyone who
// finds the URL, and its egress IPs could get throttled by Amazon.

const BLOCKED_MARKERS = [
  'عذرًا', 'عذرا', 'Sorry!', 'robot check',
  // 2026-11-26 audit: Amazon's automated-access block page (HTTP 200,
  // ~4 KB body, title "Amazon.eg") carries none of the strings above.
  // It says "لمناقشة الوصول الآلي إلى بيانات أمازون ... api-services-support".
  'الوصول الآلي', 'api-services-support',
];

const UNAVAILABLE_MARKERS = [
  'id="outOfStock"',
  'Currently unavailable',
  'غير متوفر حالياً',
  'غير متوفر حاليا',
];

function isBlocked(html) {
  return BLOCKED_MARKERS.find((m) => html.includes(m)) || null;
}

function isUnavailable(html) {
  return UNAVAILABLE_MARKERS.some((m) => html.includes(m));
}

function toNumber(s) {
  const n = parseFloat(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

// Selling-price extraction, in priority order. All patterns read the buy-box
// price (priceToPay / corePrice) — never recommendation or sponsored prices.
// Order mirrors the original tracker (priceToPay first), plus displayPrice
// and corePriceDisplayString as documented extra fallbacks.
//
// NOTE (2026-11-27, verified via ?debug=1): on the page variant Amazon
// serves now there is NO "priceToPay":{...} JSON object, so the JSON
// patterns below never fire. The price lives in the accessibility label:
//   <span id="apex-pricetopay-accessibility-label" ...> EGP 10,899.00 </span>
// That is pattern 1. The loose pattern (original scraper fallback) still
// works — it returned the exact store price 5/5 times — and stays as a
// fallback, but the label pattern is preferred because it cannot pick up
// a savings digit that happens to sit between "priceToPay" and the price.
function extractPrice(html) {
  // 1) accessibility label: the priceToPay value as screen-reader text.
  let m = html.match(/id="apex-pricetopay-accessibility-label"[^>]*>\s*EGP\s*([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'apex-pricetopay-label' };
  // 2) priceToPay JSON amount: "priceToPay":{"displayPrice":"EGP 9,252.00","amount":9252,...}
  m = html.match(/"priceToPay"\s*:\s*\{[^}]{0,400}?"amount"\s*:\s*([\d.]+)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'priceToPay.amount' };
  // 3) priceToPay displayPrice string
  m = html.match(/"priceToPay"\s*:\s*\{[^}]{0,400}?"displayPrice"\s*:\s*"[^0-9]*([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'priceToPay.displayPrice' };
  // 4) loose priceToPay followed by a number (original scraper pattern)
  m = html.match(/priceToPay[^0-9]{0,200}([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'priceToPay.loose' };
  // 5) corePrice display string (buy-box price block)
  m = html.match(/"corePriceDisplayString"\s*:\s*"[^0-9]*([\d,]+\.?\d*)/);
  if (m && toNumber(m[1]) != null) return { price: toNumber(m[1]), matched: 'corePriceDisplayString' };
  return null;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    // Auth gate — see the AUTH note above.
    if (env?.WORKER_AUTH_SECRET) {
      const got = request.headers.get('X-Amz-Auth');
      if (got !== env.WORKER_AUTH_SECRET) {
        return json({ error: 'unauthorized (missing or wrong X-Amz-Auth)' }, 401);
      }
    }
    const url = new URL(request.url);
    const asinParam = url.searchParams.get('asin');
    const u = url.searchParams.get('u')
      || (asinParam ? `https://www.amazon.eg/dp/${asinParam}` : null);
    if (!u || !/^https:\/\/www\.amazon\.eg\//.test(u)) {
      return json({ error: 'pass ?u=<amazon.eg product URL> or ?asin=<ASIN>' }, 400);
    }
    const asinMatch = u.match(/\/dp\/([A-Z0-9]{10})/);
    const asin = asinParam || (asinMatch ? asinMatch[1] : null);

    try {
      const res = await fetch(u, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          'Accept-Language': 'en-EG,en;q=0.9,ar;q=0.8',
          Accept: 'text/html,application/xhtml+xml',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        return json({ asin, priceEgp: null, currency: 'EGP', inStock: false, blocked: false, error: `HTTP ${res.status}`, matched: null });
      }
      const html = await res.text();
      const marker = isBlocked(html);
      if (marker) {
        // Debug fields: which marker fired + the head of the page, so a
        // false positive (marker text on a real product page) can be told
        // apart from Amazon's real block page. The head is the error page
        // text, never product HTML.
        return json({ asin, priceEgp: null, currency: 'EGP', inStock: false, blocked: true, error: 'blocked', matched: null, blockedMarker: marker, htmlBytes: html.length, head: html.slice(0, 300) });
      }
      if (isUnavailable(html)) {
        return json({ asin, priceEgp: null, currency: 'EGP', inStock: false, blocked: false, error: null, matched: null });
      }
      const found = extractPrice(html);
      // ?debug=1 returns the raw text around the first priceToPay occurrence
      // so the extractor's behaviour can be audited without shipping HTML.
      const debug = url.searchParams.get('debug') === '1'
        ? { priceContext: ((i) => (i < 0 ? null : html.slice(Math.max(0, i - 80), i + 320)))(html.indexOf('priceToPay')) }
        : {};
      if (!found) {
        return json({ asin, priceEgp: null, currency: 'EGP', inStock: false, blocked: false, error: 'selling price not found in page', matched: null, ...debug });
      }
      return json({ asin, priceEgp: found.price, currency: 'EGP', inStock: true, blocked: false, error: null, matched: found.matched, ...debug });
    } catch (e) {
      return json({ asin, priceEgp: null, currency: 'EGP', inStock: false, blocked: false, error: String((e && e.message) || e), matched: null }, 502);
    }
  },
};
