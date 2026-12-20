import { call, errorText } from '../api.js';
import { getConfig, setConfig } from '../store.js';
import { setPin, validPin, hasPin } from '../pin.js';
import { esc, parseAmountText, rp, localInputValue, fromLocalInput } from '../format.js';
import { $, toast } from '../ui.js';
import { IOS_CHECKLIST, checklistHtml, bindChecklist } from './checklist.js';

const STEP_KEY = 'diana.setupStep';
const TOTAL = 5;

export async function render(el, ctx) {
  let step = parseInt(localStorage.getItem(STEP_KEY) || '1', 10);
  if (step > 1 && !getConfig().url) step = 1;
  if (step > 2 && !hasPin()) step = 2;

  const go = (n) => { step = n; localStorage.setItem(STEP_KEY, String(n)); paint(); };

  function frame(title, sub, body) {
    return `<div class="steps">${Array.from({ length: TOTAL }, (_, i) => `<i class="${i < step ? 'on' : ''}"></i>`).join('')}</div>
      <div class="small muted">Step ${step} of ${TOTAL}</div>
      <h1 class="page-title">${title}</h1><p class="page-sub">${sub}</p>${body}`;
  }

  function paint() {
    window.scrollTo(0, 0);
    ({ 1: stepConnect, 2: stepPin, 3: stepBalances, 4: stepIdentity, 5: stepIos })[step]();
  }

  // 1 ---------------------------------------------------------------- URL + API key
  function stepConnect() {
    const c = getConfig();
    el.innerHTML = frame('Connect to Google', 'Paste the Web App URL and API key from Apps Script (see docs/setup-guide.md). Stored only on this phone.', `
      <label class="field"><span>Web App URL (ends with /exec)</span><input class="input" id="url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(c.url || '')}"></label>
      <label class="field"><span>API key</span><input class="input" id="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(c.key || '')}"></label>
      <button class="btn" id="next">Test connection & continue</button>
      <p class="help" id="msg"></p>`);
    $('#next', el).addEventListener('click', async () => {
      const url = $('#url', el).value.trim();
      const key = $('#key', el).value.trim();
      const msg = $('#msg', el);
      if (!/^https?:\/\/\S+$/.test(url)) { msg.textContent = 'Invalid URL.'; return; }
      if (key.length < 32) { msg.textContent = 'The API key must be at least 32 characters.'; return; }
      $('#next', el).disabled = true;
      msg.textContent = 'Contacting the server…';
      try {
        const res = await call('ping', {}, { config: { url, key } });
        if (!res.setup) throw { code: 'not_setup' };
        setConfig({ url, key });
        toast('Connected ✓');
        go(2);
      } catch (e) {
        msg.textContent = errorText(e);
        $('#next', el).disabled = false;
      }
    });
  }

  // 2 ---------------------------------------------------------------- PIN
  function stepPin() {
    el.innerHTML = frame('Create a PIN', '4–6 digits. Asked every time the app opens and after more than 5 minutes in the background.', `
      <label class="field"><span>PIN</span><input class="input num" id="p1" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="new-password"></label>
      <label class="field"><span>Repeat PIN</span><input class="input num" id="p2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="new-password"></label>
      <div class="card small" style="margin-bottom:16px"><strong>Honest note:</strong> the PIN only locks the screen on this phone.
      The real data lives in Google Sheets, protected by the API key and your Google account's 2-step verification. Make sure Google 2FA is on.</div>
      <button class="btn" id="next">Save PIN</button>
      <button class="btn ghost" id="back">‹ Back</button>
      <p class="help" id="msg"></p>`);
    $('#back', el).addEventListener('click', () => go(1));
    $('#next', el).addEventListener('click', async () => {
      const a = $('#p1', el).value;
      const b = $('#p2', el).value;
      const msg = $('#msg', el);
      if (!validPin(a)) { msg.textContent = 'The PIN must be 4–6 digits.'; return; }
      if (a !== b) { msg.textContent = 'PINs don\'t match.'; return; }
      await setPin(a);
      go(3);
    });
  }

  // 3 ---------------------------------------------------------------- saldo awal
  async function stepBalances() {
    el.innerHTML = frame('Opening balances', 'Enter the current balance of each account, exactly as its app shows it. For credit cards & paylater: the current outstanding bill.', '<div class="empty">Loading accounts…</div>');
    let boot;
    try { boot = await ctx.refresh(true); } catch (e) { el.innerHTML = frame('Opening balances', '', `<div class="empty">${esc(errorText(e))}</div>`); return; }
    const accs = boot.accounts.filter((a) => a.active);
    el.innerHTML = frame('Opening balances', 'Enter the current balance of each account, exactly as its app shows it. For credit cards & paylater: the current outstanding bill (debt).', `
      <label class="field"><span>As of date & time</span><input class="input" id="when" type="datetime-local" value="${localInputValue()}"></label>
      <div class="list" style="margin-bottom:16px">${accs.map((a) => `
        <label class="row" style="cursor:text"><span class="main"><div class="t1">${esc(a.name)}</div>
        <div class="t2">${a.is_liability ? 'Outstanding bill (debt)' : 'Balance'}</div></span>
        <input class="input num" style="max-width:150px;text-align:right" data-acc="${esc(a.id)}" inputmode="numeric" placeholder="0" value="${a.opening_balance ? a.opening_balance.toLocaleString('en-US') : ''}"></label>`).join('')}</div>
      <button class="btn" id="next">Save opening balances</button>
      <button class="btn ghost" id="back">‹ Back</button>
      <p class="help" id="msg"></p>`);
    el.querySelectorAll('[data-acc]').forEach((inp) => inp.addEventListener('blur', () => {
      const v = parseAmountText(inp.value);
      if (v) inp.value = v.toLocaleString('en-US');
    }));
    $('#back', el).addEventListener('click', () => go(2));
    $('#next', el).addEventListener('click', async () => {
      const msg = $('#msg', el);
      const when = fromLocalInput($('#when', el).value);
      const list = [];
      for (const inp of el.querySelectorAll('[data-acc]')) {
        const raw = inp.value.trim();
        const v = raw === '' || raw === '0' ? 0 : parseAmountText(raw);
        if (v === null) { msg.textContent = 'Invalid amount: ' + raw; inp.focus(); return; }
        list.push({ id: inp.dataset.acc, opening_balance: v, opening_date: when });
      }
      $('#next', el).disabled = true;
      msg.textContent = 'Saving…';
      try {
        await call('account.upsert', { accounts: list });
        const total = list.reduce((s, a) => s + (accs.find((x) => x.id === a.id)?.is_liability ? -a.opening_balance : a.opening_balance), 0);
        toast('Saved. Net worth ' + rp(total));
        go(4);
      } catch (e) {
        msg.textContent = errorText(e);
        $('#next', el).disabled = false;
      }
    });
  }

  // 4 ---------------------------------------------------------------- identitas & gaji
  async function stepIdentity() {
    const s = ctx.boot?.settings || (await ctx.refresh(true)).settings;
    el.innerHTML = frame('Recognise your transactions', 'Used to detect transfers between your own accounts and your salary (which starts each budget period).', `
      <label class="field"><span>Your name on bank accounts (comma-separated)</span><input class="input" id="owner" value="${esc(s.owner_names)}" autocapitalize="characters" placeholder="JANE, JANE DOE"></label>
      <label class="field"><span>Salary keywords + employer name</span><input class="input" id="salkw" value="${esc(s.salary_keywords)}" autocapitalize="characters"></label>
      <label class="field"><span>Minimum salary (so small transfers aren't treated as salary)</span><input class="input num" id="salmin" inputmode="numeric" value="${s.salary_min_amount ? Number(s.salary_min_amount).toLocaleString('en-US') : ''}" placeholder="e.g. 5,000,000"></label>
      <button class="btn" id="next">Save</button>
      <button class="btn ghost" id="back">‹ Back</button>
      <p class="help" id="msg"></p>`);
    $('#back', el).addEventListener('click', () => go(3));
    $('#next', el).addEventListener('click', async () => {
      const msg = $('#msg', el);
      const minRaw = $('#salmin', el).value.trim();
      const min = minRaw ? parseAmountText(minRaw) : '';
      if (minRaw && !min) { msg.textContent = 'Invalid minimum salary.'; return; }
      const clean = (v) => v.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean).join(',');
      $('#next', el).disabled = true;
      try {
        await call('settings.update', { values: { owner_names: clean($('#owner', el).value), salary_keywords: clean($('#salkw', el).value), salary_min_amount: String(min) } });
        go(5);
      } catch (e) {
        msg.textContent = errorText(e);
        $('#next', el).disabled = false;
      }
    });
  }

  // 5 ---------------------------------------------------------------- checklist iOS
  function stepIos() {
    el.innerHTML = frame('Set up your iPhone', 'Follow docs/shortcuts-guide.md to create the "Diana Capture" shortcut and 14 automations. Tick what you have done.', `
      <div class="card">${checklistHtml()}</div>
      <h2 class="section">Test the parser connection</h2>
      <div class="card small">Sends a (fictitious) sample text to the server via <code>parser.test</code>. Nothing is saved.
        <button class="btn secondary" id="test" style="margin-top:10px">Send test notification</button><div id="testOut" style="margin-top:10px"></div></div>
      <p class="help">For Phase 0 acceptance, real notifications from at least 3 apps must show up in More → Raw Inbox.</p>
      <button class="btn" id="finish" style="margin-top:16px">Done, open Diana</button>
      <button class="btn ghost" id="back">‹ Back</button>`);
    bindChecklist(el);
    $('#back', el).addEventListener('click', () => go(4));
    $('#test', el).addEventListener('click', async () => {
      const out = $('#testOut', el);
      out.textContent = 'Sending…';
      try {
        const r = await call('parser.test', { source_app: 'myBCA', title: 'Transaksi Berhasil (UJI)', body: 'Pembayaran QRIS Rp25.000 ke KOPI UJI berhasil.' });
        const p = r.result;
        out.innerHTML = p.kind === 'transaction'
          ? `✓ Server responded. Parsed: <strong>${rp(p.amount)}</strong> ${p.direction === 'out' ? 'out' : 'in'} · ${esc(p.merchant_raw)} · account ${esc(p.account_id)}`
          : `Server responded, result: ${esc(p.kind)} (${esc(p.reason || '')})`;
      } catch (e) { out.textContent = errorText(e); }
    });
    $('#finish', el).addEventListener('click', async () => {
      try { await call('settings.update', { values: { setup_completed_at: new Date().toISOString() } }); } catch { /* tidak kritis */ }
      localStorage.setItem('diana.setupDone', '1');
      localStorage.removeItem(STEP_KEY);
      ctx.refresh(true).catch(() => {});
      ctx.go('home');
    });
  }

  paint();
}

export { IOS_CHECKLIST };
