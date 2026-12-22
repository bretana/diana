import { call, errorText } from '../api.js';
import { rp, rpShort, esc, parseAmountText } from '../format.js';
import { $, sheet, toast, changed, catChips, catOrder, catMap, skeletonList } from '../ui.js';
import { swr } from '../data.js';
import { bar } from './budget.js';

const day = (iso) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)) : '');
const ymd = (iso) => (iso ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(iso)) : '');

/**
 * Plan: payments coming up (tax, renovation …) and savings goals (wedding, emergency fund).
 * Both are taken off "Safe to spend" until they are paid / set aside.
 */
export async function render(el, ctx, route) {
  el.innerHTML = `<a href="#/more" class="back">‹ More</a>
    <h1 class="page-title">Plan</h1><div id="body">${skeletonList(5)}</div>`;
  let v = null;
  const paint = (x) => { v = x; if (route.isCurrent()) draw(); };
  try { await swr('plan.list', {}, paint); }
  catch (e) { $('#body', el).innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; return; }

  async function run(action, data, msg) {
    try { paint(await call(action, data)); changed(msg); return true; }
    catch (e) { toast(errorText(e)); return false; }
  }

  function draw() {
    const cats = catMap(ctx.boot || {});
    const open = v.payments.filter((p) => !p.done), done = v.payments.filter((p) => p.done);
    const payRow = (p) => {
      const c = cats[p.category_id] || { icon: '•', name: p.category_id };
      return `<button class="row" data-pay="${esc(p.id)}"><span class="ic">${esc(c.icon)}</span><span class="main">
        <div class="t1" style="display:flex;justify-content:space-between;gap:8px"><span>${esc(p.name)}</span><span class="num">${p.done ? 'Paid ✓' : rp(p.remaining)}</span></div>
        <div class="t2">Due ${esc(day(p.due_at))}${p.paid && !p.done ? ` · ${rpShort(p.paid)} of ${rpShort(p.amount)} paid` : p.done ? '' : ` · ${esc(c.name)}`}</div></span></button>`;
    };
    const goalRow = (g) => `<button class="row" data-goal="${esc(g.id)}"><span class="ic">🎯</span><span class="main">
        <div class="t1" style="display:flex;justify-content:space-between;gap:8px"><span>${esc(g.name)}</span><span class="num">${rpShort(g.saved)}${g.target ? ` / ${rpShort(g.target)}` : ''}</span></div>
        ${g.target ? bar(g.saved, g.target) : ''}
        <div class="t2">${g.paused ? 'Paused this month' : g.due ? `Set aside ${rp(g.due)} this month` : 'This month done ✓'} · ${rpShort(g.monthly)}/month${g.target_at ? ` · by ${esc(day(g.target_at))}` : ''}</div></span></button>`;
    $('#body', el).innerHTML = `
      <p class="help" style="margin-top:0">Everything here is taken off <b>Safe to spend</b> until it is paid or set aside, so the daily number on Home stays honest.</p>
      <h2 class="section">Coming payments <a href="#" id="addPay">Add</a></h2>
      ${open.length ? `<div class="list">${open.map(payRow).join('')}</div>` : '<div class="card empty">No payments planned.</div>'}
      <p class="help">Paid automatically when you spend in its category (e.g. a transfer to the contractor in Home Renovation).</p>
      <h2 class="section">Savings goals <a href="#" id="addGoal">Add</a></h2>
      ${v.goals.length ? `<div class="list">${v.goals.map(goalRow).join('')}</div>` : '<div class="card empty">No goals yet.</div>'}
      ${done.length ? `<h2 class="section">Paid</h2><div class="list">${done.map(payRow).join('')}</div>` : ''}`;
    $('#addPay', el).addEventListener('click', (e) => { e.preventDefault(); editPayment(null); });
    $('#addGoal', el).addEventListener('click', (e) => { e.preventDefault(); editGoal(null); });
    el.querySelectorAll('[data-pay]').forEach((b) => b.addEventListener('click', () => editPayment(v.payments.find((p) => p.id === b.dataset.pay))));
    el.querySelectorAll('[data-goal]').forEach((b) => b.addEventListener('click', () => goalSheet(v.goals.find((g) => g.id === b.dataset.goal))));
  }

  function editPayment(p) {
    const boot = ctx.boot || {};
    const sel = p ? p.category_id : 'renovasi';
    const s = sheet(`<h3>${p ? 'Edit payment' : 'New payment'}</h3>
      <div class="form-list">
        <label><span>Name</span><input id="nm" value="${esc(p ? p.name : '')}" placeholder="e.g. Tax, Renovation"></label>
        <label><span>Amount</span><input id="am" class="num" inputmode="decimal" value="${p ? p.amount : ''}" placeholder="e.g. 3.3m"></label>
        <label><span>Due</span><input id="du" type="date" value="${p ? ymd(p.due_at) : ''}"></label>
      </div>
      <div class="label-sm">Paid from spending in</div>
      <div class="chips scroll" id="cats" style="margin:0 -18px;padding:2px 18px 6px">${catChips(boot, 'expense', sel, catOrder(boot, 'expense', sel))}</div>
      <div class="btn-row"><button class="btn" id="ok">Save</button></div>
      ${p ? '<div class="btn-row"><button class="btn secondary danger-text" id="rm">Remove</button></div>' : ''}`);
    let cat = sel;
    s.el.querySelector('#cats').addEventListener('click', (e) => {
      const c = e.target.closest('[data-cat]'); if (!c) return;
      cat = c.dataset.cat;
      s.el.querySelectorAll('#cats .chip').forEach((x) => x.setAttribute('aria-pressed', String(x === c)));
    });
    s.el.querySelector('#ok').addEventListener('click', async (e) => {
      const amount = parseAmountText(s.el.querySelector('#am').value);
      const due = s.el.querySelector('#du').value;
      if (!amount || !due) { toast('Fill in the amount and the due date'); return; }
      e.target.disabled = true;
      if (await run('plan.save', { id: p?.id, kind: 'payment', name: s.el.querySelector('#nm').value, amount, due, category_id: cat }, 'Plan saved')) s.close();
      else e.target.disabled = false;
    });
    s.el.querySelector('#rm')?.addEventListener('click', async () => { if (await run('plan.remove', { id: p.id }, 'Removed')) s.close(); });
  }

  function editGoal(g) {
    const s = sheet(`<h3>${g ? 'Edit goal' : 'New savings goal'}</h3>
      <div class="form-list">
        <label><span>Name</span><input id="nm" value="${esc(g ? g.name : '')}" placeholder="e.g. Wedding"></label>
        <label><span>Target</span><input id="tg" class="num" inputmode="decimal" value="${g ? g.target || '' : ''}" placeholder="e.g. 120m (optional)"></label>
        <label><span>Each month</span><input id="mo" class="num" inputmode="decimal" value="${g ? g.monthly || '' : ''}" placeholder="e.g. 5m"></label>
        <label><span>By</span><input id="du" type="date" value="${g ? ymd(g.target_at) : ''}"></label>
      </div>
      <p class="help">The money stays in BCA unless you say it moved out when you set it aside.</p>
      <div class="btn-row"><button class="btn" id="ok">Save</button></div>
      ${g ? '<div class="btn-row"><button class="btn secondary danger-text" id="rm">Remove goal</button></div>' : ''}`);
    s.el.querySelector('#ok').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const ok = await run('plan.save', {
        id: g?.id, kind: 'goal', name: s.el.querySelector('#nm').value, amount: parseAmountText(s.el.querySelector('#tg').value) || 0,
        monthly: parseAmountText(s.el.querySelector('#mo').value) || 0, due: s.el.querySelector('#du').value || '', kept_in: g ? g.kept_in : 'bca'
      }, 'Goal saved');
      if (ok) s.close(); else e.target.disabled = false;
    });
    s.el.querySelector('#rm')?.addEventListener('click', async () => { if (await run('plan.remove', { id: g.id }, 'Goal removed')) s.close(); });
  }

  function goalSheet(g) {
    const s = sheet(`<h3>🎯 ${esc(g.name)}</h3>
      <p class="small muted" style="margin-top:-4px">${rp(g.saved)} saved${g.target ? ` of ${rp(g.target)}` : ''} · ${rpShort(g.monthly)}/month</p>
      ${g.target ? bar(g.saved, g.target) : ''}
      <div class="form-list" style="margin-top:12px">
        <label><span>Set aside</span><input id="am" class="num" inputmode="decimal" value="${g.due || ''}" placeholder="Amount"></label>
      </div>
      <div class="list" id="where" style="margin-top:10px">
        <button class="row" data-k="bca" aria-pressed="true"><span class="main"><div class="t1">Keep it in BCA</div><div class="t2">Not spendable any more, but still in the account</div></span></button>
        <button class="row" data-k="" aria-pressed="false"><span class="main"><div class="t1">I moved it out</div><div class="t2">e.g. to a savings account or investment app (record that transfer too)</div></span></button>
      </div>
      <div class="btn-row"><button class="btn" id="ok">Set aside</button></div>
      <div class="btn-row"><button class="btn secondary" id="pause">${g.paused ? 'Resume this month' : 'Skip this month'}</button><button class="btn secondary" id="edit">Edit</button></div>`);
    let where = 'bca';
    s.el.querySelector('#where').addEventListener('click', (e) => {
      const r = e.target.closest('[data-k]'); if (!r) return;
      where = r.dataset.k;
      s.el.querySelectorAll('#where [data-k]').forEach((x) => x.setAttribute('aria-pressed', String(x === r)));
    });
    s.el.querySelector('#ok').addEventListener('click', async (e) => {
      const amount = parseAmountText(s.el.querySelector('#am').value);
      if (!amount) { toast('Type an amount'); return; }
      e.target.disabled = true;
      if (await run('plan.saving', { goal_id: g.id, amount, kept_in: where }, `${rpShort(amount)} set aside for ${g.name}`)) s.close();
      else e.target.disabled = false;
    });
    s.el.querySelector('#pause').addEventListener('click', async () => {
      if (await run('plan.pause', { goal_id: g.id, paused: !g.paused }, g.paused ? 'Back on this month' : 'Skipped this month')) s.close();
    });
    s.el.querySelector('#edit').addEventListener('click', () => { s.close(); editGoal(g); });
  }
}
