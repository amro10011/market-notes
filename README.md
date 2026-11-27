# Amazon Egypt price tracker — 4,000 products

Private, free-only, personal non-profit tracker for Amr's own purchases.
Amazon Egypt only. WhatsApp alerts (in the Muse chat) when a product drops
**30% or more below its baseline**. No Telegram anywhere.

**Baseline = the actual selling price recorded on the first pull — never
Amazon's list / was price.**

## The three layers

| Layer | What it does | Free limit | Status |
|---|---|---|---|
| **1 — Multi-lane checker (union coverage)** | Per product, in order: (a) VM direct plain fetch (`src/direct-fetch.js`, 36/100 alone at peak), then (b) Cloudflare Workers proxy (`worker.js`, deployed as `amz-fetch-test`, 25/100 alone — a different egress IP, called only when direct fails), then (c) ScrapingAnt when both fail. Union measured **84/100 at evening peak** (A/B test 2026-11-27, same 100 ASINs). curl_cffi deliberately NOT used — 33/100 VM, 32/100 GitHub, no better than plain fetch on amazon.eg. | Worker: 100,000 req/day (only spent where direct fails). | ✅ Verified 2026-11-27: live multi-lane check, see VERIFICATION-MULTILANE-2026-11-27.md. |
| **2 — GitHub Actions split (daily verification)** | 4 accounts × 1,000 products, ~1 full sweep/day each from fresh runner IPs, using the proven workflow (`.github/workflows/check.yml`). The same multi-lane `src/check.js` runs there — direct from the runner, then the Worker. GitHub runner ASN gave no advantage at peak (37/100 vs VM 36/100) but rescued 8 products blocked on all VM arms. | 2,000 Linux min/month per private account. A 1,000-product sweep takes ~2–4 min of runner time. | ⏳ Slice 0 = this project. Slices 1–3 need new GitHub accounts + repos when the list passes 1,000 / 2,000 / 3,000 products (Amr creates them). |
| **3 — ScrapingAnt fallback (blocked products only)** | `src/scrapingant.js`: used ONLY when BOTH the direct fetch and the Worker return blocked or no-price. Plain fetch = 1 credit. | 10,000 credits/month, no card. ~333 products/day — a fallback, not an engine. | ⏳ Needs a free ScrapingAnt account + `SCRAPINGANT_API_KEY` (env var, or GitHub secret). Without it the fallback is skipped silently. |

## What the Worker does (and does not do)

- Accepts `?u=<amazon.eg product URL>` or `?asin=<ASIN>`.
- Extracts the **selling** price (`priceToPay`) — patterns, in order:
  `apex-pricetopay-label` (verified on the live page variant),
  `priceToPay.amount`, `priceToPay.displayPrice`, `priceToPay.loose`
  (original tracker fallback), `corePriceDisplayString`.
- Detects **both** Amazon block pages (old `عذرًا` page AND the new ~4 KB
  `الوصول الآلي` / `api-services-support` page) and out-of-stock pages.
  A blocked page is reported as `blocked: true` — never priced.
- Returns JSON only, never HTML. `?debug=1` adds `priceContext` (the text
  around the first `priceToPay`) for extractor audits.
- Honest limit (measured 2026-11-27 evening): Amazon also throttles
  Cloudflare egress IPs intermittently — the Worker is not immune, it just
  gets blocked far less than a single VM IP. Blocked products are retried
  by the next sweep and fall back to ScrapingAnt when a key is set.

## Project layout

```
amazon-eg-tracker-4000/
  worker.js                 # Layer 1 — production price worker (deployed)
  scripts/deploy-worker.py  # Deploys worker.js via the Cloudflare API
  config/products.json      # User-editable product list (seeded: 71 cookers)
  config/slices.json        # 4 slices x 1,000 (positional, file order)
  config/settings.json      # Thresholds, Worker URL, concurrency, notes
  src/check.js              # Full check: multi-lane (direct → Worker →
                            #   ScrapingAnt), oldest-first, concurrency 5,
                            #   incremental save every 100, alerts outbox
  src/direct-fetch.js       # Lane (a) — VM direct plain fetch
  src/worker-client.js      # Lane (b) client (1 retry on transient failure)
  src/lanes.js              # Lane plumbing: normalise + fallback rules
  src/scrapingant.js        # Lane (c) fallback client
  src/store.js src/pricing.js src/alerts.js src/config.js
  test/                     # npm test — pricing + slice + lane rules, no network
  .github/workflows/check.yml  # Layer 2 — 6-hourly sweep, commits store back
  data/store.json           # Baselines + history (gitignored, force-added by CI)
  data/alerts-outbox.json   # 30%+ drop alerts for Muse → WhatsApp
```

## Usage

```bash
npm test                                   # no network
node src/check.js                          # dry-run: queue only, no writes
node src/check.js --limit 3                # dry-run: first 3 products
DRY_RUN=0 node src/check.js                # LIVE full check
DRY_RUN=0 node src/check.js --limit 10     # LIVE: 10 products
DRY_RUN=0 node src/check.js --slice 2      # LIVE: slice 2 only
python3 scripts/deploy-worker.py           # redeploy worker.js to Cloudflare
```

## Growing the list (to 4,000)

1. **Choose the categories** (not decided yet — Amr picks them).
2. Discover candidates the same way as the original tracker
   (`scripts/discover-cookers.mjs` pattern: search pages → verify price,
   stock, eligibility, no duplicates) and **append** them to the END of
   `config/products.json` so slice boundaries never move.
3. When the list passes 1,000 / 2,000 / 3,000 products, Amr creates a
   new GitHub account + private repo per slice (same code, that slice's
   products only) — see `config/slices.json`.
4. Optional: free ScrapingAnt account → set `SCRAPINGANT_API_KEY`
   (locally in `.env`-style env, or as a GitHub repo secret) to enable
   the Layer 3 fallback.

## GitHub setup (Amr does this himself)

Workflow files **cannot** be pushed via the API, and repos cannot be
created via the API — Amr creates the repo on github.com:

1. Create a **private** repo named `amazon-eg-price-tracker-4000` on the
   `amr-tracker` account.
2. Upload this project (including `.github/workflows/check.yml`).
3. The workflow runs every 6 hours and commits `data/store.json` +
   `data/alerts-outbox.json` back. The existing 15-minute alert sweeper
   reads the outbox and delivers 30%+ drops on WhatsApp.

## Rules (inherited from the original tracker)

- Free only: GitHub + Cloudflare free tiers are acceptable; no paid API,
  hosting, or service; no payment method on file.
- Private: the repo and the watchlist stay private. (Making it public
  would make GitHub minutes unlimited — deliberately NOT done.)
- No back-to-back hammering: the Worker is the polite path; if Amazon
  blocks heavily, wait and retry later — do not pay for a workaround.
