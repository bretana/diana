import { rp, esc, fullDate } from '../format.js';
import { $ } from '../ui.js';

/** Fase 0: saldo seharusnya per akun (saldo awal + transaksi). Rekonsiliasi di Fase 3. */
export async function render(el, ctx, route) {
  const b = await ctx.refresh(true).catch(() => ctx.boot);
  if (!route.isCurrent()) return;
  if (!b) { el.innerHTML = '<div class="empty">Couldn\'t load accounts.</div>'; return; }
  const assets = b.accounts.filter((a) => a.active && !a.is_liability);
  const debts = b.accounts.filter((a) => a.active && a.is_liability);
  const totalA = assets.reduce((s, a) => s + a.balance, 0);
  const totalD = debts.reduce((s, a) => s + a.balance, 0);
  const row = (a) => `<div class="row"><span class="main"><div class="t1">${esc(a.name)}</div>
    <div class="t2">Opening balance ${rp(a.opening_balance || 0)} · ${a.opening_date ? esc(fullDate(a.opening_date)) : '-'}</div></span>
    <span class="amt num">${rp(a.balance)}</span></div>`;
  el.innerHTML = `
    <a href="#/more" class="btn ghost" style="width:auto;padding-left:0">‹ More</a>
    <h1 class="page-title">Accounts</h1>
    <p class="page-sub">Expected balance = opening balance + recorded transactions. Weekly reconciliation (Matches ✓) arrives in Phase 3.</p>
    <div class="grid2">
      <div class="card stat"><div class="label">Assets</div><div class="value num">${rp(totalA)}</div></div>
      <div class="card stat"><div class="label">Debts</div><div class="value num" style="color:var(--out)">${rp(totalD)}</div></div>
      <div class="card stat hero ink"><div class="label">Net worth</div><div class="value num">${rp(totalA - totalD)}</div></div>
    </div>
    <h2 class="section">Assets</h2><div class="list">${assets.map(row).join('')}</div>
    <h2 class="section">Debts</h2><div class="list">${debts.map(row).join('')}</div>
    <div style="margin-top:16px"><button class="btn secondary" id="edit">Edit opening balances</button></div>`;
  $('#edit', el).addEventListener('click', () => {
    localStorage.setItem('diana.setupStep', '3');
    localStorage.removeItem('diana.setupDone');
    ctx.go('setup');
  });
}
