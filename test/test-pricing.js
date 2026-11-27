// Pricing rules: baseline = first recorded selling price, alert at >=30% drop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dropPct, shouldAlert, priceStatus } from '../src/pricing.js';

test('dropPct: 10000 -> 7000 is 30%', () => {
  assert.equal(dropPct(10000, 7000), 30);
});

test('dropPct: no drop is 0, rise is negative', () => {
  assert.equal(dropPct(5000, 5000), 0);
  assert.equal(dropPct(5000, 6000), -20);
});

test('dropPct: null-safe on missing prices', () => {
  assert.equal(dropPct(null, 7000), null);
  assert.equal(dropPct(10000, null), null);
  assert.equal(dropPct(0, 100), null);
});

test('shouldAlert: 30% exactly alerts, 29.9% does not', () => {
  assert.equal(shouldAlert(10000, 7000), true);
  assert.equal(shouldAlert(10000, 7001), false);
  assert.equal(shouldAlert(10000, 10000), false);
});

test('priceStatus: ALERT / down / up / same / no-baseline', () => {
  assert.equal(priceStatus(10000, 7000), 'ALERT');
  assert.equal(priceStatus(10000, 9000), 'down');
  assert.equal(priceStatus(10000, 11000), 'up');
  assert.equal(priceStatus(10000, 10000), 'same');
  assert.equal(priceStatus(null, 9000), 'no-baseline');
});
