import { esc } from '../format.js';

const KEY = 'diana.iosChecklist';

// PRD 15.4 (+ langkah pembuatan shortcut)
export const IOS_CHECKLIST = [
  ['shortcut', '"Diana Capture" shortcut created, with the Web App URL + API key'],
  ['automations', '14 "Notification" automations created (Run Immediately on, Notify When Run off)'],
  ['notif_on', 'Notifications on for all 14 apps (Settings → Notifications → [app])'],
  ['in_app', 'Transaction notifications enabled inside the bank apps (e.g. myBCA, BCA mobile)'],
  ['previews', 'Show Previews = Always; tested while the phone is locked'],
  ['focus', 'Tested with Focus Mode & Low Power Mode on'],
  ['scheduled', 'Scheduled automations at 21:00 & Sunday 19:00 (used from Phase 2)']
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
