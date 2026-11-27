#!/usr/bin/env python3
"""A/B price-fetch test on amazon.eg — Worker vs curl_cffi vs plain fetch vs search pages.
Evening peak, 2026-11-27. Same 100 ASINs, same hour, concurrency 5 everywhere.
Saves raw per-ASIN per-arm results to ab-test-2026-11-27.json (in project root).
"""
import json, re, time, sys
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

WORKER = "https://amz-fetch-test.roqia78323.workers.dev"
ASIN_FILE = "/tmp/ab-asins.json"
OUT = "/home/hatch/workspace/amazon-eg-tracker-4000/ab-test-2026-11-27.json"
STORE = "/home/hatch/workspace/amazon-eg-tracker/data/store.json"
PRODUCTS = "/home/hatch/workspace/amazon-eg-tracker/config/products.json"

BLOCKED_MARKERS = ['عذرًا', 'عذرا', 'Sorry!', 'robot check', 'الوصول الآلي', 'api-services-support']
UNAVAIL_MARKERS = ['id="outOfStock"', 'Currently unavailable', 'غير متوفر حالياً', 'غير متوفر حاليا']

CHROME_UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
             '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')
HEADERS = {'User-Agent': CHROME_UA,
           'Accept-Language': 'en-EG,en;q=0.9,ar;q=0.8',
           'Accept': 'text/html,application/xhtml+xml'}

def to_num(s):
    try:
        n = float(str(s).replace(',', ''))
        return n if n == n else None
    except Exception:
        return None

def extract_price(html):
    m = re.search(r'id="apex-pricetopay-accessibility-label"[^>]*>\s*EGP\s*([\d,]+\.?\d*)', html)
    if m and to_num(m.group(1)) is not None:
        return to_num(m.group(1)), 'apex-pricetopay-label'
    m = re.search(r'"priceToPay"\s*:\s*\{[^}]{0,400}?"amount"\s*:\s*([\d.]+)', html)
    if m and to_num(m.group(1)) is not None:
        return to_num(m.group(1)), 'priceToPay.amount'
    m = re.search(r'"priceToPay"\s*:\s*\{[^}]{0,400}?"displayPrice"\s*:\s*"[^0-9]*([\d,]+\.?\d*)', html)
    if m and to_num(m.group(1)) is not None:
        return to_num(m.group(1)), 'priceToPay.displayPrice'
    m = re.search(r'priceToPay[^0-9]{0,200}([\d,]+\.?\d*)', html)
    if m and to_num(m.group(1)) is not None:
        return to_num(m.group(1)), 'priceToPay.loose'
    m = re.search(r'"corePriceDisplayString"\s*:\s*"[^0-9]*([\d,]+\.?\d*)', html)
    if m and to_num(m.group(1)) is not None:
        return to_num(m.group(1)), 'corePriceDisplayString'
    return None, None

def classify(html):
    for mk in BLOCKED_MARKERS:
        if mk in html:
            return 'blocked', mk
    for mk in UNAVAIL_MARKERS:
        if mk in html:
            return 'unavailable', mk
    return None, None

# ---------------- Arm A: production Worker ----------------
def arm_worker(asin):
    import urllib.request
    t0 = time.time()
    try:
        req = urllib.request.Request(f"{WORKER}/?asin={asin}", headers={'User-Agent': CHROME_UA})
        with urllib.request.urlopen(req, timeout=35) as r:
            d = json.loads(r.read().decode('utf-8', 'replace'))
        ms = int((time.time() - t0) * 1000)
        if d.get('blocked'):
            return {'asin': asin, 'outcome': 'blocked', 'price': None, 'ms': ms, 'detail': d.get('blockedMarker')}
        if d.get('priceEgp') is not None:
            return {'asin': asin, 'outcome': 'priced', 'price': d['priceEgp'], 'ms': ms, 'detail': d.get('matched')}
        if d.get('error') is None:
            return {'asin': asin, 'outcome': 'unavailable', 'price': None, 'ms': ms, 'detail': None}
        return {'asin': asin, 'outcome': 'no-price', 'price': None, 'ms': ms, 'detail': d.get('error')}
    except Exception as e:
        return {'asin': asin, 'outcome': 'error', 'price': None, 'ms': int((time.time() - t0) * 1000), 'detail': str(e)[:120]}

# ---------------- Arm B: curl_cffi direct ----------------
def make_cffi_fetch():
    from curl_cffi import requests as creq
    def fetch(asin):
        t0 = time.time()
        url = f"https://www.amazon.eg/dp/{asin}"
        try:
            r = creq.get(url, impersonate="chrome", headers=HEADERS, timeout=30)
            ms = int((time.time() - t0) * 1000)
            if r.status_code != 200:
                return {'asin': asin, 'outcome': 'error', 'price': None, 'ms': ms, 'detail': f'HTTP {r.status_code}'}
            html = r.text
            st, mk = classify(html)
            if st == 'blocked':
                return {'asin': asin, 'outcome': 'blocked', 'price': None, 'ms': ms, 'detail': mk, 'bytes': len(html)}
            if st == 'unavailable':
                return {'asin': asin, 'outcome': 'unavailable', 'price': None, 'ms': ms, 'detail': mk}
            price, matched = extract_price(html)
            if price is not None:
                return {'asin': asin, 'outcome': 'priced', 'price': price, 'ms': ms, 'detail': matched}
            return {'asin': asin, 'outcome': 'no-price', 'price': None, 'ms': ms, 'detail': 'selling price not found', 'bytes': len(html)}
        except Exception as e:
            return {'asin': asin, 'outcome': 'error', 'price': None, 'ms': int((time.time() - t0) * 1000), 'detail': str(e)[:120]}
    return fetch

# ---------------- Arm B-control: plain urllib ----------------
def make_plain_fetch():
    import urllib.request, urllib.error
    def fetch(asin):
        t0 = time.time()
        url = f"https://www.amazon.eg/dp/{asin}"
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=30) as r:
                html = r.read().decode('utf-8', 'replace')
                status = r.status
            ms = int((time.time() - t0) * 1000)
            if status != 200:
                return {'asin': asin, 'outcome': 'error', 'price': None, 'ms': ms, 'detail': f'HTTP {status}'}
            st, mk = classify(html)
            if st == 'blocked':
                return {'asin': asin, 'outcome': 'blocked', 'price': None, 'ms': ms, 'detail': mk, 'bytes': len(html)}
            if st == 'unavailable':
                return {'asin': asin, 'outcome': 'unavailable', 'price': None, 'ms': ms, 'detail': mk}
            price, matched = extract_price(html)
            if price is not None:
                return {'asin': asin, 'outcome': 'priced', 'price': price, 'ms': ms, 'detail': matched}
            return {'asin': asin, 'outcome': 'no-price', 'price': None, 'ms': ms, 'detail': 'selling price not found', 'bytes': len(html)}
        except urllib.error.HTTPError as e:
            return {'asin': asin, 'outcome': 'error', 'price': None, 'ms': int((time.time() - t0) * 1000), 'detail': f'HTTP {e.code}'}
        except Exception as e:
            return {'asin': asin, 'outcome': 'error', 'price': None, 'ms': int((time.time() - t0) * 1000), 'detail': str(e)[:120]}
    return fetch

# ---------------- Arm C: search pages via curl_cffi ----------------
SEARCH_QUERIES = [
    'gas cooker', 'zanussi cooker', 'bosch cooker', 'fresh cooker',
    'unionaire cooker', 'tecnogas cooker', 'kiriazi cooker', 'cooker 5 burner',
    'lg cooker', 'toshiba cooker',
]

def arm_search():
    from curl_cffi import requests as creq
    pages = []
    for q in SEARCH_QUERIES:
        t0 = time.time()
        url = f"https://www.amazon.eg/s?k={quote(q)}"
        try:
            r = creq.get(url, impersonate="chrome", headers=HEADERS, timeout=30)
            ms = int((time.time() - t0) * 1000)
            if r.status_code != 200:
                pages.append({'query': q, 'outcome': 'error', 'detail': f'HTTP {r.status_code}', 'ms': ms})
                continue
            html = r.text
            st, mk = classify(html)
            if st == 'blocked':
                pages.append({'query': q, 'outcome': 'blocked', 'detail': mk, 'ms': ms, 'bytes': len(html)})
                continue
            # parse cards: data-asin + a-price a-offscreen within following window
            cards = {}
            for m in re.finditer(r'data-asin="(B[0-9A-Z]{9})"', html):
                asin = m.group(1)
                if asin in cards:
                    continue
                window = html[m.start():m.start() + 4000]
                pm = re.search(r'<span class="a-price"[^>]*>.*?<span class="a-offscreen">\s*EGP\s*([\d,]+\.?\d*)', window, re.S)
                if pm:
                    cards[asin] = to_num(pm.group(1))
                else:
                    cards[asin] = None
            pages.append({'query': q, 'outcome': 'ok', 'cards': len(cards),
                          'with_price': sum(1 for v in cards.values() if v is not None),
                          'ms': ms, 'bytes': len(html), 'prices': cards})
        except Exception as e:
            pages.append({'query': q, 'outcome': 'error', 'detail': str(e)[:120], 'ms': int((time.time() - t0) * 1000)})
    return pages

def run_arm(name, fn, asins):
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=5) as ex:
        res = list(ex.map(fn, asins))
    total = time.time() - t0
    counts = {}
    for r in res:
        counts[r['outcome']] = counts.get(r['outcome'], 0) + 1
    print(f"[{name}] {counts}  total {total:.1f}s  avg {total/len(asins)*1000:.0f}ms/ASIN", flush=True)
    return res, total

def main():
    asins = json.load(open(ASIN_FILE))
    print(f"ASINs: {len(asins)}  started {time.strftime('%H:%M:%S %Z')}", flush=True)
    out = {'started_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'asins': asins, 'arms': {}}

    res_a, t_a = run_arm('A worker', arm_worker, asins)
    out['arms']['worker'] = {'results': res_a, 'total_s': round(t_a, 1)}

    cffi_fetch = make_cffi_fetch()
    res_b, t_b = run_arm('B curl_cffi', cffi_fetch, asins)
    out['arms']['curl_cffi'] = {'results': res_b, 'total_s': round(t_b, 1)}

    plain_fetch = make_plain_fetch()
    res_c, t_c = run_arm('B-ctrl plain', plain_fetch, asins)
    out['arms']['plain_urllib'] = {'results': res_c, 'total_s': round(t_c, 1)}

    t0 = time.time()
    pages = arm_search()
    t_s = time.time() - t0
    ok_pages = [p for p in pages if p['outcome'] == 'ok']
    print(f"[C search] {len(ok_pages)}/{len(pages)} pages ok, "
          f"blocked={sum(1 for p in pages if p['outcome']=='blocked')}, "
          f"errors={sum(1 for p in pages if p['outcome']=='error')}, total {t_s:.1f}s", flush=True)
    for p in pages:
        if p['outcome'] == 'ok':
            print(f"   q={p['query']!r}: {p['cards']} cards, {p['with_price']} with price", flush=True)
        else:
            print(f"   q={p['query']!r}: {p['outcome']} {p.get('detail')}", flush=True)
    out['arms']['search'] = {'pages': pages, 'total_s': round(t_s, 1)}

    # coverage of the 100 ASINs on search pages
    covered = {}
    for p in ok_pages:
        for asin, price in p['prices'].items():
            if asin in asins and price is not None and asin not in covered:
                covered[asin] = {'price': price, 'query': p['query']}
    out['arms']['search']['covered_asins'] = covered
    print(f"[C search] ASINs from the 100 found with a price on search pages: {len(covered)}/100", flush=True)

    out['finished_at'] = time.strftime('%Y-%m-%dT%H:%M:%S%z')
    json.dump(out, open(OUT, 'w'), ensure_ascii=False, indent=1)
    print(f"saved {OUT}", flush=True)

if __name__ == '__main__':
    main()
