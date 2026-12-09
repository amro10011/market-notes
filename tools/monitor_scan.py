#!/usr/bin/env python3
"""Monitoring-layer worker — runs inside GitHub Actions.
Scans the verified new list's product pages on amazon.eg and compares each
live buy-box price against its recorded baseline (the verified price).
Extraction is BUY-BOX-SCOPED ONLY — the same rule as the local pre-scan
(watch_prescan.py Layers 1-2): an empty buy box yields no_price, never a
price taken from elsewhere on the page. No page-level fallback exists here
(no JSON-LD, no meta price, no other-sellers prices).

Modes:
  --gate            fetch the 6 golden pages and check for false prices
  (default)         full scan; writes meta/monitor-status.json (summary +
                    >=30% drop candidates) and a full results JSON whose
                    path is given by --results (uploaded as an artifact).

Baselines come from data/store.json — decrypted in the workflow from
data/store.json.enc with the PRODUCTS_ENCRYPTION_KEY secret (the same
OpenSSL command check.yml already uses).
"""
import argparse
import glob
import json
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from curl_cffi import requests as creq  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DROP_THRESHOLD = 0.30
WORKERS = 12
TIMEOUT = 30

BLOCK_MARKERS = (
    "Robot Check",
    "validateCaptcha",
    "Type the characters you see in this image",
    "Enter the characters you see below",
    "api-services-support@amazon.com",
    "bm-verify",
)

OOS_MARKERS = (
    "Currently unavailable",
    "currently unavailable",
    "Out of Stock",
    "out of stock",
    "غير متوفر",
    "لا يتوفر",
)

CONTAINERS = (
    "corePrice_feature_div",
    "corePriceDisplay_desktop_feature_div",
    "apex_desktop",
    "buybox",
    "desktop_buybox",
    "priceToPay",
)

GOLDEN = {
    "B08Y8VMLYL": "no_price",
    "B01MSZQ37V": "priced",   # LEGO Classic 11044 @ 2,627.27 — live-verified 2026-12-06 18:39, stable 3 monitor rounds
    "B0DTG93673": "priced",   # AUTO-FLIP 2026-12-09: back in stock @ 33999.00 — two consecutive priced reads (runs 48369792315, 48420834690)
    "B0DPRBBRQL": "priced",   # was no_price — back in stock @ 39,950.00, main buy box NEW, live-verified 2026-12-04 ~22:19 EET
    "B07MVV66DH": "priced",   # Garnier Fast Bright 100ml @ 104.50 — live-verified 2026-12-06 18:39, stable 3 monitor rounds
    "B0CG26X7SX": "priced",   # control
}

# Gate auto-flip (manager order, msg 2048, 2026-12-04): a no_price product
# that returns priced on TWO CONSECUTIVE runs at the same price (±2%) is a
# genuine restock, not an extraction error — the gate flips its expectation
# to priced (recorded in this file with price + date) instead of failing.
# A price change between the two reads resets the streak; a return to
# no_price clears it. The two reads must come from two different run ids.
# Pin rule (manager suggestion, msg 2050): a product that would flip a
# SECOND time within 7 days is pinned for manual review instead of
# auto-flipping, so a fluctuating price cannot flip back and forth.
GATE_WATCH_PATH = os.path.join(ROOT, "meta", "gate-watch.json")
GATE_FLIP_TOLERANCE = 0.02
GATE_PIN_WINDOW_DAYS = 7

_AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")
_NUM_RE = re.compile(r"([0-9][0-9,]*\.?[0-9]{0,2})")
_OFFSCREEN_RE = re.compile(r'<span class="a-offscreen">([^<]+)</span>')
_PRICE_BLOCK_RE = re.compile(
    r'<span class="a-price([^"]*)"[^>]*>(.*?)</span>\s*</span>', re.S)
_WHOLE_RE = re.compile(r'a-price-whole">([0-9,\.]+)')
_FRAC_RE = re.compile(r'a-price-fraction">([0-9]{1,2})')


def parse_price(raw):
    if raw is None:
        return None
    text = str(raw).translate(_AR_DIGITS)
    m = _NUM_RE.search(text)
    if not m:
        return None
    try:
        val = float(m.group(1).replace(",", ""))
    except ValueError:
        return None
    return val if 100 <= val <= 200_000 else None


# A buy box that displays a USED offer (condition line inside the
# buy-box region, e.g. "Used: Very Good" sold by Amazon Resale) is NOT
# a selling price — the Dec-4 trike case (B0DR91ZV3H) priced a used-only
# offer at 5,837.42. The check is scoped to 12,000 chars after the
# buy-box id: a page that merely lists used offers elsewhere (other
# sellers / accordion far below the buy box, e.g. PUMA B0FMRJQZV3) is
# NOT affected — verified against the saved PUMA page (used accordion
# sits ~93k chars past the buy-box id).
_USED_CONDITIONS = (
    "Used: Very Good", "Used: Like New", "Used: Good", "Used: Acceptable",
    "Used \u2013 Very Good", "Used \u2013 Like New",
    "Used \u2013 Good", "Used \u2013 Acceptable",
    "Used - Very Good", "Used - Like New",
    "Used - Good", "Used - Acceptable",
)


def _buybox_is_used_only(html):
    idx = -1
    for bid in ("buybox", "desktop_buybox"):
        i = html.find(f'id="{bid}"')
        if i >= 0 and (idx < 0 or i < idx):
            idx = i
    if idx < 0:
        return False
    region = html[idx:idx + 12000]
    return any(c in region for c in _USED_CONDITIONS)


def _price_in_slice(html):
    """First main (non-strikethrough) a-price inside an HTML slice."""
    for m in _PRICE_BLOCK_RE.finditer(html):
        classes, inner = m.group(1), m.group(2)
        if "a-text-price" in classes:
            continue  # crossed-out "was" price — never the selling price
        off = _OFFSCREEN_RE.search(inner)
        price = parse_price(off.group(1)) if off else None
        if price:
            return price
        whole = _WHOLE_RE.search(inner)
        frac = _FRAC_RE.search(inner)
        if whole:
            joined = whole.group(1).strip()
            if frac:
                joined += "." + frac.group(1)
            price = parse_price(joined)
            if price:
                return price
    return None


def extract_selected_variant(html):
    """Selected size/variant as Amazon displays it on the loaded page.

    Returns the size text (e.g. 'XXL') or None when the page has no
    size selector or it cannot be read. Conservative: only the native
    size dropdown's selected option is trusted; anything else -> None
    (and the comparison falls back to today's price-only behaviour).

    NOTE: the redirect guard in classify() does NOT catch this case —
    Amazon keeps the parent /dp/<ASIN> URL while showing the DEFAULT
    variant's price (the polo case: page B0DCVJL8N1 showed the 3XL
    price on the parent URL, baseline was XXL). Only the selected
    size on the page tells which variant the price belongs to."""
    m = re.search(
        r'id="native_dropdown_selected_size_name"[^>]*>'
        r'(?:(?!</select>).)*?<option[^>]*selected[^>]*>([^<]+)</option>',
        html, re.S)
    if m:
        v = m.group(1).strip()
        if v:
            return v
    return None


def extract_price(html):
    """Buy-box-scoped extraction only (Layers 1-2 of the local pre-scan)."""
    if _buybox_is_used_only(html):
        return None  # used-only buy box: no new selling price
    # Layer 1 equivalents: legacy priceblock ids.
    for pid in ("priceblock_ourprice", "priceblock_dealprice"):
        m = re.search(rf'id="{pid}"[^>]*>([^<]+)<', html)
        price = parse_price(m.group(1)) if m else None
        if price:
            return price
    # Layer 2: inside buy-box containers only.
    for cid in CONTAINERS:
        idx = html.find(f'id="{cid}"')
        if idx < 0:
            continue
        price = _price_in_slice(html[idx:idx + 9000])
        if price:
            return price
    return None


def has_buybox_container(html):
    if any(f'id="{pid}"' in html
           for pid in ("priceblock_ourprice", "priceblock_dealprice")):
        return True
    return any(f'id="{cid}"' in html for cid in CONTAINERS)


def classify(html, status_code, final_url, asin):
    if status_code != 200 or any(m in html for m in BLOCK_MARKERS):
        return {"status": "blocked", "price": None}
    m = re.search(r"/dp/([A-Z0-9]{10})", final_url or "")
    if m and m.group(1) != asin:
        return {"status": "no_price", "price": None, "detail": "redirect"}
    price = extract_price(html)
    if price:
        return {"status": "priced", "price": price,
                "variant": extract_selected_variant(html)}
    if any(mk in html for mk in OOS_MARKERS):
        return {"status": "out_of_stock", "price": None}
    # light page: full-size 200 response but NO buy-box container at all
    # (Amazon served a stripped page). Recorded per scan in the status —
    # manager's proposal (msg 1704): a rising light rate is the early
    # warning that sessions need warming before the scan.
    return {"status": "no_price", "price": None,
            "light": not has_buybox_container(html)}


PROXY_URL = os.environ.get("MONITOR_PROXY_URL") or None
# Manager build (edited by the assistant, 2026-12-04): the private proxy is
# the PRIMARY route, so the whole scan exits through tracker-vps's own IP
# instead of the shared GitHub runner pool. Direct is only the fallback.
# Set MONITOR_PROXY_PRIMARY=0 in the workflow env to restore direct-first.
PROXY_PRIMARY = os.environ.get("MONITOR_PROXY_PRIMARY", "1") not in (
    "0", "false", "False")
_tls = threading.local()


def _session():
    """One warm curl_cffi session per worker thread (session reuse —
    cold one-shot sessions draw far more blocks)."""
    s = getattr(_tls, "session", None)
    if s is None:
        s = creq.Session()
        _tls.session = s
    return s


def _fetch(url, use_proxy):
    kwargs = {"impersonate": "chrome", "timeout": TIMEOUT}
    if use_proxy and PROXY_URL:
        kwargs["proxies"] = {"http": PROXY_URL, "https": PROXY_URL}
    r = _session().get(url, **kwargs)
    return r.text, r.status_code, str(r.url)


def fetch_one(asin):
    """Proxy first (manager build): every fetch goes through the private
    proxy (MONITOR_PROXY_URL — tinyproxy on tracker-vps, reached through
    an SSH tunnel), so the scan exits on the server's own IP; direct is
    the fallback if the proxy route is blocked. Route is recorded."""
    url = f"https://www.amazon.eg/dp/{asin}"
    last = {"status": "blocked", "price": None}
    order = (True, False) if (PROXY_URL and PROXY_PRIMARY) else (False, True)
    for use_proxy in order:
        if use_proxy and not PROXY_URL:
            break
        for _ in range(2):
            try:
                html, code, final = _fetch(url, use_proxy)
                last = classify(html, code, final, asin)
            except Exception:
                last = {"status": "blocked", "price": None}
            if last["status"] != "blocked":
                break
            time.sleep(1.5)
        if last["status"] != "blocked":
            last["route"] = "proxy" if use_proxy else "direct"
            return asin, last
    last["route"] = ("direct" if (PROXY_URL and PROXY_PRIMARY)
                     else "proxy" if PROXY_URL else "direct")
    return asin, last


def load_baselines():
    """Our list: data/store.json (decrypted in the workflow from
    data/store.json.enc with PRODUCTS_ENCRYPTION_KEY). Store is a dict
    keyed by slug; each item carries amazonUrl (with the ASIN),
    baselineEgp and name. Items without a baseline are skipped
    (2 cookers have none — agreed, stay as-is)."""
    store_path = os.path.join(ROOT, "data", "store.json")
    with open(store_path, encoding="utf-8") as f:
        store = json.load(f)
    items = {}
    for prod in store.get("products", {}).values():
        url = prod.get("amazonUrl") or ""
        m = re.search(r"/dp/([A-Z0-9]{10})", url)
        if not m:
            continue
        asin = m.group(1)
        baseline = prod.get("baselineEgp")
        if baseline is None:
            continue
        try:
            baseline = float(baseline)
        except (TypeError, ValueError):
            continue
        items[asin] = {"name": prod.get("name") or asin,
                       "baseline": baseline,
                       "variant": prod.get("variant")}
    return items


def _load_gate_watch():
    try:
        with open(GATE_WATCH_PATH) as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_gate_watch(d):
    os.makedirs(os.path.dirname(GATE_WATCH_PATH), exist_ok=True)
    with open(GATE_WATCH_PATH, "w") as f:
        json.dump(d, f, indent=1)


def _gate_run_id():
    return os.environ.get("GITHUB_RUN_ID") or datetime.now(timezone.utc).strftime("local-%Y%m%d%H%M%S")


def _flip_within_days(flip, days, today):
    try:
        d = datetime.strptime(flip.get("date", ""), "%Y-%m-%d").date()
    except ValueError:
        return False
    return 0 <= (today - d).days <= days


def _flips_in_window(watch, asin, days, today):
    return [f for f in watch.get("flips", [])
            if f.get("asin") == asin and _flip_within_days(f, days, today)]


def _flip_golden_expectation(asin, price, run1, run2):
    """Rewrite this file's GOLDEN entry no_price -> priced, recording the
    flip (new expected price + date) so a later review knows the expectation
    changed because the product came back in stock, not because of an
    extraction error. Returns True if the edit applied."""
    path = os.path.abspath(__file__)
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    src = open(path).read()
    pat = re.compile(r'^(\s*"' + re.escape(asin) + r'"\s*:\s*)"no_price",.*$', re.M)

    def _repl(m):
        return (f'{m.group(1)}"priced",   # AUTO-FLIP {today}: back in stock @ {price:.2f} '
                f'— two consecutive priced reads (runs {run1}, {run2})')

    src2, n = pat.subn(_repl, src, count=1)
    if n != 1:
        return False
    open(path, "w").write(src2)
    return True


def run_gate():
    print("golden gate: fetching 6 pages")
    failures = 0
    run_id = _gate_run_id()
    watch = _load_gate_watch()
    pending = watch.setdefault("pending", {})  # asin -> {price, run_id, at}
    flips = watch.setdefault("flips", [])      # [{asin, price, date, runs}]
    pinned = watch.setdefault("pinned", {})    # asin -> {since, price, flips_7d}
    watch_dirty = False
    today = datetime.now(timezone.utc).date()
    with ThreadPoolExecutor(max_workers=3) as ex:
        results = dict(ex.map(fetch_one, GOLDEN.keys()))
    for asin, expected in GOLDEN.items():
        got = results[asin]
        line = f"  {asin}: {got['status']}"
        if got["price"]:
            line += f" @ {got['price']}"
        if expected == "no_price":
            if got["status"] == "priced":
                if asin in pinned:
                    line += ("  <-- PINNED FOR MANUAL REVIEW "
                             f"(flipped {pinned[asin].get('flips_7d', '?')}x in 7d) — GATE FAIL")
                    failures += 1
                    print(line)
                    continue
                prev = pending.get(asin)
                same_price = bool(prev and prev.get("price")
                                  and abs(got["price"] - prev["price"]) / prev["price"] <= GATE_FLIP_TOLERANCE)
                if same_price and prev.get("run_id") != run_id:
                    recent = _flips_in_window(watch, asin, GATE_PIN_WINDOW_DAYS, today)
                    if recent:
                        pinned[asin] = {"since": today.strftime("%Y-%m-%d"),
                                        "price": got["price"],
                                        "flips_7d": len(recent) + 1}
                        pending.pop(asin, None)
                        watch_dirty = True
                        line += (f"  <-- PINNED FOR MANUAL REVIEW "
                                 f"(would be flip #{len(recent) + 1} in 7d) — GATE FAIL")
                        failures += 1
                    elif _flip_golden_expectation(asin, got["price"], prev["run_id"], run_id):
                        flips.append({"asin": asin, "price": got["price"],
                                      "date": today.strftime("%Y-%m-%d"),
                                      "runs": [prev["run_id"], run_id]})
                        pending.pop(asin, None)
                        watch_dirty = True
                        line += (f"  <-- AUTO-FLIP to priced @ {got['price']} "
                                 f"(two consecutive runs) — GATE PASS")
                        print(line)
                        continue
                    else:
                        line += "  <-- AUTO-FLIP FAILED to edit GOLDEN — GATE FAIL"
                        failures += 1
                else:
                    if prev and not same_price:
                        line += (f"  <-- price changed since last read "
                                 f"({prev['price']} -> {got['price']}) — streak reset")
                    pending[asin] = {"price": got["price"], "run_id": run_id,
                                     "at": datetime.now(timezone.utc).isoformat()}
                    watch_dirty = True
                    line += "  <-- FALSE PRICE — GATE FAIL (first priced read recorded)"
                    failures += 1
            elif got["status"] == "no_price":
                if asin in pending:  # streak broken: back to no_price
                    pending.pop(asin)
                    watch_dirty = True
            # blocked: leave any pending record as-is (unknown, not a reset)
        elif expected == "priced" and got["status"] == "blocked":
            line += "  (control blocked — not evaluated)"
        elif expected == "priced" and got["status"] != "priced":
            line += "  <-- CONTROL NOT PRICED — GATE FAIL"
            failures += 1
        print(line)
    if watch_dirty:
        _save_gate_watch(watch)
    if failures:
        print(f"gate: FAIL ({failures})")
        return 1
    print("gate: PASS — zero false prices")
    return 0


def _summarize(baselines, results, run_at, duration):
    counts = {"priced": 0, "blocked": 0, "no_price": 0, "out_of_stock": 0}
    routes = {"direct": 0, "proxy": 0}
    light = 0
    candidates = []
    full = {}
    for asin, res in results.items():
        counts[res["status"]] = counts.get(res["status"], 0) + 1
        if res.get("light"):
            light += 1
        routes[res.get("route", "direct")] = routes.get(res.get("route", "direct"), 0) + 1
        base = baselines[asin]["baseline"]
        entry = {"status": res["status"], "price": res["price"],
                 "baseline": base, "route": res.get("route", "direct")}
        entry["variant"] = res.get("variant")
        base_variant = baselines[asin].get("variant")
        # Same-size comparison only: if both sides record a variant and
        # they differ, the price belongs to another variant — count the
        # item as priced but NEVER make it a candidate (polo rule).
        variant_mismatch = bool(
            res.get("variant") and base_variant
            and res["variant"].strip().lower() != base_variant.strip().lower())
        entry["variant_mismatch"] = variant_mismatch
        if (res["status"] == "priced" and not variant_mismatch
                and res["price"] <= base * (1 - DROP_THRESHOLD)):
            drop = (base - res["price"]) / base
            entry["drop_pct"] = round(drop * 100, 1)
            candidates.append({"asin": asin, "name": baselines[asin]["name"],
                               "baseline": base, "price": res["price"],
                               "drop_pct": entry["drop_pct"]})
        full[asin] = entry
    candidates.sort(key=lambda c: -c["drop_pct"])
    # Gate flip counter (manager msg 2050): flips visible at a glance in
    # every scan summary, so a restock flip never hides in the gate log.
    _watch = _load_gate_watch()
    _today = datetime.now(timezone.utc).date()
    _recent = [f for f in _watch.get("flips", [])
               if _flip_within_days(f, GATE_PIN_WINDOW_DAYS, _today)]
    status = {
        "run_at": run_at,
        "total": len(baselines),
        "priced": counts["priced"],
        "blocked": counts["blocked"],
        "no_price": counts["no_price"],
        "out_of_stock": counts["out_of_stock"],
        "priced_rate": round(counts["priced"] / max(len(baselines), 1) * 100, 1),
        "light_pages": light,
        "light_rate": round(light / max(len(baselines), 1) * 100, 1),
        "routes": routes,
        "duration_secs": duration,
        "candidates": candidates,
        "gate_flips_7d": len(_recent),
        "gate_flips": _recent,
        "gate_pinned": sorted(_watch.get("pinned", {}).keys()),
    }
    return status, full


def _write_outputs(status, full, results_path):
    os.makedirs(os.path.join(ROOT, "meta"), exist_ok=True)
    # carry the last rescue summary forward (manager msg 1706): the
    # rescued count lives in the status next to light_rate, and a fresh
    # scan must not wipe it before the next rescue cycle runs.
    if "rescue" not in status:
        old_path = os.path.join(ROOT, "meta", "monitor-status.json")
        try:
            old = json.load(open(old_path))
            if old.get("rescue"):
                status["rescue"] = old["rescue"]
        except Exception:
            pass
    with open(os.path.join(ROOT, "meta", "monitor-status.json"), "w") as f:
        json.dump(status, f, indent=2, ensure_ascii=False)
    if results_path:
        with open(results_path, "w") as f:
            json.dump({"run_at": status["run_at"], "results": full}, f)
    print(f"monitor scan done: priced {status['priced']}/{status['total']} "
          f"({status['priced_rate']}%), blocked {status['blocked']}, "
          f"candidates {len(status['candidates'])}, routes {status['routes']}")


def run_scan(results_path, shard=None, of=None, partial_out=None):
    baselines = load_baselines()
    asins = sorted(baselines.keys())
    if shard is not None and of:
        asins = [a for i, a in enumerate(asins) if i % of == shard]
        baselines = {a: baselines[a] for a in asins}
    print(f"monitor scan: {len(asins)} items"
          + (f" (shard {shard}/{of})" if shard is not None else ""))
    t0 = time.time()
    results = {}
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for asin, res in ex.map(fetch_one, asins):
            results[asin] = res
    if partial_out:
        with open(partial_out, "w") as f:
            json.dump({"baselines": baselines, "results": results}, f)
        print(f"shard done: {len(results)} results -> {partial_out}")
        return 0
    run_at = datetime.now(timezone.utc).isoformat()
    status, full = _summarize(baselines, results, run_at,
                              round(time.time() - t0))
    _write_outputs(status, full, results_path)
    return 0


def run_merge(partials_dir, results_path):
    baselines, results = {}, {}
    light_by_shard = {}
    for path in sorted(glob.glob(os.path.join(partials_dir, "*.json"))):
        part = json.load(open(path))
        baselines.update(part["baselines"])
        results.update(part["results"])
        # light rate per shard (manager msg 1706): one bad shard can
        # hide inside the overall average.
        shard = os.path.basename(path).replace("partial-", "").replace(".json", "")
        n = len(part["results"])
        l = sum(1 for r in part["results"].values() if r.get("light"))
        light_by_shard[shard] = {"light": l, "total": n,
                                 "rate": round(l / max(n, 1) * 100, 1)}
    if not results:
        print("merge: no partials found")
        return 1
    run_at = datetime.now(timezone.utc).isoformat()
    status, full = _summarize(baselines, results, run_at, None)
    status["light_by_shard"] = light_by_shard
    _write_outputs(status, full, results_path)
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gate", action="store_true")
    ap.add_argument("--results", default=None)
    ap.add_argument("--shard", type=int, default=None)
    ap.add_argument("--of", type=int, default=None)
    ap.add_argument("--partial-out", default=None)
    ap.add_argument("--merge", default=None,
                    help="directory of shard partials to merge")
    args = ap.parse_args()
    if args.gate:
        return run_gate()
    if args.merge:
        return run_merge(args.merge, args.results)
    return run_scan(args.results, args.shard, args.of, args.partial_out)


if __name__ == "__main__":
    sys.exit(main())
