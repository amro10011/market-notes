// Tests for the SerpApi lane (src/serpapi.js): price parsing and the
// monthly 100-search budget guard. No network — pure functions only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSerpApiPrice, budgetCheck, monthKey } from '../src/serpapi.js';

test('parses the string price from a live-shaped response', () => {
  const data = {
    search_metadata: { status: 'Success' },
    product_results: { title: 'Zanussi Gas Cooker', price: 'EGP19,500.00' },
  };
  assert.deepEqual(parseSerpApiPrice(data), { priceEgp: 19500, matched: 'product_results.price' });
});

test('parses a price object with .extracted', () => {
  const data = { product_results: { price: { raw: 'EGP 16,299.00', extracted: 16299 } } };
  assert.deepEqual(parseSerpApiPrice(data), { priceEgp: 16299, matched: 'product_results.price.extracted' });
});

test('parses the first entry of a prices[] list', () => {
  const data = { product_results: { prices: ['EGP 11,499.00', 'EGP 12,000.00'] } };
  assert.deepEqual(parseSerpApiPrice(data), { priceEgp: 11499, matched: 'product_results.prices[0]' });
});

test('returns null price when the product block has no price', () => {
  assert.deepEqual(parseSerpApiPrice({ product_results: { title: 'x' } }), { priceEgp: null, matched: null });
  assert.deepEqual(parseSerpApiPrice({}), { priceEgp: null, matched: null });
  assert.deepEqual(parseSerpApiPrice(null), { priceEgp: null, matched: null });
});

test('monthly budget: 99 used allows one more, 100 blocks', () => {
  assert.equal(budgetCheck({ month: '2026-11', searches: 0 }), true);
  assert.equal(budgetCheck({ month: '2026-11', searches: 99 }), true);
  assert.equal(budgetCheck({ month: '2026-11', searches: 100 }), false);
  assert.equal(budgetCheck({ month: '2026-11', searches: 101 }), false);
});

test('monthKey is YYYY-MM', () => {
  assert.match(monthKey(new Date('2026-11-27T18:00:00Z')), /^2026-11$/);
});
