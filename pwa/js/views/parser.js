import { call, errorText } from '../api.js';
import { esc, rp, fullDate } from '../format.js';
import { $, sheet, toast, changed } from '../ui.js';

const TYPES = ['', 'expense', 'income', 'transfer_internal', 'fee', 'refund', 'cashback'];
const FIELDS = ['amount', 'merchant', 'bank_category', 'topup_from', 'balance'];

/** Parser Lab (PRD 14.10): test texts, build per-app templates from real Raw Inbox notifications. */
export async function render(el, ctx, route) {
  if (!ctx.boot) { try { await ctx.refresh(false); } catch { /* error shown below */ } }
  const draft = JSON.parse(sessionStorage.getItem('diana.parserDraft') || 'null');
  sessionStorage.removeItem('diana.parserDraft');
  el.innerHTML = `<a href="#/more" class="btn ghost" style="width:auto;padding-left:0">‹ More</a>
    <h1 class="page-title">Parser Lab</h1>
    <p class="page-sub">Templates read one app's notifications. Build them from real texts in the Raw Inbox.</p>
    <div class="btn-row" style="margin-top:0"><button class="btn" id="new">New template</button><button class="btn secondary" id="reparse">Re-parse failed</button></div>
    <h2 class="section">Try a text</h2>
    <div class="card">
      <label class="field"><span>App (as in the Shortcut)</span><input class="input" id="tApp" value="${esc(draft?.source_app || '')}" autocapitalize="off"></label>
      <label class="field"><span>Notification text</span><textarea class="input" id="tBody" rows="3">${esc(draft?.body || '')}</textarea></label>
      <button class="btn secondary" id="try">Parse</button><div id="tOut"></div>
    </div>
    <h2 class="section">Templates</h2><div id="list"><div class="empty">Loading…</div></div>`;

  let templates = [];
  async function load() {
    try {
      templates = await call('template.list');
      if (!route.isCurrent()) return;
      $('#list', el).innerHTML = `<div class="list">${templates.map((t) => `<button class="row" data-id="${esc(t.id)}">
        <span class="main"><div class="t1">${esc(t.name)}${t.builtin ? ' <span class="tag">built-in</span>' : ''}${t.active ? '' : ' <span class="tag">off</span>'}</div>
        <div class="t2">${esc(t.source_app)} · ${esc(t.sample_text || t.match_regex)}</div></span><span class="muted">›</span></button>`).join('')}</div>`;
    } catch (e) { $('#list', el).innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }
  }

  $('#try', el).addEventListener('click', async () => {
    const out = $('#tOut', el);
    out.innerHTML = '<p class="help">Parsing…</p>';
    try {
      const r = await call('parser.test', { source_app: $('#tApp', el).value.trim(), title: '', body: $('#tBody', el).value });
      const p = r.result;
      out.innerHTML = `<dl class="kv" style="margin-top:12px"><dt>Result</dt><dd>${esc(p.kind)}${p.reason ? ' · ' + esc(p.reason) : ''}</dd>
        ${p.amount ? `<dt>Amount</dt><dd>${rp(p.amount)} (${esc(p.direction || '')})</dd>` : ''}
        ${p.merchant_raw ? `<dt>Merchant</dt><dd>${esc(p.merchant_raw)}</dd>` : ''}
        ${p.type_hint ? `<dt>Type</dt><dd>${esc(p.type_hint)}</dd>` : ''}
        ${p.account_id ? `<dt>Account</dt><dd>${esc(p.account_id)}</dd>` : ''}
        ${r.category ? `<dt>Category</dt><dd>${esc(r.category.category_id)} (${Math.round(r.category.confidence * 100)}%)</dd>` : ''}
        <dt>Parser</dt><dd>${esc(p.parser_version)}</dd></dl>`;
    } catch (e) { out.innerHTML = `<p class="help">${esc(errorText(e))}</p>`; }
  });

  $('#reparse', el).addEventListener('click', async () => {
    try {
      const r = await call('raw.reparse', { status: 'failed' });
      const ok = r.items.filter((x) => x.after !== 'failed').length;
      changed(r.count ? `Re-parsed ${r.count}: ${ok} now readable` : 'No failed notifications');
    } catch (e) { toast(errorText(e)); }
  });

  $('#new', el).addEventListener('click', () => editor({ source_app: $('#tApp', el).value.trim(), sample_text: $('#tBody', el).value, field_map_json: { amount: 1 }, direction: 'out', priority: 50, active: true }));
  $('#list', el).addEventListener('click', (e) => {
    const t = templates.find((x) => x.id === e.target.closest('[data-id]')?.dataset.id);
    if (t) editor(t);
  });

  function editor(t) {
    const accs = ctx.boot?.accounts || [];
    const fm = t.field_map_json || {};
    const s = sheet(`<h3>${t.id ? 'Edit template' : 'New template'}</h3>
      ${t.builtin ? '<p class="help">Built-in template. Saving stores your version in the ParserTemplates tab.</p>' : ''}
      <label class="field"><span>Name</span><input class="input" id="name" value="${esc(t.name || '')}"></label>
      <label class="field"><span>App(s), comma separated</span><input class="input" id="srcApps" value="${esc(t.source_app || '')}" autocapitalize="off"></label>
      <label class="field"><span>Sample text</span><textarea class="input" id="sample" rows="2">${esc(t.sample_text || '')}</textarea></label>
      <label class="field"><span>Regex (case-insensitive). Use ( ) groups for the parts to read.</span><textarea class="input mono" id="re" rows="2" autocapitalize="off" spellcheck="false">${esc(t.match_regex || '')}</textarea></label>
      <div class="small muted" style="margin:0 4px 6px">Group number per field (empty = not used)</div>
      <div class="grid2">${FIELDS.map((f) => `<label class="field"><span>${f}</span><input class="input num" inputmode="numeric" data-f="${f}" value="${fm[f] || ''}"></label>`).join('')}</div>
      <label class="field"><span>Direction</span><select class="input" id="dir"><option value="out" ${t.direction !== 'in' ? 'selected' : ''}>out (money leaves)</option><option value="in" ${t.direction === 'in' ? 'selected' : ''}>in (money arrives)</option></select></label>
      <label class="field"><span>Type</span><select class="input" id="type">${TYPES.map((x) => `<option value="${x}" ${x === (t.type_hint || '') ? 'selected' : ''}>${x || 'auto'}</option>`).join('')}</select></label>
      <label class="field"><span>Account</span><select class="input" id="acc"><option value="">from the app</option>${accs.map((a) => `<option value="${esc(a.id)}" ${a.id === t.account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Priority (higher first)</span><input class="input num" id="prio" inputmode="numeric" value="${esc(String(t.priority ?? 50))}"></label>
      <label class="check"><input type="checkbox" id="active" ${t.active !== false ? 'checked' : ''}> Active</label>
      <div id="res"></div>
      <div class="btn-row"><button class="btn secondary" id="test">Test on Raw Inbox</button><button class="btn" id="save">Save</button></div>
      <div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`);
    const val = () => {
      const map = {};
      s.el.querySelectorAll('[data-f]').forEach((i) => { const n = parseInt(i.value, 10); if (n) map[i.dataset.f] = n; });
      return {
        id: t.id, name: $('#name', s.el).value, source_app: $('#srcApps', s.el).value, sample_text: $('#sample', s.el).value,
        match_regex: $('#re', s.el).value, field_map_json: map, direction: $('#dir', s.el).value, type_hint: $('#type', s.el).value,
        account_id: $('#acc', s.el).value, priority: parseInt($('#prio', s.el).value, 10) || 0, active: $('#active', s.el).checked
      };
    };
    const ERR = { invalid_regex: 'The regex is not valid.', amount_group_required: 'Set the group number for amount.', source_app_required: 'Fill in the app name.' };
    $('#test', s.el).addEventListener('click', async () => {
      const res = $('#res', s.el);
      res.innerHTML = '<p class="help">Testing…</p>';
      try {
        const r = await call('template.test', val());
        res.innerHTML = `<p class="help"><b>${r.matched} of ${r.total}</b> stored notifications from this app match.</p>
          ${r.samples.map((x) => `<pre class="raw small">✓ ${rp(x.fields.amount)}${x.fields.merchant_raw ? ' · ' + esc(x.fields.merchant_raw) : ''}${x.fields.bank_category ? ' · ' + esc(x.fields.bank_category) : ''}\n${esc(x.body)}</pre>`).join('')}
          ${r.missed.length ? `<details><summary class="small muted">Not matched (${r.total - r.matched})</summary>${r.missed.map((x) => `<pre class="raw small">${esc(fullDate(x.received_at))} · ${esc(x.parse_status)}\n${esc(x.body)}</pre>`).join('')}</details>` : ''}`;
      } catch (e) { res.innerHTML = `<p class="help">${esc(ERR[e.code] || errorText(e))}</p>`; }
    });
    $('#save', s.el).addEventListener('click', async () => {
      try { await call('template.upsert', val()); s.close(); toast('Template saved ✓ — use "Re-parse failed" to apply it to old notifications'); load(); }
      catch (e) { toast(ERR[e.code] || errorText(e)); }
    });
  }

  if (draft) editor({ source_app: draft.source_app, sample_text: draft.body, field_map_json: { amount: 1 }, direction: 'out', priority: 50, active: true });
  load();
}
