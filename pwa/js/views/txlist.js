import { call, errorText } from '../api.js';
import { rp, esc, dayKey, dayLabel } from '../format.js';
import { txRow, txDetail, amountClass, $ } from '../ui.js';

const PAGE = 100;

export async function render(el, ctx, route) {
  const b = ctx.boot || await ctx.refresh(false);
  const prevId = b.previous_period_id || previousPeriodId(b.period.id);
  const f = { period_id: b.period.id, account_id: '', category_id: '', status: '', q: '' };
  let items = [];
  let total = 0;

  el.innerHTML = `
    <h1 class="page-title">Transactions</h1>
    <div class="chips scroll" id="periodChips" style="margin-bottom:10px">
      <button class="chip" data-p="${b.period.id}" aria-pressed="true">This period</button>
      <button class="chip" data-p="${prevId}">Last period</button>
      <button class="chip" data-p="">All</button>
    </div>
    <input class="input" id="q" type="search" placeholder="Search merchant or note" autocomplete="off">
    <div style="display:flex;gap:8px;margin-top:8px">
      <select class="input" id="fAcc"><option value="">All accounts</option>${b.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
      <select class="input" id="fCat"><option value="">All categories</option>${b.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select>
    </div>
    <select class="input" id="fStatus" style="margin-top:8px"><option value="">All statuses</option><option value="confirmed">Confirmed</option><option value="needs_review">Needs review</option><option value="pending">Pending</option></select>
    <div id="list"><div class="empty">Loading…</div></div>
    <a class="fab" href="#/add" aria-label="Add transaction">+</a>`;

  const listEl = $('#list', el);

  async function load(append = false) {
    try {
      const res = await call('tx.list', { ...f, limit: PAGE, offset: append ? items.length : 0 });
      if (!route.isCurrent()) return;
      items = append ? items.concat(res.items) : res.items;
      total = res.total;
      paint();
    } catch (e) {
      listEl.innerHTML = `<div class="empty">${esc(errorText(e))}</div>`;
    }
  }

  function paint() {
    if (!items.length) { listEl.innerHTML = '<div class="empty">No transactions.</div>'; return; }
    const groups = [];
    let cur = null;
    for (const t of items) {
      const k = dayKey(t.occurred_at);
      if (!cur || cur.k !== k) { cur = { k, label: dayLabel(t.occurred_at), items: [], out: 0 }; groups.push(cur); }
      cur.items.push(t);
      if (amountClass(t) === 'out' && t.status !== 'pending') cur.out += t.amount;
    }
    listEl.innerHTML = groups.map((g) => `<div class="day-head"><span>${esc(g.label)}</span><span class="num">${g.out ? '−' + rp(g.out) : ''}</span></div>
      <div class="list">${g.items.map((t) => txRow(t, b)).join('')}</div>`).join('') +
      (items.length < total ? '<div style="margin-top:12px"><button class="btn secondary" id="more">Load more</button></div>' : '') +
      `<p class="help" style="text-align:center">${total} transaction${total === 1 ? '' : 's'}</p>`;
    $('#more', listEl)?.addEventListener('click', () => load(true));
  }

  listEl.addEventListener('click', (e) => {
    const id = e.target.closest('[data-tx]')?.dataset.tx;
    const t = id && items.find((x) => x.id === id);
    if (t) txDetail(t, b);
  });
  $('#periodChips', el).addEventListener('click', (e) => {
    const btn = e.target.closest('[data-p]');
    if (!btn) return;
    el.querySelectorAll('#periodChips .chip').forEach((c) => c.setAttribute('aria-pressed', String(c === btn)));
    f.period_id = btn.dataset.p;
    load();
  });
  let qTimer;
  $('#q', el).addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { f.q = e.target.value; load(); }, 300); });
  $('#fAcc', el).addEventListener('change', (e) => { f.account_id = e.target.value; load(); });
  $('#fCat', el).addEventListener('change', (e) => { f.category_id = e.target.value; load(); });
  $('#fStatus', el).addEventListener('change', (e) => { f.status = e.target.value; load(); });
  load();
}

function previousPeriodId(id) {
  const m = id.match(/^P(\d{4})-(\d{2})$/);
  if (!m) return '';
  let y = +m[1], mo = +m[2] - 1;
  if (mo < 1) { mo = 12; y -= 1; }
  return `P${y}-${String(mo).padStart(2, '0')}`;
}
