// Tests for the Rayobyte residential-proxy lane
// (src/rayobyte-proxy.js): credential guard and pure page parsing.
// No network — the live path is verified separately against amazon.eg
// (2026-11-27: HTTP 200, EGP 19,500.00, exact baseline match).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasProxyCreds,
  parseProductPage,
  fetchPriceViaRayobyteProxy,
} from '../src/rayobyte-proxy.js';

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(vars)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('hasProxyCreds is false without credentials, true with both', () => {
  withEnv({ RAYOBYTE_PROXY_USER: undefined, RAYOBYTE_PROXY_PASS: undefined }, () => {
    assert.equal(hasProxyCreds(), false);
  });
  withEnv({ RAYOBYTE_PROXY_USER: 'u', RAYOBYTE_PROXY_PASS: undefined }, () => {
    assert.equal(hasProxyCreds(), false);
  });
  withEnv({ RAYOBYTE_PROXY_USER: 'u', RAYOBYTE_PROXY_PASS: 'p' }, () => {
    assert.equal(hasProxyCreds(), true);
  });
});

test('parseProductPage prices the apex label', () => {
  const html = '<span id="apex-pricetopay-accessibility-label">EGP 19,500.00</span>';
  const r = parseProductPage(html);
  assert.equal(r.priceEgp, 19500);
  assert.equal(r.blocked, false);
  assert.equal(r.unavailable, false);
  assert.equal(r.error, null);
  assert.equal(r.matched, 'apex-pricetopay-label');
});

test('parseProductPage prices priceToPay.amount', () => {
  const html = '"priceToPay":{"amount":16299,"displayPrice":"EGP 16,299.00"}';
  assert.equal(parseProductPage(html).priceEgp, 16299);
});

test('parseProductPage flags the robot-check page as blocked', () => {
  const r = parseProductPage('<html><body>الوصول الآلي — api-services-support</body></html>');
  assert.equal(r.blocked, true);
  assert.equal(r.priceEgp, null);
  assert.equal(r.error, 'blocked');
});

test('parseProductPage flags out-of-stock as unavailable', () => {
  const r = parseProductPage('<div id="outOfStock">Currently unavailable</div>');
  assert.equal(r.unavailable, true);
  assert.equal(r.blocked, false);
  assert.equal(r.error, null);
});

test('parseProductPage reports no-price when the page has no price', () => {
  const r = parseProductPage('<html><body><h1>Some product</h1></body></html>');
  assert.equal(r.priceEgp, null);
  assert.equal(r.error, 'selling price not found in page');
});

test('fetchPriceViaRayobyteProxy returns null without credentials', async () => {
  await withEnv({ RAYOBYTE_PROXY_USER: undefined, RAYOBYTE_PROXY_PASS: undefined }, async () => {
    assert.equal(await fetchPriceViaRayobyteProxy({ amazonUrl: 'https://www.amazon.eg/dp/B0971GRKGP' }), null);
  });
});

test('fetchPriceViaRayobyteProxy reports no-ASIN without any network', async () => {
  await withEnv({ RAYOBYTE_PROXY_USER: 'u', RAYOBYTE_PROXY_PASS: 'p' }, async () => {
    const r = await fetchPriceViaRayobyteProxy({ amazonUrl: 'https://www.amazon.eg/dp/' });
    assert.equal(r.error, 'no ASIN in amazonUrl');
    assert.equal(r.source, 'rayobyte');
  });
});
