#!/usr/bin/env python3
"""Persistent Scrapling worker for the Amazon checker (src/check.js lane (i)).

One process, one Spider SessionManager session: the standalone
Fetcher.get generates a FRESH header set per call, so Amazon never sees
a stable session and serves the ~300 KB "light" product page (title,
no price anywhere — no a-price spans, no price JSON, nothing to
extract). The SessionManager holds ONE session with ONE consistent
identity; after 1-2 primer product pages it serves the full ~1.1-1.5 MB
page with the buy-box price. Verified 2026-12-02: Spider session
4/5 full pages (only the 1st light) in two runs, while Fetcher.get got
2/5 and its re-priming never turned a light page full.

Protocol is JSON lines over stdin/stdout:

  in:  {"id": 1, "asin": "B0XXXXXXX"}  — fetch https://www.amazon.eg/dp/<asin>
       {"quit": true}                  — clean shutdown
  out: {"id", "asin", "priceEgp"|null, "blocked": bool, "unavailable": bool,
        "error": str|null, "matched": str|null, "source": "scrapling"}
       {"ready": true}                 — printed once the session is warm
       {"ready": false, "error": ...}  — startup failed; the process exits(1)

Pacing: >= 1.5s between fetch starts (same as the spider trial that
scored 10/10 search pages + 25/25 product pages on 2026-12-02).
Price extraction uses the SAME regexes as src/direct-fetch.js
(buy-box price), so a Scrapling price means exactly what a direct-lane
price means. Never prints the proxy URL or any credential. All
diagnostics go to stderr; stdout carries protocol lines only.
"""
import asyncio
import json
import os
import re
import sys
import time

from scrapling.fetchers import FetcherSession
from scrapling.spiders.request import Request
from scrapling.spiders.session import SessionManager

BLOCKED_MARKERS = ('عذرًا', 'عذرا', 'Sorry!', 'robot check', 'الوصول الآلي',
                   'api-services-support', 'bm-verify')
UNAVAILABLE_MARKERS = ('id="outOfStock"', 'Currently unavailable',
                       'غير متوفر حالياً', 'غير متوفر حاليا')
PRICE_RES = [
    ('apex-pricetopay-label', re.compile(r'id="apex-pricetopay-accessibility-label"[^>]*>\s*EGP\s*([\d,]+\.?\d*)')),
    ('priceToPay.amount', re.compile(r'"priceToPay"\s*:\s*\{[^}]{0,400}?"amount"\s*:\s*([\d.]+)')),
    ('priceToPay.displayPrice', re.compile(r'"priceToPay"\s*:\s*\{[^}]{0,400}?"displayPrice"\s*:\s*"[^0-9]*([\d,]+\.?\d*)')),
    ('priceToPay.loose', re.compile(r'priceToPay[^0-9]{0,200}([\d,]+\.?\d*)')),
    ('corePriceDisplayString', re.compile(r'"corePriceDisplayString"\s*:\s*"[^0-9]*([\d,]+\.?\d*)')),
    # NO a-offscreen last resort (removed 2026-12-03): the first visible
    # price span on the page is often a RELATED product's price, not the
    # buy box. When the buy-box block is missing it grabbed related-item
    # prices and created false 30%+ drops (verified live via ProxyArab:
    # Tourister 4,675 = single piece, Midea 18,850 = smaller model,
    # Ocean 25,991 = Bosch alternative). A blank buy box must return NO
    # price (retried next round), never a guess.
]
PACE_SECONDS = 1.5
FETCH_TIMEOUT = 30
# Known in-stock products, used only to warm the session (their prices
# are discarded — they are sacrificed so real requests get full pages).
PRIMERS = ['B0GCTQ3J5W', 'B0DJC76SM3', 'B0H4Z7686K', 'B0H68JT4HK', 'B0GSMZ7M3G']


def _env_proxy():
    for key in ('https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'):
        val = os.environ.get(key)
        if val:
            return val
    return None


def _to_num(s):
    try:
        n = float(str(s).replace(',', ''))
        return n if n == n and abs(n) != float('inf') else None
    except (TypeError, ValueError):
        return None


def _extract_price(html):
    for name, rx in PRICE_RES:
        m = rx.search(html)
        if m:
            n = _to_num(m.group(1))
            if n is not None:
                return n, name
    return None, None


def _emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def _log(msg):
    sys.stderr.write(f'[scrapling-worker] {msg}\n')
    sys.stderr.flush()


class Worker:
    def __init__(self, proxy):
        self.proxy = proxy
        self.manager = SessionManager()
        self.last_start = 0.0

    async def start(self):
        self.manager.add('default', FetcherSession(
            impersonate='chrome', stealthy_headers=True, proxy=self.proxy,
            timeout=FETCH_TIMEOUT, retries=3, retry_delay=2), default=True)
        await self.manager.start()
        try:
            warm = await self.manager.fetch(Request(url='https://www.amazon.eg/'))
            if getattr(warm, 'status', None) != 200:
                _log(f'warm-up HTTP {getattr(warm, "status", None)} — continuing anyway')
        except Exception as exc:  # noqa: BLE001 — warm-up failure must not kill the lane
            _log(f'warm-up failed ({type(exc).__name__}) — continuing anyway')
        await self._prime_session()

    async def _fetch_one(self, asin):
        url = f'https://www.amazon.eg/dp/{asin}'
        resp = await self.manager.fetch(Request(url=url))
        status = getattr(resp, 'status', None)
        body = getattr(resp, 'body', None)
        if body is None:
            body = getattr(resp, 'text', '') or ''
        text = body.decode('utf-8', 'ignore') if isinstance(body, (bytes, bytearray)) else str(body)
        if status != 200:
            return {'asin': asin, 'priceEgp': None, 'blocked': False,
                    'unavailable': False, 'error': f'scrapling HTTP {status}',
                    'matched': None, 'source': 'scrapling'}
        if next((m for m in BLOCKED_MARKERS if m in text), None):
            return {'asin': asin, 'priceEgp': None, 'blocked': True,
                    'unavailable': False, 'error': 'blocked',
                    'matched': None, 'source': 'scrapling'}
        if any(m in text for m in UNAVAILABLE_MARKERS):
            return {'asin': asin, 'priceEgp': None, 'blocked': False,
                    'unavailable': True, 'error': None,
                    'matched': None, 'source': 'scrapling'}
        price, matched = _extract_price(text)
        if price is None:
            return {'asin': asin, 'priceEgp': None, 'blocked': False,
                    'unavailable': False, 'error': 'selling price not found in page',
                    'matched': None, 'source': 'scrapling'}
        return {'asin': asin, 'priceEgp': price, 'blocked': False,
                'unavailable': False, 'error': None,
                'matched': matched, 'source': 'scrapling'}

    async def _prime_session(self, attempts=5):
        """Fetch primer product pages until one returns a price (session warm)."""
        for i in range(attempts):
            if i > 0:
                await asyncio.sleep(PACE_SECONDS)
            asin = PRIMERS[i % len(PRIMERS)]
            try:
                result = await self._fetch_one(asin)
            except Exception as exc:  # noqa: BLE001 — a dead primer must not kill the worker
                _log(f'primer {asin} failed ({type(exc).__name__})')
                continue
            if result.get('priceEgp') is not None:
                _log(f'session warm after {i + 1} primer(s) ({asin} {result["priceEgp"]} EGP)')
                return True
            _log(f'primer {asin} came back light (no price) — trying another')
        _log('session NOT warm after primers — continuing anyway (per-request retry will handle it)')
        return False

    async def serve(self, asin, req_id):
        wait = PACE_SECONDS - (time.monotonic() - self.last_start)
        if wait > 0:
            await asyncio.sleep(wait)
        self.last_start = time.monotonic()
        try:
            result = await self._fetch_one(asin)
            if result.get('error') == 'selling price not found in page':
                # Light page — session went cold. Re-prime once and retry.
                _log(f'{asin} came back light — re-priming and retrying once')
                await self._prime_session(attempts=2)
                result = await self._fetch_one(asin)
        except Exception as exc:  # noqa: BLE001 — one bad fetch must not kill the worker
            result = {'asin': asin, 'priceEgp': None, 'blocked': False,
                      'unavailable': False,
                      'error': f'scrapling: {type(exc).__name__}',
                      'matched': None, 'source': 'scrapling'}
        result['id'] = req_id
        _emit(result)

    async def run(self):
        await self.start()
        _emit({'ready': True})
        loop = asyncio.get_running_loop()
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except ValueError:
                _emit({'id': None, 'asin': None, 'priceEgp': None, 'blocked': False,
                       'unavailable': False, 'error': 'scrapling: bad request',
                       'matched': None, 'source': 'scrapling'})
                continue
            if req.get('quit'):
                break
            req_id = req.get('id')
            asin = req.get('asin')
            if not asin or not re.fullmatch(r'[A-Z0-9]{10}', str(asin)):
                _emit({'id': req_id, 'asin': asin, 'priceEgp': None, 'blocked': False,
                       'unavailable': False, 'error': 'no ASIN in amazonUrl',
                       'matched': None, 'source': 'scrapling'})
                continue
            await self.serve(asin, req_id)
        try:
            await self.manager.close()
        except TypeError:
            try:
                self.manager.close()
            except Exception:
                pass
        return 0


def main():
    return asyncio.run(Worker(_env_proxy()).run())


if __name__ == '__main__':
    sys.exit(main())
