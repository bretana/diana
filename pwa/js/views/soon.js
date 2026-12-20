const INFO = {
  review: ['Review', 'Phase 1', 'One-tap categorisation inbox, plus "duplicate?", "did it go through?" and "paid with what?" cards.'],
  budget: ['Budget', 'Phase 2', 'Per-category budgets, payday periods, and 80% / 100% alerts.'],
  health: ['Health', 'Phase 2', 'Automation status per app, failed parses, and silent-app detection.'],
  parser: ['Parser Lab', 'Phase 1', 'Build parser templates from real notifications in the Raw Inbox.']
};

export async function render(el, ctx, route) {
  const [title, phase, desc] = INFO[route.name] || ['Coming soon', '', ''];
  const n = ctx.boot?.summary?.needs_review || 0;
  el.innerHTML = `<h1 class="page-title">${title}</h1>
    <div class="card"><p style="margin:0 0 6px"><span class="tag">${phase}</span></p><p style="margin:0">${desc}</p>
    ${route.name === 'review' && n ? `<p class="muted small" style="margin:12px 0 0">There ${n === 1 ? 'is' : 'are'} ${n} transaction${n === 1 ? '' : 's'} needing review. For now, see Transactions → filter "Needs review".</p>` : ''}
    </div>`;
}
