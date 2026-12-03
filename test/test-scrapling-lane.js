// Scrapling lane (src/scrapling-lane.js): worker-result normalisation,
// availability detection, run cap. Pure logic — no network, no I/O
// beyond temp-dir existence checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  normalizeScraplingResult,
  hasScrapling,
  scraplingPython,
  scraplingWorkerScript,
  SCRAPLING_RUN_CAP,
} from '../src/scrapling-lane.js';
import { createMeteredBudget, laneOutcome } from '../src/lanes.js';

test('SCRAPLING_RUN_CAP defaults to 400', () => {
  assert.equal(SCRAPLING_RUN_CAP, 400);
});

test('normalizeScraplingResult: priced stays priced', () => {
  const r = normalizeScraplingResult({ asin: 'B0CQ316R5M', priceEgp: 9252, blocked: false, unavailable: false, error: null, matched: 'apex-pricetopay-label', source: 'scrapling' });
  assert.equal(r.priceEgp, 9252);
  assert.equal(r.source, 'scrapling');
  assert.equal(laneOutcome(r), 'priced');
});

test('normalizeScraplingResult: blocked routes to next lane', () => {
  const r = normalizeScraplingResult({ asin: 'B0CQ316R5M', priceEgp: null, blocked: true, unavailable: false, error: 'blocked', matched: null, source: 'scrapling' });
  assert.equal(r.blocked, true);
  assert.equal(laneOutcome(r), 'try-next');
});

test('normalizeScraplingResult: unavailable is final', () => {
  const r = normalizeScraplingResult({ asin: 'B0CJGMSPHG', priceEgp: null, blocked: false, unavailable: true, error: null, matched: null, source: 'scrapling' });
  assert.equal(r.unavailable, true);
  assert.equal(laneOutcome(r), 'unavailable');
});

test('normalizeScraplingResult: no-price routes to next lane', () => {
  const r = normalizeScraplingResult({ asin: 'B0GFBV5ZPH', priceEgp: null, blocked: false, unavailable: false, error: 'selling price not found in page', matched: null, source: 'scrapling' });
  assert.equal(laneOutcome(r), 'try-next');
});

test('normalizeScraplingResult: garbage input becomes an error result, never a price', () => {
  const r = normalizeScraplingResult({ priceEgp: 'not-a-number', blocked: 'yes' });
  assert.equal(r.priceEgp, null);
  assert.equal(r.blocked, true);
  assert.equal(r.source, 'scrapling');
  const r2 = normalizeScraplingResult(null);
  assert.equal(r2.priceEgp, null);
  assert.equal(r2.error, 'scrapling: bad worker response');
  assert.equal(laneOutcome(r2), 'try-next');
});

test('normalizeScraplingResult: source is forced to scrapling', () => {
  const r = normalizeScraplingResult({ priceEgp: 100, source: 'direct' });
  assert.equal(r.source, 'scrapling');
});

test('hasScrapling: false when the venv python is missing', () => {
  const prev = process.env.SCRAPLING_PYTHON;
  process.env.SCRAPLING_PYTHON = '/nonexistent/scrapling-venv/bin/python';
  try {
    assert.equal(hasScrapling(), false);
  } finally {
    if (prev === undefined) delete process.env.SCRAPLING_PYTHON;
    else process.env.SCRAPLING_PYTHON = prev;
  }
});

test('hasScrapling: true when python + worker script both exist', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'scrapling-test-'));
  const fakePython = path.join(dir, 'python');
  writeFileSync(fakePython, '#!/bin/sh\n');
  const prevPy = process.env.SCRAPLING_PYTHON;
  process.env.SCRAPLING_PYTHON = fakePython;
  try {
    assert.equal(scraplingPython(), fakePython);
    // The real worker script exists in the repo.
    assert.equal(scraplingWorkerScript().endsWith('scripts/scrapling-worker.py'), true);
    assert.equal(hasScrapling(), true);
  } finally {
    if (prevPy === undefined) delete process.env.SCRAPLING_PYTHON;
    else process.env.SCRAPLING_PYTHON = prevPy;
  }
});

test('scrapling budget: capped per run like the other metered lanes', () => {
  const b = createMeteredBudget({ scrapling: 2, brightdata: 5 });
  assert.equal(b.allowed('scrapling'), true);
  assert.equal(b.allowed('scrapling'), true);
  assert.equal(b.allowed('scrapling'), false);
  assert.equal(b.used('scrapling'), 2);
  assert.equal(b.allowed('brightdata'), true);
});
