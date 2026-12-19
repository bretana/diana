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
    <h1 class="page-title">Lainnya</h1>
    <div class="list">
      <a class="row" href="#/accounts"><span class="ic">🏦</span><span class="main"><div class="t1">Akun & saldo</div><div class="t2">Saldo seharusnya per akun</div></span><span class="muted">›</span></a>
      <a class="row" href="#/raw"><span class="ic">📥</span><span class="main"><div class="t1">Raw Inbox${failed ? ` <span class="tag warn">${failed} gagal</span>` : ''}</div><div class="t2">Semua notifikasi yang masuk</div></span><span class="muted">›</span></a>
      <a class="row" href="#/parser"><span class="ic">🧪</span><span class="main"><div class="t1">Parser Lab <span class="tag">Fase 1</span></div><div class="t2">Template parser per app</div></span><span class="muted">›</span></a>
      <a class="row" href="#/health"><span class="ic">🩺</span><span class="main"><div class="t1">Kesehatan <span class="tag">Fase 2</span></div><div class="t2">Status automation per app</div></span><span class="muted">›</span></a>
      <button class="row" id="ios"><span class="ic">📲</span><span class="main"><div class="t1">Checklist iPhone</div><div class="t2">Pengaturan notifikasi & Shortcuts</div></span><span class="muted">›</span></button>
      <button class="row" id="settings"><span class="ic">⚙️</span><span class="main"><div class="t1">Pengaturan</div><div class="t2">Nilai pengaturan dari server</div></span><span class="muted">›</span></button>
    </div>
    <h2 class="section">Keamanan</h2>
    <div class="list">
      <button class="row" id="pin"><span class="ic">🔒</span><span class="main"><div class="t1">Ganti PIN</div></span><span class="muted">›</span></button>
      <button class="row" id="conn"><span class="ic">🔑</span><span class="main"><div class="t1">URL Web App & API key</div><div class="t2">${esc(maskUrl(getConfig().url))}</div></span><span class="muted">›</span></button>
      <button class="row" id="logout"><span class="ic">🚪</span><span class="main"><div class="t1" style="color:var(--out)">Keluar (hapus data lokal)</div><div class="t2">Data di Google tidak terhapus</div></span></button>
    </div>
    <p class="help" style="text-align:center;margin-top:20px">Diana ${esc(b?.version || '')} · Fase 0</p>`;

  $('#ios', el).addEventListener('click', () => {
    const s = sheet(`<h3>Checklist iPhone</h3><div class="card">${checklistHtml()}</div>
      <p class="help">Panduan klik demi klik: docs/shortcuts-guide.md di repo.</p>
      <div class="btn-row"><button class="btn secondary" data-close>Tutup</button></div>`);
    bindChecklist(s.el);
  });

  $('#settings', el).addEventListener('click', async () => {
    const s = sheet('<h3>Pengaturan</h3><div class="empty">Memuat…</div>');
    try {
      const v = await call('settings.get');
      s.el.innerHTML = `<h3>Pengaturan</h3><dl class="kv">${Object.keys(v).sort().map((k) => `<dt>${esc(k)}</dt><dd>${esc(v[k] || '—')}</dd>`).join('')}</dl>
        <p class="help">Ubah lewat tab Settings di spreadsheet untuk sementara. Layar edit lengkap menyusul.</p>
        <div class="btn-row"><button class="btn secondary" data-close>Tutup</button></div>`;
    } catch (e) { s.el.innerHTML = `<h3>Pengaturan</h3><div class="empty">${esc(errorText(e))}</div>`; }
  });

  $('#pin', el).addEventListener('click', () => {
    const s = sheet(`<h3>Ganti PIN</h3>
      <label class="field"><span>PIN lama</span><input class="input" id="old" type="password" inputmode="numeric" maxlength="6"></label>
      <label class="field"><span>PIN baru (4–6 angka)</span><input class="input" id="n1" type="password" inputmode="numeric" maxlength="6"></label>
      <label class="field"><span>Ulangi PIN baru</span><input class="input" id="n2" type="password" inputmode="numeric" maxlength="6"></label>
      <p class="help" id="msg"></p>
      <div class="btn-row"><button class="btn secondary" data-close>Batal</button><button class="btn" id="ok">Simpan</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      const msg = $('#msg', s.el);
      const r = await verifyPin($('#old', s.el).value);
      if (!r.ok) { msg.textContent = r.lockout ? `Terkunci ${r.lockout} dtk.` : 'PIN lama salah.'; return; }
      const a = $('#n1', s.el).value;
      if (!validPin(a)) { msg.textContent = 'PIN baru harus 4–6 angka.'; return; }
      if (a !== $('#n2', s.el).value) { msg.textContent = 'PIN baru tidak sama.'; return; }
      await setPin(a);
      s.close();
      toast('PIN diganti ✓');
    });
  });

  $('#conn', el).addEventListener('click', () => {
    const c = getConfig();
    const s = sheet(`<h3>URL Web App & API key</h3>
      <p class="help" style="margin-top:0">Setelah menjalankan rotateApiKey() di Apps Script, tempel key baru di sini dan di shortcut "Diana Capture".</p>
      <label class="field"><span>URL Web App</span><input class="input" id="url" type="url" autocapitalize="off" spellcheck="false" value="${esc(c.url || '')}"></label>
      <label class="field"><span>API key baru</span><input class="input" id="key" type="password" autocapitalize="off" spellcheck="false" placeholder="kosongkan jika tidak diganti"></label>
      <p class="help" id="msg"></p>
      <div class="btn-row"><button class="btn secondary" data-close>Batal</button><button class="btn" id="ok">Tes & simpan</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      const url = $('#url', s.el).value.trim();
      const key = $('#key', s.el).value.trim() || c.key;
      const msg = $('#msg', s.el);
      msg.textContent = 'Mengetes…';
      try {
        await call('ping', {}, { config: { url, key } });
        setConfig({ url, key });
        s.close();
        toast('Tersimpan ✓');
        ctx.go('home');
      } catch (e) { msg.textContent = errorText(e); }
    });
  });

  $('#logout', el).addEventListener('click', () => {
    const s = sheet(`<h3>Keluar dari Diana?</h3>
      <p>URL, API key, PIN, dan cache di HP ini dihapus. Data di Google Sheets tetap aman.</p>
      <div class="btn-row"><button class="btn secondary" data-close>Batal</button><button class="btn danger" id="ok">Keluar</button></div>`);
    $('#ok', s.el).addEventListener('click', async () => {
      await wipeAll();
      location.replace(location.pathname + '#/setup');
      location.reload();
    });
  });
}

function maskUrl(u) {
  if (!u) return 'belum diisi';
  const m = u.match(/\/s\/([^/]+)\//);
  return m ? `…/s/${m[1].slice(0, 6)}…${m[1].slice(-4)}/exec` : u.slice(0, 40);
}
