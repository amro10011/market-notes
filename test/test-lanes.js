// Lane-fallback rules: which lane result means priced / unavailable /
// try the next lane. Pure logic, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeWorkerResult,
  normalizeScrapingAntResult,
  laneOutcome,
  shouldTryNextLane,
} from '../src/lanes.js';

const priced = { priceEgp: 9252, blocked: false, unavailable: false, error: null, matched: 'apex-pricetopay-label', source: 'direct' };
const blocked = { priceEgp: null, blocked: true, unavailable: false, error: 'blocked', matched: null, source: 'direct' };
const noPrice = { priceEgp: null, blocked: false, unavailable: false, error: 'selling price not found in page', matched: null, source: 'worker' };
const unavailable = { priceEgp: null, blocked: false, unavailable: true, error: null, matched: null, source: 'direct' };
const httpError = { priceEgp: null, blocked: false, unavailable: false, error: 'HTTP 503', matched: null, source: 'worker' };

test('laneOutcome: priced / unavailable / try-next', () => {
  assert.equal(laneOutcome(priced), 'priced');
  assert.equal(laneOutcome(unavailable), 'unavailable');
  assert.equal(laneOutcome(blocked), 'try-next');
  assert.equal(laneOutcome(noPrice), 'try-next');
  assert.equal(laneOutcome(httpError), 'try-next');
});

test('shouldTryNextLane: only for blocked / no-price / transport errors', () => {
  assert.equal(shouldTryNextLane(priced), false);
  assert.equal(shouldTryNextLane(unavailable), false);
  assert.equal(shouldTryNextLane(blocked), true);
  assert.equal(shouldTryNextLane(noPrice), true);
  assert.equal(shouldTryNextLane(httpError), true);
});

test('normalizeWorkerResult: priced stays priced', () => {
  const r = normalizeWorkerResult({ asin: 'B0CQ316R5M', priceEgp: 9252, currency: 'EGP', inStock: true, blocked: false, error: null, matched: 'apex-pricetopay-label' });
  assert.equal(r.priceEgp, 9252);
  assert.equal(r.unavailable, false);
  assert.equal(r.source, 'worker');
  assert.equal(laneOutcome(r), 'priced');
});

test('normalizeWorkerResult: blocked Worker answer routes to next lane', () => {
  const r = normalizeWorkerResult({ asin: 'B0CQ316R5M', priceEgp: null, currency: 'EGP', inStock: false, blocked: true, error: 'blocked', matched: null });
  assert.equal(r.blocked, true);
  assert.equal(r.unavailable, false);
  assert.equal(shouldTryNextLane(r), true);
});

test('normalizeWorkerResult: Worker unavailable (price null, error null) is final', () => {
  // Fresh Forno / La Germania: page loads, out of stock. Must NOT try
  // another lane — all arms agreed on unavailable in the A/B test.
  const r = normalizeWorkerResult({ asin: 'B0CJGMSPHG', priceEgp: null, currency: 'EGP', inStock: false, blocked: false, error: null, matched: null });
  assert.equal(r.unavailable, true);
  assert.equal(laneOutcome(r), 'unavailable');
  assert.equal(shouldTryNextLane(r), false);
});

test('normalizeWorkerResult: Worker no-price routes to next lane', () => {
  const r = normalizeWorkerResult({ asin: 'B0CQ316R5M', priceEgp: null, currency: 'EGP', inStock: false, blocked: false, error: 'selling price not found in page', matched: null });
  assert.equal(r.unavailable, false);
  assert.equal(shouldTryNextLane(r), true);
});

test('normalizeScrapingAntResult: keeps source and unavailable flag', () => {
  const r = normalizeScrapingAntResult({ priceEgp: null, error: null, unavailable: true, blocked: false, matched: null, source: 'scrapingant' });
  assert.equal(r.source, 'scrapingant');
  assert.equal(laneOutcome(r), 'unavailable');
  const p = normalizeScrapingAntResult({ priceEgp: 699, error: null, unavailable: false, blocked: false, matched: 'priceToPay.amount', source: 'scrapingant' });
  assert.equal(laneOutcome(p), 'priced');
});
