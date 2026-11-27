// Tests for the SerpApi Extract lane (src/serpapi-extract.js):
// Markdown price parsing (most-frequent EGP amount) and the
// credential guard. No network — the live path is verified separately
// against amazon.eg (2026-11-27: HTTP 200, EGP 19,500.00, exact
// baseline match, 1 search).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseExtractMarkdown,
  fetchPriceViaSerpApiExtract,
} from '../src/serpapi-extract.js';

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

test('parses the selling price as the most frequent EGP amount', () => {
  const md = [
    '| EGP19,500.00 | | EGP26 delivery',
    '| Only 4 left in stock - order soon. | | EGP EGP 19,500.00 () Includes VAT.',
    '| EGP 19,500.00 | | Buy with installments and pay EGP 541.67 for 36 months',
    '| EGP 19,500.00 |',
  ].join('\n');
  const r = parseExtractMarkdown(md);
  assert.equal(r.priceEgp, 19500);
  assert.equal(r.blocked, false);
  assert.equal(r.unavailable, false);
  assert.equal(r.matched, 'extract-markdown.most-frequent');
});

test('single price still parses (no frequency contest)', () => {
  const r = parseExtractMarkdown('| Price: EGP 11,499.00 |');
  assert.equal(r.priceEgp, 11499);
});

test('ties break toward the first occurrence', () => {
  const r = parseExtractMarkdown('EGP 1,000.00 then EGP 2,000.00');
  assert.equal(r.priceEgp, 1000);
});

test('flags a robot-check page as blocked', () => {
  const r = parseExtractMarkdown('Sorry! robot check — please verify you are human');
  assert.equal(r.blocked, true);
  assert.equal(r.priceEgp, null);
  assert.equal(r.error, 'blocked');
});

test('flags out-of-stock as unavailable', () => {
  const r = parseExtractMarkdown('Zanussi Cooker\nCurrently unavailable\nWe don\'t know when this will be back.');
  assert.equal(r.unavailable, true);
  assert.equal(r.blocked, false);
  assert.equal(r.error, null);
});

test('reports no-price when the markdown has no EGP amount', () => {
  const r = parseExtractMarkdown('# Some product\nNo price here.');
  assert.equal(r.priceEgp, null);
  assert.equal(r.error, 'selling price not found in page');
});

test('fetchPriceViaSerpApiExtract returns null without a key', async () => {
  await withEnv({ SERPAPI_API_KEY: undefined }, async () => {
    assert.equal(
      await fetchPriceViaSerpApiExtract({ amazonUrl: 'https://www.amazon.eg/dp/B0971GRKGP' }),
      null,
    );
  });
});

test('fetchPriceViaSerpApiExtract reports no-ASIN without any network', async () => {
  await withEnv({ SERPAPI_API_KEY: 'k' }, async () => {
    const r = await fetchPriceViaSerpApiExtract({ amazonUrl: 'https://www.amazon.eg/dp/' });
    assert.equal(r.error, 'no ASIN in amazonUrl');
    assert.equal(r.source, 'serpapi-extract');
  });
});
