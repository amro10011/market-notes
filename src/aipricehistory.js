// Cross-check ONLY — AIPriceHistory MCP (free, 100 products/week).
// NOT a pricing lane: it never sets baselines and never feeds the
// checker directly. It independently answers "what has this ASIN cost
// on amazon.eg?" from AIPriceHistory's own daily checks, so a price our
// lanes report can be sanity-checked against a second source.
//
// API (verified 2026-11-27 from https://aipricehistory.com/mcp):
//   MCP over Streamable HTTP at https://aipricehistory.com/api/mcp
//   Auth: Authorization: Bearer <access key> (AIPH_API_KEY; the key is
//   created in the panel on that page and shown once — no Google OAuth
//   flow here, the key is the way in for scripts).
//   Tool: get_price_history {asin, marketplace: 'amazon.eg', days?}
//   Returns title, currency, current price, lowest/highest with dates,
//   average, dated price changes. ~1 check/day freshness.
// Free budget: 100 DIFFERENT products/week (Mon–Sun, India time).
// Re-asking the same ASIN in the same week is free; an ASIN
// AIPriceHistory does not track is not counted (but its history only
// starts once someone submits the link on the site).
// A local ledger (data/aiph-usage.json) records which ASINs were first
// asked each week so the 100/week budget is never burned by accident.
//
// UNTESTED live (no key yet — Amr creates the free account and pastes
// the key). Skipped silently when AIPH_API_KEY is not set. When a key
// exists, verify the first live call before trusting any cross-check.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootDir } from './config.js';

const MCP_URL = 'https://aipricehistory.com/api/mcp';
const WEEKLY_BUDGET = 100;

export function hasKey() {
  return !!process.env.AIPH_API_KEY;
}

/** Monday (00:00 Asia/Kolkata) starting the week containing `now`. IST has no DST, so a fixed +05:30 shift is exact. */
export function weekStartIST(now = new Date()) {
  const istMs = now.getTime() + 5.5 * 3600 * 1000;
  const d = new Date(istMs);
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysSinceMonday));
  return monday.toISOString().slice(0, 10);
}

function usageFile() {
  return join(rootDir(), 'data', 'aiph-usage.json');
}

function loadUsage() {
  try {
    if (!existsSync(usageFile())) return { weekStart: weekStartIST(), asins: [] };
    const u = JSON.parse(readFileSync(usageFile(), 'utf8'));
    if (u.weekStart !== weekStartIST()) return { weekStart: weekStartIST(), asins: [] };
    return { weekStart: u.weekStart, asins: Array.isArray(u.asins) ? u.asins : [] };
  } catch {
    return { weekStart: weekStartIST(), asins: [] };
  }
}

function saveUsage(usage) {
  mkdirSync(join(rootDir(), 'data'), { recursive: true });
  writeFileSync(usageFile(), JSON.stringify(usage, null, 2) + '\n', 'utf8');
}

/** True when asking for `asin` this week stays inside the 100/week budget. Re-asks of an ASIN already asked this week are free. */
export function budgetCheck(usage, asin) {
  return usage.asins.includes(asin) || usage.asins.length < WEEKLY_BUDGET;
}

/** Parse a get_price_history tool result into {priceEgp, lowest, highest, average, checks}. Tolerant: the tool returns prose or JSON. */
export function parsePriceHistoryText(text) {
  const out = { priceEgp: null, lowest: null, highest: null, average: null, checks: null };
  if (!text) return out;
  try {
    const obj = JSON.parse(text);
    const num = (v) => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (v && typeof v === 'object' && typeof v.amount === 'number') return v.amount;
      if (typeof v === 'string') {
        const n = parseFloat(v.replace(/,/g, ''));
        return Number.isFinite(n) ? n : null;
      }
      return null;
    };
    out.priceEgp = num(obj.currentPrice ?? obj.current_price ?? obj.price ?? obj.current);
    out.lowest = num(obj.lowestPrice ?? obj.lowest_price ?? obj.lowest);
    out.highest = num(obj.highestPrice ?? obj.highest_price ?? obj.highest);
    out.average = num(obj.averagePrice ?? obj.average_price ?? obj.average);
    out.checks = typeof obj.checks === 'number' ? obj.checks
      : typeof obj.numberOfChecks === 'number' ? obj.numberOfChecks : null;
    if (out.priceEgp != null) return out;
  } catch { /* not JSON — fall through to regex */ }
  let m = text.match(/current[^0-9]{0,120}?EGP\s*([\d,]+\.?\d*)/i);
  if (!m) m = text.match(/EGP\s*([\d,]+\.?\d*)/);
  if (m) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (Number.isFinite(n)) out.priceEgp = n;
  }
  return out;
}

/** Parse one MCP response body (plain JSON or SSE text/event-stream) into the JSON-RPC result object. */
export function parseMcpBody(bodyText, contentType = '') {
  if (contentType.includes('text/event-stream')) {
    const lines = bodyText.split('\n').filter((l) => l.startsWith('data:'));
    if (lines.length === 0) return null;
    try {
      return JSON.parse(lines[lines.length - 1].slice('data:'.length).trim());
    } catch {
      return null;
    }
  }
  try {
    return JSON.parse(bodyText);
  } catch {
    return null;
  }
}

async function mcpCall(payload, sessionId, timeoutMs) {
  const key = process.env.AIPH_API_KEY;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${key}`,
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(MCP_URL, { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
    const text = await res.text();
    const nextSession = res.headers.get('mcp-session-id') || sessionId;
    if (!res.ok) return { ok: false, error: `aipricehistory HTTP ${res.status}`, sessionId: nextSession };
    const parsed = parseMcpBody(text, res.headers.get('content-type') || '');
    if (!parsed) return { ok: false, error: 'aipricehistory: unreadable MCP response', sessionId: nextSession };
    if (parsed.error) return { ok: false, error: `aipricehistory: ${parsed.error.message || JSON.stringify(parsed.error)}`, sessionId: nextSession };
    return { ok: true, result: parsed.result, sessionId: nextSession };
  } catch (err) {
    return { ok: false, error: String(err?.message || err), sessionId };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask AIPriceHistory for one ASIN's amazon.eg price history.
 * Returns null when no key is configured (skip silently), or when the
 * weekly budget is exhausted. Otherwise returns
 * {priceEgp|null, currency:'EGP', lowest, highest, average, checks,
 *  error:string|null, source:'aipricehistory'}.
 * The weekly ledger is updated only on a successful lookup.
 */
export async function fetchPriceHistory(asin, { days = null, timeoutMs = 30000 } = {}) {
  const key = process.env.AIPH_API_KEY;
  if (!key) return null;
  const usage = loadUsage();
  if (!budgetCheck(usage, asin)) {
    return { priceEgp: null, currency: 'EGP', lowest: null, highest: null, average: null, checks: null, error: 'weekly budget exhausted (100 products/week)', source: 'aipricehistory' };
  }
  // MCP handshake: initialize, then notifications/initialized.
  let sessionId = null;
  const init = await mcpCall(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'amazon-eg-tracker-4000', version: '1.0.0' } } },
    sessionId, timeoutMs,
  );
  if (!init.ok) return { priceEgp: null, currency: 'EGP', lowest: null, highest: null, average: null, checks: null, error: init.error, source: 'aipricehistory' };
  sessionId = init.sessionId;
  await mcpCall({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId, timeoutMs);

  const args = { asin, marketplace: 'amazon.eg' };
  if (days) args.days = days;
  const call = await mcpCall(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_price_history', arguments: args } },
    sessionId, timeoutMs,
  );
  if (!call.ok) return { priceEgp: null, currency: 'EGP', lowest: null, highest: null, average: null, checks: null, error: call.error, source: 'aipricehistory' };
  const content = call.result?.content || [];
  if (call.result?.isError) {
    const text = content.map((c) => c.text || '').join('\n');
    return { priceEgp: null, currency: 'EGP', lowest: null, highest: null, average: null, checks: null, error: text.slice(0, 200) || 'aipricehistory tool error', source: 'aipricehistory' };
  }
  const text = content.map((c) => c.text || '').join('\n');
  const parsed = parsePriceHistoryText(text);
  if (parsed.priceEgp == null && !parsed.lowest && !parsed.highest) {
    return { priceEgp: null, currency: 'EGP', lowest: null, highest: null, average: null, checks: null, error: 'no price in aipricehistory answer (ASIN may be untracked)', source: 'aipricehistory' };
  }
  if (!usage.asins.includes(asin)) {
    usage.asins.push(asin);
    saveUsage(usage);
  }
  return { ...parsed, currency: 'EGP', error: null, source: 'aipricehistory' };
}
