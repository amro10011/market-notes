// JSON-file store (v1). No PostgreSQL / Redis needed.
// data/store.json: { products: {id: {…baseline, current, history[]}}, alerts: [] }
// data/alerts-outbox.json: alerts for Muse to forward to WhatsApp (in the Muse chat).
// Same shape as the original amazon-eg-tracker store, so the two projects
// stay comparable product-by-product.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootDir } from './config.js';

const DATA = join(rootDir(), 'data');
const STORE_FILE = join(DATA, 'store.json');
const OUTBOX_FILE = join(DATA, 'alerts-outbox.json');

export function emptyStore() {
  return { createdAt: new Date().toISOString(), products: {}, alerts: [] };
}

export function loadStore() {
  if (!existsSync(STORE_FILE)) return emptyStore();
  const store = JSON.parse(readFileSync(STORE_FILE, 'utf8'));
  // 2026-12-19 size fix (B.Tech/Jumia-proven): collapse consecutive
  // same-price history entries already in the store (keep first entry
  // of each price segment and every actual change). Baselines/current/
  // alerts untouched. Shrinks the bloated store on the next save.
  for (const rec of Object.values(store.products || {})) {
    if (!Array.isArray(rec.history) || rec.history.length < 2) continue;
    const deduped = [];
    for (const h of rec.history) {
      if (!deduped.length || deduped[deduped.length - 1].priceEgp !== h.priceEgp) deduped.push(h);
    }
    rec.history = deduped;
  }
  return store;
}

export function saveStore(store) {
  mkdirSync(DATA, { recursive: true });
  // Compact JSON (2026-12-19 size fix): pretty-printing bloated store.json.
  writeFileSync(STORE_FILE, JSON.stringify(store) + '\n', 'utf8');
  return STORE_FILE;
}

/** Set baseline ONLY on the first pull. Never overwrite it later. */
export function ensureBaseline(store, productId, sellingPriceEgp) {
  const p = store.products[productId] ?? (store.products[productId] = { history: [] });
  if (p.baselineEgp == null && sellingPriceEgp != null) {
    p.baselineEgp = sellingPriceEgp;
    p.baselineSetAt = new Date().toISOString();
    p.baselineSetFrom = 'first-pull-actual-selling-price';
  }
  return p;
}

export function recordPrice(store, productId, priceEgp, source = 'worker') {
  const p = ensureBaseline(store, productId, priceEgp);
  p.currentEgp = priceEgp;
  p.lastCheckedAt = new Date().toISOString();
  // `lane` records which lane priced the product (direct / worker /
  // scrapingant) — the union-coverage proof for the multi-lane checker.
  // History ONLY on actual price change (2026-12-19 size fix): pushing
  // every reading made history ~93% same-price duplicates.
  if (!Array.isArray(p.history)) p.history = [];
  const lastHist = p.history[p.history.length - 1];
  if (!lastHist || lastHist.priceEgp !== priceEgp) {
    p.history.push({ at: p.lastCheckedAt, priceEgp, source, lane: source });
  }
  return p;
}

export function loadOutbox() {
  if (!existsSync(OUTBOX_FILE)) return [];
  return JSON.parse(readFileSync(OUTBOX_FILE, 'utf8'));
}

export function appendOutbox(alert) {
  const outbox = loadOutbox();
  outbox.push(alert);
  mkdirSync(DATA, { recursive: true });
  writeFileSync(OUTBOX_FILE, JSON.stringify(outbox) + '\n', 'utf8');
  return OUTBOX_FILE;
}

export { STORE_FILE, OUTBOX_FILE };
