import { esc, rp, time, fullDate } from './format.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let toastTimer;
let alertUntil = 0;
export function toast(msg, ms = 2600) {
  if (Date.now() < alertUntil) return; // a budget alert is showing; don't cover it
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/** Budget alert: stays 7 s and is not replaced by ordinary toasts. */
export function alertToast(msg) {
  alertUntil = 0;
  toast(msg, 7000);
  alertUntil = Date.now() + 7000;
}
window.addEventListener('diana:alert', (e) => alertToast(e.detail));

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

/** Tell the app that data changed (it refreshes bootstrap and re-renders the current screen). */
export function changed(msg) {
  if (msg) toast(msg);
  window.dispatchEvent(new CustomEvent('diana:changed'));
}

const SRC = { notification: 'Notification', manual: 'Manual entry', telegram: 'Telegram', reconciliation: 'Reconciliation' };
const TYPES = ['expense', 'income', 'transfer_internal', 'refund', 'cashback', 'reimbursement', 'fee', 'adjustment'];

export function catChips(boot, kind, selected, order) {
  const cats = (boot?.categories || []).filter((c) => c.kind === kind);
  const ids = order ? order.filter((id) => cats.some((c) => c.id === id)) : cats.map((c) => c.id);
  const m = catMap(boot);
  return ids.map((id) => `<button class="chip" data-cat="${esc(id)}" aria-pressed="${id === selected}">${esc(m[id].icon)} ${esc(m[id].name)}</button>`).join('');
}

/** Transaction detail with editing (PRD 14.4). Loads tx.get for notifications + history. */
export async function txDetail(t, boot) {
  const { call, errorText } = await import('./api.js');
  const s = sheet('<h3>Loading…</h3>');
  let d;
  try { d = await call('tx.get', { id: t.id }); } catch (e) { s.el.innerHTML = `<h3>${esc(errorText(e))}</h3><div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`; return; }
  t = d.tx;
  const c = catMap(boot)[t.category_id] || { icon: '', name: t.category_id };
  const accs = (boot?.accounts || []).filter((a) => a.active !== false);
  const isVoid = t.status === 'void';
  const kind = t.direction === 'in' ? 'income' : 'expense';
  const local = new Date(new Date(t.occurred_at).getTime() + 7 * 3600e3).toISOString().slice(0, 16);
  s.el.innerHTML = `<h3>${esc(t.merchant_raw || c.name)}${STATUS_TAG[t.status] || (isVoid ? '<span class="tag">void</span>' : '')}</h3>
    <div class="amount-display num ${amountClass(t)}" style="text-align:left;font-size:32px">${rp(t.amount)}</div>
    ${t.status === 'possible_duplicate' && d.linked ? `<div class="card warn-card"><b>Possible duplicate</b> of ${rp(d.linked.amount)} · ${esc(d.linked.merchant_raw || '')} · ${time(d.linked.occurred_at)}
      <div class="btn-row"><button class="btn secondary" id="keep">2 transactions</button><button class="btn" id="merge">Duplicate</button></div></div>` : ''}
    ${isVoid ? '' : `<div class="small muted" style="margin:12px 4px 6px">Category</div>
    <div class="chips" id="cats">${catChips(boot, t.type === 'transfer_internal' || t.type === 'adjustment' ? 'system' : kind, t.category_id)}
      ${t.type === 'transfer_internal' || t.type === 'adjustment' ? '' : catChips(boot, 'system', t.category_id)}</div>
    <label class="check"><input type="checkbox" id="remember" checked> Remember for this merchant</label>
    <label class="field"><span>Account</span><select class="input" id="acc">${(t.account_id === 'unknown' ? '<option value="unknown" selected>Unknown — choose</option>' : '') + accs.map((a) => `<option value="${esc(a.id)}" ${a.id === t.account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Type</span><select class="input" id="type">${TYPES.map((x) => `<option ${x === t.type ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <label class="field"><span>Date & time</span><input class="input" type="datetime-local" id="when" value="${local}"></label>
    <label class="field"><span>Note</span><input class="input" id="note" value="${esc(t.note || '')}"></label>
    <label class="check"><input type="checkbox" id="avg" ${t.exclude_from_avg ? 'checked' : ''}> Exclude from daily average</label>
    <div class="btn-row"><button class="btn" id="save">Save</button></div>
    <div class="btn-row">
      ${t.status === 'pending' || t.status === 'needs_review' ? '<button class="btn secondary" id="confirm">Confirm</button>' : ''}
      <button class="btn secondary" id="split">Split</button>
      ${t.direction === 'out' && !t.linked_id ? '<button class="btn secondary" id="topup">Top-up to my account</button>' : ''}
    </div>`}
    <dl class="kv" style="margin-top:14px">
      <dt>Status</dt><dd>${esc(t.status)}</dd>
      <dt>Source</dt><dd>${esc(SRC[t.source] || t.source)} · ${esc(t.category_source || '')}${t.confidence != null ? ' · ' + Math.round(t.confidence * 100) + '%' : ''}</dd>
      ${d.linked ? `<dt>Linked</dt><dd>${esc(d.linked.type)} · ${rp(d.linked.amount)} · ${esc(accMap(boot)[d.linked.account_id]?.name || d.linked.account_id)}</dd>` : ''}
      ${d.parts.length ? `<dt>Split into</dt><dd>${d.parts.map((p) => esc(catMap(boot)[p.category_id]?.name || p.category_id) + ' ' + rp(p.amount)).join(', ')}</dd>` : ''}
    </dl>
    ${d.raws.length ? `<details style="margin-top:10px"><summary class="small muted">Notifications (${d.raws.length})</summary>${d.raws.map((r) => `<pre class="raw">${esc(r.source_app)} · ${esc(fullDate(r.received_at))}\n${esc(r.title)}\n${esc(r.body)}</pre>`).join('')}</details>` : ''}
    ${d.history.length ? `<details style="margin-top:6px"><summary class="small muted">Change history (${d.history.length})</summary><div class="small">${d.history.map((h) => `<div>${esc(fullDate(h.at))} · ${esc(h.actor)} · ${esc(h.action)}${diff(h.before, h.after)}</div>`).join('')}</div></details>` : ''}
    <div class="btn-row">${isVoid ? '' : '<button class="btn danger" id="void">Void</button>'}<button class="btn secondary" data-close>Close</button></div>`;

  const run = async (action, data, msg) => {
    try { await call(action, data); s.close(); changed(msg); } catch (e) { toast(errorText(e)); }
  };
  const on = (id, fn) => { const b = s.el.querySelector('#' + id); if (b) b.addEventListener('click', fn); };
  on('keep', () => run('tx.unmerge', { id: t.id }, 'Kept as 2 transactions ✓'));
  on('merge', () => run('tx.merge', { id: t.id }, 'Merged ✓'));
  on('confirm', () => run('tx.update', { id: t.id, status: 'confirmed' }, 'Confirmed ✓'));
  on('void', () => run('tx.void', { id: t.id }, 'Voided'));
  on('topup', () => pickAccount(boot, t.account_id, (to) => run('tx.update', { id: t.id, to_account_id: to }, 'Marked as top-up ✓')));
  on('split', () => { s.close(); splitSheet(t, boot); });
  const cats = s.el.querySelector('#cats');
  if (cats) cats.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    cats.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });
  on('save', () => {
    const data = { id: t.id };
    const cat = cats.querySelector('[aria-pressed="true"]')?.dataset.cat;
    if (cat && cat !== t.category_id) { data.category_id = cat; data.remember_merchant = s.el.querySelector('#remember').checked; }
    const acc = s.el.querySelector('#acc').value;
    if (acc !== t.account_id && acc !== 'unknown') data.account_id = acc;
    const type = s.el.querySelector('#type').value;
    if (type !== t.type && !data.category_id) data.type = type;
    const when = s.el.querySelector('#when').value;
    if (when && when !== local) data.occurred_at = when + ':00+07:00';
    const note = s.el.querySelector('#note').value;
    if (note !== (t.note || '')) data.note = note;
    const avg = s.el.querySelector('#avg').checked;
    if (avg !== !!t.exclude_from_avg) data.exclude_from_avg = avg;
    if (Object.keys(data).length === 1) { s.close(); return; }
    run('tx.update', data, 'Saved ✓');
  });
}

function diff(before, after) {
  if (!before || !after) return '';
  const keys = ['status', 'category_id', 'type', 'account_id', 'amount', 'merchant_raw', 'note', 'linked_id'].filter((k) => before[k] !== after[k]);
  return keys.length ? ': ' + keys.map((k) => `${k} ${esc(String(before[k] ?? ''))} → ${esc(String(after[k] ?? ''))}`).join(', ') : '';
}

export function pickAccount(boot, exceptId, onPick, title = 'Moved to which of my accounts?') {
  const accs = (boot?.accounts || []).filter((a) => a.active !== false && a.id !== exceptId);
  const s = sheet(`<h3>${esc(title)}</h3><div class="chips">${accs.map((a) => `<button class="chip" data-a="${esc(a.id)}">${esc(a.name)}</button>`).join('')}</div>
    <div class="btn-row"><button class="btn secondary" data-close>Cancel</button></div>`);
  s.el.addEventListener('click', (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) { s.close(); onPick(a); } });
}

export async function splitSheet(t, boot) {
  const { call, errorText } = await import('./api.js');
  const kind = t.direction === 'in' ? 'income' : 'expense';
  const opts = (boot?.categories || []).filter((c) => c.kind === kind).map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('');
  const line = (amt, cat) => `<div class="split-line"><input class="input num" inputmode="numeric" placeholder="Amount" value="${amt || ''}"><select class="input">${opts.replace(`value="${cat}"`, `value="${cat}" selected`)}</select></div>`;
  const s = sheet(`<h3>Split ${rp(t.amount)}</h3><div id="lines">${line('', t.category_id)}${line('', t.category_id)}</div>
    <button class="btn ghost" id="more">+ Add part</button><p class="help" id="left"></p>
    <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn" id="ok">Split</button></div>`);
  const lines = s.el.querySelector('#lines');
  const parts = () => [...lines.querySelectorAll('.split-line')].map((l) => ({ amount: parseInt(l.querySelector('input').value.replace(/\D/g, ''), 10) || 0, category_id: l.querySelector('select').value }));
  const paint = () => { const left = t.amount - parts().reduce((a, p) => a + p.amount, 0); s.el.querySelector('#left').textContent = left ? `Left to assign: ${rp(left)}` : 'Adds up ✓'; };
  lines.addEventListener('input', paint);
  s.el.querySelector('#more').addEventListener('click', () => { lines.insertAdjacentHTML('beforeend', line('', t.category_id)); paint(); });
  s.el.querySelector('#ok').addEventListener('click', async () => {
    try { await call('tx.split', { id: t.id, parts: parts().filter((p) => p.amount > 0) }); s.close(); changed('Split ✓'); }
    catch (e) { toast(e.code === 'split_sum_mismatch' ? 'Parts must add up to the total.' : errorText(e)); }
  });
  paint();
}
