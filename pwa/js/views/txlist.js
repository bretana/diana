import { errorText } from '../api.js';
import { rp, esc, dayKey, dayLabel } from '../format.js';
import { txRow, txDetail, amountClass, sheet, skeletonList, catMap, accMap, $ } from '../ui.js';
import { swr, fetchFresh, txQuery } from '../data.js';

const SEARCH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const STATUS = { needs_review: 'Needs review', pending: 'Pending', confirmed: 'Confirmed' };

/** Transactions: search + period + one Filter sheet. The default list is prefetched by Home. */
export async function render(el, ctx, route) {
  const b = ctx.boot || await ctx.refresh(false);
  const prevId = b.previous_period_id || '';
  const f = { period_id: b.period.id, account_id: '', category_id: '', status: '', q: '' };
  let items = [];
  let total = 0;
  let seq = 0;

  el.innerHTML = `
    <h1 class="page-title">Transactions</h1>
    <label class="search">${SEARCH_ICON}<input class="input" id="q" type="search" placeholder="Search merchant or note" autocomplete="off" enterkeyhint="search"></label>
    <div class="chips scroll" id="chips" style="margin-top:10px"></div>
    <div id="list"></div>
    <a class="fab" href="#/add" aria-label="Add transaction">+</a>`;
  const listEl = $('#list', el);
  const chipsEl = $('#chips', el);

  function paintChips() {
    const cm = catMap(b), am = accMap(b);
    const nFilters = [f.account_id, f.category_id, f.status].filter(Boolean).length;
    const per = (id, label) => `<button class="chip" data-p="${id}" aria-pressed="${f.period_id === id}">${label}</button>`;
    chipsEl.innerHTML = per(b.period.id, 'This period') + (prevId ? per(prevId, 'Last period') : '') + per('', 'All time') +
      `<button class="chip" data-filter="1">Filter${nFilters ? ` · ${nFilters}` : ''}</button>` +
      (f.account_id ? `<button class="chip" aria-pressed="true" data-clear="account_id">${esc(am[f.account_id]?.name || f.account_id)}<span class="x">✕</span></button>` : '') +
      (f.category_id ? `<button class="chip" aria-pressed="true" data-clear="category_id">${esc(cm[f.category_id]?.name || f.category_id)}<span class="x">✕</span></button>` : '') +
      (f.status ? `<button class="chip" aria-pressed="true" data-clear="status">${esc(STATUS[f.status])}<span class="x">✕</span></button>` : '');
  }

  async function load() {
    const my = ++seq;
    paintChips();
    let painted = false;
    try {
      await swr('tx.list', txQuery(f), (res) => {
        if (my !== seq || !route.isCurrent()) return;
        items = res.items; total = res.total; painted = true;
        paint();
      });
    } catch (e) {
      if (my === seq) listEl.innerHTML = `<div class="empty">${esc(errorText(e))}</div>`;
      return;
    }
    if (!painted && my === seq) listEl.innerHTML = '<div class="empty">No transactions.</div>';
  }

  async function more() {
    try {
      const res = await fetchFresh('tx.list', txQuery(f, items.length));
      items = items.concat(res.items); total = res.total;
      paint();
    } catch (e) { listEl.insertAdjacentHTML('beforeend', `<div class="empty">${esc(errorText(e))}</div>`); }
  }

  function paint() {
    if (!items.length) { listEl.innerHTML = `<div class="empty"><span class="big">🔍</span>${f.q || f.account_id || f.category_id || f.status ? 'Nothing matches these filters.' : 'No transactions in this period yet.'}</div>`; return; }
    const groups = [];
    let cur = null;
    let sum = 0;
    for (const t of items) {
      const k = dayKey(t.occurred_at);
      if (!cur || cur.k !== k) { cur = { k, label: dayLabel(t.occurred_at), items: [], out: 0 }; groups.push(cur); }
      cur.items.push(t);
      if (amountClass(t) === 'out' && t.status !== 'pending') { cur.out += t.amount; sum += t.amount; }
    }
    listEl.innerHTML = `<p class="small muted" style="margin:10px 4px 0">${total} transaction${total === 1 ? '' : 's'}${sum ? ` · ${rp(sum)} out` : ''}</p>` +
      groups.map((g) => `<div class="day-head"><span>${esc(g.label)}</span><span class="num">${g.out ? '−' + rp(g.out) : ''}</span></div>
      <div class="list">${g.items.map((t) => txRow(t, b)).join('')}</div>`).join('') +
      (items.length < total ? '<div style="margin-top:14px"><button class="btn secondary" id="more">Show more</button></div>' : '');
    $('#more', listEl)?.addEventListener('click', more);
  }

  function filterSheet() {
    const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
    const s = sheet(`<h3>Filter</h3>
      <div class="form-list">
        <label><span>Account</span><select id="fa">${opt('', 'All', f.account_id)}${b.accounts.filter((a) => a.active !== false).map((a) => opt(a.id, a.name, f.account_id)).join('')}</select></label>
        <label><span>Category</span><select id="fc">${opt('', 'All', f.category_id)}${b.categories.map((c) => opt(c.id, c.icon + ' ' + c.name, f.category_id)).join('')}</select></label>
        <label><span>Status</span><select id="fs">${opt('', 'All', f.status)}${Object.keys(STATUS).map((k) => opt(k, STATUS[k], f.status)).join('')}</select></label>
      </div>
      <div class="btn-row"><button class="btn secondary" id="reset">Reset</button><button class="btn" id="apply">Show results</button></div>`);
    $('#reset', s.el).addEventListener('click', () => { f.account_id = f.category_id = f.status = ''; s.close(); load(); });
    $('#apply', s.el).addEventListener('click', () => {
      f.account_id = $('#fa', s.el).value; f.category_id = $('#fc', s.el).value; f.status = $('#fs', s.el).value;
      s.close(); load();
    });
  }

  listEl.addEventListener('click', (e) => {
    const id = e.target.closest('[data-tx]')?.dataset.tx;
    const t = id && items.find((x) => x.id === id);
    if (t) txDetail(t, b);
  });
  chipsEl.addEventListener('click', (e) => {
    const p = e.target.closest('[data-p]');
    if (p) { f.period_id = p.dataset.p; return load(); }
    if (e.target.closest('[data-filter]')) return filterSheet();
    const c = e.target.closest('[data-clear]');
    if (c) { f[c.dataset.clear] = ''; load(); }
  });
  let qTimer;
  $('#q', el).addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { f.q = e.target.value.trim(); load(); }, 300); });

  listEl.innerHTML = `<div style="height:30px"></div>${skeletonList(6)}`;
  load();
}
