// Tests for the conservation budget (src/lanes.js createMeteredBudget).
// Pure logic — no network, no I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeteredBudget } from '../src/lanes.js';

test('uncapped lane is always allowed', () => {
  const b = createMeteredBudget({ brightdata: 40 });
  for (let i = 0; i < 100; i++) assert.equal(b.allowed('worker'), true);
  assert.equal(b.used('worker'), 0);
});

test('capped lane allows exactly cap calls, then blocks', () => {
  const b = createMeteredBudget({ brightdata: 2, rayobyte: 40 });
  assert.equal(b.allowed('brightdata'), true);
  assert.equal(b.allowed('brightdata'), true);
  assert.equal(b.allowed('brightdata'), false);
  assert.equal(b.allowed('brightdata'), false);
  assert.equal(b.used('brightdata'), 2);
  // The other lane is unaffected.
  assert.equal(b.allowed('rayobyte'), true);
  assert.equal(b.used('rayobyte'), 1);
});

test('zero cap blocks immediately', () => {
  const b = createMeteredBudget({ 'serpapi-extract': 0 });
  assert.equal(b.allowed('serpapi-extract'), false);
  assert.equal(b.used('serpapi-extract'), 0);
});

test('budgets are independent per instance', () => {
  const a = createMeteredBudget({ brightdata: 1 });
  const b = createMeteredBudget({ brightdata: 1 });
  assert.equal(a.allowed('brightdata'), true);
  assert.equal(a.allowed('brightdata'), false);
  assert.equal(b.allowed('brightdata'), true);
});

test('unknown lane reports 0 used', () => {
  const b = createMeteredBudget({ brightdata: 40 });
  assert.equal(b.used('nope'), 0);
});
