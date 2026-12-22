import { errorText } from '../api.js';
import { esc, rp, rpShort, fullDate } from '../format.js';
import { $, $$, toast, catMap, accMap, skeletonBlock, skeletonList, spendListPage } from '../ui.js';
import { swr } from '../data.js';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const sDate = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short' }).format(new Date(iso));

/** Insights (PRD 12): where the money went this period, the pace, habits, subscriptions, debts and fees. */
export async function render(el, ctx, route) {
  if (!ctx.boot) { try { await ctx.refresh(false); } catch { /* shown below */ } }
  el.innerHTML = `<h1 class="page-title">Insights</h1>${skeletonBlock(150)}<div style="height:28px"></div>${skeletonList(5)}`;
  let data = null;
  // the chosen period lives in the address (#/insights/P2026-11), like Budget, so it survives a refresh
  let periodId = (route.params && route.params[0]) || '';
  const query = () => (periodId ? { period_id: periodId } : {});

  async function load() {
    try {
      await swr('insights.get', query(), (res) => { data = res; if (route.isCurrent()) paint(); });
    } catch (e) {
      if (!data) el.innerHTML = `<h1 class="page-title">Insights</h1><div class="empty"><span class="big">📡</span>${esc(errorText(e))}</div>`;
      else toast(errorText(e));
    }
  }

  function paint() {
    const x = data;
    const cats = catMap(ctx.boot);
    const isCurrent = x.period.is_current;
    el.innerHTML = `
      <h1 class="page-title">Insights</h1>
      ${x.previous || !isCurrent ? `<div class="seg">
        <button data-p="" aria-pressed="${isCurrent}">This period</button>
        <button data-p="${esc(isCurrent ? x.previous.id : x.period.id)}" aria-pressed="${!isCurrent}">Last period</button>
      </div>` : ''}
      ${summary(x)}
      ${pace(x)}
      ${categories(x)}
      ${merchants(x)}
      ${small(x)}
      ${habits(x)}
      ${subscriptions(x, cats)}
      ${debts(x, ctx.boot)}
      ${fees(x)}
      ${large(x, cats)}
      <p class="help" style="text-align:center;margin-top:22px">Spending counts the same way as Budget: purchases, fees and instalment charges, minus refunds. Transfers between your own accounts are left out.</p>`;
    // like Budget: a category or a merchant opens its transactions for the period shown
    const label = esc(x.period.label || '');
    $$('[data-icat]', el).forEach((b) => b.addEventListener('click', () => {
      const r = x.categories.find((c) => c.id === b.dataset.icat);
      spendListPage({ boot: ctx.boot, title: `${esc(r.icon)} ${esc(r.name)}`, sub: `${label} · ${rp(r.out)} spent`,
        query: { period_id: x.period.id, category_id: r.id } });
    }));
    $$('[data-imer]', el).forEach((b) => b.addEventListener('click', () => {
      const m = x.top_merchants[+b.dataset.imer];
      spendListPage({ boot: ctx.boot, title: esc(m.name), sub: `${label} · ${rp(m.amount)} · ${m.count}×`,
        query: { period_id: x.period.id, q: m.name } });
    }));
    $$('.seg button', el).forEach((b) => b.addEventListener('click', () => {
      const p = b.dataset.p && b.dataset.p !== x.current_id ? b.dataset.p : '';
      location.hash = p ? `#/insights/${p}` : '#/insights';
    }));
  }

  load();
}

function change(p, invert = false) {
  if (p === null || p === undefined) return '';
  if (p === 0) return '<span class="chg">±0%</span>';
  const up = p > 0;
  const bad = invert ? !up : up;
  return `<span class="chg ${bad ? 'bad' : 'good'}">${up ? '▲' : '▼'} ${Math.abs(p)}%</span>`;
}

function summary(x) {
  const t = x.totals;
  return `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <b style="font-size:17px">${esc(x.period.label)}</b>
      <span class="small muted">${x.period.is_current ? `day ${x.period.day} of ${x.period.days}` : `${x.period.days} days`}</span>
    </div>
    <div class="stat3">
      <div><div class="label">Spent</div><div class="value num">${rpShort(t.out)}</div>${x.prev_totals ? `<div class="small">${change(x.out_change_pct)} <span class="muted">vs last</span></div>` : ''}</div>
      <div><div class="label">Income</div><div class="value num" style="color:var(--in)">${rpShort(t.in)}</div></div>
      <div><div class="label">${t.net >= 0 ? 'Surplus' : 'Deficit'}</div><div class="value num" ${t.net < 0 ? 'style="color:var(--danger)"' : ''}>${rpShort(Math.abs(t.net))}</div></div>
    </div>
    ${t.ratio !== null ? `<div style="margin-top:12px;font-size:14px;display:flex;justify-content:space-between"><span>Income spent</span><span class="num"><b>${t.ratio}%</b></span></div>
      <div class="bar ${t.ratio >= 100 ? 'over' : t.ratio >= 80 ? 'hot' : ''}"><i style="width:${Math.min(100, t.ratio)}%"></i></div>`
      : '<p class="small muted" style="margin:10px 0 0">No income recorded in this period yet.</p>'}
  </div>`;
}

function pace(x) {
  const d = x.daily;
  const max = Math.max(1, ...d.by_day);
  const w = 10, h = 64;
  const bars = d.by_day.map((v, i) => {
    const bh = v ? Math.max(2, Math.round((v / max) * (h - 4))) : 0;
    const future = x.period.is_current && i >= x.period.day;
    return future ? `<rect x="${i * w + 2}" y="${h - 2}" width="${w - 4}" height="2" rx="1" class="future"/>`
      : `<rect x="${i * w + 2}" y="${h - bh}" width="${w - 4}" height="${bh}" rx="2"/>`;
  }).join('');
  const avgY = h - Math.round((Math.min(d.average, max) / max) * (h - 4));
  const chart = `<svg class="daychart" viewBox="0 0 ${d.by_day.length * w} ${h}" preserveAspectRatio="none" aria-label="Spending per day">${bars}
    ${d.average ? `<line x1="0" x2="${d.by_day.length * w}" y1="${avgY}" y2="${avgY}" class="avg"/>` : ''}</svg>`;
  let proj = '';
  if (d.projection !== null) {
    proj = `<div style="margin-top:10px;font-size:15px">At this pace you'll spend about <b class="num">${rp(d.projection)}</b> this period.</div>`;
    if (d.budget_projection !== null && d.budget_projection !== undefined) {
      const over = d.budget_projection - d.budget_total;
      const left = d.budget_total - d.budget_used;
      const perDay = left > 0 ? Math.floor(left / Math.max(1, d.remaining + 1)) : 0;
      proj += `<div style="margin-top:8px;font-size:14px">Budgeted categories: heading for <b class="num">${rpShort(d.budget_projection)}</b> of <span class="num">${rpShort(d.budget_total)}</span>.</div>
        <div class="small ${over > 0 ? 'over' : 'muted'}" style="margin-top:2px">${left <= 0 ? `Already ${rpShort(-left)} over budget.`
          : over > 0 ? `About ${rpShort(over)} over at this pace. Keep them under ${rpShort(perDay)} a day to stay inside.` : `About ${rpShort(-over)} to spare.`}</div>`;
    }
  }
  return `<h2 class="section">Pace</h2><div class="card">
    <div style="display:flex;justify-content:space-between;align-items:baseline"><span>Daily average</span><b class="num">${rp(d.average)}</b></div>
    ${chart}
    <div class="small muted" style="display:flex;justify-content:space-between"><span>${sDate(x.period.start_at)}</span><span>– – average</span><span>${sDate(new Date(Date.parse(x.period.next_start_at) - 1000).toISOString())}</span></div>
    ${proj}
    <p class="small muted" style="margin:8px 0 0">The chart and average leave out large one-offs and instalment interest.</p>
  </div>`;
}

function categories(x) {
  const rows = x.categories.slice(0, 12);
  if (!rows.length) return '';
  const max = Math.max(1, ...rows.map((r) => Math.max(r.out, r.prev)));
  return `<h2 class="section">By category <span class="small muted" style="font-weight:500">vs last period</span></h2><div class="list">${rows.map((r) => `
    <button class="row" data-icat="${esc(r.id)}"><span class="ic">${esc(r.icon)}</span><span class="main">
      <div class="t1" style="display:flex;justify-content:space-between;gap:8px"><span style="overflow:hidden;text-overflow:ellipsis">${esc(r.name)}</span><span class="num">${rp(r.out)}</span></div>
      <div class="bar"><i style="width:${Math.round((r.out / max) * 100)}%"></i></div>
      <div class="t2">Last period ${rpShort(r.prev)} ${change(r.change_pct)}</div></span><span class="muted">›</span></button>`).join('')}</div>`;
}

function merchants(x) {
  if (!x.top_merchants.length) return '';
  return `<h2 class="section">Top merchants</h2><div class="list">${x.top_merchants.map((m, i) => `
    <button class="row" data-imer="${i}"><span class="ic rank">${i + 1}</span><span class="main"><div class="t1">${esc(m.name)}</div>
      <div class="t2">${m.count} time${m.count === 1 ? '' : 's'}</div></span><span class="amt num">${rp(m.amount)}</span><span class="muted">›</span></button>`).join('')}</div>`;
}

function small(x) {
  const s = x.small;
  if (!s.count) return '';
  return `<h2 class="section">Small spends add up</h2><div class="card">
    <div style="font-size:15px">Under ${rpShort(s.threshold)}: <b class="num">${rp(s.total)}</b> in ${s.count} transaction${s.count === 1 ? '' : 's'}.</div>
    <div style="margin-top:8px">${s.by_category.slice(0, 5).map((c) => `<div class="kvrow"><span>${esc(c.icon)} ${esc(c.name)} <span class="muted">· ${c.count}×</span></span><span class="num">${rp(c.amount)}</span></div>`).join('')}</div>
  </div>`;
}

function habits(x) {
  const w = x.week;
  const max = Math.max(1, ...w.heat.flat());
  const cell = 12, left = 26, top = 2;
  const cells = w.heat.map((row, d) => row.map((v, hr) =>
    `<rect x="${left + hr * cell}" y="${top + d * cell}" width="${cell - 2}" height="${cell - 2}" rx="2" style="opacity:${v ? (0.15 + 0.85 * Math.sqrt(v / max)).toFixed(2) : 1}" class="${v ? 'on' : 'off'}"/>`).join('')).join('');
  const labels = DOW.map((n, d) => `<text x="0" y="${top + d * cell + 9}">${n}</text>`).join('') +
    [0, 6, 12, 18, 23].map((hr) => `<text x="${left + hr * cell}" y="${top + 7 * cell + 10}">${hr}</text>`).join('');
  const more = w.weekend_avg && w.weekday_avg ? Math.round(((w.weekend_avg - w.weekday_avg) / w.weekday_avg) * 100) : null;
  return `<h2 class="section">When you spend</h2><div class="card">
    <div class="stat3" style="grid-template-columns:1fr 1fr;margin-top:0">
      <div><div class="label">Weekday, per day</div><div class="value num">${rpShort(w.weekday_avg)}</div></div>
      <div><div class="label">Weekend, per day</div><div class="value num">${rpShort(w.weekend_avg)}</div></div>
    </div>
    ${more !== null && Math.abs(more) >= 10 ? `<p class="small muted" style="margin:6px 0 0">Weekends cost ${Math.abs(more)}% ${more > 0 ? 'more' : 'less'} per day.</p>` : ''}
    <svg class="heat" viewBox="0 0 ${left + 24 * cell} ${top + 7 * cell + 14}" aria-label="Spending by day and hour">${cells}${labels}</svg>
    ${w.hottest ? `<p class="small" style="margin:6px 0 0">Most spent: <b>${w.hottest.dow} ${String(w.hottest.hour).padStart(2, '0')}:00–${String((w.hottest.hour + 1) % 24).padStart(2, '0')}:00</b> (${rpShort(w.hottest.amount)})</p>` : ''}
  </div>`;
}

function subscriptions(x, cats) {
  const s = x.subscriptions;
  if (!s.length) return `<h2 class="section">Subscriptions</h2><div class="card small muted">None found yet. A payment shows up here after it repeats monthly at least twice (same merchant, about the same amount).</div>`;
  const monthly = s.reduce((a, b) => a + b.amount, 0);
  return `<h2 class="section">Subscriptions <span class="small muted" style="font-weight:500">${rpShort(monthly)}/month</span></h2><div class="list">${s.map((v) => {
    const c = cats[v.category_id] || { icon: '🔁' };
    const when = v.days_until < 0 ? `was due ${sDate(v.next_at)}` : v.days_until === 0 ? 'due today' : v.days_until === 1 ? 'due tomorrow' : `next ${sDate(v.next_at)} · in ${v.days_until} days`;
    return `<div class="row"><span class="ic">${esc(c.icon)}</span><span class="main"><div class="t1">${esc(v.merchant)}</div>
      <div class="t2">${when} · paid ${v.count}×</div></span><span class="amt num">${rp(v.amount)}</span></div>`;
  }).join('')}</div><p class="help">Diana reminds you 3 days before each one in the 21:00 summary.</p>`;
}

function debts(x, boot) {
  const d = x.debts;
  if (!d.accounts.length) return '';
  const accs = accMap(boot);
  return `<h2 class="section">Debts <a href="#/accounts">Accounts</a></h2><div class="card">
    <div style="display:flex;justify-content:space-between;align-items:baseline"><span>Total owed</span><b class="num" style="font-size:18px">${rp(d.total)}</b></div>
    <div style="margin-top:6px">${d.accounts.map((a) => `<div class="kvrow"><span>${esc(a.name)}</span><span class="num">${rp(Math.max(0, a.balance))}</span></div>`).join('')}</div>
    ${d.installments.length ? `<div class="label" style="margin-top:12px">Active instalments · ${rpShort(d.monthly_total)} a month</div>
      ${d.installments.map((i) => `<div class="kvrow"><span>${esc(i.name)} <span class="muted">· ${esc((accs[i.account_id] || {}).name || i.account_id)} · ${i.months_left} left</span></span><span class="num">${rp(i.monthly_amount)}</span></div>`).join('')}` : ''}
  </div>`;
}

function fees(x) {
  const f = x.fees, u = x.unexplained;
  if (!f.total && !u.count) return '';
  return `<h2 class="section">Money that slips away</h2><div class="card">
    ${f.total ? `<div style="display:flex;justify-content:space-between;align-items:baseline"><span>🏦 Bank fees & interest</span><b class="num">${rp(f.total)}</b></div>
      <div style="margin-top:4px">${f.items.map((i) => `<div class="kvrow small"><span class="muted">${esc(i.name)}</span><span class="num muted">${rp(i.amount)}</span></div>`).join('')}</div>` : ''}
    ${u.count ? `<div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:${f.total ? 12 : 0}px"><span>⚖️ Unexplained differences</span><b class="num">${rp(u.total)}</b></div>
      <p class="small muted" style="margin:2px 0 0">${u.count} balance check${u.count === 1 ? '' : 's'} ended with "I don't know". Fewer is better: it means Diana caught everything.</p>` : ''}
  </div>`;
}

function large(x, cats) {
  if (!x.large.length) return '';
  return `<h2 class="section">Large one-offs</h2><div class="list">${x.large.map((t) => {
    const c = cats[t.category_id] || { icon: '•', name: t.category_id };
    return `<div class="row"><span class="ic">${esc(c.icon)}</span><span class="main"><div class="t1">${esc(t.merchant)}</div>
      <div class="t2">${esc(c.name)} · ${esc(fullDate(t.occurred_at))}</div></span><span class="amt num">${rp(t.amount)}</span></div>`;
  }).join('')}</div><p class="help">Counted in your budget, but kept out of the daily average.</p>`;
}
