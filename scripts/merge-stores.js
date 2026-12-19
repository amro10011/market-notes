// Merge per-shard price stores (and alert outboxes) into one store.
// Used by the merge job in .github/workflows/check.yml: each matrix
// shard checks one slice and uploads its data/store.json as an artifact;
// the shards all started from the same repo store, so merging is
// per-product "newest lastCheckedAt wins" plus history union.
//
// Rules (baselines are sacred — first-pull selling price, never moved):
//   - products: per id, keep the entry with the newest lastCheckedAt.
//     Its baseline is kept as-is; if one entry has a baseline and the
//     other does not, the one WITH a baseline wins regardless of time
//     (a baseline must never be lost to a run that only saw errors).
//     Histories are unioned (dedupe by at+priceEgp, sorted by at).
//   - alerts (store.alerts): union by productId+currentEgp.
//   - createdAt: earliest.
// Outbox merge (--outbox): union of alert arrays by
// productId+currentEgp+alertedAt.
//
// Usage:
//   node scripts/merge-stores.js --out merged.json base.json shard1.json shard2.json ...
//   node scripts/merge-stores.js --outbox --out merged-outbox.json base-outbox.json shard-outbox1.json ...
// Missing input files are skipped (a shard may have no outbox when no
// alert fired). Exit 0 with an empty store/outbox when no inputs exist.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function emptyStore() {
  return { createdAt: new Date().toISOString(), products: {}, alerts: [] };
}

function readJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function mergeHistory(a, b) {
  const seen = new Map();
  for (const h of [...(a || []), ...(b || [])]) {
    if (!h || h.at == null) continue;
    seen.set(`${h.at}|${h.priceEgp}`, h);
  }
  const sorted = [...seen.values()].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  // 2026-12-19 size fix: shard union can re-create consecutive
  // same-price entries; collapse them (keep first of each segment).
  const deduped = [];
  for (const h of sorted) {
    if (!deduped.length || deduped[deduped.length - 1].priceEgp !== h.priceEgp) deduped.push(h);
  }
  return deduped;
}

function mergeProduct(a, b) {
  if (!a) return b;
  if (!b) return a;
  const aTime = a.lastCheckedAt || '';
  const bTime = b.lastCheckedAt || '';
  const newest = bTime >= aTime ? b : a;
  const oldest = newest === a ? b : a;
  const merged = { ...newest };
  // Baseline: the EARLIEST first-pull baseline wins; a baseline is
  // never lost to a run that only saw errors, and never overwritten
  // by a later re-pull.
  if (oldest.baselineEgp != null) {
    if (merged.baselineEgp == null
      || (oldest.baselineSetAt && (!merged.baselineSetAt || oldest.baselineSetAt < merged.baselineSetAt))) {
      merged.baselineEgp = oldest.baselineEgp;
      merged.baselineSetAt = oldest.baselineSetAt;
      merged.baselineSetFrom = oldest.baselineSetFrom;
    }
  }
  merged.history = mergeHistory(a.history, b.history);
  // Availability follows the newest record: if the newest run priced
  // the product, a stale unavailable flag from the older record is
  // cleared (back in stock).
  if (!newest.status) {
    delete merged.status;
    delete merged.lastUnavailableAt;
  }
  return merged;
}

function mergeAlerts(a, b) {
  const seen = new Map();
  for (const alert of [...(a || []), ...(b || [])]) {
    if (!alert) continue;
    seen.set(`${alert.productId}|${alert.currentEgp}`, alert);
  }
  return [...seen.values()];
}

export function mergeStores(stores) {
  const out = emptyStore();
  let first = true;
  for (const s of stores) {
    if (!s) continue;
    if (first || (s.createdAt && s.createdAt < out.createdAt)) out.createdAt = s.createdAt || out.createdAt;
    first = false;
    for (const [id, rec] of Object.entries(s.products || {})) {
      out.products[id] = mergeProduct(out.products[id], rec);
    }
    out.alerts = mergeAlerts(out.alerts, s.alerts);
  }
  // Final dedupe pass (2026-12-19 size fix): also covers products that
  // came from a single input and never went through mergeHistory.
  for (const rec of Object.values(out.products)) {
    if (!Array.isArray(rec.history) || rec.history.length < 2) continue;
    const deduped = [];
    for (const h of rec.history) {
      if (!deduped.length || deduped[deduped.length - 1].priceEgp !== h.priceEgp) deduped.push(h);
    }
    rec.history = deduped;
  }
  return out;
}

export function mergeOutboxes(outboxes) {
  const seen = new Map();
  for (const list of outboxes) {
    if (!Array.isArray(list)) continue;
    for (const alert of list) {
      if (!alert) continue;
      seen.set(`${alert.productId}|${alert.currentEgp}|${alert.alertedAt || ''}`, alert);
    }
  }
  return [...seen.values()];
}

// CLI
const argv = process.argv.slice(2);
if (import.meta.url === `file://${process.argv[1]}`) {
  const outboxMode = argv.includes('--outbox');
  const outIdx = argv.indexOf('--out');
  const outFile = outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : null;
  // Positional args are the input files. NOTE: the base input may be
  // the same path as --out (merge in place) — it must stay in the
  // inputs, because all inputs are read before the output is written.
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--outbox') continue;
    if (argv[i] === '--out') { i++; continue; }
    inputs.push(argv[i]);
  }
  const loaded = inputs.map(readJson).filter(Boolean);
  const merged = outboxMode ? mergeOutboxes(loaded) : mergeStores(loaded);
  if (outFile) {
    mkdirSync(dirname(outFile) || '.', { recursive: true });
    writeFileSync(outFile, JSON.stringify(merged) + '\n', 'utf8'); // compact (2026-12-19 size fix)
    console.log(`merged ${loaded.length} file(s) -> ${outFile}`);
  } else {
    console.log(JSON.stringify(merged, null, 2));
  }
}
