import { call, errorText } from '../api.js';
import { esc, rp, rpShort, parseAmountText, fullDate, localInputValue, fromLocalInput } from '../format.js';
import { $, $$, sheet, toast, catMap, changed, skeletonBlock, skeletonList, txRow, txDetail } from '../ui.js';
import { swr, fetchFresh } from '../data.js';

const REASON = { salary_detected: 'started by your salary', manual: 'started manually' };
const FALLBACK = 'started on the 25th (payday fallback)';

/** Budget (PRD 9): per-category limits for the current payday period, usage bars, alerts at 80% / 100%. */
export async function render(el, ctx, route) {
  if (!ctx.boot) { try { await ctx.refresh(false); } catch { /* error shown below */ } }
  el.innerHTML = `<h1 class="page-title">Budget</h1>${skeletonBlock(150)}<div style="height:28px"></div>${skeletonList(5)}`;
  let data = null;
  // the chosen period lives in the address (#/budget/P2026-11), so it survives the refresh after an edit
  let periodId = (route.params && route.params[0]) || '';
  const query = () => (periodId ? { period_id: periodId } : {});

  async function load(freshOnly = false) {
    try {
      if (freshOnly) { data = await fetchFresh('budget.list', query()); if (route.isCurrent()) paint(); return; }
      await swr('budget.list', query(), (res) => { data = res; if (route.isCurrent()) paint(); });
    } catch (e) { if (!data) el.innerHTML = `<h1 class="page-title">Budget</h1><div class="empty">${esc(errorText(e))}</div>`; else toast(errorText(e)); }
  }

  function paint() {
    const cm = catMap(ctx.boot);
    const p = data.period;
    const isCurrent = p.id === data.current_id;
    const withLimit = data.rows.filter((r) => r.limit);
    const without = data.rows.filter((r) => !r.limit);
    const reason = REASON[p.start_reason] || FALLBACK;
    const left = data.total_limit - data.budgeted_used;
    el.innerHTML = `
      <h1 class="page-title">Budget</h1>
      <div class="seg">
        <button data-p="" aria-pressed="${isCurrent}">This period</button>
        <button data-p="${esc(isCurrent ? data.previous.id : p.id)}" aria-pressed="${!isCurrent}">Last period</button>
      </div>
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <b style="font-size:17px">${esc(p.label)}</b>${isCurrent && p.progress ? `<span class="small muted">day ${p.progress.day} of ${p.days}</span>` : ''}
        </div>
        <div class="small muted" style="margin-top:2px">Period ${esc(reason)}${isCurrent ? ' · <a href="#" id="periodBtn">Change</a>' : ''}</div>
        ${data.total_limit ? `
          <div style="display:flex;justify-content:space-between;margin-top:12px;font-size:14px">
            <span>Budgeted spending</span><span class="num">${rp(data.budgeted_used)} / ${rp(data.total_limit)}</span></div>
          ${bar(data.budgeted_used, data.total_limit)}
          <div class="small muted" style="margin-top:4px">${left >= 0 ? `${rp(left)} left` : `${rp(-left)} over`}${isCurrent && p.progress ? ` · ${p.progress.remaining} day${p.progress.remaining === 1 ? '' : 's'} to go` : ''}</div>`
        : `<p class="small muted" style="margin:10px 0 0">No budgets yet. Tap a category to see its transactions and give it a monthly limit. You get an iPhone notification at 80% and 100%.</p>`}
        ${data.uncategorised ? `<p class="small" style="margin:10px 0 0"><a href="#/review">${rp(data.uncategorised)} still to review</a> <span class="muted">(counted in its guessed category)</span></p>` : ''}
      </div>
      ${withLimit.length ? `<h2 class="section">Budgets</h2><div class="list">${withLimit.map((r) => row(r, cm)).join('')}</div>` : ''}
      <h2 class="section">${withLimit.length ? 'No budget yet' : 'Categories'}</h2>
      <div class="list">${without.map((r) => row(r, cm)).join('')}</div>`;

    $$('.seg button', el).forEach((b) => b.addEventListener('click', () => {
      const p = b.dataset.p && b.dataset.p !== data.current_id ? b.dataset.p : '';
      location.hash = p ? `#/budget/${p}` : '#/budget';
    }));
    $$('[data-cat]', el).forEach((b) => b.addEventListener('click', () => showCategory(data.rows.find((r) => r.category_id === b.dataset.cat), cm, p)));
    const pb = $('#periodBtn', el);
    if (pb) pb.addEventListener('click', (e) => { e.preventDefault(); periodSheet(p); });
  }

  function row(r, cm) {
    const c = cm[r.category_id] || { icon: '•', name: r.category_id };
    const sub = r.limit
      ? `${rp(r.used)} of ${rpShort(r.limit)} · ${r.left >= 0 ? `${rpShort(r.left)} left` : `<span style="color:var(--danger)">${rpShort(-r.left)} over</span>`}`
      : (r.used ? `${rp(r.used)} spent` : (r.prev_used ? `Last period ${rpShort(r.prev_used)}` : 'Nothing spent'));
    return `<button class="row" data-cat="${esc(r.category_id)}"><span class="ic">${esc(c.icon)}</span>
      <span class="main"><div class="t1" style="display:flex;justify-content:space-between"><span>${esc(c.name)}</span>${r.limit ? `<span class="num small ${r.pct >= 100 ? 'over' : r.pct >= 80 ? 'hot' : 'muted'}">${r.pct}%</span>` : ''}</div>
        <div class="t2">${sub}</div>${r.limit ? bar(r.used, r.limit) : ''}</span></button>`;
  }

  /** What makes up a category's spending this period: the counted transactions, newest first. */
  async function showCategory(r, cm, period) {
    const c = cm[r.category_id] || { icon: '•', name: r.category_id };
    const head = r.limit
      ? `${rp(r.used)} of ${rp(r.limit)} · ${r.left >= 0 ? `${rp(r.left)} left` : `${rp(-r.left)} over`}`
      : `${rp(r.used)} spent`;
    const s = sheet(`<h3>${esc(c.icon)} ${esc(c.name)}</h3>
      <p class="small muted" style="margin-top:-4px">${esc(period.label)} · ${head}</p>
      ${r.limit ? bar(r.used, r.limit) : ''}
      <div id="catTx" style="margin-top:12px">${skeletonList(4)}</div>
      <div class="btn-row"><button class="btn secondary" data-close>Close</button><button class="btn" id="setLim">${r.limit ? 'Change budget' : 'Set a budget'}</button></div>`);
    $('#setLim', s.el).addEventListener('click', () => { s.close(); editBudget(r, cm); });
    const box = $('#catTx', s.el);
    try {
      const res = await call('tx.list', { period_id: period.id, category_id: r.category_id, limit: 300 });
      // the same rule as the budget: spending and fees out, refunds/reimbursements back in; pending not yet
      const counted = (res.items || []).filter((t) => t.status !== 'pending' && t.status !== 'void' &&
        ((t.direction === 'out' && (t.type === 'expense' || t.type === 'fee')) || (t.direction === 'in' && (t.type === 'refund' || t.type === 'reimbursement'))));
      const sum = counted.reduce((n, t) => n + (t.direction === 'out' ? t.amount : -t.amount), 0);
      const rest = r.used - sum; // instalment charges spread from a purchase in an earlier period
      box.innerHTML = counted.length || rest
        ? `<div class="list">${counted.map((t) => txRow(t, ctx.boot)).join('')}</div>
           ${rest > 0 ? `<p class="small muted" style="margin:8px 2px 0">+ ${rp(rest)} from instalments of earlier purchases (spread per period)</p>` : ''}`
        : '<div class="empty" style="padding:18px 0">Nothing spent in this category this period.</div>';
      $$('[data-tx]', box).forEach((b) => b.addEventListener('click', () => {
        const t = counted.find((x) => x.id === b.dataset.tx);
        if (t) { s.close(); txDetail(t, ctx.boot); }
      }));
    } catch (e) { box.innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }
  }

  function editBudget(r, cm) {
    const c = cm[r.category_id] || { icon: '•', name: r.category_id };
    const suggest = r.prev_used ? Math.ceil(r.prev_used / 50000) * 50000 : 0;
    const s = sheet(`<h3>${esc(c.icon)} ${esc(c.name)}</h3>
      <p class="small muted" style="margin-top:-4px">This period ${rp(r.used)} · Last period ${rp(r.prev_used)}</p>
      <label class="field"><span>Monthly limit</span><input class="input num" id="lim" inputmode="decimal" placeholder="e.g. 1.5m or 1500000" value="${r.limit || ''}"></label>
      ${!r.limit && suggest ? `<div class="chips" style="margin-bottom:10px"><button class="chip" data-v="${suggest}">Use ${rpShort(suggest)} (last period)</button></div>` : ''}
      <p class="help">Alerts at 80% and 100%, once per period. Fees and installments count; transfers between your own accounts don't.</p>
      <div class="btn-row">${r.limit ? '<button class="btn secondary" id="rm">Remove</button>' : '<button class="btn secondary" data-close>Cancel</button>'}<button class="btn" id="ok">Save</button></div>`);
    const inp = $('#lim', s.el);
    $$('[data-v]', s.el).forEach((b) => b.addEventListener('click', () => { inp.value = b.dataset.v; }));
    const save = async (limit) => {
      try {
        await call('budget.set', { category_id: r.category_id, limit });
        s.close();
        toast(limit ? 'Budget saved ✓' : 'Budget removed');
        await load(true);
        changed();
      } catch (e) { toast(errorText(e)); }
    };
    $('#ok', s.el).addEventListener('click', () => {
      const v = parseAmountText(inp.value);
      if (!v || v <= 0) { toast('Enter an amount, e.g. 1.5m'); return; }
      save(v);
    });
    const rm = $('#rm', s.el);
    if (rm) rm.addEventListener('click', () => save(0));
    setTimeout(() => inp.focus(), 50);
  }

  function periodSheet(p) {
    const stored = p.start_reason === 'salary_detected' || p.start_reason === 'manual';
    const s = sheet(`<h3>Budget period</h3>
      <p class="small">${esc(p.label)} · ${esc(REASON[p.start_reason] || FALLBACK)}.</p>
      <p class="help">A new period starts when your salary arrives between the 20th and the 24th, otherwise on the 25th.
        If your salary came on another day, start the new period from that moment.</p>
      <label class="field"><span>New period starts at</span><input class="input" id="at" type="datetime-local" value="${localInputValue()}"></label>
      <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn" id="ok">Start new period</button></div>
      ${stored ? `<button class="btn ghost" id="undo" style="margin-top:8px">Undo: go back to the 25th rule (${esc(fullDate(p.start_at))})</button>` : ''}`);
    $('#ok', s.el).addEventListener('click', async () => {
      try { await call('period.start', { start_at: fromLocalInput($('#at', s.el).value) }); s.close(); periodId = ''; history.replaceState(null, '', '#/budget'); toast('New period started ✓'); await load(true); changed(); }
      catch (e) { toast(errorText(e)); }
    });
    const u = $('#undo', s.el);
    if (u) u.addEventListener('click', async () => {
      try { await call('period.reset', { start_at: p.start_at }); s.close(); periodId = ''; history.replaceState(null, '', '#/budget'); toast('Period start removed'); await load(true); changed(); }
      catch (e) { toast(errorText(e)); }
    });
  }

  load();
}

export function bar(used, limit) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const cls = used >= limit ? 'over' : used * 100 >= 80 * limit ? 'hot' : '';
  return `<div class="bar ${cls}"><i style="width:${pct}%"></i></div>`;
}
