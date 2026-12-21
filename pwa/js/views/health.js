import { call, errorText } from '../api.js';
import { esc, relTime } from '../format.js';
import { $, skeletonList } from '../ui.js';
import { swr } from '../data.js';

const COLOR = { green: 'var(--text)', yellow: 'var(--warn)', red: 'var(--danger)', grey: 'var(--surface-3)' };
const DOT = Object.fromEntries(Object.entries(COLOR).map(([k, c]) => [k, `<i style="display:block;width:10px;height:10px;border-radius:50%;background:${c}"></i>`]));

/** Health (PRD 11): is every app's automation still delivering notifications? */
export async function render(el, ctx, route) {
  el.innerHTML = `<a href="#/more" class="back">‹ More</a>
    <h1 class="page-title">Health</h1><div id="body">${skeletonList(6)}</div>`;
  try { await swr('health', {}, (h) => { if (route.isCurrent()) paint(h); }); }
  catch (e) { $('#body', el).innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }

  function paint(h) {
  const silence = +(ctx.boot?.settings?.silence_days || 4);
  const note = (a) => {
    if (a.failed7 >= 3) return `${a.failed7} couldn't be read in 7 days. The format may have changed; fix it in Parser Lab.`;
    if (a.usually_active && a.silent_days >= silence) return `Silent for ${a.silent_days} days. Check the "Diana ${a.app}" automation (iOS updates can turn it off).`;
    if (a.failed7) return `${a.failed7} couldn't be read this week.`;
    if (!a.last_at) return 'Nothing received yet.';
    return `${a.n7} this week`;
  };
  $('#body', el).innerHTML = `
    <div class="grid2">
      <div class="card stat"><div class="label">Last notification</div><div class="value" style="font-size:18px">${h.last_capture_at ? esc(relTime(h.last_capture_at)) : '—'}</div></div>
      <div class="card stat"><div class="label">Failed (7 days)</div><div class="value" style="font-size:18px">${h.failed_7d ? `<a href="#/raw/failed">${h.failed_7d}</a>` : '0'}</div>
        ${h.queued ? `<div class="hint">${h.queued} queued</div>` : ''}</div>
    </div>
    <h2 class="section">Apps</h2>
    <div class="list">${h.apps.map((a) => `<div class="row"><span class="ic">${DOT[a.status]}</span>
      <span class="main"><div class="t1">${esc(a.app)}</div><div class="t2" style="white-space:normal">${a.last_at ? `Last ${esc(relTime(a.last_at))} · ` : ''}${esc(note(a))}</div></span></div>`).join('')}</div>
    <p class="help">Red: an app that usually sends notifications has been silent for ${silence}+ days, or 3+ failed reads. Amber: a failed read or 2 quiet days. Light grey: nothing received yet (fine for apps you rarely use).</p>
    <h2 class="section">Recent errors</h2>
    ${h.errors.length ? `<div class="list">${h.errors.map((e) => `<div class="row"><span class="main"><div class="t1 small">${esc(e.action)}</div><div class="t2" style="white-space:normal">${esc(relTime(e.at))} · ${esc(e.message)}</div></span></div>`).join('')}</div>` : '<div class="card empty">No errors. 👍</div>'}`;
  }
}
