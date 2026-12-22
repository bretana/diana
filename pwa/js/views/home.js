import { bar } from './budget.js';
import { rp, rpShort, esc, relTime } from '../format.js';
import { call, errorText } from '../api.js';
import { cacheGet } from '../store.js';
import { txRow, txDetail, catMap, skeletonBlock, skeletonList, toast, sheet, $ } from '../ui.js';
import { pending, flush } from '../outbox.js';

const REFRESH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 4v5h-5"/></svg>';

/**
 * Home: answers "how much can I still spend until payday?" first, then what needs attention,
 * then the period numbers, budgets and the latest transactions. Paints from cache instantly.
 */
export async function render(el, ctx, route) {
  let error = null;
  let queued = await pending();
  const paint = (b) => {
    if (!route.isCurrent() || !b) return;
    el.innerHTML = view(b, error, queued);
    $('#syncNow', el)?.addEventListener('click', async (e) => {
      e.preventDefault();
      const r = await flush();
      if (!r.sent && !r.dropped.length) toast('Still offline. Diana will try again.');
    });
    el.querySelectorAll('[data-tx]').forEach((btn) => btn.addEventListener('click', () => {
      const t = b.recent.find((x) => x.id === btn.dataset.tx);
      if (t) txDetail(t, b);
    }));
    $('#refreshBtn', el)?.addEventListener('click', () => load(true));
    $('#safeBtn', el)?.addEventListener('click', (e) => { e.preventDefault(); safeSheet(b); });
    $('#spentBtn', el)?.addEventListener('click', (e) => { e.preventDefault(); spentPage(b); });
    $('#savedBtn', el)?.addEventListener('click', (e) => { e.preventDefault(); savedPage(b); });
  };

  const load = async (fresh) => {
    try {
      const b = await ctx.refresh(fresh);
      error = null;
      paint(b);
    } catch (e) {
      error = errorText(e);
      if (ctx.boot) paint(ctx.boot);
      else {
        el.innerHTML = `<div class="empty"><span class="big">📡</span>${esc(error)}<br><br><button class="btn secondary small" id="retry">Try again</button></div>`;
        $('#retry', el)?.addEventListener('click', () => load(true));
      }
    }
  };

  if (!ctx.boot) {
    const cached = await cacheGet('bootstrap');
    if (cached) ctx.setBoot(cached);
  }
  const onOutbox = async () => { queued = await pending(); if (route.isCurrent() && ctx.boot) paint(ctx.boot); else window.removeEventListener('diana:outbox', onOutbox); };
  window.addEventListener('diana:outbox', onOutbox);
  if (ctx.boot) paint(ctx.boot);
  else el.innerHTML = `${skeletonBlock(190)}<div style="height:12px"></div>${skeletonBlock(70)}<div style="height:28px"></div>${skeletonList(4)}`;
  load(false);
}

/** Day-to-day budgets: everything except the fixed categories (instalments, family, bills, savings, plans). */
function fixedSet(b) { return new Set(b.fixed_categories || String(b.settings?.fixed_categories || '').split(',').map((x) => x.trim()).filter(Boolean)); }
function flexRows(b) { const f = fixedSet(b); return (b.budgets || []).filter((r) => !f.has(r.category_id)); }
function flexLeft(b) { return flexRows(b).reduce((a, r) => a + (r.limit ? r.limit - r.used : 0), 0); }

function heroCard(b) {
  const s = b.summary;
  const p = b.period;
  const days = p.progress.remaining;
  const rows = flexRows(b);
  const limit = rows.reduce((a, r) => a + (r.limit || 0), 0);
  if (limit) {
    const used = rows.reduce((a, r) => a + (r.limit ? r.used : 0), 0);
    const left = limit - used;
    // the daily amount can't be more than the cash allows (Safe to spend)
    const cash = b.safe ? Math.max(0, b.safe.safe) : Infinity;
    const capped = cash < left;
    const perDay = left > 0 ? Math.floor(Math.min(left, cash) / Math.max(1, days)) : 0;
    const pct = Math.min(100, Math.round((used / limit) * 100));
    return `<a class="hero-card${left < 0 ? ' over' : ''}" href="#/budget" style="display:block">
      <div class="label">${left >= 0 ? 'Left to spend' : 'Over budget'}</div>
      <div class="value num">${rp(Math.abs(left))}</div>
      <div class="sub">${left > 0 && perDay > 0 ? `About <b>${rpShort(perDay)}</b> a day for ${days} day${days === 1 ? '' : 's'}${capped ? ' (what your cash allows)' : ''}`
        : left > 0 ? 'Your cash is already promised: see Safe to spend' : 'Time to slow down until payday'}</div>
      <div class="meter"><i style="width:${pct}%"></i></div>
      <div class="foot"><span>${rpShort(used)} of ${rpShort(limit)} for day-to-day</span><span>${pct}%</span></div>
    </a>`;
  }
  return `<div class="hero-card">
    <div class="label">Spent this period</div>
    <div class="value num">${rp(s.out)}</div>
    <div class="sub">Today ${rpShort(s.today_out)} · This week ${rpShort(s.week_out)}</div>
    <div class="foot" style="margin-top:16px"><span>${days} day${days === 1 ? '' : 's'} to payday</span><a href="#/budget">Set a budget ›</a></div>
  </div>`;
}

/** Cash view (the budget follows purchase dates; this shows what is really left after card debt and bills). */
/** Money in my accounts right now (expected balances), card debt underneath. Tap → Accounts. */
function balanceCard(b) {
  const x = b.safe;
  if (!x || !(x.cash_rows || []).length) return '';
  const rows = x.cash_rows.map((r) => `<div class="bal-row"><span>${esc(r.name)}</span><span class="num">${rp(r.amount)}</span></div>`).join('');
  const debt = (x.debt_rows || []).map((r) => `<div class="bal-row muted"><span>${esc(r.name)} owed</span><span class="num">−${rp(r.amount)}</span></div>`).join('');
  return `<a class="card bal-card" href="#/accounts">
    <div class="safe-top"><span class="label">Balance</span><span class="num value">${rp(x.cash)}</span></div>
    ${rows}${debt}
  </a>`;
}

/** "Saved" explained: it is this period's income minus spending, not a balance. */
function savedPage(b) {
  const s = b.summary, paid = b.safe?.debt_paid || 0;
  const line = (l, v, strong) => `<div class="row"><span class="main"><div class="t1"${strong ? ' style="font-weight:700"' : ''}>${l}</div></span><span class="num"${strong ? ' style="font-weight:700"' : ''}>${v}</span></div>`;
  sheet(`<h3>${s.net >= 0 ? 'Saved' : 'Short'}</h3>
    <p class="small muted" style="margin-top:-6px">${esc(b.period.label)}</p>
    <div class="list" style="margin-top:12px">
      ${line('Income this period', rp(s.in))}
      ${line('Spent this period', '−' + rp(s.out))}
      ${line(s.net >= 0 ? 'Saved' : 'Short', rp(Math.abs(s.net)), true)}
      ${paid ? line('Paid card bills for earlier spending', '−' + rp(paid)) + line('Cash kept', rp(s.net - paid), true) : ''}
    </div>
    <p class="help">This is what this period's income left after this period's spending. It is not your balance: your balance also holds money from before payday, and paying a card bill lowers it although that spending was counted in an earlier month.</p>
    ${b.safe ? `<div class="list">${line('Balance in your accounts now', rp(b.safe.cash), true)}</div>` : ''}`);
}

function safeCard(b) {
  const x = b.safe;
  if (!x) return '';
  const aside = (x.planned || 0) + (x.goals || 0) + (x.fixed || 0) + (x.bills || 0);
  const minus = [x.debt ? `card debt ${rpShort(x.debt)}` : '', aside ? `set aside ${rpShort(aside)}` : ''].filter(Boolean).join(' and ');
  return `<a class="card safe-card" href="#" id="safeBtn">
    <div class="safe-top"><span class="label">Safe to spend</span>
      <span class="num value${x.safe < 0 ? ' over' : ''}">${x.safe < 0 ? '−' : ''}${rp(Math.abs(x.safe))}</span></div>
    <div class="small muted">${minus ? `Cash in your accounts minus ${minus}` : 'Cash in your accounts'}${x.safe > 0 ? ` · about ${rpShort(x.per_day)} a day` : ''}<span class="go"> ›</span></div>
  </a>`;
}

/** What is promised before payday: planned payments, savings, fixed budgets not used yet. */
function asideCard(b, cats) {
  const x = b.safe;
  if (!x) return '';
  const items = [
    ...(x.plan_rows || []).map((p) => [p.name, p.amount]),
    ...(x.goal_rows || []).map((g) => [g.name, g.amount]),
    ...(x.fixed_rows || []).map((f) => [(cats[f.category_id] || { name: f.category_id }).name, f.amount])
  ];
  const total = items.reduce((a, i) => a + i[1], 0);
  if (!total) return `<a class="card aside-card" href="#/plan"><div class="safe-top"><span class="label">Plan</span><span class="muted small">Payments & savings goals ›</span></div></a>`;
  return `<a class="card aside-card" href="#/plan">
    <div class="safe-top"><span class="label">Set aside before payday</span><span class="num value">${rp(total)}</span></div>
    <div class="small muted">${items.slice(0, 4).map((i) => `${esc(i[0])} ${rpShort(i[1])}`).join(' · ')}${items.length > 4 ? ` · +${items.length - 4} more` : ''} ›</div>
  </a>`;
}

/** Home → "Spent": where this period's money went, by category; a category opens its transactions. */
function spentPage(b) {
  const cats = catMap(b);
  const s = b.summary;
  const rows = s.spent_by_category || s.top_categories || [];
  const total = rows.reduce((n, r) => n + r.amount, 0) || 1;
  const max = Math.max(1, ...rows.map((r) => r.amount));
  const pg = sheet(`<h3>Spent</h3>
    <p class="small muted" style="margin-top:-6px">${esc(b.period.label)} · ${rows.length} categor${rows.length === 1 ? 'y' : 'ies'}</p>
    <div class="safe-total num" style="margin:6px 0 16px">${rp(s.out)}</div>
    ${rows.length ? `<div class="list">${rows.map((r) => {
      const c = cats[r.category_id] || { icon: '•', name: r.category_id };
      const pct = Math.round((r.amount / total) * 100);
      return `<button class="row" data-cat="${esc(r.category_id)}"><span class="ic">${esc(c.icon)}</span><span class="main">
        <div class="t1" style="display:flex;justify-content:space-between;gap:8px"><span>${esc(c.name)}</span><span class="num">${rp(r.amount)}</span></div>
        <div class="bar"><i style="width:${Math.round((r.amount / max) * 100)}%"></i></div>
        <div class="t2">${pct}% of spending</div></span><span class="muted">›</span></button>`;
    }).join('')}</div>` : '<div class="card empty">Nothing spent yet this period.</div>'}
    <p class="help">Spending and fees, minus refunds, this period. Transfers between your own accounts and card bill payments are not spending.</p>`);
  pg.el.querySelectorAll('[data-cat]').forEach((x) => x.addEventListener('click', () => categoryPage(b, x.dataset.cat, rows.find((r) => r.category_id === x.dataset.cat))));
}

async function categoryPage(b, catId, r) {
  const c = catMap(b)[catId] || { icon: '•', name: catId };
  const pg = sheet(`<h3>${esc(c.icon)} ${esc(c.name)}</h3>
    <p class="small muted" style="margin-top:-6px">${esc(b.period.label)} · ${rp(r ? r.amount : 0)} spent</p>
    <div id="catTx" style="margin-top:12px">${skeletonList(4)}</div>`);
  const box = pg.el.querySelector('#catTx');
  try {
    const res = await call('tx.list', { period_id: b.period.id, category_id: catId, limit: 300 });
    const counted = (res.items || []).filter((t) => t.status !== 'pending' && t.status !== 'void' &&
      ((t.direction === 'out' && (t.type === 'expense' || t.type === 'fee')) || (t.direction === 'in' && (t.type === 'refund' || t.type === 'reimbursement'))));
    box.innerHTML = counted.length ? `<div class="list">${counted.map((t) => txRow(t, b)).join('')}</div>`
      : '<div class="empty" style="padding:18px 0">No transactions.</div>';
    box.querySelectorAll('[data-tx]').forEach((x) => x.addEventListener('click', () => {
      const t = counted.find((y) => y.id === x.dataset.tx);
      if (t) txDetail(t, b);
    }));
  } catch (e) { box.innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }
}

function safeSheet(b) {
  const x = b.safe;
  const line = (name, amount, sign = '') => `<div class="row"><span class="main"><div class="t1">${esc(name)}</div></span>
    <span class="num">${sign}${rp(amount)}</span></div>`;
  const date = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short' }).format(new Date(iso));
  sheet(`<h3>Safe to spend</h3>
    <div class="safe-total num${x.safe < 0 ? ' over' : ''}">${x.safe < 0 ? '−' : ''}${rp(Math.abs(x.safe))}</div>
    <p class="small muted" style="margin:4px 2px 14px">Your budget counts a card purchase in the month you made it. This is your cash: what is left after what you owe, the bills and plans due before payday and your savings${x.safe > 0 ? ` (about <b>${rpShort(x.per_day)}</b> a day for ${x.days_left} day${x.days_left === 1 ? '' : 's'})` : ''}.</p>
    <h2 class="section" style="margin-top:6px">Cash in your accounts <span class="num">${rp(x.cash)}</span></h2>
    <div class="list">${x.cash_rows.map((r) => line(r.name, r.amount)).join('') || '<div class="row"><span class="main muted">No balances yet</span></div>'}</div>
    ${x.debt_rows.length ? `<h2 class="section">Card debt still owed <span class="num">−${rp(x.debt)}</span></h2>
      <div class="list">${x.debt_rows.map((r) => line(r.name, r.amount, '−')).join('')}</div>` : ''}
    ${x.bill_rows.length ? `<h2 class="section">Bills due before payday <span class="num">−${rp(x.bills)}</span></h2>
      <div class="list">${x.bill_rows.map((r) => line(r.merchant + ' · ' + date(r.next_at), r.amount, '−')).join('')}</div>` : ''}
    ${(x.plan_rows || []).length ? `<h2 class="section">Planned payments <span class="num">−${rp(x.planned)}</span></h2>
      <div class="list">${x.plan_rows.map((r) => line(r.name + ' · ' + date(r.due_at), r.amount, '−')).join('')}</div>` : ''}
    ${(x.goal_rows || []).length ? `<h2 class="section">Savings <span class="num">−${rp(x.goals)}</span></h2>
      <div class="list">${x.goal_rows.map((r) => line(r.name + (r.due ? ' · this month' : ' · set aside'), r.amount, '−')).join('')}</div>` : ''}
    ${(x.fixed_rows || []).length ? `<h2 class="section">Fixed budgets not paid yet <span class="num">−${rp(x.fixed)}</span></h2>
      <div class="list">${x.fixed_rows.map((r) => line((catMap(b)[r.category_id] || { name: r.category_id }).name, r.amount, '−')).join('')}</div>` : ''}
    <p class="small muted" style="margin:14px 2px 0">Only as right as your balances: do the weekly balance check in Accounts. Card purchases appear when you import the card statement.</p>
    <div class="btn-row"><a class="btn secondary" href="#/plan" data-close style="text-align:center">Plan</a><a class="btn secondary" href="#/accounts" data-close style="text-align:center">Check balances</a></div>`);
}

function notices(b, queued) {
  const s = b.summary;
  const out = [];
  if (queued.length) out.push(`<a class="notice warn" href="#" id="syncNow"><span class="dot"></span>${queued.length} entr${queued.length === 1 ? 'y' : 'ies'} saved offline, not synced yet<span class="go">↻</span></a>`);
  // card guard (owner: Diana is the reminder that card debt must not pile up again)
  const sf = b.safe || {};
  if (sf.card_fees_60d) out.push(`<a class="notice danger" href="#/insights"><span class="dot"></span>You paid ${rpShort(sf.card_fees_60d)} card interest & late fees in 2 months. Pay the card in full.<span class="go">›</span></a>`);
  const left = flexLeft(b);
  if (sf.card_spend && flexRows(b).length && sf.card_spend > Math.max(0, left)) out.push(`<a class="notice warn" href="#/budget"><span class="dot"></span>Card spending this month ${rpShort(sf.card_spend)} is more than your day-to-day budget left<span class="go">›</span></a>`);
  if (s.needs_review) out.push(`<a class="notice" href="#/review"><span class="dot"></span>${s.needs_review} transaction${s.needs_review === 1 ? '' : 's'} to review<span class="go">›</span></a>`);
  if (b.counts.raw_failed_7d) out.push(`<a class="notice danger" href="#/raw/failed"><span class="dot"></span>${b.counts.raw_failed_7d} notification${b.counts.raw_failed_7d === 1 ? '' : 's'} couldn't be read<span class="go">›</span></a>`);
  // weekly balance check (PRD 10): on Sundays, or when a checked account hasn't been checked for a week
  const accs = (b.accounts || []).filter((a) => a.active);
  const due = accs.filter((a) => a.recon_status && a.recon_status !== 'matched').length;
  const sunday = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', weekday: 'short' }).format(new Date(b.now || Date.now())) === 'Sun';
  if (due && (sunday || accs.some((a) => a.recon_status === 'due'))) out.push(`<a class="notice" href="#/accounts"><span class="dot"></span>Weekly balance check: ${due} account${due === 1 ? '' : 's'}<span class="go">›</span></a>`);
  if (!b.counts.raw_total) out.push(`<a class="notice warn" href="#/more"><span class="dot"></span>No notifications received yet<span class="go">›</span></a>`);
  return out.join('');
}

function budgetsSection(b, cats) {
  const rows = flexRows(b).slice(0, 4);
  if (!rows.length) return '';
  return `<h2 class="section">Budgets <a href="#/budget">See all</a></h2>
    <a class="list" href="#/budget" style="display:block;color:inherit">${rows.map((r) => {
      const c = cats[r.category_id] || { icon: '•', name: r.category_id };
      return `<div class="row"><span class="ic">${esc(c.icon)}</span><span class="main">
        <div class="t1" style="display:flex;justify-content:space-between;gap:8px"><span>${esc(c.name)}</span>
          <span class="num small ${r.pct >= 100 ? 'over' : r.pct >= 80 ? 'hot' : 'muted'}" style="font-weight:600">${r.left >= 0 ? rpShort(r.left) + ' left' : rpShort(-r.left) + ' over'}</span></div>
        ${bar(r.used, r.limit)}</span></div>`;
    }).join('')}</a>`;
}

function topCategories(b, cats) {
  if ((b.budgets || []).length) return ''; // budgets already show where the money goes
  const top = b.summary.top_categories.slice(0, 4);
  if (!top.length) return '';
  const max = Math.max(1, ...top.map((c) => c.amount));
  return `<h2 class="section">Where it went</h2><div class="list">${top.map((x) => {
    const c = cats[x.category_id] || { icon: '•', name: x.category_id };
    return `<div class="row"><span class="ic">${esc(c.icon)}</span><span class="main">
      <div class="t1" style="display:flex;justify-content:space-between"><span>${esc(c.name)}</span><span class="num">${rp(x.amount)}</span></div>
      <div class="bar"><i style="width:${Math.round((x.amount / max) * 100)}%"></i></div></span></div>`;
  }).join('')}</div>`;
}

function view(b, error, queued) {
  const s = b.summary;
  const p = b.period;
  const cats = catMap(b);
  const waiting = queued.map((q) => ({
    id: q.data.client_ref, occurred_at: q.data.occurred_at, account_id: q.data.account_id, direction: q.data.direction,
    type: q.data.direction === 'in' ? 'income' : 'expense', amount: q.data.amount, merchant_raw: q.data.merchant,
    category_id: q.data.category_id, status: 'unsynced'
  })).reverse();
  const recent = waiting.concat(b.recent).slice(0, Math.max(6, waiting.length));
  return `
  <div class="topbar">
    <span class="period-chip"><b>${esc(p.label)}</b> · day ${p.progress.day} of ${p.days}</span>
    <span class="topbar-btns"><a class="icon-btn help-btn" href="#/help/home" aria-label="How it works">?</a>
    <button class="icon-btn spin-when-syncing" id="refreshBtn" aria-label="Refresh">${REFRESH_ICON}</button></span>
  </div>
  ${error ? `<div class="banner danger" style="margin-top:10px">⚠️ ${esc(error)} · showing data from ${esc(relTime(b.now))}</div>` : ''}
  <div style="margin-top:12px">${heroCard(b)}</div>
  ${balanceCard(b)}
  ${safeCard(b)}
  ${asideCard(b, cats)}
  ${notices(b, queued)}
  <div class="trio">
    <div id="spentBtn" class="trio-link" role="button" tabindex="0"><div class="label">Spent ›</div><div class="value num">${rpShort(s.out)}</div></div>
    <div><div class="label">Income</div><div class="value num" style="color:var(--in)">${rpShort(s.in)}</div></div>
    ${s.in ? `<div id="savedBtn" class="trio-link" role="button" tabindex="0"><div class="label">${s.net >= 0 ? 'Saved' : 'Short'} ›</div><div class="value num" ${s.net < 0 ? 'style="color:var(--danger)"' : ''}>${rpShort(Math.abs(s.net))}</div></div>`
      : `<div><div class="label">Today</div><div class="value num">${rpShort(s.today_out)}</div></div>`}
  </div>
  <a class="pace" href="#/insights">At this pace you'll spend about <b>${rpShort(s.projection)}</b> by the end of the period. <span class="link">Insights ›</span></a>
  ${budgetsSection(b, cats)}
  ${topCategories(b, cats)}
  <h2 class="section">Recent ${recent.length ? '<a href="#/tx">See all</a>' : ''}</h2>
  ${recent.length ? `<div class="list">${recent.map((t) => txRow(t, b)).join('')}</div>`
    : '<div class="card empty"><span class="big">🧾</span>No transactions yet.<br>Tap + to add one.</div>'}
  <a class="fab" href="#/add" aria-label="Add transaction">+</a>`;
}
