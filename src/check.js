// One check cycle — FREE ONLY, no paid service.
// Usage:
//   node src/check.js                        (dry-run: no network, no writes)
//   DRY_RUN=0 node src/check.js             (live: full multi-lane check)
//   DRY_RUN=0 node src/check.js --limit 10  (live: first 10 products only)
//   DRY_RUN=0 node src/check.js --slice 2   (live: slice 2 only, 1,000 products)
//   DRY_RUN=0 node src/check.js --cross-check
//                                            (live check + AIPriceHistory
//                                             cross-check of the listed ASINs)
//
// MULTI-LANE with union coverage (verified 2026-11-27 A/B test, same 100
// ASINs at evening peak): per product, try lanes IN ORDER and take the
// first price any lane returns —
//   (a) VM direct plain fetch (src/direct-fetch.js) — 36/100 alone.
//   (b) Cloudflare Workers price API (src/worker-client.js) — 25/100
//       alone, a different egress IP. Skipped when lane (a) already
//       priced the product, so Worker quota is spent only where needed.
//   (c) ScrapingAnt free tier (src/scrapingant.js) — 10,000 credits/mo.
//       OUT OF THE SWEEP (conservation, 2026-11-27): its free plan
//       422s amazon.eg on every call, so it can never price — calling
//       it per product would burn credits for nothing. Still listed in
//       verifyDrop (rare drop candidates only).
//   (d) Bright Data Web Unlocker (src/brightdata.js) — 5,000 req/mo,
//       residential IPs. Capped at 5 calls per run (conservation,
//       cut 20 → 5 on 2026-12-02 by Amr to stretch the balance).
//   (e) Rayobyte Scraping API, ex-ScrapingRobot (src/scrapingrobot.js)
//       — 5,000 scrapes/mo trial ($9.00). VERIFIED 2026-11-27: token
//       valid (balance $9.00, 4,993 left), Bing fetch works, but
//       amazon.eg returns its 404 page to this service's exits on
//       every /dp/ fetch (2 ASINs, GET + POST + headers, Web Unblocker
//       too). GATED OFF by default (SCRAPINGROBOT_ENABLED=1 re-enables
//       it) so the sweep never burns scrapes on guaranteed 404s.
//   (f) SerpApi Amazon Product API (src/serpapi.js) — 100 searches/mo,
//       VERIFIER ONLY, never a bulk lane: it is the first verifier in
//       verifyDrop (a structured price from SerpApi's own fetch), and
//       is never called per-product in the main sweep.
//   (g) Rayobyte residential proxy (src/rayobyte-proxy.js) — Amr's own
//       account, free bandwidth, metered per megabyte (~250 KB/page).
//       Surgical only: fallback after (c)–(e), and second verifier in
//       verifyDrop (after SerpApi). VERIFIED LIVE 2026-11-27: HTTP 200,
//       EGP 19,500.00 exact baseline match via a ZA residential IP.
//       Needs "Other TCP connections" ON in muse.ai Settings →
//       Permissions (first connection asks Amr for approval once).
//   (h) SerpApi Extract API (src/serpapi-extract.js) — same 100/month
//       budget as (f), shared ledger. Fetches any URL and returns the
//       page as Markdown (~16 KB); rescues products where (f) returns
//       no price. VERIFY-ONLY (conservation, 2026-11-27): it is the
//       2nd verifier in verifyDrop, NOT a bulk-sweep lane — 100/month
//       cannot survive bulk use. VERIFIED LIVE 2026-11-27: HTTP 200 in
//       3.57 s, EGP 19,500.00 exact baseline match, 1 search.
//   (i) Scrapling (src/scrapling-lane.js + scripts/scrapling-worker.py)
//       — free, persistent-session fetch of amazon.eg product pages.
//       Added 2026-12-02 (Amr) after the trials above; first fallback
//       after the Worker, before Bright Data, so it saves metered
//       credits when it prices. Needs the scrapling venv
//       (~/workspace/scrapling-venv) — on machines without it the lane
//       is skipped silently, like a lane with no key. The worker
//       primes its session with a few known product pages at startup:
//       a fresh session's first 1-3 product pages come back as a
//       ~300 KB "light" page with NO price anywhere, then the session
//       serves full pages. VERIFIED LIVE 2026-12-02: 5/5 product pages
//       priced through the worker (184.99 / 279 / 1071.01 / 809 / 5949
//       EGP, all exact matches to recorded prices).
// Lanes (c)–(e) are skipped silently when their key is not set; lane
// (e) is additionally gated off by default (see src/scrapingrobot.js
// — Amazon 404s its exits, verified 2026-11-27). Lanes (d)–(e) are residential: they are also used to VERIFY a suspected
// 30%+ drop before an alert is emitted (a second, residential reading
// replaces the candidate price when it returns one; when verification
// fails the candidate is kept and the 15-min sweeper re-verifies live
// before anything reaches Amr). SerpApi (f) verifies drops the same
// way and is tried first because its answer is structured, not scraped.
// CONSERVATION (Amr, 2026-11-27; Bright Data 20 → 5 on 2026-12-02):
// metered lanes are capped per run (Bright Data 5, Rayobyte 20 — see
// meteredBudget below) and SerpApi Extract is verify-only, so the
// limited budgets last the month.
// Union across the datacenter lanes measured 84/100 at peak (vs 36 for
// the best single lane). curl_cffi on its own was NOT used: one-shot
// curl_cffi fetches scored 33/100 on the VM and 32/100 on GitHub
// Actions — no better than plain fetch on amazon.eg, where the gate is
// IP / request-density, not TLS. BUT Scrapling's FetcherSession
// (persistent session + stealthy headers + egress proxy + 1.5 s pacing)
// scored 10/10 search pages and 25/25 product pages in trials on
// 2026-12-02 — the SESSION (cookies) is the difference, not TLS. So
// Scrapling is lane (i) below: a persistent Python worker
// (scripts/scrapling-worker.py) that the checker talks to over stdio.
// It runs as the FIRST fallback after the Worker, before the metered
// lanes, capped per run (SCRAPLING_RUN_CAP, default 400) to bound run
// time, not credits — it is free.
//
// Unavailable is FINAL from any lane: the page loaded and says the item
// is out of stock — do not waste the next lane on it (all arms agreed
// on unavailable in the A/B test). Blocked / no-price / transport error
// moves to the next lane.
//
// PRIORITY BUCKETS: hot products are checked first in every run —
// products flagged priority:'hot' in config/products.json (the 71 seed
// cookers) plus any product whose current price is below its baseline
// with a reading in the last 7 days. Everything else runs oldest-first.
// Baseline = actual selling price recorded on the FIRST pull, never
// Amazon's list / was price. Alert at >=30% below baseline; alerts go
// to data/alerts-outbox.json for Muse to forward on WhatsApp. The
// history entry records which lane priced the product (`lane` field).
// Products are checked oldest-first (by lastCheckedAt, never-checked
// first), so a cut-short run is resumed by the next run. The store is
// saved incrementally every 100 products.
import { loadSettings, loadProducts, loadSlices, getSlice } from './config.js';
import { loadStore, saveStore, recordPrice } from './store.js';
import { fetchPriceViaDirect, asinOf } from './direct-fetch.js';
import { fetchPriceViaWorker } from './worker-client.js';
import { fetchPriceViaScrapingAnt, hasKey as hasScrapingAntKey } from './scrapingant.js';
import { fetchPriceViaBrightData, hasKey as hasBrightDataKey } from './brightdata.js';
import { fetchPriceViaScrapingRobot, hasKey as hasScrapingRobotKey } from './scrapingrobot.js';
import { fetchPriceViaSerpApi, hasKey as hasSerpApiKey } from './serpapi.js';
import { fetchPriceViaSerpApiExtract } from './serpapi-extract.js';
import { fetchPriceViaRayobyteProxy, hasProxyCreds } from './rayobyte-proxy.js';
import { fetchPriceViaScrapling, hasScrapling, shutdownScrapling, SCRAPLING_RUN_CAP } from './scrapling-lane.js';
import { fetchPriceHistory, hasKey as hasAiphKey } from './aipricehistory.js';
import { normalizeWorkerResult, normalizeScrapingAntResult, laneOutcome, createMeteredBudget } from './lanes.js';
import { shouldAlert, dropPct, ALERT_THRESHOLD_PCT } from './pricing.js';
import { emitAlert } from './alerts.js';

const dryRun = process.env.DRY_RUN !== '0';
const argv = process.argv.slice(2);
const crossCheck = argv.includes('--cross-check');

function flagValue(name) {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) return null;
  const n = Number(argv[i + 1]);
  return Number.isFinite(n) ? n : null;
}
const limit = flagValue('--limit');
const sliceIndex = flagValue('--slice');

const settings = loadSettings();
const store = loadStore();
let allProducts = loadProducts();
const slices = loadSlices();
const sliceSize = slices.size || settings.slices?.size || 1000;

let sliceDesc = 'full list';
if (sliceIndex !== null) {
  if (sliceIndex < 0 || sliceIndex >= (slices.count || 4)) {
    console.error(`Usage error: --slice must be 0-${(slices.count || 4) - 1}`);
    process.exit(2);
  }
  allProducts = getSlice(allProducts, sliceIndex, sliceSize);
  sliceDesc = `slice ${sliceIndex} (products ${sliceIndex * sliceSize}-${(sliceIndex + 1) * sliceSize - 1})`;
}

// Priority buckets: hot first, then oldest-first. Hot = flagged
// priority:'hot' in the product list, or a live drop below baseline
// with a reading in the last 7 days (a product that just dropped is
// worth watching closely until it recovers or the drop is confirmed).
const HOT_WINDOW_MS = 7 * 24 * 3600 * 1000;
function isHot(product) {
  if (product.priority === 'hot') return true;
  const rec = store.products[product.id];
  if (!rec || rec.baselineEgp == null || rec.currentEgp == null) return false;
  if (rec.currentEgp >= rec.baselineEgp) return false;
  const last = Date.parse(rec.lastCheckedAt || '');
  return Number.isFinite(last) && Date.now() - last <= HOT_WINDOW_MS;
}
const products = [...allProducts].sort((a, b) => {
  const ha = isHot(a) ? 0 : 1;
  const hb = isHot(b) ? 0 : 1;
  if (ha !== hb) return ha - hb;
  const ta = store.products[a.id]?.lastCheckedAt || '';
  const tb = store.products[b.id]?.lastCheckedAt || '';
  return ta < tb ? -1 : ta > tb ? 1 : 0;
});
const hotCount = products.filter(isHot).length;
const queue = limit !== null ? products.slice(0, limit) : products;

console.log(
  `${dryRun ? 'DRY-RUN — no network, no writes' : 'LIVE — multi-lane: direct, Worker, Scrapling, Bright Data, ScrapingRobot, Rayobyte'}: ` +
  `${queue.length} products (${sliceDesc}, ${hotCount} hot) of ${allProducts.length} in list. ` +
  `ScrapingAnt: ${hasScrapingAntKey() ? 'key set' : 'no key — skipped'}; ` +
  `Bright Data: ${hasBrightDataKey() ? 'key set' : 'no key — skipped'}; ` +
  `ScrapingRobot: ${hasScrapingRobotKey() ? 'key set' : 'no key — skipped'}; ` +
  `Rayobyte proxy: ${hasProxyCreds() ? 'creds set' : 'no creds — skipped'}; ` +
  `Scrapling: ${hasScrapling() ? 'venv ready' : 'no venv — skipped'}; ` +
  `SerpApi verifier (+Extract, shared 100/mo budget): ${hasSerpApiKey() ? 'key set' : 'no key — skipped'}; ` +
  `AIPriceHistory cross-check: ${crossCheck ? (hasAiphKey() ? 'on' : 'on but no key — skipped') : 'off'}. ` +
  `Threshold: ${ALERT_THRESHOLD_PCT}%.`,
);
if (dryRun) {
  for (const p of queue) console.log(`WOULD CHECK ${p.id}: ${p.name}`);
  console.log(`\nDry run done — ${queue.length} products queued, nothing fetched, nothing written.`);
  process.exit(0);
}

const concurrency = settings.scraper?.concurrency || 5;
const timeoutMs = settings.scraper?.timeoutMs || 30000;

let checked = 0, baselinesSet = 0, alerts = 0, errors = 0, unavailableCount = 0;
let processed = 0, verifiedDrops = 0, verificationFailed = 0;
const laneStats = {
  direct: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  worker: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  scrapling: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  scrapingant: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  brightdata: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  scrapingrobot: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  rayobyte: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  serpapi: { priced: 0, blocked: 0, noPrice: 0, error: 0 },
  'serpapi-extract': { priced: 0, blocked: 0, noPrice: 0, error: 0 },
};

// CONSERVATION (Amr, 2026-11-27 — don't burn the limited lanes):
// SerpApi Extract is verify-only (100/month shared budget cannot
// survive bulk use — one peak sweep could eat it all, leaving nothing
// to verify real drops). Bright Data (5,000/mo) and the Rayobyte proxy
// (bandwidth metered, total unknown) are capped per run. Bright Data
// was 20/run at the 3-hourly cadence (240 runs/mo: 240 × 20 = 4,800
// ≤ 5,000) — but the cadence is now 2-hourly AND GitHub runs 4 shards,
// so one cycle burned up to 100 (VM 20 + GitHub 4 × 20), ~1,200/day;
// December used 2,250 by Dec 2, leaving 2,750. Amr cut the Bright Data
// cap to 5 on 2026-12-02: max ~25/cycle, ~300/day, ~9 days to ~Dec 11;
// renewal Jan 1. (Rayobyte stays 20 — its limit is bandwidth, not a
// counted credit balance.)
// ScrapingAnt is out of the sweep entirely: its free plan 422s
// amazon.eg on every call, so it can never price. The caps count real
// calls only — a lane with no key/creds is skipped before the budget
// is touched. Scrapling is free (no credits) but capped at 400/run
// anyway: its worker is sequential (~1 fetch / 2.5 s), so 400 calls is
// ~17 min of run time. The cap bounds TIME, not money.
const BRIGHTDATA_RUN_CAP = 5;
const meteredBudget = createMeteredBudget({ brightdata: BRIGHTDATA_RUN_CAP, rayobyte: 20, scrapling: SCRAPLING_RUN_CAP });
const meteredReady = { brightdata: hasBrightDataKey(), rayobyte: hasProxyCreds(), scrapling: hasScrapling() };

function countLaneResult(lane, result) {
  const s = laneStats[lane];
  if (!s) return;
  if (result.priceEgp != null) { s.priced++; return; }
  if (result.blocked) { s.blocked++; return; }
  if (result.error === 'selling price not found in page') { s.noPrice++; return; }
  if (result.unavailable) return; // counted in unavailableCount, not as a failure
  s.error++;
}

function markUnavailable(product) {
  unavailableCount++;
  const now = new Date().toISOString();
  const rec = store.products[product.id] ?? (store.products[product.id] = { history: [] });
  Object.assign(rec, { id: product.id, name: product.name, amazonUrl: product.amazonUrl, status: 'unavailable', lastUnavailableAt: now, lastCheckedAt: now });
}

// Residential verification of a suspected 30%+ drop, BEFORE an alert is
// emitted. Tries SerpApi first (structured price, 100 searches/month
// budget — drop candidates are rare), then SerpApi Extract (same shared
// budget, only reached when the Product API fails), then Rayobyte (the
// only working residential lane; metered ~250 KB/call), then Bright
// Data, ScrapingRobot and ScrapingAnt (skipping any lane already tried
// for this product).
// Returns:
//   {priceEgp, source} — a second residential reading; use it instead.
//   {unavailable:true} — the verifier says out of stock; no alert.
//   null — no verifier available, or all failed; keep the candidate.
// SERPAPI RATIONING (Amr 2026-12-03 «وفّر» — quota 250/mo ran out in 3
// days): when the same product at the same price was already alerted,
// the SerpApi + Extract verifiers are skipped (they are the metered
// lanes) and verification falls back to Rayobyte / Bright Data. SerpApi
// is spent only on NEW drops. Repeats are still sent (Amr: repeats OK),
// only verified through the unmetered lanes.
async function verifyDrop(product, triedLanes, skipMetered = false) {
  const verifiers = [
    ['serpapi', fetchPriceViaSerpApi],
    ['serpapi-extract', fetchPriceViaSerpApiExtract],
    ['rayobyte', fetchPriceViaRayobyteProxy],
    ['brightdata', fetchPriceViaBrightData],
    ['scrapingrobot', fetchPriceViaScrapingRobot],
    ['scrapingant', fetchPriceViaScrapingAnt],
  ];
  for (const [name, fn] of verifiers) {
    if (skipMetered && (name === 'serpapi' || name === 'serpapi-extract')) continue;
    if (triedLanes.has(name)) continue;
    const r = await fn(product);
    if (!r) continue; // no key — skipped silently
    const s = name === 'scrapingant' ? normalizeScrapingAntResult(r) : r;
    countLaneResult(name, s);
    if (s.priceEgp != null) return { priceEgp: s.priceEgp, source: name };
    if (s.unavailable) return { unavailable: true };
  }
  return null;
}

async function checkOne(product) {
  const triedLanes = new Set();
  const trail = [];

  // Lane (a): VM direct plain fetch.
  let result = await fetchPriceViaDirect(product, { timeoutMs });
  triedLanes.add('direct');
  countLaneResult('direct', result);
  trail.push(`direct: ${result.error || 'blocked'}`);

  // Lane (b): Cloudflare Worker — only when direct did not price the
  // product and did not prove it unavailable.
  if (laneOutcome(result) === 'try-next') {
    result = normalizeWorkerResult(await fetchPriceViaWorker(product, { timeoutMs }));
    triedLanes.add('worker');
    countLaneResult('worker', result);
    trail.push(`worker: ${result.error || 'blocked'}`);
  }

  // Unavailable is final from either lane — record it, do not try the
  // next lane.
  if (laneOutcome(result) === 'unavailable') {
    markUnavailable(product);
    console.log(`UNAVAILABLE ${product.id}: currently unavailable on amazon.eg — no price exists right now (not an error)`);
    return;
  }

  // Fallbacks only: Scrapling first (free, capped per run for TIME —
  // see header), then Bright Data, ScrapingRobot (gated off by
  // default — returns null, spends nothing), Rayobyte proxy. Each only
  // when all previous lanes failed, and only inside its per-run cap
  // (see CONSERVATION above). SerpApi Extract is verify-only and
  // ScrapingAnt is out of the sweep (domain-blocked on free).
  if (laneOutcome(result) === 'try-next') {
    const fallbacks = [
      ['scrapling', fetchPriceViaScrapling, (r) => r],
      ['brightdata', fetchPriceViaBrightData, (r) => r],
      ['scrapingrobot', fetchPriceViaScrapingRobot, (r) => r],
      ['rayobyte', fetchPriceViaRayobyteProxy, (r) => r],
    ];
    for (const [name, fn, normalize] of fallbacks) {
      if (laneOutcome(result) !== 'try-next') break;
      if (meteredReady[name] === false) continue; // no key/creds — module would return null
      if (!meteredBudget.allowed(name)) { trail.push(`${name}: run cap reached, skipped`); continue; }
      const fb = await fn(product);
      if (!fb) continue; // no key — skipped silently
      const s = normalize(fb);
      triedLanes.add(name);
      countLaneResult(name, s);
      trail.push(`${name}: ${s.error || 'blocked'}`);
      if (laneOutcome(s) === 'priced') {
        console.log(`FALLBACK PRICED ${product.id}: ${s.priceEgp} EGP via ${name} (${trail.join('; ')})`);
      } else if (laneOutcome(s) === 'unavailable') {
        markUnavailable(product);
        console.log(`UNAVAILABLE ${product.id}: confirmed out of stock via ${name} fallback`);
        return;
      }
      result = s;
    }
  }

  if (result.priceEgp == null) {
    errors++;
    console.log(`ERROR ${product.id}: ${trail.join('; ')}`);
    return;
  }

  let priceEgp = result.priceEgp;
  let source = result.source;
  const before = store.products[product.id];
  const hadBaseline = before?.baselineEgp != null;

  // Residential verification of an alert candidate: a 30%+ drop is only
  // emitted after a second, residential reading confirms the price.
  // If verification returns a price, it replaces the candidate; if it
  // says unavailable, there is no deal; if it fails, the candidate is
  // kept (the 15-min sweeper live-verifies before anything reaches Amr).
  if (hadBaseline && shouldAlert(before.baselineEgp, priceEgp)) {
    // Already alerted at this exact price? Skip the metered SerpApi
    // verifiers (rationing — see verifyDrop); the unmetered lanes
    // still verify, so a price change is caught as a new alert.
    const alreadyAlertedAtPrice = store.alerts.some((a) => a.productId === product.id && a.currentEgp === priceEgp);
    if (alreadyAlertedAtPrice) console.log(`SERPAPI SKIP ${product.id}: already alerted at ${priceEgp} EGP — verifying via unmetered lanes only`);
    const verified = await verifyDrop(product, triedLanes, alreadyAlertedAtPrice);
    if (verified?.unavailable) {
      markUnavailable(product);
      console.log(`UNAVAILABLE ${product.id}: residential verification says out of stock — no alert`);
      return;
    }
    if (verified?.priceEgp != null) {
      verifiedDrops++;
      console.log(`VERIFIED DROP ${product.id}: candidate ${priceEgp} EGP [${source}] → verified ${verified.priceEgp} EGP via ${verified.source}`);
      priceEgp = verified.priceEgp;
      source = verified.source;
    } else {
      verificationFailed++;
      console.log(`VERIFY SKIP ${product.id}: no residential verifier available/answering — keeping candidate ${priceEgp} EGP [${source}] (sweeper will verify)`);
    }
  }

  checked++;
  const wasUnavailable = before?.status === 'unavailable';
  const rec = recordPrice(store, product.id, priceEgp, source);
  if (wasUnavailable) {
    delete rec.status; delete rec.lastUnavailableAt;
    console.log(`BACK IN STOCK ${product.id}: ${priceEgp} EGP (was unavailable)`);
  }
  Object.assign(rec, { id: product.id, name: product.name, burners: product.burners ?? null, type: product.type ?? null, categoryId: product.categoryId ?? null, amazonUrl: product.amazonUrl });
  if (!hadBaseline) { baselinesSet++; console.log(`BASELINE SET ${product.id}: ${priceEgp} EGP (first pull)`); }
  const drop = dropPct(rec.baselineEgp, rec.currentEgp);
  console.log(`${product.id}: baseline ${rec.baselineEgp} → current ${rec.currentEgp} EGP, drop ${drop?.toFixed(1)}% [lane: ${source}]`);
  const alreadyAlerted = store.alerts.some((a) => a.productId === product.id && a.currentEgp === rec.currentEgp);
  if (shouldAlert(rec.baselineEgp, rec.currentEgp) && !alreadyAlerted) {
    const alert = emitAlert(product, rec.baselineEgp, rec.currentEgp);
    store.alerts.push(alert);
    alerts++;
    console.log(`  🚨 ALERT (WhatsApp outbox): drop ${alert.dropPct}%`);
  }
}

// Worker pool: concurrency N, oldest-first queue (hot products first).
let next = 0;
async function worker() {
  while (next < queue.length) {
    const product = queue[next++];
    // Polite pacing: a short delay between requests from each worker keeps
    // the burst rate low (Amazon flags bursts even from Cloudflare egress
    // IPs — measured 2026-11-27 evening: 0% blocked at 17:00, ~80% at
    // 17:50 with no delay). 500 ms/worker still prices 4,000 products in
    // ~10 min at concurrency 5.
    const delayMs = settings.scraper?.delayBetweenRequestsMs ?? 500;
    await checkOne(product);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    processed++;
    if (processed % 100 === 0) {
      saveStore(store);
      console.log(`… progress saved: ${processed}/${queue.length} products processed.`);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));

// Stop the Scrapling worker (it exits on stdin EOF anyway if the run
// is killed, but a clean shutdown is cheaper than a SIGKILL).
await shutdownScrapling();

saveStore(store);
const fmt = (s) => `priced ${s.priced}, blocked ${s.blocked}, no-price ${s.noPrice}, errors ${s.error}`;
console.log(
  `\nCycle done (${sliceDesc}; LIVE — multi-lane: direct + Worker + Scrapling + Bright Data + ScrapingRobot + Rayobyte; SerpApi + Extract verify drops only). ` +
  `Checked ${checked}, baselines set ${baselinesSet}, alerts ${alerts}, ` +
  `errors ${errors}, unavailable ${unavailableCount}. ` +
  `Metered used this run: Bright Data ${meteredBudget.used('brightdata')}/${BRIGHTDATA_RUN_CAP}; Rayobyte ${meteredBudget.used('rayobyte')}/20; Scrapling ${meteredBudget.used('scrapling')}/${SCRAPLING_RUN_CAP}. ` +
  `Direct [${fmt(laneStats.direct)}]; Worker [${fmt(laneStats.worker)}]; Scrapling [${fmt(laneStats.scrapling)}]; ` +
  `ScrapingAnt [${fmt(laneStats.scrapingant)}]; Bright Data [${fmt(laneStats.brightdata)}]; ` +
  `ScrapingRobot [${fmt(laneStats.scrapingrobot)}]; Rayobyte [${fmt(laneStats.rayobyte)}]; SerpApi verifier [${fmt(laneStats.serpapi)}]; SerpApi Extract [${fmt(laneStats['serpapi-extract'])}]. ` +
  `Drop verifications: ${verifiedDrops} confirmed, ${verificationFailed} unverified-kept. ` +
  `Threshold: ${ALERT_THRESHOLD_PCT}%.`,
);

// --cross-check: AIPriceHistory as an independent second source for the
// listed ASINs only. Read-only comparison — it never writes prices,
// baselines or alerts. Skipped silently without AIPH_API_KEY.
if (crossCheck) {
  const list = (settings.crossCheck?.aiPriceHistoryAsins || []).slice(0, 100);
  console.log(`\nCross-check: ${list.length} ASINs listed (AIPriceHistory, ~daily freshness).`);
  if (list.length === 0) {
    console.log('Cross-check list is empty — add ASINs to settings.crossCheck.aiPriceHistoryAsins.');
  } else if (!hasAiphKey()) {
    console.log('Cross-check skipped — no AIPH_API_KEY set.');
  } else {
    const byAsin = new Map(allProducts.map((p) => [asinOf(p), p]).filter(([a]) => a));
    let agree = 0, mismatch = 0, unknown = 0;
    for (const asin of list) {
      const product = byAsin.get(asin);
      const ours = product ? store.products[product.id]?.currentEgp : null;
      const h = await fetchPriceHistory(asin);
      if (!h || h.error) {
        unknown++;
        console.log(`CROSS-CHECK ${asin}: aipricehistory unavailable (${h?.error || 'no key'}) — ours ${ours ?? 'n/a'} EGP`);
        continue;
      }
      if (ours == null) {
        unknown++;
        console.log(`CROSS-CHECK ${asin}: ours n/a — aipricehistory ${h.priceEgp ?? 'n/a'} EGP`);
        continue;
      }
      if (h.priceEgp === ours) {
        agree++;
        console.log(`CROSS-CHECK ${asin}: AGREE ${ours} EGP`);
      } else {
        mismatch++;
        console.log(`CROSS-CHECK ${asin}: MISMATCH ours ${ours} EGP vs aipricehistory ${h.priceEgp ?? 'n/a'} EGP`);
      }
    }
    console.log(`Cross-check done: ${agree} agree, ${mismatch} mismatch, ${unknown} unknown.`);
  }
}
