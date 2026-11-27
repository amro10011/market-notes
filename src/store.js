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
  return JSON.parse(readFileSync(STORE_FILE, 'utf8'));
}

export function saveStore(store) {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(STORE_FILE, JSON.stringify(store, null, 2) + '\n', 'utf8');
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
  p.history.push({ at: p.lastCheckedAt, priceEgp, source, lane: source });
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
  writeFileSync(OUTBOX_FILE, JSON.stringify(outbox, null, 2) + '\n', 'utf8');
  return OUTBOX_FILE;
}

export { STORE_FILE, OUTBOX_FILE };
