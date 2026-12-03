// Lane (i) — Scrapling (free, persistent-session fetch of amazon.eg).
// The checker talks to ONE long-lived Python worker
// (scripts/scrapling-worker.py) over stdio (JSON lines): the worker
// holds a single Spider SessionManager session, so Amazon sees one
// stable session and serves the full product page with the buy-box
// price. A fresh one-shot fetch gets a ~300 KB "light" page with NO
// price anywhere, so per-product subprocess spawns would not work —
// the session is the whole point (verified 2026-12-02: Spider session
// 4/5 full pages in two runs, standalone Fetcher.get 2/5).
//
// The lane is FREE (no credits), so it runs FIRST among the fallbacks,
// after direct + Worker, before Bright Data — it saves metered credits
// when it prices. It is capped per run (SCRAPLING_RUN_CAP, default
// 400) to bound RUN TIME, not credits: the worker is sequential at
// ~1 fetch / 2.5 s, so 400 calls is ~17 min max. Raise only after the
// worker gets concurrency.
//
// Availability: needs the scrapling venv (~/workspace/scrapling-venv)
// plus the worker script. On machines without them (e.g. the GitHub
// Actions runners) hasScrapling() is false and the lane is skipped
// silently, exactly like a lane with no key. If the worker fails to
// start or dies mid-run, fetchPriceViaScrapling returns null and the
// checker moves on to Bright Data — the lane can never break a run.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Per-run cap (see header). Env override for tuning; default 400.
export const SCRAPLING_RUN_CAP = Number(process.env.SCRAPLING_RUN_CAP) || 400;

export function scraplingPython() {
  return process.env.SCRAPLING_PYTHON
    || path.join(homedir(), 'workspace', 'scrapling-venv', 'bin', 'python');
}

export function scraplingWorkerScript() {
  return process.env.SCRAPLING_WORKER
    || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'scrapling-worker.py');
}

/** True when the lane can run on this machine (venv + worker script exist). */
export function hasScrapling() {
  return existsSync(scraplingPython()) && existsSync(scraplingWorkerScript());
}

/** Normalise a worker JSON answer to the shared lane shape. */
export function normalizeScraplingResult(r) {
  if (!r || typeof r !== 'object') {
    return { priceEgp: null, blocked: false, unavailable: false, error: 'scrapling: bad worker response', matched: null, source: 'scrapling' };
  }
  const price = typeof r.priceEgp === 'number' && Number.isFinite(r.priceEgp) ? r.priceEgp : null;
  return {
    priceEgp: price,
    blocked: !!r.blocked,
    unavailable: !!r.unavailable,
    error: typeof r.error === 'string' ? r.error : (r.error != null ? String(r.error) : null),
    matched: typeof r.matched === 'string' ? r.matched : null,
    source: 'scrapling',
  };
}

let child = null;         // the worker process (one per check run)
let childReady = null;    // promise<boolean> — resolves once the ready line arrives
let readyResolve = null;
let workerDead = false;
let buffer = '';
let nextId = 1;
const pending = new Map(); // id -> { resolve, timer }

function onWorkerLine(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return; // ignore garbage on stdout
  }
  if (typeof obj.ready === 'boolean') {
    if (readyResolve) {
      readyResolve(obj.ready);
      readyResolve = null;
    }
    if (!obj.ready) {
      workerDead = true;
      try {
        child?.kill();
      } catch {}
    }
    return;
  }
  const entry = obj.id != null ? pending.get(obj.id) : null;
  if (entry) {
    pending.delete(obj.id);
    clearTimeout(entry.timer);
    entry.resolve(obj);
  }
}

function ensureWorker() {
  if (workerDead) return Promise.resolve(false);
  if (child) return childReady;
  child = spawn(scraplingPython(), ['-u', scraplingWorkerScript()], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  childReady = new Promise((resolve) => {
    readyResolve = resolve;
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) onWorkerLine(line);
    }
  });
  // Worker diagnostics go to stderr; keep them out of the checker log
  // unless debugging (the worker only logs warm-up/priming notes).
  child.stderr.on('data', () => {});
  const onDead = () => {
    workerDead = true;
    if (readyResolve) {
      readyResolve(false);
      readyResolve = null;
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ id, asin: null, priceEgp: null, blocked: false, unavailable: false, error: 'scrapling: worker exited', matched: null, source: 'scrapling' });
    }
    pending.clear();
    child = null;
  };
  child.on('exit', onDead);
  child.on('error', onDead);
  // If the ready line never arrives, give up after 60 s (venv python
  // startup + warm-up + priming is ~10 s normally).
  setTimeout(() => {
    if (readyResolve) {
      readyResolve(false);
      readyResolve = null;
      workerDead = true;
      try {
        child?.kill();
      } catch {}
    }
  }, 60000);
  return childReady;
}

/**
 * Try Scrapling for one product. Returns null when the lane is not
 * available on this machine (skip silently) or the worker is dead.
 * Otherwise returns the normalised lane result:
 * {priceEgp|null, error|null, unavailable:bool, blocked:bool,
 *  matched:string|null, source:'scrapling'}.
 */
export async function fetchPriceViaScrapling(product, timeoutMs = 30000) {
  if (!hasScrapling()) return null;
  const m = String(product.amazonUrl || '').match(/\/dp\/([A-Z0-9]{10})/);
  if (!m) {
    return { priceEgp: null, error: 'no ASIN in amazonUrl', unavailable: false, blocked: false, matched: null, source: 'scrapling' };
  }
  const asin = m[1];
  const ok = await ensureWorker();
  if (!ok || workerDead || !child) return null;
  const id = nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ priceEgp: null, error: 'scrapling: timeout', unavailable: false, blocked: false, matched: null, source: 'scrapling' });
    }, timeoutMs);
    pending.set(id, { resolve: (obj) => resolve(normalizeScraplingResult(obj)), timer });
    try {
      child.stdin.write(JSON.stringify({ id, asin }) + '\n');
    } catch (err) {
      pending.delete(id);
      clearTimeout(timer);
      resolve({ priceEgp: null, error: `scrapling: ${err?.message || err}`, unavailable: false, blocked: false, matched: null, source: 'scrapling' });
    }
  });
}

/** Stop the worker at the end of a check run (best effort). */
export async function shutdownScrapling() {
  if (!child) return;
  const proc = child;
  try {
    proc.stdin.write(JSON.stringify({ quit: true }) + '\n');
  } catch {}
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 5000);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
  if (child === proc) child = null;
}
