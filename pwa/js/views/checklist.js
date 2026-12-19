import { esc } from '../format.js';

const KEY = 'diana.iosChecklist';

// PRD 15.4 (+ langkah pembuatan shortcut)
export const IOS_CHECKLIST = [
  ['shortcut', 'Shortcut "Diana Capture" dibuat, berisi URL Web App + API key'],
  ['automations', '14 automation "Notification" dibuat (Run Immediately aktif, Notify When Run mati)'],
  ['notif_on', 'Notifikasi aktif untuk ke-14 app (Settings → Notifications → [app])'],
  ['in_app', 'Notifikasi transaksi diaktifkan di dalam app bank (mis. myBCA, BCA mobile)'],
  ['previews', 'Show Previews = Always; sudah diuji saat HP terkunci'],
  ['focus', 'Sudah diuji dengan Focus Mode & Low Power Mode aktif'],
  ['scheduled', 'Automation terjadwal 21:00 & Minggu 19:00 (dipakai mulai Fase 2)']
];

function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }

export function checklistHtml() {
  const s = load();
  return IOS_CHECKLIST.map(([k, label]) => `<label class="check"><input type="checkbox" data-ck="${k}" ${s[k] ? 'checked' : ''}><span>${esc(label)}</span></label>`).join('');
}

export function bindChecklist(root) {
  root.querySelectorAll('[data-ck]').forEach((cb) => cb.addEventListener('change', () => {
    const s = load();
    s[cb.dataset.ck] = cb.checked;
    localStorage.setItem(KEY, JSON.stringify(s));
  }));
}
