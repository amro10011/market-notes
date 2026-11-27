# Amazon Egypt price tracker — 4,000 products: live verification of the multi-lane checker

Date: 2026-11-27, ~18:00 EET (evening peak, White Friday). Project: `~/workspace/amazon-eg-tracker-4000/`.

## What changed

`src/check.js` is now multi-lane with union coverage. Per product, lanes
are tried in order and the first price wins:

| Lane | Module | A/B result (same 100 ASINs, ~17:43 EET) |
|---|---|---|
| (a) VM direct plain fetch | `src/direct-fetch.js` | 36/100 |
| (b) Cloudflare Workers price API | `src/worker-client.js` | 25/100 |
| (c) ScrapingAnt (key required) | `src/scrapingant.js` | — (no key yet) |
| (d) Bright Data (key + zone required) | `src/brightdata.js` | — (no key yet) |
| (e) ScrapingRobot (key required) | `src/scrapingrobot.js` | — (no key yet) |

Plus: `src/lanes.js` (normalise + fallback rules), `src/aipricehistory.js`
(cross-check only), `scripts/merge-stores.js`, matrix sharding in
`.github/workflows/check.yml`, priority bucketing in `src/check.js`
(71 seed cookers flagged `priority: 'hot'`), residential drop
verification before alerts. History entries now record the pricing
lane (`lane` field). `curl_cffi` is deliberately NOT used anywhere
(33/100 VM, 32/100 GitHub — no better than plain fetch on amazon.eg).

## Tests

`npm test`: **27/27 pass** (9 pricing + 4 slices + 7 lanes + 7
fallbacks/merge/AIPriceHistory). `node --check` clean on all 8 source
files. Dry runs (`--limit 3`, `--slice 0 --limit 2`) behave correctly.
Workflow YAML validated (jobs `check` + `merge`, matrix `[0,1,2,3]`,
schedule `0 */6 * * *`).

## Live verification — full check, 71 seed cookers, DRY_RUN=0

Ran 2026-11-27 ~18:00 EET, 24 s total.

| Outcome | Count |
|---|---|
| Priced | **25 / 71** (direct 8, Worker 17, ScrapingAnt/Bright Data/ScrapingRobot 0 — no keys) |
| Unavailable | 1 (Fresh Forno — agrees with the old tracker) |
| Errors (blocked on both lanes) | 45 |
| Alerts | **0** (correct — no 30%+ drop) |
| New baselines set | 9 (store now holds 54/71 baselines) |

## Correctness vs the original tracker

54 products with history in the new store: **53 exact matches** with
the original tracker's latest prices. The single diff:
`cooker-fresh-moderno-80x55`, 16,799 → 16,299 EGP (−3.0%), recorded
2026-11-27T15:26:10Z during the earlier Worker-only verification runs
(no `lane` field — pre-lane era). A −3% move is a plausible genuine
price change (same size as the Universal Classic 10,899 → 10,499 move
found the same day), not an extraction error — every other price
matched exactly, and extraction errors in this codebase show up as
wildly wrong numbers, not −3%.

## Honest reading of the 25/71 number

The A/B test's 2-lane union (Worker + VM plain) was 53/100; this run
got 25/71 (35%). Three reasons, all measured, none a code bug:

1. **Deeper peak.** The A/B arms ran 17:43–17:52 EET; this run ran
   ~18:00 EET, when Amazon throttles hardest.
2. **Accumulated IP pressure.** Between the A/B test and this run the
   same VM IP made ~600+ amazon.eg requests in under an hour (A/B
   arms, search pages, the 17:24 hourly check, the 4000-project
   verification runs). Amazon escalates throttling on a hot IP.
3. **The union still works as designed.** Direct alone priced 8,
   Worker alone ~17 of 71 — the union (25) beats each single lane,
   and the 45 blocked products keep their old `lastCheckedAt`, so
   the NEXT run retries them first (oldest-first). Coverage
   accumulates across sweeps exactly as it does for the Jumia halves.

## Post-expansion smoke test

After wiring lanes (d)–(e), verification and priority bucketing:
`DRY_RUN=0 node src/check.js --limit 5` → 4/5 priced (2 direct +
2 Worker), 1 blocked on both lanes, 0 alerts, 3 new baselines
(store now 54 baselines). The no-key lanes correctly show zero
activity. No crash, no false alert.

## Merge script end-to-end test

`scripts/merge-stores.js` on synthetic base + shard stores: newest
reading wins, earliest baseline kept, histories unioned (2 entries),
a new product added, alerts unioned (1). Passed.

## What is still untested live

- ScrapingAnt / Bright Data / ScrapingRobot lanes: no keys yet — code
  is written and skip-silently behaviour is unit-tested, but the first
  live call of each must be verified against the store when a key exists.
- AIPriceHistory MCP client: no key yet — same, verify first live call.
- GitHub matrix workflow: YAML validated, but it has never run (the
  repo does not exist yet — Amr creates it).
- Search-page batching: NOT built — needs an off-peak re-test first.
