// Fallback lanes + cross-check + store merge.
// No network: every test below runs with keys unset (skip-silently
// behaviour) or on pure parsing/merge functions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPriceViaBrightData, hasKey as hasBrightDataKey } from '../src/brightdata.js';
import { fetchPriceViaScrapingRobot, hasKey as hasScrapingRobotKey } from '../src/scrapingrobot.js';
import { fetchPriceViaScrapingAnt, hasKey as hasScrapingAntKey } from '../src/scrapingant.js';
import {
  fetchPriceHistory, hasKey as hasAiphKey, parsePriceHistoryText,
  weekStartIST, budgetCheck,
} from '../src/aipricehistory.js';
import { mergeStores, mergeOutboxes } from '../scripts/merge-stores.js';

const product = { id: 'cooker-fresh-flat-90cm', name: 'Fresh Flat 90cm', amazonUrl: 'https://www.amazon.eg/dp/B0CQ316R5M' };

test('fallback lanes return null without a key (skipped silently)', async () => {
  delete process.env.BRIGHTDATA_API_KEY;
  delete process.env.SCRAPINGROBOT_API_KEY;
  delete process.env.SCRAPINGANT_API_KEY;
  delete process.env.AIPH_API_KEY;
  assert.equal(hasBrightDataKey(), false);
  assert.equal(hasScrapingRobotKey(), false);
  assert.equal(hasScrapingAntKey(), false);
  assert.equal(hasAiphKey(), false);
  assert.equal(await fetchPriceViaBrightData(product), null);
  assert.equal(await fetchPriceViaScrapingRobot(product), null);
  assert.equal(await fetchPriceViaScrapingAnt(product), null);
  assert.equal(await fetchPriceHistory('B0CQ316R5M'), null);
});

test('parsePriceHistoryText: JSON with currentPrice wins', () => {
  const r = parsePriceHistoryText(JSON.stringify({ currentPrice: 9252, lowestPrice: 8999, highestPrice: 9999, averagePrice: 9400, checks: 12 }));
  assert.equal(r.priceEgp, 9252);
  assert.equal(r.lowest, 8999);
  assert.equal(r.highest, 9999);
  assert.equal(r.average, 9400);
  assert.equal(r.checks, 12);
});

test('parsePriceHistoryText: prose falls back to the EGP amount', () => {
  const r = parsePriceHistoryText('Current price: EGP 9,252.00. Lowest recorded: EGP 8,999.');
  assert.equal(r.priceEgp, 9252);
});

test('parsePriceHistoryText: no price anywhere returns nulls', () => {
  const r = parsePriceHistoryText('This product is not tracked yet.');
  assert.equal(r.priceEgp, null);
});

test('weekStartIST: Friday 2026-11-27 belongs to the week starting Mon 2026-11-23', () => {
  assert.equal(weekStartIST(new Date('2026-11-27T12:00:00Z')), '2026-11-23');
  assert.equal(weekStartIST(new Date('2026-11-23T00:00:00Z')), '2026-11-23');
  assert.equal(weekStartIST(new Date('2026-11-29T12:00:00Z')), '2026-11-23');
  // 23:00 UTC on Sunday is already Monday 04:30 in India — next week.
  assert.equal(weekStartIST(new Date('2026-11-29T23:00:00Z')), '2026-11-30');
  assert.equal(weekStartIST(new Date('2026-11-30T01:00:00Z')), '2026-11-30');
});

test('budgetCheck: 100/week cap, re-asks of the same ASIN are free', () => {
  const full = { weekStart: '2026-11-23', asins: Array.from({ length: 100 }, (_, i) => `B00000000${i}`) };
  assert.equal(budgetCheck(full, 'B0CQ316R5M'), false);
  assert.equal(budgetCheck(full, 'B000000000'), true);
  assert.equal(budgetCheck({ weekStart: '2026-11-23', asins: [] }, 'B0CQ316R5M'), true);
});

function storeWith(id, rec) {
  return { createdAt: '2026-11-27T00:00:00Z', products: { [id]: rec }, alerts: [] };
}

test('mergeStores: newest reading wins, baseline is never lost', () => {
  const old = storeWith('p1', {
    id: 'p1', baselineEgp: 9252, baselineSetAt: '2026-11-27T10:00:00Z', currentEgp: 9252,
    lastCheckedAt: '2026-11-27T10:00:00Z',
    history: [{ at: '2026-11-27T10:00:00Z', priceEgp: 9252, source: 'worker', lane: 'worker' }],
  });
  const newerNoBaseline = storeWith('p1', {
    id: 'p1', currentEgp: 8999, lastCheckedAt: '2026-11-27T12:00:00Z',
    history: [{ at: '2026-11-27T12:00:00Z', priceEgp: 8999, source: 'direct', lane: 'direct' }],
  });
  const merged = mergeStores([old, newerNoBaseline]);
  assert.equal(merged.products.p1.baselineEgp, 9252);
  assert.equal(merged.products.p1.baselineSetAt, '2026-11-27T10:00:00Z');
  assert.equal(merged.products.p1.currentEgp, 8999);
  assert.equal(merged.products.p1.history.length, 2);
});

test('mergeStores: earliest baseline wins when both have one', () => {
  const a = storeWith('p1', {
    id: 'p1', baselineEgp: 9252, baselineSetAt: '2026-11-27T10:00:00Z', currentEgp: 9252,
    lastCheckedAt: '2026-11-27T10:00:00Z', history: [],
  });
  const b = storeWith('p1', {
    id: 'p1', baselineEgp: 9999, baselineSetAt: '2026-11-27T11:00:00Z', currentEgp: 9999,
    lastCheckedAt: '2026-11-27T11:00:00Z', history: [],
  });
  const merged = mergeStores([a, b]);
  assert.equal(merged.products.p1.baselineEgp, 9252);
});

test('mergeStores: unavailable flag follows the newest record', () => {
  const gone = storeWith('p1', {
    id: 'p1', baselineEgp: 9252, currentEgp: 9252, status: 'unavailable',
    lastCheckedAt: '2026-11-27T12:00:00Z', lastUnavailableAt: '2026-11-27T12:00:00Z', history: [],
  });
  const back = storeWith('p1', {
    id: 'p1', baselineEgp: 9252, currentEgp: 9100, lastCheckedAt: '2026-11-27T13:00:00Z',
    history: [{ at: '2026-11-27T13:00:00Z', priceEgp: 9100, source: 'direct', lane: 'direct' }],
  });
  assert.equal(mergeStores([gone, back]).products.p1.status, undefined);
  assert.equal(mergeStores([back, gone]).products.p1.status, undefined);
  const goneNewer = storeWith('p1', {
    id: 'p1', baselineEgp: 9252, currentEgp: 9252, status: 'unavailable',
    lastCheckedAt: '2026-11-27T14:00:00Z', lastUnavailableAt: '2026-11-27T14:00:00Z', history: [],
  });
  assert.equal(mergeStores([back, goneNewer]).products.p1.status, 'unavailable');
});

test('mergeStores: alerts unioned by product+price', () => {
  const a = { createdAt: '2026-11-27T00:00:00Z', products: {}, alerts: [{ productId: 'p1', currentEgp: 6999 }] };
  const b = { createdAt: '2026-11-27T00:00:00Z', products: {}, alerts: [{ productId: 'p1', currentEgp: 6999 }, { productId: 'p2', currentEgp: 100 }] };
  assert.equal(mergeStores([a, b]).alerts.length, 2);
});

test('mergeOutboxes: union by product+price+time', () => {
  const a = [{ productId: 'p1', currentEgp: 6999, alertedAt: '2026-11-27T10:00:00Z' }];
  const b = [{ productId: 'p1', currentEgp: 6999, alertedAt: '2026-11-27T10:00:00Z' }, { productId: 'p1', currentEgp: 6999, alertedAt: '2026-11-27T11:00:00Z' }];
  assert.equal(mergeOutboxes([a, b]).length, 2);
});
