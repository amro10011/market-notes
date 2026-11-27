// Offline tests for the Rayobyte Scraping API lane (ex-ScrapingRobot).
// No network: parseResponse is pure; the gate is tested with env vars.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseResponse,
  fetchPriceViaScrapingRobot,
  hasKey,
  isEnabled,
} from '../src/scrapingrobot.js';

const PRICED_HTML = '<html><body><span id="apex-pricetopay-accessibility-label">EGP 19,500.00</span>'
  + '<script>{"priceToPay":{"amount":19500.00,"displayPrice":"EGP 19,500.00"}}</script></body></html>';
const AMAZON_404_HTML = '<!doctype html><html><head><title> Page Not Found </title></head>'
  + '<body><div id="a" style="background:#232f3e">Amazon</div></body></html>';
const OOS_HTML = '<html><body><div id="outOfStock">Currently unavailable</div></body></html>';
const ROBOT_HTML = '<html><body>الوصول الآلي api-services-support</body></html>';

test('observed envelope with a priced page returns the price', () => {
  const r = parseResponse(JSON.stringify({ status: 'SUCCESS', date: 'Fri, 27 Nov 2026', httpCode: 200, taskId: 'x', result: PRICED_HTML }));
  assert.equal(r.priceEgp, 19500);
  assert.equal(r.blocked, false);
  assert.equal(r.source, 'scrapingrobot');
});

test('documented envelope shape {content} with a priced page returns the price', () => {
  const r = parseResponse(JSON.stringify({ status: 200, content: PRICED_HTML, source_url: 'https://www.amazon.eg/dp/B0971GRKGP' }));
  assert.equal(r.priceEgp, 19500);
});

test('Amazon 404 page (httpCode 404) is blocked, not unavailable', () => {
  const r = parseResponse(JSON.stringify({ status: 'SUCCESS', httpCode: 404, taskId: 'x', result: AMAZON_404_HTML }));
  assert.equal(r.priceEgp, null);
  assert.equal(r.blocked, true);
  assert.equal(r.unavailable, false);
  assert.equal(r.error, 'amazon-404');
});

test('Amazon 404 page detected by title even without httpCode', () => {
  const r = parseResponse(JSON.stringify({ status: 'SUCCESS', result: AMAZON_404_HTML }));
  assert.equal(r.blocked, true);
  assert.equal(r.error, 'amazon-404');
});

test('error envelope is reported as an error', () => {
  const r = parseResponse(JSON.stringify({ status: 'FAIL', error: 'bad token' }));
  assert.match(r.error, /bad token/);
  assert.equal(r.priceEgp, null);
});

test('out-of-stock page is unavailable', () => {
  const r = parseResponse(JSON.stringify({ status: 'SUCCESS', httpCode: 200, result: OOS_HTML }));
  assert.equal(r.unavailable, true);
  assert.equal(r.blocked, false);
});

test('robot-check page is blocked', () => {
  const r = parseResponse(JSON.stringify({ status: 'SUCCESS', httpCode: 200, result: ROBOT_HTML }));
  assert.equal(r.blocked, true);
});

test('gate: key present but not enabled returns null without any network call', async () => {
  process.env.SCRAPINGROBOT_API_KEY = 'test-key';
  delete process.env.SCRAPINGROBOT_ENABLED;
  assert.equal(hasKey(), true);
  assert.equal(isEnabled(), false);
  const r = await fetchPriceViaScrapingRobot({ amazonUrl: 'https://www.amazon.eg/dp/B0971GRKGP' });
  assert.equal(r, null);
  process.env.SCRAPINGROBOT_ENABLED = '1';
  assert.equal(isEnabled(), true);
  delete process.env.SCRAPINGROBOT_API_KEY;
  delete process.env.SCRAPINGROBOT_ENABLED;
});
