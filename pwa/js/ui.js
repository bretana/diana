import { esc, rp, time } from './format.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let toastTimer;
export function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/** Bottom sheet. Kembalikan {el, close}. */
export function sheet(html, { onClose } = {}) {
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { back.remove(); onClose && onClose(); };
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
  document.body.appendChild(back);
  return { el: back.querySelector('.sheet'), close };
}

export function catMap(boot) {
  const m = {};
  (boot?.categories || []).forEach((c) => { m[c.id] = c; });
  return m;
}
export function accMap(boot) {
  const m = {};
  (boot?.accounts || []).forEach((a) => { m[a.id] = a; });
  m.unknown = { id: 'unknown', name: 'Unknown account' };
  return m;
}

const STATUS_TAG = {
  needs_review: '<span class="tag warn">review</span>',
  pending: '<span class="tag">pending</span>',
  possible_duplicate: '<span class="tag warn">duplicate?</span>'
};

export function amountClass(t) {
  if (t.type === 'transfer_internal' || t.type === 'adjustment') return 'transfer';
  return t.direction === 'in' ? 'in' : 'out';
}

export function txRow(t, boot) {
  const c = catMap(boot)[t.category_id] || { icon: '•', name: t.category_id };
  const a = accMap(boot)[t.account_id] || { name: t.account_id };
  const cls = amountClass(t);
  const sign = cls === 'in' ? '+' : cls === 'out' ? '−' : '';
  const title = t.merchant_raw || c.name;
  return `<button class="row" data-tx="${esc(t.id)}">
    <span class="ic">${esc(c.icon)}</span>
    <span class="main"><div class="t1">${esc(title)}${STATUS_TAG[t.status] || ''}</div>
    <div class="t2">${esc(c.name)} · ${esc(a.name)} · ${time(t.occurred_at)}</div></span>
    <span class="amt num ${cls}">${sign}${rp(t.amount)}</span></button>`;
}

export function txDetail(t, boot) {
  const c = catMap(boot)[t.category_id] || { icon: '', name: t.category_id };
  const a = accMap(boot)[t.account_id] || { name: t.account_id };
  const SRC = { notification: 'Notification', manual: 'Manual entry', telegram: 'Telegram', reconciliation: 'Reconciliation' };
  sheet(`<h3>${esc(t.merchant_raw || c.name)}</h3>
    <div class="amount-display num" style="text-align:left;font-size:32px">${rp(t.amount)}</div>
    <dl class="kv">
      <dt>Category</dt><dd>${esc(c.icon)} ${esc(c.name)}</dd>
      <dt>Account</dt><dd>${esc(a.name)}</dd>
      <dt>Type</dt><dd>${esc(t.type)} (${t.direction === 'in' ? 'in' : 'out'})</dd>
      <dt>Status</dt><dd>${esc(t.status)}</dd>
      <dt>Time</dt><dd>${esc(new Date(t.occurred_at).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta' }))}</dd>
      <dt>Source</dt><dd>${esc(SRC[t.source] || t.source)}</dd>
      ${t.note ? `<dt>Note</dt><dd>${esc(t.note)}</dd>` : ''}
    </dl>
    <p class="help">Editing category, split, void and change history arrive in Phase 1.</p>
    <div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`);
}
