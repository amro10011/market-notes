# Keys verification — 2026-11-27 ~18:35 EET

Test product: Zanussi CoolMax ZCG94396XA, ASIN B0971GRKGP, baseline 19,500 EGP.
Keys are in `.env` (gitignored). No key values in this file.

## Results

1. **ScrapingAnt — key VALID, lane UNUSABLE for amazon.eg.**
   Account: Free plan, 0/10,000 credits, renews 2026-12-27.
   Live call returns HTTP 422: "This domain is not allowed for Free
   subscription plan. Please, subscribe to a paid plan for accessing it."
   The free plan blocks the amazon.eg domain. The checker lane will
   always fail for our products; do not spend retries on it.

2. **Bright Data — key VALID, lane UNUSABLE until a zone exists.**
   Account: Free credits 5,000/5,000, API key Active, expires 2027-02-27.
   Live call returns HTTP 400: the default zone `web_unlocker` does not
   exist — the account has zero zones. The Create Proxy wizard lists
   "Add payment method" as a step, so a Web Unlocker zone cannot be
   created without a card. No zone = no lane.

3. **AIPriceHistory — key VALID, works as designed.**
   MCP handshake + get_price_history call succeeded (no auth error).
   Test ASIN B0971GRKGP returned no price: AIPriceHistory does not
   track this ASIN yet. Cross-checks only work for ASINs they track.
   Budget: 100 different products/week, resets Mon 2026-11-30 00:00 IST.
   No budget was consumed by this test (ledger records only successes).

4. **ScrapingRobot / Rayobyte — NO account.**
   Signup failed on Rayobyte's side: Google SSO failed twice and
   email signup failed twice, all with "We could not create your
   account. If you think this is a mistake, contact support@rayobyte.com."
   Amr tried both himself in the live browser — same error. Google
   consent itself succeeded, so it is not a credential problem.
   Next step: retry later or email support@rayobyte.com.

## Update 2026-11-27 ~18:51 EET — SerpApi (5th key, from Amr)

Amr sent his SerpApi API key in chat. Saved to `.env` (gitignored).
Live-verified twice by direct call + once through the wired module:
Amazon Product API (engine=amazon_product, amazon_domain=amazon.eg)
for test ASIN B0971GRKGP returned **EGP 19,500.00 — exactly the
store baseline**. Free plan: 100 searches/month.
Wired as lane (f) in src/serpapi.js + check.js verifyDrop (FIRST
verifier for suspected 30%+ drops only — never a bulk lane, the
quota is far too small for that). Monthly ledger
data/serpapi-usage.json caps our calls at 100/month; 3 used in
Nov 2026 (2 verification curls + 1 module test). Tests 33/33 pass
(was 27/27; +6 SerpApi tests).

Also fixed in the same change: the checker never loaded `.env`
(check.js reads process.env directly, no dotenv) — added a tiny
zero-dependency loadEnv() in src/config.js, so all saved keys
actually reach the checker. Dry-run now reports: ScrapingAnt key
set, Bright Data key set, SerpApi verifier key set, ScrapingRobot
no key.

## Net effect on the 4000 project

- Working lanes stay: VM direct + Cloudflare Worker (the ones that
  priced 25/71 at peak and 84/100 across the A/B union).
- Residential fallback lanes are NOT live: ScrapingAnt is domain-blocked
  on free, Bright Data has no zone, Rayobyte has no account.
- AIPriceHistory cross-check is live but only for ASINs it tracks.
- No payment method or card was entered anywhere.

## ScrapingRobot / Rayobyte Scraping API — 2026-11-27 ~19:26–19:40 EET

Token FOUND in Amr's Rayobyte dashboard (Products > Scraping API >
Get Started) after Google SSO sign-in (saved password login failed
with "Invalid login credentials"; Google prompt approved by Amr: Yes
then 54). Saved to `.env` as SCRAPINGROBOT_API_KEY. Balance verified
live: $9.00 / 5,000 scrapes; after 9 test calls, 4,993 scrapes / $8.99
left (dashboard Statistics: 7 requests Nov 27, all mine).

Live verification (test ASIN B0971GRKGP, baseline 19,500 EGP; second
ASIN B0CQ316R5M, baseline 9,252 EGP):
- /balance: HTTP 200, {"status":"SUCCESS","result":"9.00"} (https works
  and is faster than the http in the docs: ~0.5s vs ~14s).
- Bing fetch via the API: HTTP 200, 79 KB, real page — the API itself
  works.
- amazon.eg /dp/ via GET (encoded + raw URL, www + no-www), via POST
  (correct form: token in query string, {"url","module":
  "HtmlRequestScraper","headers":{mobile browser headers}} in body),
  and via the Web Unblocker proxy (port 9000, user -wu): ALL return
  Amazon's own "Page Not Found" page (httpCode 404, identical
  2,296-byte page). Amazon 404s this service's exits; the same ASINs
  price fine on the residential proxy lane (g). A POST with the token
  in the JSON body returns 401 — token must be in the query string.
- Docs (docs.rayobyte.com/scraping-api, read 2026-11-27): only module
  name published is HtmlRequestScraper; browser-rendered module names
  are unpublished ("ask Support"); no country/rendering parameter;
  client timeout 120 s; no own retry loop (API retries internally,
  every call billed, even a 404).

Change made: src/scrapingrobot.js rewritten to the real endpoint
(https://api.scraping.rayobyte.com/), the correct POST shape, both
envelope shapes ({result,httpCode} observed + {content,status}
documented), Amazon-404 → blocked (not unavailable), 120 s timeout —
and GATED OFF by default (SCRAPINGROBOT_ENABLED=1 re-enables it), so
the sweep never burns scrapes on guaranteed 404s. check.js header
updated. New test/test-scrapingrobot.js (8 tests). Tests 57/57 pass
(was 49/49). Dry-run reports "ScrapingRobot: key set".

Net effect: working lanes unchanged (direct, Worker, SerpApi Product,
Rayobyte proxy, SerpApi Extract = 5). ScrapingRobot joins ScrapingAnt
and Bright Data as built-but-blocked. Re-open only if Rayobyte Support
supplies a browser module that demonstrably prices amazon.eg.

## Bright Data Web Unlocker zone — 2026-11-27 ~19:42–19:56 EET

Amr added his own card in the Bright Data billing form (opened by a
browser task; he typed the details himself in the live browser — no
card data ever in chat). Card verified in billing: Mastercard ending
9139, exp 10/28, Primary, authorisation $0.

$5 CREDIT — YES. Transaction 27 Nov 2026 19:50: "Promotional bonus —
Add $5 — +$5 — Active"; balance $7 (an earlier $2 promo bonus at
18:27 was already there). Free credits 5,000/5,000 left, renewing
01.12.26. Consumed $0.

ZONE CREATED: "web_unlocker", Active, Pay as you go $1.50/CPM,
CAPTCHA Solver on, all other settings default. Created via Web Access
> Add API > Web Unlocker API — the "Create Proxy" wizard only offers
Residential/Datacenter/ISP proxies, no Web Unlocker option. No
country choice was offered. Listed in My APIs: web_unlocker, Web
Unlocker API, Active, Requests 0, Spent $0.

SPEND CAP: $20/day, "Suspend zone and Alert" when exceeded. $5 and
$0 were NOT allowed (form: "Usage limit must be greater than 10$",
"must be a multiple of 10$") — $20 is the lowest the form accepts.
It is above the $7 balance, so it does not block use of the credit.

CARD DELETED right after (required by the plan): billing shows "No
payment methods yet" again. The page warned removing the last payment
method might cause account suspension — re-checked afterwards, the
zone is still present and Active with the $20/day limit. If the
account is ever suspended for lack of a payment method, the lane
will fail with an HTTP error and the checker will skip it; re-adding
a card would be needed then.

LIVE VERIFICATION: first call via src/brightdata.js on test ASIN
B0971GRKGP — HTTP 200 in 3.4 s, EGP 19,500.00, exact baseline match
(matched apex-pricetopay-label). BRIGHTDATA_ZONE=web_unlocker saved
to .env. Tests 57/57 pass.

Net effect: Bright Data moves from blocked to WORKING — the project
now has 6 working lanes (direct, Worker, SerpApi Product, Rayobyte
proxy, SerpApi Extract, Bright Data) and 2 built-but-blocked
(ScrapingAnt domain-blocked, ScrapingRobot/Scraping API Amazon-404).
Bright Data is the second residential lane: fallback for products
blocked on all datacenter lanes + drop verifier, surgical use only.
