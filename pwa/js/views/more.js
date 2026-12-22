import { call, errorText } from '../api.js';
import { getConfig, setConfig, wipeAll } from '../store.js';
import { setPin, verifyPin, validPin } from '../pin.js';
import { esc } from '../format.js';
import { $, sheet, toast } from '../ui.js';
import { checklistHtml, bindChecklist } from './checklist.js';

export async function render(el, ctx) {
  const b = ctx.boot;
  const failed = b?.counts?.raw_failed_7d || 0;
  el.innerHTML = `
    <h1 class="page-title">More</h1>
    <div class="list">
      <a class="row" href="#/help"><span class="ic">💡</span><span class="main"><div class="t1">How it works</div><div class="t2">What each number means, your routine, all features</div></span><span class="muted">›</span></a>
      <a class="row" href="#/plan"><span class="ic">🎯</span><span class="main"><div class="t1">Plan</div><div class="t2">Coming payments & savings goals</div></span><span class="muted">›</span></a>
      <a class="row" href="#/insights"><span class="ic">📊</span><span class="main"><div class="t1">Insights</div><div class="t2">Pace, habits, subscriptions, fees</div></span><span class="muted">›</span></a>
      <a class="row" href="#/accounts"><span class="ic">🏦</span><span class="main"><div class="t1">Accounts & balances</div><div class="t2">Weekly balance check, debts, instalments</div></span><span class="muted">›</span></a>
      <a class="row" href="#/raw"><span class="ic">📥</span><span class="main"><div class="t1">Raw Inbox${failed ? ` <span class="tag warn">${failed} failed</span>` : ''}</div><div class="t2">Every notification received</div></span><span class="muted">›</span></a>
      <a class="row" href="#/parser"><span class="ic">🧪</span><span class="main"><div class="t1">Parser Lab</div><div class="t2">Parser templates per app</div></span><span class="muted">›</span></a>
      <a class="row" href="#/rules"><span class="ic">🏷️</span><span class="main"><div class="t1">Rules</div><div class="t2">Remembered merchants & keywords</div></span><span class="muted">›</span></a>
      <a class="row" href="#/health"><span class="ic">🩺</span><span class="main"><div class="t1">Health</div><div class="t2">Automation status per app</div></span><span class="muted">›</span></a>
      <a class="row" href="#/import"><span class="ic">🧾</span><span class="main"><div class="t1">Import bank statement</div><div class="t2">Check & fill gaps from a BCA PDF or screenshot</div></span><span class="muted">›</span></a>
      <button class="row" id="export"><span class="ic">📤</span><span class="main"><div class="t1">Export CSV</div><div class="t2">Transactions for Excel, Numbers or a backup</div></span><span class="muted">›</span></button>
      <button class="row" id="ios"><span class="ic">📲</span><span class="main"><div class="t1">iPhone checklist</div><div class="t2">Notification settings & Shortcuts</div></span><span class="muted">›</span></button>
      <button class="row" id="settings"><span class="ic">⚙️</span><span class="main"><div class="t1">Settings</div><div class="t2">Setting values from the server</div></span><span class="muted">›</span></button>
    </div>
    <h2 class="section">Security</h2>
    <div class="list">
      <button class="row" id="pin"><span class="ic">🔒</span><span class="main"><div class="t1">Change PIN</div></span><span class="muted">›</span></button>
      <button class="row" id="conn"><span class="ic">🔑</span><span class="main"><div class="t1">Web App URL & API key</div><div class="t2">${esc(maskUrl(getConfig().url))}</div></span><span class="muted">›</span></button>
      <button class="row" id="logout"><span class="ic">🚪</span><span class="main"><div class="t1" style="color:var(--danger)">Sign out (erase local data)</div><div class="t2">Your data in Google is not deleted</div></span></button>
    </div>
    <p class="help" style="text-align:center;margin-top:20px">Diana ${esc(b?.version || '')} · Phase 4 · statements</p>`;

  $('#export', el).addEventListener('click', () => exportSheet(b));

  $('#ios', el).addEventListener('click', () => {
    const s = sheet(`<h3>iPhone checklist</h3><div class="card">${checklistHtml()}</div>
      <p class="help">Click-by-click guide: docs/shortcuts-guide.md in the repo.</p>
      <div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`);
    bindChecklist(s.el);
  });

  $('#settings', el).addEventListener('click', async () => {
    const s = sheet('<h3>Settings</h3><div class="empty">Loading…</div>');
    try {
      const v = await call('settings.get');
      s.el.innerHTML = `<h3>Settings</h3><dl class="kv">${Object.keys(v).sort().map((k) => `<dt>${esc(k)}</dt><dd>${esc(v[k] || '—')}</dd>`).join('')}</dl>
        <p class="help">For now, change these in the Settings tab of the spreadsheet. A full edit screen is coming.</p>
        <div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`;
    } catch (e) { s.el.innerHTML = `<h3>Settings</h3><div class="empty">${esc(errorText(e))}</div>`; }
  });

  $('#pin', el).addEventListener('click', () => {
    const s = sheet(`<h3>Change PIN</h3>
      <label class="field"><span>Current PIN</span><input class="input" id="old" type="password" inputmode="numeric" maxlength="6"></label>
      <label class="field"><span>New PIN (4–6 digits)</span><input class="input" id="n1" type="password" inputmode="numeric" maxlength="6"></label>
      <label class="field"><span>Repeat new PIN</span><input class="input" id="n2" type="password" inputmode="numeric" maxlength="6"></label>
      <p class="help" id="msg"></p>
      <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn" id="ok">Save</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      const msg = $('#msg', s.el);
      const r = await verifyPin($('#old', s.el).value);
      if (!r.ok) { msg.textContent = r.lockout ? `Locked for ${r.lockout}s.` : 'Current PIN is wrong.'; return; }
      const a = $('#n1', s.el).value;
      if (!validPin(a)) { msg.textContent = 'The new PIN must be 4–6 digits.'; return; }
      if (a !== $('#n2', s.el).value) { msg.textContent = 'New PINs don\'t match.'; return; }
      await setPin(a);
      s.close();
      toast('PIN changed ✓');
    });
  });

  $('#conn', el).addEventListener('click', () => {
    const c = getConfig();
    const s = sheet(`<h3>Web App URL & API key</h3>
      <p class="help" style="margin-top:0">After running rotateApiKey() in Apps Script, paste the new key here and in the "Diana Capture" shortcut.</p>
      <label class="field"><span>Web App URL</span><input class="input" id="url" type="url" autocapitalize="off" spellcheck="false" value="${esc(c.url || '')}"></label>
      <label class="field"><span>New API key</span><input class="input" id="key" type="password" autocapitalize="off" spellcheck="false" placeholder="leave empty to keep the current key"></label>
      <p class="help" id="msg"></p>
      <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn" id="ok">Test & save</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      const url = $('#url', s.el).value.trim();
      const key = $('#key', s.el).value.trim() || c.key;
      const msg = $('#msg', s.el);
      msg.textContent = 'Testing…';
      try {
        await call('ping', {}, { config: { url, key } });
        setConfig({ url, key });
        s.close();
        toast('Saved ✓');
        ctx.go('home');
      } catch (e) { msg.textContent = errorText(e); }
    });
  });

  $('#logout', el).addEventListener('click', () => {
    const s = sheet(`<h3>Sign out of Diana?</h3>
      <p>The URL, API key, PIN and cache on this phone will be erased. Your data in Google Sheets stays safe.</p>
      <div class="btn-row"><button class="btn secondary" data-close>Cancel</button><button class="btn danger" id="ok">Sign out</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      await wipeAll();
      location.replace(location.pathname + '#/setup');
      location.reload();
    });
  });
}

function maskUrl(u) {
  if (!u) return 'not set';
  const m = u.match(/\/s\/([^/]+)\//);
  return m ? `…/s/${m[1].slice(0, 6)}…${m[1].slice(-4)}/exec` : u.slice(0, 40);
}

const dateInput = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(iso)); // YYYY-MM-DD

/** Export CSV (PRD 14.10): pick a date range, the server builds the file, then share or save it. */
function exportSheet(b) {
  const from = b?.period?.start_at ? dateInput(b.period.start_at) : dateInput(new Date(Date.now() - 30 * 86400000).toISOString());
  const s = sheet(`<h3>Export CSV</h3>
    <div class="grid2" style="gap:10px">
      <label class="field"><span>From</span><input class="input" id="from" type="date" value="${from}"></label>
      <label class="field"><span>To</span><input class="input" id="to" type="date" value="${dateInput(new Date().toISOString())}"></label>
    </div>
    <div class="chips" id="presets" style="margin:4px 0 10px">
      <button class="chip" data-r="period">This period</button><button class="chip" data-r="prev">Last period</button>
      <button class="chip" data-r="90">90 days</button><button class="chip" data-r="all">Everything</button>
    </div>
    <p class="help" id="msg" style="margin-top:0">One row per transaction: date, account, type, amount, merchant, category, status and note. Void rows are left out.</p>
    <div class="btn-row"><button class="btn secondary" data-close>Close</button><button class="btn" id="go">Create file</button></div>`);
  const $f = $('#from', s.el), $t = $('#to', s.el), msg = $('#msg', s.el), go = $('#go', s.el);
  let file = null;
  const reset = () => { file = null; go.textContent = 'Create file'; };
  [$f, $t].forEach((i) => i.addEventListener('change', reset));
  $('#presets', s.el).addEventListener('click', (e) => {
    const r = e.target.closest('[data-r]')?.dataset.r;
    if (!r) return;
    const today = dateInput(new Date().toISOString());
    if (r === 'period' && b?.period) { $f.value = dateInput(b.period.start_at); $t.value = today; }
    if (r === 'prev' && b?.period) {
      const end = new Date(Date.parse(b.period.start_at) - 1000);
      $t.value = dateInput(end.toISOString());
      const start = new Date(end); start.setMonth(start.getMonth() - 1); start.setDate(start.getDate() + 1);
      $f.value = dateInput(start.toISOString());
    }
    if (r === '90') { $f.value = dateInput(new Date(Date.now() - 89 * 86400000).toISOString()); $t.value = today; }
    if (r === 'all') { $f.value = '2020-01-01'; $t.value = today; }
    reset();
  });
  go.addEventListener('click', async () => {
    if (file) { saveFile(file); return; }
    go.disabled = true;
    go.textContent = 'Creating…';
    msg.textContent = 'Reading your transactions…';
    try {
      const r = await call('export.csv', { from: $f.value + 'T00:00:00+07:00', to: $t.value + 'T00:00:00+07:00' });
      // BOM so Excel reads Rp/emoji text as UTF-8
      file = new File(['\ufeff' + r.csv], r.filename, { type: 'text/csv' });
      msg.textContent = `${r.rows} transaction${r.rows === 1 ? '' : 's'} in ${r.filename}.`;
      go.textContent = navigator.canShare && navigator.canShare({ files: [file] }) ? 'Share / Save to Files' : 'Download';
    } catch (e) { msg.textContent = errorText(e); go.textContent = 'Create file'; }
    go.disabled = false;
  });
}

async function saveFile(file) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
