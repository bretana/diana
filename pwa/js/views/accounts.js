import { call, errorText } from '../api.js';
import { rp, esc, fullDate, parseAmountText } from '../format.js';
import { $, $$, sheet, toast, changed, catChips, catOrder, skeletonBlock, skeletonList } from '../ui.js';
import { swr, fetchFresh } from '../data.js';

/**
 * Accounts & weekly balance check (PRD 10, 14.8). Expected balance = last check (or opening balance) + transactions
 * since. Typing the real balance from each app closes the week; a difference gets an explanation.
 */
export async function render(el, ctx, route) {
  el.innerHTML = `<a href="#/more" class="back">‹ More</a><h1 class="page-title">Accounts</h1>${skeletonBlock(120)}<div style="height:24px"></div>${skeletonList(6)}`;
  let data = null;

  async function load(freshOnly = false) {
    try {
      if (freshOnly) { data = await fetchFresh('recon.list', {}); if (route.isCurrent()) paint(); return; }
      await swr('recon.list', {}, (res) => { data = res; if (route.isCurrent()) paint(); });
    } catch (e) { if (!data) el.innerHTML = `<a href="#/more" class="back">‹ More</a><h1 class="page-title">Accounts</h1><div class="empty">${esc(errorText(e))}</div>`; }
  }

  function paint() {
    const assets = data.accounts.filter((a) => !a.is_liability);
    const debts = data.accounts.filter((a) => a.is_liability);
    const totalA = assets.reduce((s, a) => s + a.expected, 0);
    const totalD = debts.reduce((s, a) => s + a.expected, 0);
    const done = data.accounts.filter((a) => a.status === 'matched').length;
    const n = data.accounts.length;
    const row = (a) => `<button class="row" data-acc="${esc(a.id)}"><span class="main"><div class="t1">${esc(a.name)}</div>
      <div class="t2">${a.status === 'matched' ? `✓ Matches · ${esc(shortDate(a.last_reconciled_at))}` : a.status === 'due' ? `Last checked ${esc(shortDate(a.last_reconciled_at))}` : 'Not checked yet'}</div></span>
      <span class="amt num">${rp(a.expected)}</span></button>`;
    el.innerHTML = `
      <a href="#/more" class="back">‹ More</a>
      <h1 class="page-title">Accounts</h1>
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><b style="font-size:17px">Weekly balance check</b><span class="small muted">${done} of ${n} match</span></div>
        <div class="bar" style="margin:10px 0 8px"><i style="width:${n ? Math.round(done * 100 / n) : 0}%"></i></div>
        <p class="small muted" style="margin:0 0 10px">Open each app, type the balance you see. Diana explains any difference and the week is locked. About 3 minutes, every Sunday.</p>
        <button class="btn" id="checkAll">${done === n ? 'Check again' : 'Check balances'}</button>
      </div>
      <div class="grid2" style="margin-top:12px">
        <div class="card stat"><div class="label">Assets</div><div class="value num">${rp(totalA)}</div></div>
        <div class="card stat"><div class="label">Debts</div><div class="value num">${rp(totalD)}</div></div>
      </div>
      <div class="card stat" style="margin-top:10px"><div class="label">Net worth</div><div class="value num">${rp(totalA - totalD)}</div></div>
      <h2 class="section">Money</h2><div class="list">${assets.map(row).join('')}</div>
      <h2 class="section">Debts</h2><div class="list">${debts.map(row).join('')}</div>
      ${data.installments.length ? `<h2 class="section">Instalments</h2><div class="list">${data.installments.map((p) => `<button class="row" data-tx="${esc(p.parent?.id || '')}"><span class="main">
        <div class="t1">${esc(p.parent?.merchant_raw || 'Instalment')}</div>
        <div class="t2">${esc(accName(p.account_id))} · ${p.months} × ${rp(p.monthly_amount)} · ${p.months_left} left</div></span>
        <span class="amt num">${rp(p.remaining)}</span></button>`).join('')}</div>` : ''}
      <p class="small muted" style="margin:14px 2px">Credit card: a purchase adds to the debt; paying the bill is a transfer from the account you paid with. Kredivo: paying it counts as spending in Bills &amp; Utilities (water, electricity, internet).</p>
      <div style="margin-top:8px"><button class="btn secondary" id="edit">Edit opening balances</button></div>`;

    $$('[data-acc]', el).forEach((b) => b.addEventListener('click', () => checkFlow([data.accounts.find((a) => a.id === b.dataset.acc)])));
    $$('[data-tx]', el).forEach((b) => b.addEventListener('click', async () => {
      const p = data.installments.find((x) => x.parent?.id === b.dataset.tx);
      if (p?.parent) { const { txDetail } = await import('../ui.js'); txDetail(p.parent, ctx.boot); }
    }));
    $('#checkAll', el).addEventListener('click', () => {
      const todo = data.accounts.filter((a) => a.status !== 'matched');
      checkFlow(todo.length ? todo : data.accounts);
    });
    $('#edit', el).addEventListener('click', () => {
      localStorage.setItem('diana.setupStep', '3');
      localStorage.removeItem('diana.setupDone');
      ctx.go('setup');
    });
  }

  const accName = (id) => data.accounts.find((a) => a.id === id)?.name || id;

  /** One sheet per account, in order. Changes are applied at the end (one refresh, no jumping screens). */
  function checkFlow(queue) {
    let i = 0, touched = false;
    const next = () => {
      if (i >= queue.length) {
        if (touched) { changed(queue.length > 1 ? 'Balance check done ✓' : null); load(true); }
        return;
      }
      checkSheet(queue[i], i, queue.length, (ok) => { if (ok) touched = true; i++; next(); }, () => { if (touched) { changed(); load(true); } });
    };
    next();
  }

  function checkSheet(a, idx, total, onDone, onStop) {
    const debt = a.is_liability;
    const s = sheet(`<div id="ck"></div>`, { onClose: () => { if (!finished) onStop(); } });
    let finished = false;
    const box = s.el.querySelector('#ck');
    const head = `<div class="small muted">${total > 1 ? `${idx + 1} of ${total} · ` : ''}${debt ? 'Debt' : 'Balance'} check</div><h3 style="margin:2px 0 8px">${esc(a.name)}</h3>`;
    const step1 = () => {
      box.innerHTML = `${head}
        <div class="form-list">
          <label><span>Diana expects</span><span class="num">${rp(a.expected)}</span></label>
          <label><span>${debt ? 'Debt in the app' : 'Balance in the app'}</span><input id="actual" class="num" inputmode="numeric" placeholder="${esc(String(a.expected))}" style="text-align:right"></label>
        </div>
        ${a.hint ? `<p class="small muted" style="margin:6px 2px">Last notification (${esc(a.hint.app)}, ${esc(shortDate(a.hint.at))}) said ${rp(a.hint.amount)}.</p>` : ''}
        <div class="btn-row"><button class="btn secondary" id="skip">${idx + 1 < total ? 'Skip' : 'Close'}</button><button class="btn" id="same">Matches ✓</button></div>`;
      const input = box.querySelector('#actual');
      const btn = box.querySelector('#same');
      input.addEventListener('input', () => { btn.textContent = input.value.trim() ? 'Save' : 'Matches ✓'; });
      box.querySelector('#skip').addEventListener('click', () => { finished = true; s.close(); onDone(false); });
      btn.addEventListener('click', () => {
        const raw = input.value.trim();
        const v = raw ? (raw.startsWith('-') ? -1 : 1) * parseAmountText(raw.replace(/^-/, '')) : a.expected;
        if (raw && !Number.isFinite(v)) { toast('Type the balance, e.g. 1250000'); return; }
        submit(v, null);
      });
      setTimeout(() => input.focus(), 250);
    };
    let busy = false;
    const submit = async (actual, resolution) => {
      if (busy) return; // a slow answer must not save the check two or three times
      busy = true;
      box.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      try {
        const res = await call('recon.submit', { account_id: a.id, actual_balance: actual, resolution });
        if (res.needs_resolution) { step2(actual, res); return; }
        finished = true; s.close();
        toast(res.status === 'open' ? `${a.name}: left open` : `${a.name} ✓ matches`);
        onDone(true);
      } catch (e) { toast(errorText(e)); box.querySelectorAll('button').forEach((x) => { x.disabled = false; }); }
      finally { busy = false; }
    };
    const step2 = (actual, res) => {
      const less = (debt ? res.diff < 0 : res.diff < 0);
      const what = debt ? (res.diff > 0 ? 'more debt' : 'less debt') : (less ? 'less money' : 'more money');
      const kind = res.direction === 'out' ? 'expense' : 'income';
      const LABEL = {
        missing: res.direction === 'out' ? 'I missed a payment' : 'I missed money coming in',
        fee: 'Bank fee or interest',
        cash: 'Cash I spent',
        adjustment: 'I don\'t know',
        opening: 'Fix the starting balance'
      };
      const HELP = {
        missing: 'Adds the missing transaction.', fee: 'Adds a fee in Bank Fees.', cash: 'Adds cash spending.',
        adjustment: 'Recorded as an unexplained difference. Not in budgets.', opening: 'First check only: the opening balance was off.'
      };
      box.innerHTML = `${head}
        <div class="card warn-card"><b>${rp(Math.abs(res.diff))} ${what}</b><div class="small" style="margin-top:2px">than Diana recorded (${rp(res.expected)} → ${rp(actual)}). What happened?</div></div>
        <div class="list" style="margin-top:10px">${res.options.map((o) => `<button class="row" data-o="${o}"><span class="main"><div class="t1">${LABEL[o]}</div><div class="t2">${HELP[o]}</div></span></button>`).join('')}</div>
        <div id="cat" hidden><div class="label-sm">Category</div><div class="chips scroll" style="margin:0 -18px;padding:2px 18px 6px">${catChips(ctx.boot, kind, '', catOrder(ctx.boot, kind, ''))}</div>
          <div class="form-list"><label><span>Note</span><input id="note" placeholder="What was it?"></label></div>
          <div class="btn-row"><button class="btn" id="addMissing" disabled>Add ${rp(Math.abs(res.diff))}</button></div></div>
        ${debt && res.diff < 0 ? '<p class="small muted" style="margin:8px 2px">Paid the bill? Record it as a transfer from the account you paid with, then check again.</p>' : ''}
        <div class="btn-row"><button class="btn secondary" id="back">Back</button><button class="btn secondary" id="later">Check later</button></div>`;
      let picked = null;
      const catBox = box.querySelector('#cat');
      box.querySelectorAll('[data-o]').forEach((b) => b.addEventListener('click', () => {
        picked = b.dataset.o;
        if (picked === 'missing' || picked === 'cash') {
          box.querySelectorAll('[data-o]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
          catBox.hidden = false;
          return;
        }
        submit(actual, { kind: picked });
      }));
      catBox.addEventListener('click', (e) => {
        const c = e.target.closest('[data-cat]');
        if (!c) return;
        catBox.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === c)));
        box.querySelector('#addMissing').disabled = false;
      });
      box.querySelector('#addMissing').addEventListener('click', () => {
        const cat = catBox.querySelector('[aria-pressed="true"]')?.dataset.cat;
        submit(actual, { kind: picked, category_id: cat, note: box.querySelector('#note').value });
      });
      box.querySelector('#back').addEventListener('click', step1);
      box.querySelector('#later').addEventListener('click', () => submit(actual, { kind: 'later' }));
    };
    step1();
  }

  await load();
}

function shortDate(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short' }).format(new Date(iso));
}
