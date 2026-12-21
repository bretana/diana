import { call, errorText } from '../api.js';
import { esc } from '../format.js';
import { $, sheet, toast, catMap } from '../ui.js';

/** Rules (PRD 14.10): merchant memory (MerchantRules) and keyword rules. */
export async function render(el, ctx, route) {
  if (!ctx.boot) { try { await ctx.refresh(false); } catch { /* error shown below */ } }
  el.innerHTML = `<a href="#/more" class="btn ghost" style="width:auto;padding-left:0">‹ More</a>
    <h1 class="page-title">Rules</h1>
    <div class="seg"><button data-k="merchant" aria-pressed="true">Merchants</button><button data-k="keyword" aria-pressed="false">Keywords</button></div>
    <button class="btn secondary" id="add">Add rule</button>
    <div id="list" style="margin-top:12px"><div class="empty">Loading…</div></div>`;
  let kind = 'merchant', data = { merchant: [], keyword: [] };
  const cm = catMap(ctx.boot);
  const name = (id) => (cm[id] ? cm[id].icon + ' ' + cm[id].name : id);

  async function load() {
    try { data = await call('rule.list'); if (route.isCurrent()) paint(); }
    catch (e) { $('#list', el).innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }
  }
  function paint() {
    const rows = kind === 'merchant'
      ? data.merchant.map((r) => ({ key: r.merchant_norm, t1: r.merchant_norm, t2: `${name(r.category_id)} · used ${r.hits || 0}×` , r }))
      : data.keyword.slice().sort((a, b) => b.priority - a.priority).map((r) => ({ key: r.keyword, t1: r.keyword, t2: `${name(r.category_id)} · ${r.match} · priority ${r.priority}`, r }));
    $('#list', el).innerHTML = rows.length ? `<div class="list">${rows.map((x) => `<button class="row" data-key="${esc(x.key)}"><span class="main"><div class="t1">${esc(x.t1)}</div><div class="t2">${esc(x.t2)}</div></span><span class="muted">›</span></button>`).join('')}</div>`
      : `<div class="empty">${kind === 'merchant' ? 'No merchants remembered yet. Pick a category in Review and Diana remembers the merchant.' : 'No keyword rules.'}</div>`;
  }
  $('.seg', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-k]'); if (!b) return;
    kind = b.dataset.k;
    el.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    paint();
  });
  $('#add', el).addEventListener('click', () => edit(null));
  $('#list', el).addEventListener('click', (e) => {
    const key = e.target.closest('[data-key]')?.dataset.key;
    const r = key && (kind === 'merchant' ? data.merchant.find((x) => x.merchant_norm === key) : data.keyword.find((x) => x.keyword === key));
    if (r) edit(r);
  });

  function edit(r) {
    const cats = (ctx.boot?.categories || []).filter((c) => c.kind !== 'system');
    const key = r ? (kind === 'merchant' ? r.merchant_norm : r.keyword) : '';
    const s = sheet(`<h3>${r ? 'Edit' : 'New'} ${kind} rule</h3>
      <label class="field"><span>${kind === 'merchant' ? 'Merchant (as shown on transactions)' : 'Keyword'}</span><input class="input" id="k" value="${esc(key)}" ${r ? 'readonly' : ''} autocapitalize="characters"></label>
      <label class="field"><span>Category</span><select class="input" id="c">${cats.map((c) => `<option value="${esc(c.id)}" ${r && r.category_id === c.id ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select></label>
      ${kind === 'keyword' ? `<label class="field"><span>Match</span><select class="input" id="m">${['contains', 'word', 'regex'].map((m) => `<option ${r && r.match === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label class="field"><span>Priority (higher wins)</span><input class="input num" id="p" inputmode="numeric" value="${r ? r.priority : 50}"></label>` : ''}
      <div class="btn-row">${r ? '<button class="btn danger" id="del">Delete</button>' : ''}<button class="btn" id="ok">Save</button></div>
      <div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      const d = { kind, category_id: $('#c', s.el).value };
      if (kind === 'merchant') d.merchant_norm = $('#k', s.el).value; else Object.assign(d, { keyword: $('#k', s.el).value, match: $('#m', s.el).value, priority: $('#p', s.el).value });
      try { await call('rule.upsert', d); s.close(); toast('Saved ✓'); load(); } catch (e) { toast(errorText(e)); }
    });
    const del = $('#del', s.el);
    if (del) del.addEventListener('click', async () => {
      try { await call('rule.delete', { kind, key }); s.close(); toast('Deleted'); load(); } catch (e) { toast(errorText(e)); }
    });
  }
  load();
}
