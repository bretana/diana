const TZ = 'Asia/Jakarta';

export function rp(n) {
  const v = Math.round(n || 0);
  return (v < 0 ? '-' : '') + 'Rp' + Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Rp1.2M / Rp800K / Rp25,000 */
export function rpShort(n) {
  const a = Math.abs(n || 0);
  const neg = n < 0 ? '-' : '';
  if (a >= 1e6) return neg + 'Rp' + trim(a / 1e6) + 'M';
  if (a >= 1e5) return neg + 'Rp' + Math.round(a / 1e3) + 'K';
  return rp(n);
}
function trim(x) {
  return (Math.round(x * 100) / 100).toString();
}

const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fullFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

export const dayKey = (iso) => keyFmt.format(new Date(iso));
export const time = (iso) => timeFmt.format(new Date(iso)).replace('.', ':');
export const fullDate = (iso) => fullFmt.format(new Date(iso));

export function dayLabel(iso) {
  const k = dayKey(iso);
  const today = dayKey(new Date().toISOString());
  const yest = dayKey(new Date(Date.now() - 86400000).toISOString());
  if (k === today) return 'Today';
  if (k === yest) return 'Yesterday';
  return dayFmt.format(new Date(iso));
}

export function relTime(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return Math.floor(s / 86400) + ' days ago';
}

/** "YYYY-MM-DDTHH:mm" (WIB) untuk <input type=datetime-local> */
export function localInputValue(date = new Date()) {
  const t = new Date(date.getTime() + 7 * 3600e3);
  return t.toISOString().slice(0, 16);
}
export function fromLocalInput(v) {
  return v ? v + ':00+07:00' : null;
}

/** Typed amount: "25000", "25,000", "25.000", "2k", "1.5m", "2rb", "1,5jt" -> int or null */
export function parseAmountText(text) {
  const s = String(text || '').toLowerCase().replace(/\s+/g, '').replace(/^rp\.?/, '');
  const m = s.match(/^(\d+(?:[.,]\d+)*)(rb|ribu|k|jt|juta|m|mio)?$/);
  if (!m) return null;
  let v;
  if (m[2]) {
    const mult = ['jt', 'juta', 'm', 'mio'].includes(m[2]) ? 1e6 : 1e3;
    v = /^\d{1,3}([.,]\d{3})+$/.test(m[1]) ? parseInt(m[1].replace(/[.,]/g, ''), 10) * mult : Math.round(parseFloat(m[1].replace(',', '.')) * mult);
  } else {
    v = parseInt(m[1].replace(/,\d{2}$/, '').replace(/[.,]/g, ''), 10);
  }
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
