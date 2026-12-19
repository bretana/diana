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
      <div class="small muted">Langkah ${step} dari ${TOTAL}</div>
      <h1 class="page-title">${title}</h1><p class="page-sub">${sub}</p>${body}`;
  }

  function paint() {
    window.scrollTo(0, 0);
    ({ 1: stepConnect, 2: stepPin, 3: stepBalances, 4: stepIdentity, 5: stepIos })[step]();
  }

  // 1 ---------------------------------------------------------------- URL + API key
  function stepConnect() {
    const c = getConfig();
    el.innerHTML = frame('Hubungkan ke Google', 'Tempel URL Web App dan API key dari Apps Script (lihat docs/setup-guide.md). Disimpan hanya di HP ini.', `
      <label class="field"><span>URL Web App (berakhiran /exec)</span><input class="input" id="url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(c.url || '')}"></label>
      <label class="field"><span>API key</span><input class="input" id="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(c.key || '')}"></label>
      <button class="btn" id="next">Tes koneksi & lanjut</button>
      <p class="help" id="msg"></p>`);
    $('#next', el).addEventListener('click', async () => {
      const url = $('#url', el).value.trim();
      const key = $('#key', el).value.trim();
      const msg = $('#msg', el);
      if (!/^https?:\/\/\S+$/.test(url)) { msg.textContent = 'URL tidak valid.'; return; }
      if (key.length < 32) { msg.textContent = 'API key minimal 32 karakter.'; return; }
      $('#next', el).disabled = true;
      msg.textContent = 'Menghubungi server…';
      try {
        const res = await call('ping', {}, { config: { url, key } });
        if (!res.setup) throw { code: 'not_setup' };
        setConfig({ url, key });
        toast('Terhubung ✓');
        go(2);
      } catch (e) {
        msg.textContent = errorText(e);
        $('#next', el).disabled = false;
      }
    });
  }

  // 2 ---------------------------------------------------------------- PIN
  function stepPin() {
    el.innerHTML = frame('Buat PIN', '4–6 angka. Diminta setiap app dibuka dan setelah di latar belakang lebih dari 5 menit.', `
      <label class="field"><span>PIN</span><input class="input num" id="p1" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="new-password"></label>
      <label class="field"><span>Ulangi PIN</span><input class="input num" id="p2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="new-password"></label>
      <div class="card small" style="margin-bottom:16px"><strong>Catatan jujur:</strong> PIN hanya mengunci tampilan di HP ini.
      Data aslinya ada di Google Sheets, dilindungi API key dan verifikasi 2 langkah akun Google kamu. Pastikan 2FA Google aktif.</div>
      <button class="btn" id="next">Simpan PIN</button>
      <button class="btn ghost" id="back">‹ Kembali</button>
      <p class="help" id="msg"></p>`);
    $('#back', el).addEventListener('click', () => go(1));
    $('#next', el).addEventListener('click', async () => {
      const a = $('#p1', el).value;
      const b = $('#p2', el).value;
      const msg = $('#msg', el);
      if (!validPin(a)) { msg.textContent = 'PIN harus 4–6 angka.'; return; }
      if (a !== b) { msg.textContent = 'PIN tidak sama.'; return; }
      await setPin(a);
      go(3);
    });
  }

  // 3 ---------------------------------------------------------------- saldo awal
  async function stepBalances() {
    el.innerHTML = frame('Saldo awal', 'Isi saldo saat ini di setiap akun, persis seperti yang terlihat di app-nya. Untuk kartu kredit & paylater: total tagihan berjalan.', '<div class="empty">Memuat akun…</div>');
    let boot;
    try { boot = await ctx.refresh(true); } catch (e) { el.innerHTML = frame('Saldo awal', '', `<div class="empty">${esc(errorText(e))}</div>`); return; }
    const accs = boot.accounts.filter((a) => a.active);
    el.innerHTML = frame('Saldo awal', 'Isi saldo saat ini di setiap akun, persis seperti yang terlihat di app-nya. Untuk kartu kredit & paylater: total tagihan berjalan (utang).', `
      <label class="field"><span>Per tanggal & jam</span><input class="input" id="when" type="datetime-local" value="${localInputValue()}"></label>
      <div class="list" style="margin-bottom:16px">${accs.map((a) => `
        <label class="row" style="cursor:text"><span class="main"><div class="t1">${esc(a.name)}</div>
        <div class="t2">${a.is_liability ? 'Tagihan berjalan (utang)' : 'Saldo'}</div></span>
        <input class="input num" style="max-width:150px;text-align:right" data-acc="${esc(a.id)}" inputmode="numeric" placeholder="0" value="${a.opening_balance ? a.opening_balance.toLocaleString('id-ID') : ''}"></label>`).join('')}</div>
      <button class="btn" id="next">Simpan saldo awal</button>
      <button class="btn ghost" id="back">‹ Kembali</button>
      <p class="help" id="msg"></p>`);
    el.querySelectorAll('[data-acc]').forEach((inp) => inp.addEventListener('blur', () => {
      const v = parseAmountText(inp.value);
      if (v) inp.value = v.toLocaleString('id-ID');
    }));
    $('#back', el).addEventListener('click', () => go(2));
    $('#next', el).addEventListener('click', async () => {
      const msg = $('#msg', el);
      const when = fromLocalInput($('#when', el).value);
      const list = [];
      for (const inp of el.querySelectorAll('[data-acc]')) {
        const raw = inp.value.trim();
        const v = raw === '' || raw === '0' ? 0 : parseAmountText(raw);
        if (v === null) { msg.textContent = 'Nominal tidak valid: ' + raw; inp.focus(); return; }
        list.push({ id: inp.dataset.acc, opening_balance: v, opening_date: when });
      }
      $('#next', el).disabled = true;
      msg.textContent = 'Menyimpan…';
      try {
        await call('account.upsert', { accounts: list });
        const total = list.reduce((s, a) => s + (accs.find((x) => x.id === a.id)?.is_liability ? -a.opening_balance : a.opening_balance), 0);
        toast('Tersimpan. Kekayaan bersih ' + rp(total));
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
    el.innerHTML = frame('Kenali transaksimu', 'Dipakai untuk mendeteksi transfer ke akun sendiri dan gaji (yang memulai periode budget).', `
      <label class="field"><span>Nama kamu di rekening (pisahkan koma)</span><input class="input" id="owner" value="${esc(s.owner_names)}" autocapitalize="characters" placeholder="YOGA, YOGA BANGKIT"></label>
      <label class="field"><span>Kata kunci gaji + nama pemberi kerja</span><input class="input" id="salkw" value="${esc(s.salary_keywords)}" autocapitalize="characters"></label>
      <label class="field"><span>Gaji minimal (agar transfer kecil tidak dianggap gaji)</span><input class="input num" id="salmin" inputmode="numeric" value="${s.salary_min_amount ? Number(s.salary_min_amount).toLocaleString('id-ID') : ''}" placeholder="mis. 5.000.000"></label>
      <button class="btn" id="next">Simpan</button>
      <button class="btn ghost" id="back">‹ Kembali</button>
      <p class="help" id="msg"></p>`);
    $('#back', el).addEventListener('click', () => go(3));
    $('#next', el).addEventListener('click', async () => {
      const msg = $('#msg', el);
      const minRaw = $('#salmin', el).value.trim();
      const min = minRaw ? parseAmountText(minRaw) : '';
      if (minRaw && !min) { msg.textContent = 'Gaji minimal tidak valid.'; return; }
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
    el.innerHTML = frame('Siapkan iPhone', 'Ikuti docs/shortcuts-guide.md untuk membuat shortcut "Diana Capture" dan 14 automation. Centang yang sudah.', `
      <div class="card">${checklistHtml()}</div>
      <h2 class="section">Uji koneksi parser</h2>
      <div class="card small">Mengirim teks contoh (fiktif) ke server lewat <code>parser.test</code>. Tidak disimpan.
        <button class="btn secondary" id="test" style="margin-top:10px">Kirim notifikasi uji</button><div id="testOut" style="margin-top:10px"></div></div>
      <p class="help">Untuk acceptance Fase 0, notifikasi asli dari minimal 3 app harus muncul di Lainnya → Raw Inbox.</p>
      <button class="btn" id="finish" style="margin-top:16px">Selesai, buka Diana</button>
      <button class="btn ghost" id="back">‹ Kembali</button>`);
    bindChecklist(el);
    $('#back', el).addEventListener('click', () => go(4));
    $('#test', el).addEventListener('click', async () => {
      const out = $('#testOut', el);
      out.textContent = 'Mengirim…';
      try {
        const r = await call('parser.test', { source_app: 'myBCA', title: 'Transaksi Berhasil (UJI)', body: 'Pembayaran QRIS Rp25.000 ke KOPI UJI berhasil.' });
        const p = r.result;
        out.innerHTML = p.kind === 'transaction'
          ? `✓ Server menjawab. Terbaca: <strong>${rp(p.amount)}</strong> ${p.direction === 'out' ? 'keluar' : 'masuk'} · ${esc(p.merchant_raw)} · akun ${esc(p.account_id)}`
          : `Server menjawab, hasil: ${esc(p.kind)} (${esc(p.reason || '')})`;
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
