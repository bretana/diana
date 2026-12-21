import { getConfig, cacheGet, cacheSet } from './store.js';

export class ApiError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const MESSAGES = {
  unauthorized: 'API key rejected. Check the key in Settings.',
  not_setup: 'Backend is not set up. Run setup() in Apps Script.',
  busy: 'Server is busy, try again in a moment.',
  network: 'Can\'t connect. Check your internet or the Web App URL.',
  timeout: 'The server took too long to respond.',
  invalid_amount: 'Invalid amount.',
  server_error: 'Server error. See the Errors tab in the spreadsheet.',
  not_configured: 'Web App URL and API key are not set.',
  bad_response: 'Unexpected response from the server.',
  invalid_category: 'Invalid category.',
  invalid_account: 'Invalid account.',
  invalid_balance: 'Invalid balance.',
  not_found: 'Not found (maybe already changed). Pull to refresh.',
  tx_void: 'This transaction is void.',
  cannot_link: 'This transaction is already linked.',
  invalid_date: 'Invalid date.',
  invalid_regex: 'The regex is not valid.',
  invalid_merge: 'Can\'t merge these two.',
  not_merged: 'This transaction was not merged.'
};
export const errorText = (e) => MESSAGES[e?.code] || e?.code || String(e);

/** POST text/plain (tanpa CORS preflight), body JSON {key, action, data}. */
export async function call(action, data = {}, opts = {}) {
  const cfg = opts.config || getConfig();
  if (!cfg.url || !cfg.key) throw new ApiError('not_configured');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || 25000);
  let res;
  try {
    res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: cfg.key, action, data }),
      redirect: 'follow',
      cache: 'no-store',
      signal: ctrl.signal
    });
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
  let json;
  try { json = await res.json(); } catch { throw new ApiError('bad_response'); }
  if (!json.ok) throw new ApiError(json.error || 'server_error');
  // budget alerts (PRD 9.3) come back with the write that crossed the threshold
  if (json.notify && action !== 'digest') window.dispatchEvent(new CustomEvent('diana:alert', { detail: json.notify }));
  return json.data;
}

/** bootstrap: tampilkan cache dulu (onCached), lalu ambil terbaru. */
export async function bootstrap({ onCached, fresh = false } = {}) {
  if (onCached) {
    const cached = await cacheGet('bootstrap');
    if (cached) onCached(cached);
  }
  const data = await call('bootstrap', { fresh });
  await cacheSet('bootstrap', data);
  return data;
}
