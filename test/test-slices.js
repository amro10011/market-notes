// Slice boundaries: positional, stable when appending at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getSlice } from '../src/config.js';

const list = Array.from({ length: 2500 }, (_, i) => ({ id: `p${i}` }));

test('slice 0 holds products 0-999', () => {
  const s = getSlice(list, 0, 1000);
  assert.equal(s.length, 1000);
  assert.equal(s[0].id, 'p0');
  assert.equal(s[999].id, 'p999');
});

test('slice 2 holds products 2000-2499 (partial)', () => {
  const s = getSlice(list, 2, 1000);
  assert.equal(s.length, 500);
  assert.equal(s[0].id, 'p2000');
});

test('slice 3 is empty below 3,000 products', () => {
  assert.equal(getSlice(list, 3, 1000).length, 0);
});

test('appending keeps existing slice boundaries', () => {
  const grown = [...list, { id: 'p2500' }];
  assert.equal(getSlice(grown, 0, 1000)[999].id, 'p999');
  assert.equal(getSlice(grown, 2, 1000).length, 501);
});
