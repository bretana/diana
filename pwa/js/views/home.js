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
    if (sync) sync.innerHTML = '<span class="sync-dot"></span>memperbarui…';
    try {
      const b = await bootstrap({ fresh });
      ctx.setBoot(b);
      paint(b, { ok: true, at: b.now });
    } catch (e) {
      if (ctx.boot) paint(ctx.boot, { error: errorText(e) });
      else el.innerHTML = `<div class="empty">${esc(errorText(e))}<br><br><button class="btn secondary" id="retry">Coba lagi</button></div>`;
      $('#retry', el)?.addEventListener('click', () => load(true));
    }
  };

  // tampil instan dari cache (memori atau IndexedDB), lalu perbarui di latar
  if (!ctx.boot) {
    const cached = await cacheGet('bootstrap');
    if (cached) ctx.setBoot(cached);
  }
  if (ctx.boot) paint(ctx.boot, { pending: true });
  else el.innerHTML = '<div class="empty">Memuat…</div>';
  load(false);
}

function syncLabel(note) {
  if (!note) return '';
  if (note.error) return `<span class="sync-dot err"></span>${esc(note.error)}`;
  if (note.pending) return '<span class="sync-dot"></span>memperbarui…';
  return `<span class="sync-dot ok"></span>diperbarui ${relTime(note.at)}`;
}

function view(b, note) {
  const s = b.summary;
  const p = b.period;
  const cats = catMap(b);
  const banners = [];
  if (s.needs_review) banners.push(`<a class="banner" href="#/review">🗂️ ${s.needs_review} transaksi perlu review<span class="go">›</span></a>`);
  if (b.counts.raw_failed_7d) banners.push(`<a class="banner danger" href="#/raw/failed">⚠️ ${b.counts.raw_failed_7d} notifikasi gagal dibaca (7 hari)<span class="go">›</span></a>`);
  if (!b.counts.raw_total) banners.push(`<a class="banner" href="#/more">📲 Belum ada notifikasi masuk. Cek panduan Shortcuts.<span class="go">›</span></a>`);

  const maxCat = Math.max(1, ...s.top_categories.map((c) => c.amount));
  const topCats = s.top_categories.length
    ? s.top_categories.map((c) => {
      const cat = cats[c.category_id] || { icon: '•', name: c.category_id };
      return `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;font-size:14px">
          <span>${esc(cat.icon)} ${esc(cat.name)}</span><span class="num">${rp(c.amount)}</span></div>
          <div class="bar"><i style="width:${Math.round((c.amount / maxCat) * 100)}%"></i></div></div>`;
    }).join('')
    : '<div class="muted small">Belum ada pengeluaran di periode ini.</div>';

  const recent = b.recent.slice(0, 8);
  return `
  <div style="display:flex;justify-content:space-between;align-items:center">
    <span class="period-chip">📅 ${esc(p.label)} · hari ke-${p.progress.day} dari ${p.days}</span>
    <button class="btn ghost small" id="refreshBtn" style="width:auto" aria-label="Perbarui">↻</button>
  </div>
  <div class="small muted" id="syncState" style="margin:6px 4px 14px">${syncLabel(note)}</div>
  ${banners.join('')}
  <div class="grid2">
    <div class="card stat hero"><div class="label">Keluar periode ini</div><div class="value num">${rp(s.out)}</div>
      <div class="hint">Hari ini ${rpShort(s.today_out)} · Minggu ini ${rpShort(s.week_out)}</div></div>
    <div class="card stat"><div class="label">Masuk</div><div class="value num" style="color:var(--in)">${rpShort(s.in)}</div></div>
    <div class="card stat"><div class="label">${s.net >= 0 ? 'Surplus' : 'Defisit'}</div><div class="value num" style="color:${s.net >= 0 ? 'var(--in)' : 'var(--out)'}">${rpShort(Math.abs(s.net))}</div></div>
    <div class="card stat hero"><div class="label">Proyeksi keluar akhir periode</div><div class="value num" style="font-size:22px">${rp(s.projection)}</div>
      <div class="hint">Berdasarkan rata-rata harian. Sisa ${p.progress.remaining} hari.</div></div>
  </div>
  <h2 class="section">Kategori teratas</h2>
  <div class="card">${topCats}</div>
  <h2 class="section">Terbaru</h2>
  ${recent.length ? `<div class="list">${recent.map((t) => txRow(t, b)).join('')}</div>
    <div style="text-align:center;margin-top:8px"><a href="#/tx" class="small">Lihat semua transaksi ›</a></div>`
    : '<div class="card empty">Belum ada transaksi. Tekan + untuk mencatat.</div>'}
  <a class="fab" href="#/add" aria-label="Tambah transaksi">+</a>`;
}
