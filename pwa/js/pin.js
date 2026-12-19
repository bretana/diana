/**
 * PIN 4–6 digit = kunci tampilan di HP ini (PRD 14.1).
 * Disimpan sebagai SHA-256(salt + pin) di localStorage. 5x salah -> jeda 30 dtk, lalu berlipat dua.
 */
const PIN_KEY = 'diana.pin';
const STATE_KEY = 'diana.pinstate';
const HIDDEN_AT_KEY = 'diana.hiddenAt';

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomSalt() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const validPin = (pin) => /^\d{4,6}$/.test(pin);
export function hasPin() { return !!localStorage.getItem(PIN_KEY); }
export function pinLength() {
  try { return JSON.parse(localStorage.getItem(PIN_KEY)).len || 6; } catch { return 6; }
}

export async function setPin(pin) {
  if (!validPin(pin)) throw new Error('PIN harus 4–6 angka');
  const salt = randomSalt();
  localStorage.setItem(PIN_KEY, JSON.stringify({ salt, hash: await sha256(salt + ':' + pin), len: pin.length }));
  localStorage.removeItem(STATE_KEY);
}

function state() {
  try { return JSON.parse(localStorage.getItem(STATE_KEY)) || { fails: 0, until: 0, delay: 30 }; } catch { return { fails: 0, until: 0, delay: 30 }; }
}
function saveState(s) { localStorage.setItem(STATE_KEY, JSON.stringify(s)); }

/** detik tersisa sebelum boleh mencoba lagi */
export function lockoutRemaining() {
  return Math.max(0, Math.ceil((state().until - Date.now()) / 1000));
}

/** -> {ok} | {ok:false, remaining?, lockout?} */
export async function verifyPin(pin) {
  const s = state();
  if (s.until > Date.now()) return { ok: false, lockout: lockoutRemaining() };
  const stored = JSON.parse(localStorage.getItem(PIN_KEY) || 'null');
  if (!stored) return { ok: true };
  const ok = (await sha256(stored.salt + ':' + pin)) === stored.hash;
  if (ok) { saveState({ fails: 0, until: 0, delay: 30 }); return { ok: true }; }
  s.fails += 1;
  if (s.fails >= 5) {
    s.until = Date.now() + s.delay * 1000;
    s.delay *= 2;
    s.fails = 0;
    saveState(s);
    return { ok: false, lockout: lockoutRemaining() };
  }
  saveState(s);
  return { ok: false, remaining: 5 - s.fails };
}

export function markHidden() { sessionStorage.setItem(HIDDEN_AT_KEY, String(Date.now())); }
export function shouldRelock(lockAfterSec) {
  const t = parseInt(sessionStorage.getItem(HIDDEN_AT_KEY) || '0', 10);
  return t > 0 && Date.now() - t > lockAfterSec * 1000;
}
export function clearHidden() { sessionStorage.removeItem(HIDDEN_AT_KEY); }
