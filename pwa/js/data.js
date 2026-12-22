/**
 * Local-first data: every screen paints the last known answer immediately (memory → IndexedDB),
 * then refreshes from the server in the background. The next screens are fetched in advance.
 * Apps Script needs ~1–3 s per request, so the app should never sit on a blank "Loading…".
 */
import { call } from './api.js';
import { cacheGet, cacheSet } from './store.js';

const mem = new Map();
const fetchedAt = new Map(); // key -> ms of the last server answer (IndexedDB copies count as old)
const inflight = new Map();
const FRESH_MS = 20000;      // an answer this young is reused without asking the server again
const PREFETCH_MS = 60000;   // prefetch a key at most once a minute
const age = (k) => Date.now() - (fetchedAt.get(k) || 0);
const keyOf = (action, data) => 'q:' + action + ':' + JSON.stringify(data || {});

/** Last known result (memory only, synchronous). */
export function peek(action, data) { return mem.get(keyOf(action, data)) || null; }

/** Last known result from memory or IndexedDB. */
export async function cached(action, data) {
  const k = keyOf(action, data);
  if (mem.has(k)) return mem.get(k);
  const v = await cacheGet(k);
  if (v) mem.set(k, v);
  return v;
}

/** Fetch now (de-duplicated: a prefetch already on its way is reused) and remember the answer. */
export function fetchFresh(action, data, { fresh = false } = {}) {
  const k = keyOf(action, data);
  if (!fresh && inflight.has(k)) return inflight.get(k);
  const p = call(action, fresh ? { ...data, fresh: true } : data)
    .then((res) => { mem.set(k, res); fetchedAt.set(k, Date.now()); cacheSet(k, res); return res; })
    .finally(() => inflight.delete(k));
  inflight.set(k, p);
  return p;
}

/**
 * Stale-while-revalidate: onData(result, {stale}) is called with the cached answer first (if any),
 * then with the fresh one. Resolves with the fresh answer; rejects only when there was nothing cached.
 */
export async function swr(action, data, onData, opts = {}) {
  const old = await cached(action, data);
  if (old) onData(old, { stale: true });
  if (old && !opts.fresh && age(keyOf(action, data)) < FRESH_MS) return old; // just fetched: no extra request
  try {
    const res = await fetchFresh(action, data, opts);
    onData(res, { stale: false });
    return res;
  } catch (e) {
    if (!old) throw e;
    return old;
  }
}

/** The default Transactions query; shared with the prefetch so both use the same cache entry. */
export function txQuery(f, offset = 0) {
  return { period_id: f.period_id || '', account_id: f.account_id || '', category_id: f.category_id || '', status: f.status || '', q: f.q || '', limit: 100, offset };
}

/** Warm the caches of the main tabs right after Home has its data (reads are cheap and run in parallel). */
export function prefetch(boot) {
  if (!boot) return;
  const jobs = [
    ['budget.list', {}],
    ['tx.list', txQuery({ period_id: boot.period.id })],
    ['insights.get', {}]
  ];
  if (boot.summary?.needs_review) jobs.push(['review.list', {}]);
  for (const [a, d] of jobs) {
    if (age(keyOf(a, d)) < PREFETCH_MS) continue;
    fetchFresh(a, d).catch(() => { /* best effort */ });
  }
}

/** After an edit: every answer is now old. The current screen re-fetches its own data when it repaints. */
export function revalidate() {
  fetchedAt.clear();
  return Promise.resolve();
}
