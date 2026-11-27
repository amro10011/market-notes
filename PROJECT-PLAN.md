# Amazon Egypt price tracker — 4,000 products: PROJECT PLAN

Private, free-only, personal non-profit tracker for Amr's own purchases.
Amazon Egypt only. WhatsApp alerts (in the Muse chat) when a product
drops **30% or more below its baseline**. No Telegram anywhere.
Muse is the project manager of this build.

**Rules (fixed):** baseline = the actual selling price recorded on the
FIRST pull — never Amazon's list / was price. Alert only at >=30% below
baseline. Lists are user-editable. Free only — no paid API, hosting or
service, no payment method. The tracker stays private (never a public
repo — that would publish the whole watchlist).

## Current state (2026-11-27 ~18:10 EET)

- Seed list: **71 gas cookers** (the original tracker's list).
- Store: **54/71 baselines** recorded; 0 alerts so far.
- The foundation is built and verified (see
  [VERIFICATION-MULTILANE-2026-11-27.md](sandbox://workspace/amazon-eg-tracker-4000/VERIFICATION-MULTILANE-2026-11-27.md)).
  No product discovery for the remaining ~3,929 products has started —
  Amr is still preparing the final category list and may add more
  categories later. **Build the foundation first; discovery after.**

## Product categories (Amr, 2026-11-27)

**INCLUDE:**
- Clothes and sneakers (ملابس وكوتشيات)
- Children's toys — bikes, scooters, toys of various kinds
  (ألعاب أطفال: عجل، سكوتر، ألعاب بأشكال مختلفة)
- Large home appliances such as TVs and fridges
  (أجهزة منزلية كبيرة: شاشات، تلاجات)
- Fragrances / perfumes (روائح)

**EXCLUDE:**
- Care & beauty (عناية وجمال)
- Mobile accessories (إكسسوارات موبايل)

Seed list stays the 71 cookers until Amr sends the final category list.

## Layer map

| # | Layer | What it does | Free limit | Status |
|---|---|---|---|---|
| a | VM direct plain fetch (`src/direct-fetch.js`) | First lane per product; plain Node fetch, Chrome headers. | None (own VM) | ✅ BUILT + verified live (36/100 in A/B; 8/71 in the 18:00 live run) |
| b | Cloudflare Workers price API (`worker.js`, `src/worker-client.js`) | Second lane, different egress IP; called only when direct fails. | 100,000 req/day | ✅ BUILT + verified live (25/100 in A/B; 17/71 in the 18:00 live run) |
| c | ScrapingAnt (`src/scrapingant.js`) | Fallback when (a)+(b) fail. | 10,000 credits/mo, no card | ⏳ BUILT — needs Amr: free account + `SCRAPINGANT_API_KEY` |
| d | Bright Data Web Unlocker (`src/brightdata.js`) | Residential fallback + drop verification. | 5,000 req/mo, no card | ⏳ BUILT — needs Amr: free account + `BRIGHTDATA_API_KEY` + `BRIGHTDATA_ZONE` (zone name from the dashboard) |
| e | ScrapingRobot (`src/scrapingrobot.js`) | Residential fallback + drop verification. | 5,000 scrapes/mo, no card | ⏳ BUILT — needs Amr: free account + `SCRAPINGROBOT_API_KEY` |
| 2 | GitHub Actions matrix (`/.github/workflows/check.yml`) | 4 shards × 1 slice (1,000 products), fresh runner each, 6-hourly; `scripts/merge-stores.js` merges shard stores (newest wins, earliest baseline kept). Runner ASN gives no peak advantage but rescued 8 products blocked on all VM arms. | 2,000 min/mo per account | ⏳ BUILT — needs Amr: create private repo `amazon-eg-price-tracker-4000` on amr-tracker and upload the project (workflow file via website UI — the API blocks workflow files) |
| x | AIPriceHistory cross-check (`src/aipricehistory.js`) | Independent second source for listed ASINs only (`--cross-check`); ~daily freshness; 100 products/week ledger in `data/aiph-usage.json`. Never a pricing lane. | 100 products/week | ⏳ BUILT — needs Amr: free account + `AIPH_API_KEY`; cross-check list in `settings.json` is empty for now |
| q | Priority bucketing | Hot products first every run: `priority: 'hot'` (the 71 seed cookers) + any product below baseline with a reading in the last 7 days. Rest oldest-first. | — | ✅ BUILT |
| q | Drop verification | A 30%+ drop is re-checked on a residential lane before the alert is emitted; a verified price replaces the candidate. | Uses lanes (d)–(e) quota | ✅ BUILT (no keys yet, so currently skipped) |
| — | Search-page batching | One search page ≈ 49–51 products → 4,000 products in ~80–100 fetches/sweep. | — | ❌ NOT BUILT — needs an off-peak re-test first (8/10 search pages returned 503 at peak; card-price extraction unverified) |
| — | Oracle Cloud Always Free VM | 2 OCPUs / 12 GB, 10 TB egress, free for life; fresh unburned ASN + self-hosted GitHub runner = effectively unlimited Actions minutes. | Free for life | ❌ NOT STARTED — needs Amr: signup with a card (verification hold, no charge for Always Free use); A1 capacity is often unavailable |
| — | curl_cffi TLS impersonation | — | — | ❌ REJECTED — tested: 33/100 VM, 32/100 GitHub, no better than plain fetch on amazon.eg (the gate is IP/density, not TLS) |

## Scale math

- Target volume: 4,000 products × 4 checks/day × 30 days =
  **480,000 requests/month** if every product is checked uniformly.
- What actually bounds it is Amazon's per-IP throttling, not quota:
  the datacenter lanes (direct + Worker + GitHub runners) price
  ~25–37% each at evening peak; their **union is 84/100** (5-arm A/B
  test). The residential micro-tier (Bright Data + ScrapingRobot +
  ScrapingAnt ≈ 20,000 req/mo combined) covers the blocked tail and
  verifies big drops — ~4% of the volume, but the highest-value 4%.
- Priority bucketing cuts uniform volume: hot products hourly, the
  rest 1–2×/day → ~150–250k requests/month instead of 480k.
- GitHub minutes: 4 shards × ~4 min × 4 runs/day × 30 days ≈
  1,900 min/month against 2,000 free per account — inside, and the
  Oracle VM (if Amr signs up) removes the cap entirely.

## Remaining steps for Amr

1. **Final category list** — send the list (may add more categories
   to the four above); product discovery starts after that.
2. **Create the GitHub repo** — private `amazon-eg-price-tracker-4000`
   on amr-tracker; upload the project including
   `.github/workflows/check.yml` (website UI — the API cannot push
   workflow files).
3. **Free accounts + keys** (all no-card): ScrapingAnt
   (`SCRAPINGANT_API_KEY`); Bright Data (`BRIGHTDATA_API_KEY` +
   `BRIGHTDATA_ZONE`); ScrapingRobot (`SCRAPINGROBOT_API_KEY`);
   AIPriceHistory (`AIPH_API_KEY` — key created in the panel on
   https://aipricehistory.com/mcp). Keys go in env vars locally, or
   GitHub repo secrets for the Actions runs. Each lane is verified
   against the store on its first live call.
4. **Oracle Cloud signup** (optional, biggest structural lever) —
   card for verification only; if A1 capacity is unavailable, retry
   later or another region.
5. **Later, as the list grows:** 3 more GitHub accounts + private
   repos when the list passes 1,000 / 2,000 / 3,000 products
   (one per slice — see `config/slices.json`).

## Files

- `src/check.js` — multi-lane checker (direct → Worker → ScrapingAnt
  → Bright Data → ScrapingRobot), priority buckets, drop verification,
  `--limit` / `--slice` / `--cross-check`, oldest-first + incremental
  saves.
- `src/direct-fetch.js`, `src/worker-client.js`, `src/scrapingant.js`,
  `src/brightdata.js`, `src/scrapingrobot.js`, `src/aipricehistory.js`,
  `src/lanes.js`, `src/store.js` (history entries carry `lane`),
  `src/pricing.js`, `src/alerts.js`, `src/config.js`.
- `scripts/merge-stores.js` — merges matrix-shard stores/outboxes.
- `scripts/ab-test.py` — the A/B harness (Worker vs curl_cffi vs
  plain vs search pages).
- `test/` — `npm test`: 27/27 pass (pricing, slices, lanes, fallbacks,
  AIPriceHistory parsing, store merge).
- Docs: `README.md`, `VERIFICATION-2026-11-27.md`,
  `AB-TEST-2026-11-27.md`, `AB-TEST-GH-2026-11-27.md`,
  `VERIFICATION-MULTILANE-2026-11-27.md`, this file.
