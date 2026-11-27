# Verification — 2026-11-27 (build day, evening EET)

## Worker (Layer 1) — extractor correctness
- 5 known cookers via the production Worker vs the original tracker's
  `data/store.json` latest readings: **5/5 exact matches**
  (9,252 / 10,899 / 15,979 / 12,626 / 17,390 EGP).
- Debug (`?debug=1`) showed why the JSON patterns never fire: the live page
  variant carries the price in
  `<span id="apex-pricetopay-accessibility-label"> EGP 10,899.00 </span>`,
  not in a `"priceToPay":{...}` JSON object. The label pattern is now
  primary; `priceToPay.loose` (original tracker fallback) stays as backup
  and also returned exact prices.
- Block detection verified real: a blocked answer carried the genuine ~4 KB
  automated-access page (`blockedMarker: "الوصول الآلي"`, 4,076 bytes) —
  not a false positive.

## End-to-end live checks (71 seed cookers, DRY_RUN=0)
| Run | Time | Priced | Blocked | Notes |
|---|---|---|---|---|
| 1 | ~17:44 EET | 19 | 51 | no pacing, 7.9 s |
| 2 | ~17:46 EET | 11 (9 new baselines) | 58 | 6.2 s, 1 unavailable |
| 3 | ~17:50 EET | 23 (13 new baselines) | 47 | 500 ms pacing, 14.5 s |

Cumulative: **41/71 baselines set, 40 matched the original tracker's
latest price exactly, 1 differed** (Universal Classic 10,899 → 10,499,
-3.67% — a genuine price move, far below the 30% alert threshold).
**1 unavailable** (Fresh Forno — the original tracker also lists it
unavailable). **29 never priced** (blocked in all 3 runs). **0 alerts**
in the outbox — correct, nothing dropped 30%+.

## Honest finding: the Worker is not immune to Amazon throttling
- 100-product test at ~17:00 EET: **0 blocked**.
- Same evening ~17:44–17:50 EET: **~70–80% blocked** per run.
- The VM's own direct check at 16:24 EET was also heavily blocked
  (19/71), so this is Amazon-side evening-peak throttling, not a Worker
  bug. Pacing (500 ms/worker) helped somewhat (23 priced vs 11).
- Mitigations already in the design: oldest-first ordering (blocked
  products are retried first by the next sweep), ScrapingAnt fallback
  (needs the API key — not set yet), and the GitHub layer (different
  runner IPs). A single sweep at peak time will NOT price everything;
  coverage accumulates across sweeps, exactly like the Jumia halves.
