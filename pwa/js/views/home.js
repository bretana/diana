import { bar } from './budget.js';
import { rp, rpShort, esc, relTime } from '../format.js';
import { bootstrap, errorText } from '../api.js';
import { cacheGet } from '../store.js';
import { txRow, txDetail, catMap, $ } from '../ui.js';

export async function render(el, ctx, route) {
  const paint = (b, note) => {
    if (!route.isCurrent()) return;
    el.innerHTML = view(b, note);
    el.querySelectorAll('[data-tx]').forEach((btn) => btn.addEventListener('click', () => {
      const t = b.recent.find((x) => x.id === btn.dataset.tx);
      if (t) txDetail(t, b);
    }));
    $('#refreshBtn', el)?.addEventListener('click', () => load(true));
  };

  const load = async (fresh) => {
    const sync = $('#syncState', el);
    if (sync) sync.innerHTML = '<span class="sync-dot"></span>updating…';
    try {
      const b = await bootstrap({ fresh });
      ctx.setBoot(b);
      paint(b, { ok: true, at: b.now });
    } catch (e) {
      if (ctx.boot) paint(ctx.boot, { error: errorText(e) });
      else el.innerHTML = `<div class="empty">${esc(errorText(e))}<br><br><button class="btn secondary" id="retry">Try again</button></div>`;
      $('#retry', el)?.addEventListener('click', () => load(true));
    }
  };

  // tampil instan dari cache (memori atau IndexedDB), lalu perbarui di latar
  if (!ctx.boot) {
    const cached = await cacheGet('bootstrap');
    if (cached) ctx.setBoot(cached);
  }
  if (ctx.boot) paint(ctx.boot, { pending: true });
  else el.innerHTML = '<div class="empty">Loading…</div>';
  load(false);
}

function syncLabel(note) {
  if (!note) return '';
  if (note.error) return `<span class="sync-dot err"></span>${esc(note.error)}`;
  if (note.pending) return '<span class="sync-dot"></span>updating…';
  return `<span class="sync-dot ok"></span>updated ${relTime(note.at)}`;
}

function budgetCard(b, cats) {
  const rows = b.budgets || [];
  if (!rows.length) return `<a class="banner" href="#/budget">🎯 Set a budget per category to get alerts at 80% and 100%.<span class="go">›</span></a>`;
  return `<h2 class="section">Budgets</h2><a class="card" href="#/budget" style="display:block;color:inherit;text-decoration:none">
    ${rows.map((r) => {
      const c = cats[r.category_id] || { icon: '•', name: r.category_id };
      return `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;font-size:14px">
        <span>${esc(c.icon)} ${esc(c.name)}</span><span class="num ${r.pct >= 100 ? 'over' : r.pct >= 80 ? 'hot' : ''}">${rpShort(r.used)} / ${rpShort(r.limit)}</span></div>
        ${bar(r.used, r.limit)}</div>`;
    }).join('')}<div class="small muted" style="text-align:center">All budgets ›</div></a>`;
}

function view(b, note) {
  const s = b.summary;
  const p = b.period;
  const cats = catMap(b);
  const banners = [];
  if (s.needs_review) banners.push(`<a class="banner" href="#/review">🗂️ ${s.needs_review} transaction${s.needs_review === 1 ? '' : 's'} to review<span class="go">›</span></a>`);
  if (b.counts.raw_failed_7d) banners.push(`<a class="banner danger" href="#/raw/failed">⚠️ ${b.counts.raw_failed_7d} notification${b.counts.raw_failed_7d === 1 ? '' : 's'} couldn't be read (7 days)<span class="go">›</span></a>`);
  if (!b.counts.raw_total) banners.push(`<a class="banner" href="#/more">📲 No notifications received yet. Check the Shortcuts guide.<span class="go">›</span></a>`);

  const maxCat = Math.max(1, ...s.top_categories.map((c) => c.amount));
  const topCats = s.top_categories.length
    ? s.top_categories.map((c) => {
      const cat = cats[c.category_id] || { icon: '•', name: c.category_id };
      return `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;font-size:14px">
          <span>${esc(cat.icon)} ${esc(cat.name)}</span><span class="num">${rp(c.amount)}</span></div>
          <div class="bar"><i style="width:${Math.round((c.amount / maxCat) * 100)}%"></i></div></div>`;
    }).join('')
    : '<div class="muted small">No spending in this period yet.</div>';

  const recent = b.recent.slice(0, 8);
  return `
  <div style="display:flex;justify-content:space-between;align-items:center">
    <span class="period-chip">${esc(p.label)} · <b>day ${p.progress.day}</b> of ${p.days}</span>
    <button class="btn ghost small" id="refreshBtn" style="width:auto" aria-label="Refresh">↻</button>
  </div>
  <div class="small muted" id="syncState" style="margin:6px 4px 14px">${syncLabel(note)}</div>
  ${banners.join('')}
  <div class="grid2">
    <div class="card stat hero ink"><div class="label">Spent this period</div><div class="value num">${rp(s.out)}</div>
      <div class="hint">Today ${rpShort(s.today_out)} · This week ${rpShort(s.week_out)}</div></div>
    <div class="card stat"><div class="label">Income</div><div class="value num">${rpShort(s.in)}</div></div>
    <div class="card stat"><div class="label">${s.net >= 0 ? 'Surplus' : 'Deficit'}</div><div class="value num" style="color:${s.net >= 0 ? 'var(--gold)' : 'var(--out)'}">${rpShort(Math.abs(s.net))}</div></div>
    <div class="card stat hero"><div class="label">Projected spending by period end</div><div class="value num" style="font-size:22px">${rp(s.projection)}</div>
      <div class="hint">Based on your daily average. ${p.progress.remaining} days left.</div></div>
  </div>
  ${budgetCard(b, cats)}
  <h2 class="section">Top categories</h2>
  <div class="card">${topCats}</div>
  <h2 class="section">Recent</h2>
  ${recent.length ? `<div class="list">${recent.map((t) => txRow(t, b)).join('')}</div>
    <div style="text-align:center;margin-top:8px"><a href="#/tx" class="small">See all transactions ›</a></div>`
    : '<div class="card empty">No transactions yet. Tap + to add one.</div>'}
  <a class="fab" href="#/add" aria-label="Add transaction">+</a>`;
}
