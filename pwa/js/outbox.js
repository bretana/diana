/**
 * Offline queue (PRD 14.11): a manual entry that can't reach the server (no signal, server busy, too slow)
 * is kept on the phone and sent again later. Each entry carries a client_ref, so the server saves it once
 * even if an earlier attempt did arrive.
 */
import { call } from './api.js';
import { cacheGet, cacheSet } from './store.js';

const KEY = 'outbox';
export const RETRYABLE = new Set(['network', 'timeout', 'busy']);
let items = null;
let flushing = null;

async function load() {
  if (!items) items = (await cacheGet(KEY)) || [];
  return items;
}
async function save() {
  await cacheSet(KEY, items);
  window.dispatchEvent(new CustomEvent('diana:outbox', { detail: items.length }));
}

export const newRef = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/** Entries still waiting (for showing them as "Not synced"). */
export async function pending() { return (await load()).slice(); }
export function pendingCount() { return items ? items.length : 0; }

export async function enqueue(action, data) {
  await load();
  if (!items.some((x) => x.data.client_ref === data.client_ref)) items.push({ action, data, at: new Date().toISOString() });
  await save();
}

/**
 * Send everything waiting, oldest first. Stops at the first entry that still can't get through.
 * An entry the server refuses (e.g. its account was removed) is dropped and reported.
 * Resolves with { sent, dropped: [{data, error}] }.
 */
export function flush() {
  if (flushing) return flushing;
  flushing = (async () => {
    await load();
    const res = { sent: 0, dropped: [] };
    while (items.length && navigator.onLine !== false) {
      const it = items[0];
      try {
        await call(it.action, it.data);
        res.sent++;
      } catch (e) {
        if (RETRYABLE.has(e.code) || e.code === 'not_configured' || e.code === 'unauthorized') break;
        res.dropped.push({ data: it.data, error: e.code });
      }
      items.shift();
      await save();
    }
    return res;
  })().finally(() => { flushing = null; });
  return flushing;
}

load();
