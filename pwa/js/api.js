import { getConfig, cacheGet, cacheSet } from './store.js';

export class ApiError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const MESSAGES = {
  unauthorized: 'API key ditolak. Cek lagi key di Pengaturan.',
  not_setup: 'Backend belum di-setup. Jalankan setup() di Apps Script.',
  busy: 'Server sedang sibuk, coba lagi sebentar.',
  network: 'Tidak bisa terhubung. Cek internet atau URL Web App.',
  timeout: 'Server terlalu lama menjawab.',
  invalid_amount: 'Nominal tidak valid.',
  server_error: 'Ada error di server. Lihat tab Errors di spreadsheet.'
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
