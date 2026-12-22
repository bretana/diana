import { call, errorText } from '../api.js';
import { rp, rpShort, esc, localInputValue, fromLocalInput } from '../format.js';
import { $, $$, toast, catMap } from '../ui.js';
import { enqueue, newRef, RETRYABLE } from '../outbox.js';

/** Input manual: nominal → kategori → simpan (≤ 3 tap). Akun default Dompet Tunai. */
export async function render(el, ctx) {
  const b = ctx.boot || await ctx.refresh(false);
  const cats = catMap(b);
  const s = { amount: 0, direction: 'out', category_id: '', account_id: 'cash', merchant: '', note: '', when: '', showAll: false, saving: false };

  const usage = b.category_usage || {};
  const sortedCats = (kind) => b.categories.filter((c) => c.kind === kind)
    .sort((x, y) => (usage[y.id] || 0) - (usage[x.id] || 0) || x.order - y.order);

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between">
      <a href="#/home" class="btn ghost" style="width:auto">✕ Cancel</a>
      <strong>Add transaction</strong><span style="width:70px"></span>
    </div>
    <div class="seg" id="dir"><button data-d="out" aria-pressed="true">Expense</button><button data-d="in" aria-pressed="false">Income</button></div>
    <div class="amount-display num zero" id="amt">Rp0</div>
    <div id="quick" class="chips scroll" style="margin:8px -16px 4px"></div>
    <div class="keypad" id="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join('')}
      <button data-k="000">000</button><button data-k="0">0</button><button data-k="del" aria-label="Delete">⌫</button></div>
    <h2 class="section">Category</h2>
    <div class="chips" id="cats"></div>
    <h2 class="section">Details (optional)</h2>
    <label class="field"><span>Account</span><select class="input" id="acc">${b.accounts.filter((a) => a.active).map((a) => `<option value="${esc(a.id)}" ${a.id === 'cash' ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Description / merchant</span><input class="input" id="merchant" maxlength="80" placeholder="e.g. Office parking" autocomplete="off"></label>
    <label class="field"><span>Time</span><input class="input" id="when" type="datetime-local" value="${localInputValue()}"></label>
    <label class="field"><span>Note</span><input class="input" id="note" maxlength="300" autocomplete="off"></label>
    <button class="btn" id="save" disabled>Save</button>`;

  const amtEl = $('#amt', el);
  const saveBtn = $('#save', el);

  const paintAmount = () => {
    amtEl.textContent = rp(s.amount);
    amtEl.classList.toggle('zero', !s.amount);
    saveBtn.disabled = !s.amount || !s.category_id || s.saving;
  };

  const paintCats = () => {
    const list = sortedCats(s.direction === 'in' ? 'income' : 'expense');
    const shown = s.showAll ? list : list.slice(0, 8);
    $('#cats', el).innerHTML = shown.map((c) => `<button class="chip" data-c="${esc(c.id)}" aria-pressed="${c.id === s.category_id}">${esc(c.icon)} ${esc(c.name)}</button>`).join('') +
      (!s.showAll && list.length > 8 ? '<button class="chip" data-more="1">More…</button>' : '');
    paintAmount();
  };

  const paintQuick = () => {
    const q = (b.quick || []).filter((x) => x.direction === s.direction);
    $('#quick', el).innerHTML = q.map((x, i) => {
      const c = cats[x.category_id] || { icon: '•', name: x.category_id };
      return `<button class="chip" data-q="${i}">${esc(c.icon)} ${esc(x.merchant_raw || c.name)} ${rpShort(x.amount)}</button>`;
    }).join('');
    $('#quick', el).hidden = !q.length;
  };

  $('#pad', el).addEventListener('click', (e) => {
    const k = e.target.closest('button')?.dataset.k;
    if (!k) return;
    if (k === 'del') s.amount = Math.floor(s.amount / 10);
    else {
      const next = Number(String(s.amount || '') + k);
      if (next <= 999999999999) s.amount = next;
    }
    paintAmount();
  });

  $('#dir', el).addEventListener('click', (e) => {
    const d = e.target.closest('[data-d]')?.dataset.d;
    if (!d || d === s.direction) return;
    s.direction = d;
    s.category_id = '';
    $$('#dir button', el).forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.d === d)));
    paintCats();
    paintQuick();
  });

  $('#cats', el).addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.more) { s.showAll = true; paintCats(); return; }
    s.category_id = btn.dataset.c;
    paintCats();
  });

  $('#quick', el).addEventListener('click', (e) => {
    const i = e.target.closest('[data-q]')?.dataset.q;
    if (i === undefined) return;
    const q = (b.quick || []).filter((x) => x.direction === s.direction)[+i];
    s.amount = q.amount;
    s.category_id = q.category_id;
    $('#merchant', el).value = q.merchant_raw || '';
    if (q.account_id) $('#acc', el).value = q.account_id;
    s.showAll = true;
    paintCats();
  });

  saveBtn.addEventListener('click', async () => {
    if (saveBtn.disabled) return;
    s.saving = true;
    paintAmount();
    saveBtn.textContent = 'Saving…';
    // the same client_ref on every attempt: the server records the entry once
    const data = {
      amount: s.amount, direction: s.direction, category_id: s.category_id,
      account_id: $('#acc', el).value, merchant: $('#merchant', el).value.trim(),
      note: $('#note', el).value.trim(), occurred_at: fromLocalInput($('#when', el).value) || new Date().toISOString(),
      client_ref: newRef()
    };
    try {
      let tx;
      try {
        tx = await call('tx.create', data);
        const c = cats[tx.category_id];
        toast(`✓ ${rp(tx.amount)} · ${c ? c.name : tx.category_id}`);
      } catch (e) {
        if (!RETRYABLE.has(e.code)) throw e;
        // no signal / server busy: keep it on the phone, send it later
        await enqueue('tx.create', data); // Home lists it as "not synced" until it reaches the server
        toast('Saved on this phone. It will sync when you\'re online.', 3600);
        ctx.go('home');
        return;
      }
      // optimistic: Home shows the new transaction right away; the server copy follows
      const b0 = ctx.boot;
      if (b0) {
        b0.recent = [tx].concat(b0.recent || []);
        if (tx.direction === 'out' && tx.type === 'expense') { b0.summary.out += tx.amount; b0.summary.today_out += tx.amount; b0.summary.week_out += tx.amount; b0.summary.net -= tx.amount; }
        const br = (b0.budgets || []).find((r) => r.category_id === tx.category_id);
        if (br && tx.direction === 'out') { br.used += tx.amount; br.left -= tx.amount; br.pct = Math.round((br.used / br.limit) * 100); }
      }
      ctx.go('home');
      window.dispatchEvent(new CustomEvent('diana:changed'));
    } catch (e) {
      toast(errorText(e));
      s.saving = false;
      saveBtn.textContent = 'Save';
      paintAmount();
    }
  });

  paintCats();
  paintQuick();
}
