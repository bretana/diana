const INFO = {
  review: ['Review', 'Fase 1', 'Inbox kategorisasi 1-tap, kartu "dobel?", "jadi atau tidak?", dan "dibayar pakai apa?".'],
  budget: ['Budget', 'Fase 2', 'Budget per kategori, periode gajian, dan alert 80% / 100%.'],
  health: ['Kesehatan', 'Fase 2', 'Status automation per app, parser gagal, dan deteksi app diam.'],
  parser: ['Parser Lab', 'Fase 1', 'Buat template parser dari notifikasi asli di Raw Inbox.']
};

export async function render(el, ctx, route) {
  const [title, phase, desc] = INFO[route.name] || ['Segera', '', ''];
  const n = ctx.boot?.summary?.needs_review || 0;
  el.innerHTML = `<h1 class="page-title">${title}</h1>
    <div class="card"><p style="margin:0 0 6px"><span class="tag">${phase}</span></p><p style="margin:0">${desc}</p>
    ${route.name === 'review' && n ? `<p class="muted small" style="margin:12px 0 0">Saat ini ada ${n} transaksi berstatus perlu review. Sementara bisa dilihat di Transaksi → filter "Perlu review".</p>` : ''}
    </div>`;
}
