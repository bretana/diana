import { call, errorText } from '../api.js';
import { esc, fullDate, rp } from '../format.js';
import { $, sheet, toast, changed } from '../ui.js';
import { call as api } from '../api.js';

const STATUSES = [
  ['', 'All'], ['parsed', 'Parsed'], ['failed', 'Failed'], ['context_only', 'Context'],
  ['ignored', 'Ignored'], ['duplicate', 'Duplicate'], ['queued', 'Queued']
];
const LABEL = Object.fromEntries(STATUSES);

/** Raw Inbox: semua notifikasi yang masuk, tanpa kecuali. */
export async function render(el, ctx, route) {
  let status = route.params[0] || '';
  let items = [];

  el.innerHTML = `
    <a href="#/more" class="back">‹ More</a>
    <h1 class="page-title">Raw Inbox</h1>
    <p class="page-sub">Every notification the Shortcut sent, including ignored ones. Build parser templates from these in Parser Lab.</p>
    <div class="chips scroll" id="st"></div>
    <div id="list" style="margin-top:12px"><div class="empty">Loading…</div></div>`;

  const paintChips = (counts = {}) => {
    $('#st', el).innerHTML = STATUSES.map(([v, l]) => {
      const n = v ? counts[v] || 0 : Object.values(counts).reduce((a, x) => a + x, 0);
      return `<button class="chip" data-s="${v}" aria-pressed="${v === status}">${l} ${n}</button>`;
    }).join('');
  };

  async function load() {
    try {
      const res = await call('raw.list', { status, limit: 200 });
      if (!route.isCurrent()) return;
      items = res.items;
      paintChips(res.counts);
      $('#list', el).innerHTML = items.length
        ? `<div class="list">${items.map((r) => `<button class="row" data-id="${esc(r.id)}">
            <span class="main"><div class="t1">${esc(r.source_app)} · ${esc(r.title || '(no title)')}</div>
            <div class="t2">${esc(r.body)}</div></span>
            <span class="small ${r.parse_status === 'failed' ? 'amt out' : 'muted'}" style="text-align:right">${esc(LABEL[r.parse_status] || r.parse_status)}<br>${esc(fullDate(r.received_at))}</span></button>`).join('')}</div>`
        : '<div class="empty">No notifications here yet.</div>';
    } catch (e) {
      $('#list', el).innerHTML = `<div class="empty">${esc(errorText(e))}</div>`;
    }
  }

  $('#st', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    status = b.dataset.s;
    history.replaceState(null, '', '#/raw' + (status ? '/' + status : ''));
    load();
  });

  $('#list', el).addEventListener('click', (e) => {
    const id = e.target.closest('[data-id]')?.dataset.id;
    const r = id && items.find((x) => x.id === id);
    if (!r) return;
    const pr = r.parse_result || {};
    const s = sheet(`<h3>${esc(r.source_app)}</h3>
      <dl class="kv">
        <dt>Received</dt><dd>${esc(fullDate(r.received_at))}</dd>
        <dt>Status</dt><dd>${esc(LABEL[r.parse_status] || r.parse_status)}${pr.reason ? ' · ' + esc(pr.reason) : ''}</dd>
        ${pr.amount ? `<dt>Amount</dt><dd>${rp(pr.amount)} ${pr.direction ? '(' + (pr.direction === 'in' ? 'in' : 'out') + ')' : ''}</dd>` : ''}
        ${pr.merchant_raw ? `<dt>Merchant</dt><dd>${esc(pr.merchant_raw)}</dd>` : ''}
        ${pr.account_id ? `<dt>Account</dt><dd>${esc(pr.account_id)}</dd>` : ''}
        ${pr.balance_after ? `<dt>Balance</dt><dd>${rp(pr.balance_after)}</dd>` : ''}
        <dt>Parser</dt><dd>${esc(r.parser_version)}</dd>
      </dl>
      <div class="small muted" style="margin-top:12px">Title</div><pre class="raw">${esc(r.title)}</pre>
      ${r.subtitle ? `<div class="small muted" style="margin-top:8px">Subtitle</div><pre class="raw">${esc(r.subtitle)}</pre>` : ''}
      <div class="small muted" style="margin-top:8px">Body</div><pre class="raw">${esc(r.body)}</pre>
      <details style="margin-top:10px"><summary class="small muted">Parser result (JSON)</summary><pre class="raw">${esc(JSON.stringify(pr, null, 2))}</pre></details>
      <div class="btn-row">${r.transaction_id ? '<button class="btn secondary" id="rr">Read again</button>' : '<button class="btn secondary" id="rp">Re-parse</button>'}<button class="btn secondary" id="tpl">Make template</button></div>
      ${r.transaction_id ? '<p class="small muted">Read again: replaces the transaction it made (wrong amount or in/out) with a fresh reading. Not for transactions you already edited.</p>' : ''}
      ${!r.transaction_id && r.parse_status !== 'ignored' ? `<h2 class="section">Not a transaction?</h2>
        <div class="card">
          <p class="small muted" style="margin:0 0 10px">An ad or promo with an amount in it. Remove takes it off Failed and the Home warning (it stays under Ignored).</p>
          <label class="field"><span>Also ignore future notifications containing (optional)</span>
            <input class="input" id="igw" placeholder="e.g. Pake OVO min." autocomplete="off"></label>
          <p class="small muted" style="margin:6px 0 0">Pick words only ads use, never words a real payment could have.</p>
          <div class="btn-row"><button class="btn danger" id="ign">Remove</button></div>
        </div>` : ''}
      <div class="btn-row"><button class="btn secondary" data-close>Close</button></div>`);
    $('#tpl', s.el).addEventListener('click', () => {
      sessionStorage.setItem('diana.parserDraft', JSON.stringify({ source_app: r.source_app, body: [r.title, r.body].filter(Boolean).join('\n') }));
      s.close();
      location.hash = '#/parser';
    });
    $('#ign', s.el)?.addEventListener('click', async () => {
      try {
        const res = await api('raw.ignore', { id: r.id, word: $('#igw', s.el).value.trim() });
        s.close();
        changed(res.word_added ? `Removed · "${res.word_added}" will be ignored from now on` : 'Removed');
        load();
      } catch (e) { toast(errorText(e)); }
    });
    for (const [sel, force] of [['#rp', false], ['#rr', true]]) {
      const b = $(sel, s.el);
      if (b) b.addEventListener('click', async () => {
        try { const res = await api('raw.reparse', { id: r.id, force }); s.close(); changed('Now: ' + (res.items[0]?.after || '?')); load(); }
        catch (e) { toast(errorText(e)); }
      });
    }
  });

  paintChips();
  load();
}
