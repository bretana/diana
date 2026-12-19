/** Konfigurasi (localStorage) + cache data (IndexedDB). Tidak ada yang masuk URL. */
const CFG_KEY = 'diana.cfg';

export function getConfig() {
  try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; }
}
export function setConfig(patch) {
  const next = { ...getConfig(), ...patch };
  localStorage.setItem(CFG_KEY, JSON.stringify(next));
  return next;
}
export function isConfigured() {
  const c = getConfig();
  return !!(c.url && c.key);
}

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open('diana', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

export async function cacheGet(key) {
  try {
    const d = await db();
    return await new Promise((resolve, reject) => {
      const r = d.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => reject(r.error);
    });
  } catch { return null; }
}

export async function cacheSet(key, value) {
  try {
    const d = await db();
    await new Promise((resolve, reject) => {
      const tx = d.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* cache opsional */ }
}

export async function wipeAll() {
  localStorage.clear();
  try {
    const d = await db();
    d.close();
  } catch { /* abaikan */ }
  dbp = null;
  await new Promise((resolve) => {
    const r = indexedDB.deleteDatabase('diana');
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}
