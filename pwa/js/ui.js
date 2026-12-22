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
/* Page scroll is frozen while a sheet is open (iOS scrolls the page behind otherwise). */
let lockedY = null;
function syncScrollLock() {
  const open = !!document.querySelector('.sheet-back');
  const b = document.body;
  if (open && lockedY === null) {
    lockedY = window.scrollY;
    Object.assign(b.style, { position: 'fixed', top: `-${lockedY}px`, left: '0', right: '0', overflow: 'hidden' });
  } else if (!open && lockedY !== null) {
    Object.assign(b.style, { position: '', top: '', left: '', right: '', overflow: '' });
    window.scrollTo(0, lockedY);
    lockedY = null;
  }
}

/** Page scroll position while a sheet has the page frozen (window.scrollY reads 0 then). */
export function lockedScrollY() { return lockedY; }

/** Remove every sheet at once (route change). */
export function closeAllSheets() {
  document.querySelectorAll('.sheet-back').forEach((x) => x.remove());
  syncScrollLock();
}

/**
 * Detail page (replaces the old bottom sheet; owner: sheets felt clumsy). Slides in from the right like an iOS
 * navigation push. Goes back with: "‹ Back", any [data-close] element, Escape, or a swipe to the right
 * (from anywhere, as long as the gesture is mostly horizontal and doesn't start on something that scrolls sideways).
 * API unchanged: sheet(html) → { el, close }; el is the content container.
 */
export function sheet(html, { onClose } = {}) {
  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">
    <div class="sheet-bar"><button class="back sheet-backbtn" data-close aria-label="Back">‹ Back</button></div>
    <div class="sheet-body">${html}</div></div>`;
  const page = back.querySelector('.sheet');
  const el = back.querySelector('.sheet-body');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    page.style.transition = 'transform .24s cubic-bezier(.3,.7,.4,1)';
    page.style.transform = 'translateX(100%)';
    back.classList.add('closing');
    setTimeout(() => { back.remove(); syncScrollLock(); onClose && onClose(); }, 230);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });

  // swipe right to go back. Direction is decided on the first moves: horizontal → we drag the page,
  // vertical → the page scrolls normally and we stay out of the way for the rest of that touch.
  let x0 = 0, y0 = 0, lastX = 0, lastT = 0, speed = 0, dx = 0, mode = null;
  const scrollsSideways = (t) => {
    for (let n = t; n && n !== page; n = n.parentElement) {
      if (n.scrollWidth > n.clientWidth + 2 && /(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
      if (n.matches?.('input[type=range]')) return true;
    }
    return false;
  };
  page.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { mode = 'off'; return; }
    const t = e.touches[0];
    x0 = lastX = t.clientX; y0 = t.clientY; lastT = Date.now(); dx = 0; speed = 0;
    // from the left edge always; elsewhere unless the finger is on a sideways scroller (chips)
    mode = t.clientX < 30 || !scrollsSideways(e.target) ? null : 'off';
  }, { passive: true });
  page.addEventListener('touchmove', (e) => {
    if (mode === 'off') return;
    const t = e.touches[0], mx = t.clientX - x0, my = t.clientY - y0;
    if (mode === null) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      mode = mx > 0 && Math.abs(mx) > Math.abs(my) * 1.2 ? 'drag' : 'off';
      if (mode !== 'drag') return;
      page.style.transition = 'none';
      document.activeElement?.blur?.();
    }
    if (e.cancelable) e.preventDefault();
    const now = Date.now();
    speed = (t.clientX - lastX) / Math.max(1, now - lastT); lastX = t.clientX; lastT = now;
    dx = Math.max(0, mx);
    page.style.transform = `translateX(${dx}px)`;
    back.style.background = `rgba(0,0,0,${0.18 * Math.max(0, 1 - dx / page.offsetWidth)})`;
  }, { passive: false });
  const end = () => {
    const was = mode; mode = null;
    if (was !== 'drag') return;
    if (dx > page.offsetWidth * 0.33 || (speed > 0.4 && dx > 30)) { close(); return; }
    page.style.transition = 'transform .22s cubic-bezier(.2,.9,.3,1)';
    page.style.transform = '';
    back.style.background = '';
  };
  page.addEventListener('touchend', end);
  page.addEventListener('touchcancel', end);

  document.body.appendChild(back);
  syncScrollLock();
  return { el, close };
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
  possible_duplicate: '<span class="tag warn">duplicate?</span>',
  unsynced: '<span class="tag warn">not synced</span>'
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

/** Category ids of one kind: the selected one first, then most used. */
export function catOrder(boot, kind, selected) {
  const usage = boot?.category_usage || {};
  return (boot?.categories || []).filter((c) => c.kind === kind).map((c) => c.id)
    .sort((a, b) => (b === selected) - (a === selected) || (usage[b] || 0) - (usage[a] || 0));
}

export function catChips(boot, kind, selected, order) {
  const cats = (boot?.categories || []).filter((c) => c.kind === kind);
  const ids = order ? order.filter((id) => cats.some((c) => c.id === id)) : cats.map((c) => c.id);
  const m = catMap(boot);
  return ids.map((id) => `<button class="chip" data-cat="${esc(id)}" aria-pressed="${id === selected}">${esc(m[id].icon)} ${esc(m[id].name)}</button>`).join('');
}

/** Placeholder rows while the first copy of a list loads (only when nothing is cached). */
export function skeletonList(n = 5) {
  return `<div class="list">${Array.from({ length: n }, () => `<div class="sk-row"><span class="sk c"></span><span class="lines"><span class="sk" style="height:12px;width:55%"></span><span class="sk" style="height:10px;width:35%"></span></span><span class="sk" style="height:12px;width:64px"></span></div>`).join('')}</div>`;
}
export function skeletonBlock(h = 120) { return `<span class="sk" style="height:${h}px;border-radius:20px"></span>`; }

/**
 * Transaction detail (PRD 14.4). Opens instantly with the row's data; notifications and history
 * arrive a moment later from tx.get. Save is enabled only when something changed.
 */
/** Spending counted like the budget: purchases and fees out, refunds/reimbursements back; pending and void not. */
export function countedSpend(t) {
  return t.status !== 'pending' && t.status !== 'void' &&
    ((t.direction === 'out' && (t.type === 'expense' || t.type === 'fee')) || (t.direction === 'in' && (t.type === 'refund' || t.type === 'reimbursement')));
}

/**
 * A page with the spending behind a number (a category or a merchant in a period), each row opens the transaction.
 * opts: { boot, title, sub, query (tx.list filters), note }
 */
export async function spendListPage({ boot, title, sub, query, note }) {
  const pg = sheet(`<h3>${title}</h3>
    ${sub ? `<p class="small muted" style="margin-top:-6px">${sub}</p>` : ''}
    <div id="spendTx" style="margin-top:12px"><div class="empty" style="padding:18px 0">Loading…</div></div>
    ${note ? `<p class="help">${note}</p>` : ''}`);
  const box = pg.el.querySelector('#spendTx');
  const { call, errorText } = await import('./api.js');
  try {
    const res = await call('tx.list', { limit: 300, ...query });
    const rows = (res.items || []).filter(countedSpend);
    const total = rows.reduce((n, t) => n + (t.direction === 'out' ? t.amount : -t.amount), 0);
    box.innerHTML = rows.length
      ? `<div class="small muted" style="margin:0 2px 8px">${rows.length} transaction${rows.length === 1 ? '' : 's'} · ${rp(total)}</div>
         <div class="list">${rows.map((t) => txRow(t, boot)).join('')}</div>`
      : '<div class="empty" style="padding:18px 0">No transactions.</div>';
    box.querySelectorAll('[data-tx]').forEach((x) => x.addEventListener('click', () => {
      const t = rows.find((y) => y.id === x.dataset.tx);
      if (t) txDetail(t, boot);
    }));
  } catch (e) { box.innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }
}

export async function txDetail(t, boot) {
  const { call, errorText } = await import('./api.js');
  const s = sheet('<div id="txd"></div>');
  const box = s.el.querySelector('#txd');
  let extra = null; // { linked, parts, raws, history }

  const paint = () => {
    const c = catMap(boot)[t.category_id] || { icon: '•', name: t.category_id };
    const a = accMap(boot)[t.account_id] || { name: t.account_id };
    const accs = (boot?.accounts || []).filter((x) => x.active !== false);
    const isVoid = t.status === 'void';
    const isTransfer = t.type === 'transfer_internal' || t.type === 'adjustment';
    const kind = t.direction === 'in' ? 'income' : 'expense';
    const cls = amountClass(t);
    const local = new Date(new Date(t.occurred_at).getTime() + 7 * 3600e3).toISOString().slice(0, 16);
    const d = extra;
    box.innerHTML = `
      <div class="tx-head"><span class="ic">${esc(c.icon)}</span>
        <div style="min-width:0"><div class="title">${esc(t.merchant_raw || c.name)}${STATUS_TAG[t.status] || (isVoid ? '<span class="tag">void</span>' : '')}</div>
        <div class="meta">${esc(a.name)} · ${esc(fullDate(t.occurred_at))}</div></div></div>
      <div class="tx-amount ${cls}">${cls === 'in' ? '+' : cls === 'out' ? '−' : ''}${rp(t.amount)}</div>
      ${d && t.status === 'possible_duplicate' && d.linked ? `<div class="card warn-card"><b>Possible duplicate</b><div class="small" style="margin-top:2px">${rp(d.linked.amount)} · ${esc(d.linked.merchant_raw || '')} · ${time(d.linked.occurred_at)}</div>
        <div class="btn-row"><button class="btn secondary" id="keep">Keep both</button><button class="btn" id="merge">It's a duplicate</button></div></div>` : ''}
      ${d && d.installment ? `<div class="card" style="margin:10px 0"><b>Instalments</b>
        <div class="small" style="margin-top:2px">${d.installment.months} × ${rp(d.installment.monthly_amount)} · ${rp(d.installment.total_payable)} in total${d.installment.interest_fee_total ? ` (interest ${rp(d.installment.interest_fee_total)})` : ''}</div>
        <div class="small muted">${rp(d.installment.remaining)} left · ${d.installment.months_left} more period${d.installment.months_left === 1 ? '' : 's'}. Each period's budget counts one instalment.</div>
        <div class="btn-row"><button class="btn secondary small" id="instCancel">Cancel instalments</button></div></div>` : ''}
      ${d && d.locked_at && !isVoid ? `<p class="small muted" style="margin:8px 2px">🔒 Before the ${esc(d.account_name)} balance check on ${esc(fullDate(d.locked_at))}. Changing the amount, account or date, or deleting it, re-opens that check.</p>` : ''}
      ${isVoid ? '' : `
      <div class="label-sm">Category</div>
      <div class="chips scroll" id="cats" style="margin:0 -18px;padding:2px 18px 6px">${catChips(boot, isTransfer ? 'system' : kind, t.category_id, catOrder(boot, isTransfer ? 'system' : kind, t.category_id))}${isTransfer ? '' : catChips(boot, 'system', t.category_id)}</div>
      <label class="switch" id="rememberRow" hidden><span>Always use this for “${esc(t.merchant_raw || 'this merchant')}”</span><input type="checkbox" id="remember" checked></label>
      <div class="form-list">
        <label><span>Account</span><select id="acc">${(t.account_id === 'unknown' ? '<option value="unknown" selected>Choose…</option>' : '') + accs.map((x) => `<option value="${esc(x.id)}" ${x.id === t.account_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        <label><span>Date</span><input type="datetime-local" id="when" value="${local}"></label>
        <label><span>Note</span><input id="note" value="${esc(t.note || '')}" placeholder="Add a note"></label>
      </div>
      <details style="margin-top:6px"><summary>More options</summary>
        <div class="form-list" style="margin-top:4px">
          ${t.installment_plan_id ? `<label><span>Type</span><span class="muted">${TYPE_LABEL[t.type] || t.type}</span><input type="hidden" id="type" value="${esc(t.type)}"></label>`
            : `<label><span>Type</span><select id="type">${TYPES.map((x) => `<option value="${x}" ${x === t.type ? 'selected' : ''}>${TYPE_LABEL[x] || x}</option>`).join('')}</select></label>`}
          <label><span>Leave out of daily average</span><input type="checkbox" id="avg" ${t.exclude_from_avg ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--accent)"></label>
        </div>
        ${t.installment_plan_id ? '' : `<div class="btn-row"><button class="btn secondary small" id="split" style="flex:1">Split</button>
          ${t.direction === 'out' && !t.linked_id ? '<button class="btn secondary small" id="topup" style="flex:2">Top-up to my account</button>' : ''}</div>`}
        ${t.direction === 'out' && t.type === 'expense' && !t.linked_id && !t.installment_plan_id ? '<div class="btn-row"><button class="btn secondary small" id="inst" style="flex:1">Pay in instalments</button></div>' : ''}
      </details>
      <div class="btn-row">
        ${t.status === 'pending' || t.status === 'needs_review' ? '<button class="btn secondary" id="confirm">Looks right</button>' : ''}
        <button class="btn" id="save" disabled>Save</button>
      </div>`}
      <div style="margin-top:10px">
        ${d ? `${d.linked ? `<div class="small muted" style="margin:6px 2px">Linked: ${esc(TYPE_LABEL[d.linked.type] || d.linked.type)} · ${rp(d.linked.amount)} · ${esc(accMap(boot)[d.linked.account_id]?.name || d.linked.account_id)}</div>` : ''}
          ${d.parts.length ? `<div class="small muted" style="margin:6px 2px">Split into ${d.parts.map((p) => esc(catMap(boot)[p.category_id]?.name || p.category_id) + ' ' + rp(p.amount)).join(', ')}</div>` : ''}
          ${d.raws.length ? `<details><summary>Notifications (${d.raws.length})</summary>${d.raws.map((r) => `<pre class="raw">${esc(r.source_app)} · ${esc(fullDate(r.received_at))}\n${esc(r.title)}\n${esc(r.body)}</pre>`).join('')}</details>` : ''}
          ${d.history.length ? `<details><summary>History (${d.history.length})</summary><div class="small">${d.history.map((h) => `<div style="padding:3px 0">${esc(fullDate(h.at))} · ${esc(h.actor)} · ${esc(h.action)}${diff(h.before, h.after)}</div>`).join('')}</div></details>` : ''}`
        : '<span class="sk" style="height:14px;width:40%;margin:12px 2px"></span>'}
        <div class="small muted" style="margin:8px 2px">${esc(SRC[t.source] || t.source)}${t.category_source ? ' · category by ' + esc(t.category_source) : ''}</div>
      </div>
      ${isVoid ? '' : '<div style="text-align:center;margin-top:6px"><button class="link-btn danger" id="void">Delete transaction</button></div>'}`;
    bind(local);
  };

  const run = async (action, data, msg) => {
    try { await call(action, data); s.close(); changed(msg); } catch (e) { toast(errorText(e)); }
  };
  const bind = (local) => {
    const $s = (id) => box.querySelector('#' + id);
    const on = (id, fn) => { const b = $s(id); if (b) b.addEventListener('click', fn); };
    on('keep', () => run('tx.unmerge', { id: t.id }, 'Kept both ✓'));
    on('merge', () => run('tx.merge', { id: t.id }, 'Merged ✓'));
    on('confirm', () => run('tx.update', { id: t.id, status: 'confirmed' }, 'Confirmed ✓'));
    on('void', () => run('tx.void', { id: t.id }, 'Deleted'));
    on('topup', () => pickAccount(boot, t.account_id, (to) => run('tx.update', { id: t.id, to_account_id: to }, 'Marked as top-up ✓')));
    on('split', () => { s.close(); splitSheet(t, boot); });
    on('inst', () => { s.close(); installmentSheet(t); });
    on('instCancel', () => run('installment.cancel', { plan_id: t.installment_plan_id }, 'Back to a normal purchase'));
    const cats = $s('cats');
    if (!cats) return;
    const collect = () => {
      const data = { id: t.id };
      const cat = cats.querySelector('[aria-pressed="true"]')?.dataset.cat;
      if (cat && cat !== t.category_id) { data.category_id = cat; data.remember_merchant = $s('remember').checked; }
      const acc = $s('acc').value;
      if (acc !== t.account_id && acc !== 'unknown') data.account_id = acc;
      const type = $s('type').value;
      if (type !== t.type && !data.category_id) data.type = type;
      const when = $s('when').value;
      if (when && when !== local) data.occurred_at = when + ':00+07:00';
      const note = $s('note').value;
      if (note !== (t.note || '')) data.note = note;
      const avg = $s('avg').checked;
      if (avg !== !!t.exclude_from_avg) data.exclude_from_avg = avg;
      return data;
    };
    const dirty = () => { $s('save').disabled = Object.keys(collect()).length === 1; };
    cats.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      cats.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      $s('rememberRow').hidden = !t.merchant_raw || b.dataset.cat === t.category_id;
      dirty();
    });
    box.addEventListener('input', dirty);
    box.addEventListener('change', dirty);
    on('save', () => run('tx.update', collect(), 'Saved ✓'));
  };

  paint();
  try {
    const d = await call('tx.get', { id: t.id });
    t = d.tx; extra = d;
    // repaint only if the user hasn't started editing
    if (box.isConnected && box.querySelector('#save')?.disabled !== false) paint();
  } catch (e) { if (!extra && box.isConnected) toast(errorText(e)); }
}

const TYPE_LABEL = { installment_parent: 'Instalment purchase', expense: 'Expense', income: 'Income', transfer_internal: 'Transfer between my accounts', refund: 'Refund', cashback: 'Cashback', reimbursement: 'Reimbursement', fee: 'Fee', adjustment: 'Adjustment' };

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

/** Turn a purchase into instalments (PRD 6.12): budgets count one instalment per period, interest goes to Bank Fees. */
export async function installmentSheet(t) {
  const { call, errorText } = await import('./api.js');
  const s = sheet(`<h3>Pay ${rp(t.amount)} in instalments</h3>
    <div class="form-list">
      <label><span>Months</span><input id="months" class="num" inputmode="numeric" value="3" style="text-align:right"></label>
      <label><span>Total to pay</span><input id="total" class="num" inputmode="numeric" value="${t.amount}" style="text-align:right"></label>
    </div>
    <p class="help" id="sum"></p>
    <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn" id="ok">Save</button></div>`);
  const $s = (id) => s.el.querySelector('#' + id);
  const num = (id) => parseInt($s(id).value.replace(/\D/g, ''), 10) || 0;
  const paint = () => {
    const m = num('months'), total = num('total');
    const interest = total - t.amount;
    $s('sum').textContent = m >= 2 && total >= t.amount
      ? `${m} × about ${rp(Math.round(total / m))}. Each period's budget counts ${rp(Math.floor(t.amount / m))}${interest ? ` + ${rp(Math.floor(interest / m))} interest in Bank Fees` : ''}. The full ${rp(total)} is added to the debt now.`
      : 'At least 2 months, and the total can\'t be less than the price.';
    $s('ok').disabled = !(m >= 2 && m <= 60 && total >= t.amount);
  };
  s.el.addEventListener('input', paint);
  $s('ok').addEventListener('click', async () => {
    try { await call('installment.create', { tx_id: t.id, months: num('months'), total_payable: num('total') }); s.close(); changed('Instalments set ✓'); }
    catch (e) { toast(errorText(e)); }
  });
  paint();
}
