// Lane (g) — Rayobyte residential proxy (surgical use only).
// Amr's own Rayobyte account (free bandwidth on the account, dashboard
// on his phone). Credentials are PROXY credentials, not a ScrapingRobot
// API token: RAYOBYTE_PROXY_USER / RAYOBYTE_PROXY_PASS in .env
// (gitignored, never in chat or memory). Proxy:
//   us-east.gw.rayobyte.com:8000 (HTTP CONNECT tunnel, Basic auth).
//
// Zero dependencies: Node stdlib only (node:http CONNECT + node:tls +
// node:https with createConnection). No TLS impersonation — the plain
// Chrome headers that priced 36/100 in the A/B test are used, and the
// residential exit IP does the work.
//
// VERIFIED LIVE 2026-11-27 ~19:07–19:20 EET (after Amr enabled "Other
// TCP connections" in muse.ai Settings → Permissions; the first
// connection needed his approval, later ones did not):
//   ipinfo via proxy → 102.66.146.211, Worcester ZA, HERO TELECOMS
//     (residential ISP; the -country-US username still exits ZA —
//     country targeting is best-effort on this pool).
//   curl via proxy, full browser headers → HTTP 200, 249 KB,
//     EGP 19,500.00 — exact baseline match, 0 block markers.
//   Node module, same headers + gzip: 2 of 3 calls priced 19,500 EGP
//     exactly; the 3rd hit the robot-check page (exit-IP rotation —
//     pool quality varies per connection, inherent to the pool).
//   LESSON: 'Accept-Encoding: identity' + 'Connection: close' got the
//   robot-check page every time; the full browser header set + gzip
//   fixed it. Real-browser headers are load-bearing here.
//   NOTE: changing the username suffix to -country-EG failed
//   (HTTP 000) — use the username exactly as issued.
// METERING: the free bandwidth allowance is unknown and charged per
// megabyte (~250 KB per product page). This lane is therefore NEVER a
// bulk lane: the checker calls it only (1) after direct + Worker +
// ScrapingAnt fail for a product, and (2) to verify a suspected 30%+
// drop. On GitHub Actions the same credentials run as repo secrets
// (see .github/workflows/test-rayobyte-proxy.yml, temp test).
//
// Returned shape matches the other lanes (see src/lanes.js):
//   { priceEgp|null, blocked:bool, unavailable:bool, error:string|null,
//     matched:string|null, source:'rayobyte' }
// Returns null when the proxy credentials are not set (skip silently).

import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import zlib from 'node:zlib';

const PROXY_HOST = 'us-east.gw.rayobyte.com';
const PROXY_PORT = 8000;
const TARGET_HOST = 'www.amazon.eg';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-EG,en;q=0.9,ar;q=0.8',
  // Full browser header set: 'Accept-Encoding: identity' was tested and
  // got the robot-check page while the same proxy + gzip headers priced
  // the product — real browsers never send identity, so neither do we.
  // Responses are decompressed with Node's built-in zlib.
  'Accept-Encoding': 'gzip, deflate, br',
  'Sec-Ch-Ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
  'Sec-Ch-Ua-Mobile': '?0',
  'Sec-Ch-Ua-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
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

export function hasProxyCreds() {
  return !!(process.env.RAYOBYTE_PROXY_USER && process.env.RAYOBYTE_PROXY_PASS);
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
  return BLOCKED_MARKERS.find((m) => html.includes(m)) || null;
}

function isUnavailable(html) {
  return UNAVAILABLE_MARKERS.some((m) => html.includes(m));
}

/** Pure page classifier — shared with the live fetch, unit-tested. */
export function parseProductPage(html) {
  const marker = isBlocked(html);
  if (marker) return { priceEgp: null, blocked: true, unavailable: false, error: 'blocked', matched: null, blockedMarker: marker };
  if (isUnavailable(html)) return { priceEgp: null, blocked: false, unavailable: true, error: null, matched: null };
  const found = extractPrice(html);
  if (!found) return { priceEgp: null, blocked: false, unavailable: false, error: 'selling price not found in page', matched: null };
  return { priceEgp: found.price, blocked: false, unavailable: false, error: null, matched: found.matched };
}

function asinOf(product) {
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  return m ? m[1] : null;
}

// Open a CONNECT tunnel to the target through the Rayobyte proxy.
// Resolves with the raw socket once the proxy answers 200.
function connectTunnel(timeoutMs) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${process.env.RAYOBYTE_PROXY_USER}:${process.env.RAYOBYTE_PROXY_PASS}`).toString('base64');
    const req = http.request({
      host: PROXY_HOST,
      port: PROXY_PORT,
      method: 'CONNECT',
      path: `${TARGET_HOST}:443`,
      headers: {
        'Proxy-Authorization': `Basic ${auth}`,
        Host: `${TARGET_HOST}:443`,
      },
      timeout: timeoutMs,
    });
    let settled = false;
    const done = (err, socket) => {
      if (settled) return;
      settled = true;
      if (err) { req.destroy(); reject(err); return; }
      resolve(socket);
    };
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        done(new Error(`proxy CONNECT HTTP ${res.statusCode}`));
        return;
      }
      done(null, socket);
    });
    // Non-2xx CONNECT answers arrive as a plain response, not 'connect'.
    req.on('response', (res) => {
      res.resume();
      done(new Error(`proxy CONNECT HTTP ${res.statusCode}`));
    });
    req.on('timeout', () => done(new Error('proxy CONNECT timeout')));
    req.on('error', (err) => done(err));
    req.end();
  });
}

// GET one URL over an already-established TLS socket. Resolves with the
// full response body as text (decompressed when the server sent gzip /
// deflate / brotli — Node's https does not auto-decompress).
function getOverTls(tlsSocket, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: TARGET_HOST,
      path,
      method: 'GET',
      agent: false,
      createConnection: () => tlsSocket,
      headers: HEADERS,
      timeout: timeoutMs,
    });
    let settled = false;
    const done = (err, body) => {
      if (settled) return;
      settled = true;
      if (err) { req.destroy(); reject(err); return; }
      resolve(body);
    };
    req.on('timeout', () => done(new Error('rayobyte GET timeout')));
    req.on('error', (err) => done(err));
    req.on('response', (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        done(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const raw = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          let buf = raw;
          if (enc.includes('br')) buf = zlib.brotliDecompressSync(raw);
          else if (enc.includes('gzip')) buf = zlib.gunzipSync(raw);
          else if (enc.includes('deflate')) buf = zlib.inflateSync(raw);
          done(null, buf.toString('utf8'));
        } catch (err) {
          done(err);
        }
      });
      res.on('error', (err) => done(err));
    });
    req.end();
  });
}

/**
 * Fetch one product's selling price through the Rayobyte residential
 * proxy. Returns null when the proxy credentials are not set.
 * Otherwise returns the normalised lane result (source 'rayobyte').
 * Never throws.
 */
export async function fetchPriceViaRayobyteProxy(product, { timeoutMs = 60000 } = {}) {
  if (!hasProxyCreds()) return null;
  const asin = asinOf(product);
  if (!asin) {
    return { priceEgp: null, blocked: false, unavailable: false, error: 'no ASIN in amazonUrl', matched: null, source: 'rayobyte' };
  }
  let tunnel = null;
  let tlsSocket = null;
  const deadline = setTimeout(() => {
    tunnel?.destroy();
    tlsSocket?.destroy();
  }, timeoutMs);
  try {
    tunnel = await connectTunnel(timeoutMs);
    tlsSocket = tls.connect({ socket: tunnel, host: TARGET_HOST, servername: TARGET_HOST });
    await new Promise((resolve, reject) => {
      tlsSocket.once('secureConnect', resolve);
      tlsSocket.once('error', reject);
    });
    const html = await getOverTls(tlsSocket, `/dp/${asin}`, timeoutMs);
    return { ...parseProductPage(html), source: 'rayobyte' };
  } catch (err) {
    return { priceEgp: null, blocked: false, unavailable: false, error: String(err?.message || err), matched: null, source: 'rayobyte' };
  } finally {
    clearTimeout(deadline);
    tlsSocket?.destroy();
    tunnel?.destroy();
  }
}
