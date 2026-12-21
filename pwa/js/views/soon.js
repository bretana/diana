const INFO = {
  budget: ['Budget', 'Phase 2', 'Per-category budgets, payday periods, and 80% / 100% alerts.'],
  health: ['Health', 'Phase 2', 'Automation status per app, failed parses, and silent-app detection.']
};

export async function render(el, ctx, route) {
  const [title, phase, desc] = INFO[route.name] || ['Coming soon', '', ''];
  const n = ctx.boot?.summary?.needs_review || 0;
  el.innerHTML = `<h1 class="page-title">${title}</h1>
    <div class="card"><p style="margin:0 0 6px"><span class="tag">${phase}</span></p><p style="margin:0">${desc}</p>
    </div>`;
}
