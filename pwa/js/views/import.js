import { call, errorText } from '../api.js';
import { esc, rp } from '../format.js';
import { $, $$, sheet, toast, catMap, changed } from '../ui.js';
import { readFiles, done as ocrDone } from '../stmt.js';

const FORMAT_NAMES = { bca_savings: 'BCA e-statement', bca_card: 'BCA credit card statement', bca_mutasi: 'myBCA Mutasi Rekening' };
const LOCAL_ERRORS = {
  pdf_password: 'This PDF needs its password. Try again and type it when asked.',
  pdf_unreadable: 'This PDF could not be opened.',
  file_type: 'Pick a PDF or an image (screenshot / photo).',
  ocr_load: 'The text reader could not load. Check your internet and try again.',
  statement_unknown: 'Diana can\'t read this document yet. It reads the BCA e-statement, the BCA credit card statement and the myBCA "Mutasi Rekening" export. For another bank or app, send the owner of the code a sample first.',
  statement_empty: 'Nothing readable was found in this file.'
};
const errText = (e) => LOCAL_ERRORS[e?.code] || errorText(e);
const day = (d) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(d + 'T12:00:00+07:00'));
const range = (p) => (p?.from ? day(p.from) + ' – ' : '') + (p?.to ? day(p.to) + ' ' + p.to.slice(0, 4) : '');

/**
 * Import a bank statement (owner request 2026-12-22): read the file on the phone, preview what changes,
 * then apply. Matching rows confirm recorded transactions, missing ones are added, recorded ones that are
 * not on a complete statement go to Review.
 */
export async function render(el, ctx) {
  if (!ctx.boot) { try { await ctx.refresh(false); } catch { /* shown later */ } }
  let pages = null, preview = null, accountId = null;
  const exclude = new Set(), fixes = {};
  let flagMissing = true;

  el.innerHTML = `
    <h1 class="page-title">Import statement</h1>
    <div id="imp"></div>`;
  const box = $('#imp', el);

  function pickView(msg) {
    box.innerHTML = `
      <div class="card">
        <p style="margin-top:0">Pick a statement and Diana checks it against what was recorded: matching transactions are confirmed, missing ones are added, and anything recorded that the bank doesn't show goes to Review.</p>
        <ul class="small muted" style="padding-left:18px;margin:8px 0 14px">
          <li>BCA e-statement (monthly PDF)</li>
          <li>BCA credit card statement (PDF)</li>
          <li>myBCA "Mutasi Rekening" export (PDF or screenshots of it)</li>
        </ul>
        <label class="btn" style="display:block;text-align:center">Choose file
          <input id="file" type="file" accept="application/pdf,image/*,.pdf" multiple hidden>
        </label>
        <p class="help" style="margin-bottom:0">The file is read on this phone. Only the text lines go to your Google Sheet; the file itself is not uploaded. Several screenshots = pages of one statement, in order.</p>
      </div>
      ${msg ? `<p class="help" style="color:var(--danger)">${esc(msg)}</p>` : ''}`;
    $('#file', box).addEventListener('change', (e) => { const f = [...e.target.files]; if (f.length) start(f); });
  }

  function status(text) {
    box.innerHTML = `<div class="card empty"><span class="spinner"></span><div style="margin-top:10px">${esc(text)}</div></div>`;
  }

  async function start(files) {
    exclude.clear(); Object.keys(fixes).forEach((k) => delete fixes[k]); accountId = null; flagMissing = true;
    status('Opening the file…');
    try {
      pages = await readFiles(files, { onStatus: status, askPassword });
      ocrDone();
      if (!pages.some((p) => p.lines.length)) throw Object.assign(new Error(), { code: 'statement_empty' });
      await load();
    } catch (e) { ocrDone(); pickView(errText(e)); }
  }

  function askPassword(retry) {
    return new Promise((resolve) => {
      let answered = false;
      const s = sheet(`<h3>PDF password</h3>
        <p class="help" style="margin-top:0">${retry ? 'That password didn\'t work. ' : ''}This statement is protected. Type the password the bank gave you (it stays on this phone).</p>
        <label class="field"><span>Password</span><input class="input" id="pw" type="password" autocapitalize="off" autocomplete="off"></label>
        <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn" id="ok">Open</button></div>`,
      { onClose: () => { if (!answered) resolve(null); } });
      $('#ok', s.el).addEventListener('click', () => { answered = true; const v = $('#pw', s.el).value; s.close(); resolve(v); });
    });
  }

  async function load() {
    status('Checking against your transactions…');
    try {
      preview = await call('statement.preview', { pages, account_id: accountId || undefined, fixes });
      accountId = preview.account_id;
      paint();
    } catch (e) { pickView(errText(e)); }
  }

  function paint() {
    const p = preview, b = ctx.boot || {};
    const cats = catMap(b);
    const rows = p.rows;
    const by = (a) => rows.filter((r) => (Array.isArray(a) ? a.includes(r.action) : r.action === a));
    const upd = by(['update', 'fix_amount']), add = by('new'), bad = by('unreadable'), ok = by('verified'), skip = by('skip');
    const accounts = (b.accounts || []).filter((a) => a.active !== false);
    const sign = (r) => (r.direction === 'in' ? '+' : '−') + rp(r.amount);
    const line = (r, extra = '') => `<div class="row" style="align-items:flex-start">
        <span class="main"><div class="t1">${esc(r.merchant || r.desc)}</div>
        <div class="t2">${esc(r.pending ? 'pending' : day(r.date))}${extra}</div></span>
        <span class="num ${r.direction === 'in' ? 'in' : ''}" style="white-space:nowrap">${sign(r)}</span></div>`;
    let check;
    if (p.verified) check = `<span class="tag ok" style="margin-left:0">✓ Matches the bank's totals${p.statements > 1 ? ' (each statement)' : ''}</span> <span class="small muted">${p.opening !== null ? rp(p.opening) + ' → ' : ''}${p.closing !== null ? rp(p.closing) : ''}</span>`;
    else if (p.ocr) check = '<span class="tag warn" style="margin-left:0">Read from a picture</span> <span class="small muted">this export has no balances to check against: glance at the amounts</span>';
    else check = `<span class="tag warn" style="margin-left:0">Totals don't add up</span> <span class="small muted">check the rows before applying (${esc(p.problems.join(', '))})</span>`;

    box.innerHTML = `
      <div class="card">
        <div class="t1" style="font-weight:700">${esc(FORMAT_NAMES[p.format] || p.format)}${p.account_no_last4 ? ` ··${esc(p.account_no_last4)}` : ''}</div>
        <div class="small muted" style="margin:2px 0 8px">${p.statements > 1 ? p.statements + ' statements · ' : ''}${esc(range(p.period))} · ${rows.length} rows</div>
        <div style="margin-bottom:10px">${check}</div>
        <label class="field" style="margin:0"><span>Diana account</span>
          <select class="input" id="acc">${accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === p.account_id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        <div class="stat3" style="margin-top:12px">
          <div><div class="label">Already recorded</div><div class="value num">${ok.length + upd.length}</div></div>
          <div><div class="label">New</div><div class="value num">${add.length}</div></div>
          <div><div class="label">To check</div><div class="value num">${p.missing.length + bad.length}</div></div>
        </div>
      </div>

      ${bad.length ? `<h2 class="section">Couldn't read (${bad.length})</h2>
        <p class="help" style="margin-top:0">The amount on these rows was unclear. Type it from the statement, or leave it empty to skip the row.</p>
        <div class="list">${bad.map((r) => `<div class="row" style="align-items:flex-start;gap:10px">
          <span class="main"><div class="t1">${esc(r.merchant || r.desc)}</div><div class="t2">${esc(day(r.date))} · ${esc(r.desc.slice(0, 80))}</div></span>
          <input class="input fix" data-i="${r.i}" inputmode="numeric" placeholder="Rp" value="${esc(fixes[r.i] || '')}" style="width:110px"></div>`).join('')}</div>
        <div class="btn-row"><button class="btn secondary" id="recheck">Check again</button></div>` : ''}

      ${upd.length ? `<h2 class="section">Will be updated (${upd.length})</h2><div class="list">${upd.map((r) => line(r, ' · ' + esc(r.changes.join(' · ')))).join('')}</div>` : ''}

      ${add.length ? `<h2 class="section">New: will be added (${add.length})</h2>
        <p class="help" style="margin-top:0">Untick anything you don't want. Unsure categories go to Review afterwards.</p>
        <div class="list">${add.map((r) => `<label class="row" style="align-items:flex-start;gap:10px">
          <input type="checkbox" class="pick" data-i="${r.i}" ${exclude.has(r.i) ? '' : 'checked'} style="margin-top:4px">
          <span class="main"><div class="t1">${esc(r.merchant || r.desc)}</div>
          <div class="t2">${esc(r.pending ? 'pending' : day(r.date))} · ${esc(cats[r.category_id]?.name || r.category_id)}</div></span>
          <span class="num ${r.direction === 'in' ? 'in' : ''}" style="white-space:nowrap">${sign(r)}</span></label>`).join('')}</div>` : ''}

      ${p.missing.length ? `<h2 class="section">Recorded but not on this statement (${p.missing.length})</h2>
        <div class="list">${p.missing.map((t) => `<div class="row"><span class="main"><div class="t1">${esc(t.merchant_raw || '—')}</div>
          <div class="t2">${esc(day(t.occurred_at.slice(0, 10)))} · ${esc(t.source)}</div></span>
          <span class="num" style="white-space:nowrap">${t.direction === 'in' ? '+' : '−'}${rp(t.amount)}</span></div>`).join('')}</div>
        <label class="row" style="gap:10px"><input type="checkbox" id="flag" ${flagMissing ? 'checked' : ''}><span class="main"><div class="t1">Send these to Review</div><div class="t2">You choose "Keep it" or "Remove" for each. Nothing is deleted now.</div></span></label>` : ''}

      ${ok.length ? `<details style="margin-top:14px"><summary class="section" style="cursor:pointer">Already in Diana, matches (${ok.length})</summary><div class="list">${ok.map((r) => line(r)).join('')}</div></details>` : ''}
      ${skip.length ? `<details style="margin-top:6px"><summary class="small muted" style="cursor:pointer">Skipped (${skip.length}): moves between your own cards</summary><div class="list">${skip.map((r) => line(r)).join('')}</div></details>` : ''}

      <div class="btn-row" style="margin-top:18px"><button class="btn secondary" id="again">Pick another file</button><button class="btn" id="apply">${applyLabel()}</button></div>
      <p class="help" id="msg"></p>`;

    $('#acc', box).addEventListener('change', (e) => { accountId = e.target.value; load(); });
    $$('.pick', box).forEach((c) => c.addEventListener('change', () => {
      const i = +c.dataset.i;
      if (c.checked) exclude.delete(i); else exclude.add(i);
      $('#apply', box).textContent = applyLabel();
    }));
    $$('.fix', box).forEach((c) => c.addEventListener('input', () => { fixes[c.dataset.i] = c.value.replace(/[^\d]/g, ''); }));
    $('#recheck', box)?.addEventListener('click', load);
    $('#flag', box)?.addEventListener('change', (e) => { flagMissing = e.target.checked; $('#apply', box).textContent = applyLabel(); });
    $('#again', box).addEventListener('click', () => pickView());
    $('#apply', box).addEventListener('click', apply);
  }

  function applyLabel() {
    const p = preview;
    const add = p.rows.filter((r) => r.action === 'new' && !exclude.has(r.i)).length;
    const upd = p.rows.filter((r) => r.action === 'update' || r.action === 'fix_amount').length;
    const parts = [];
    if (add) parts.push(`add ${add}`);
    if (upd) parts.push(`update ${upd}`);
    if (flagMissing && p.missing.length) parts.push(`review ${p.missing.length}`);
    return parts.length ? 'Apply: ' + parts.join(', ') : 'Mark as checked';
  }

  async function apply() {
    const btn = $('#apply', box), msg = $('#msg', box);
    btn.disabled = true; btn.textContent = 'Applying…';
    msg.textContent = 'Saving to your sheet. Big statements take up to a minute.';
    try {
      const r = await call('statement.apply', { pages, account_id: accountId, fixes, exclude: [...exclude], flag_missing: flagMissing }, { timeout: 120000 });
      changed();
      const bits = [`${r.added} added`, `${r.updated} updated`];
      if (r.verified) bits.push(`${r.verified} already matched`);
      if (r.flagged) bits.push(`${r.flagged} sent to Review`);
      box.innerHTML = `<div class="card empty"><span class="big">✓</span><b style="color:var(--text)">Statement imported</b><br>${esc(bits.join(' · '))}</div>
        <div class="btn-row"><button class="btn secondary" id="more">Import another</button><a class="btn" href="#/${r.flagged ? 'review' : 'tx'}">${r.flagged ? 'Open Review' : 'See transactions'}</a></div>`;
      $('#more', box).addEventListener('click', () => pickView());
      toast('Statement imported ✓');
    } catch (e) {
      btn.disabled = false; btn.textContent = applyLabel();
      msg.textContent = e?.code === 'timeout' ? 'The server is still working. Wait a minute, then open Transactions to check before trying again.' : errText(e);
    }
  }

  pickView();
}
