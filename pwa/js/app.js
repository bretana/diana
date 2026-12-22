import { isConfigured } from './store.js';
import { bootstrap, errorText } from './api.js';
import { hasPin, verifyPin, pinLength, markHidden, shouldRelock, clearHidden, lockoutRemaining } from './pin.js';
import { $, $$, toast, closeAllSheets, lockedScrollY } from './ui.js';
import { prefetch, revalidate } from './data.js';
import { cacheGet } from './store.js';
import * as home from './views/home.js';
import * as txlist from './views/txlist.js';
import * as add from './views/add.js';
import * as raw from './views/raw.js';
import * as more from './views/more.js';
import * as accounts from './views/accounts.js';
import * as setup from './views/setup.js';
import * as budget from './views/budget.js';
import * as health from './views/health.js';
import * as review from './views/review.js';
import * as parser from './views/parser.js';
import * as rules from './views/rules.js';
import * as insights from './views/insights.js';
import * as importView from './views/import.js';
import * as plan from './views/plan.js';
import * as help from './views/help.js';
import { flush, pendingCount } from './outbox.js';

const ROUTES = {
  home: home, tx: txlist, add: add, raw: raw, more: more, accounts: accounts, setup: setup,
  review: review, budget: budget, health: health, parser: parser, rules: rules, insights: insights, import: importView, plan: plan, help: help
};
const TABS = { home: 'home', tx: 'tx', review: 'review', budget: 'budget', more: 'more', raw: 'more', accounts: 'more', health: 'more', parser: 'more', rules: 'more', insights: 'home', import: 'more', plan: 'home', help: 'more' };

const state = {
  boot: null,
  syncing: false,
  pending: null,
  syncError: null,
  locked: false,
  listeners: new Set()
};

export const ctx = {
  get boot() { return state.boot; },
  get syncError() { return state.syncError; },
  go(path) { location.hash = '#/' + path; },
  get syncing() { return state.syncing; },
  /** Load fresh Home data. Calls while one is on its way share it (unless fresh = bypass server caches). */
  refresh(fresh = true) {
    if (state.pending && !fresh) return state.pending;
    state.syncing = true;
    document.documentElement.classList.add('syncing');
    const p = bootstrap({ fresh }).then((b) => {
      state.boot = b;
      state.syncError = null;
      prefetch(b); // Budget / Transactions / Review are ready before they're tapped
      return b;
    }, (e) => {
      state.syncError = errorText(e);
      throw e;
    }).finally(() => {
      if (state.pending === p) state.pending = null;
      state.syncing = false;
      document.documentElement.classList.remove('syncing');
      updateBadge();
    });
    state.pending = p;
    return p;
  },
  setBoot(b) { state.boot = b; updateBadge(); },
  onChange(fn) { state.listeners.add(fn); return () => state.listeners.delete(fn); }
};

function setupDone() { return isConfigured() && hasPin() && localStorage.getItem('diana.setupDone') === '1'; }

function currentRoute() {
  const [name, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  return { name: name || 'home', params: rest };
}

let renderSeq = 0;
async function render({ keepScroll = false } = {}) {
  if (state.locked) return;
  let { name, params } = currentRoute();
  if (!setupDone() && name !== 'setup') { location.replace('#/setup'); return; }
  const view = ROUTES[name] || home;
  const appEl = $('#app');
  const tabbar = $('#tabbar');
  tabbar.hidden = name === 'setup' || name === 'add';
  $$('a', tabbar).forEach((a) => a.classList.toggle('active', a.dataset.tab === TABS[name]));
  const seq = ++renderSeq;
  closeAllSheets(); // a sheet belongs to the screen that opened it
  // after an edit the same screen is redrawn: keep where the user was instead of jumping to the top
  const y = keepScroll ? (lockedScrollY() ?? window.scrollY) : 0;
  if (keepScroll) appEl.style.minHeight = `${appEl.offsetHeight}px`;
  appEl.innerHTML = '';
  window.scrollTo(0, y);
  try {
    await view.render(appEl, ctx, { name, params, isCurrent: () => seq === renderSeq });
    if (keepScroll && seq === renderSeq) {
      window.scrollTo(0, y);
      setTimeout(() => { if (seq === renderSeq) { window.scrollTo(0, y); appEl.style.minHeight = ''; } }, 400);
    }
  } catch (e) {
    console.error(e);
    appEl.innerHTML = `<div class="empty">Something went wrong: ${errorText(e)}</div>`;
  }
}

function updateBadge() {
  const n = state.boot?.summary?.needs_review || 0;
  const b = $('#reviewBadge');
  b.hidden = !n;
  b.textContent = n > 99 ? '99+' : String(n);
}

// ---------------------------------------------------------------- kunci PIN
function lockAfterSec() {
  const v = parseInt(state.boot?.settings?.pin_lock_after_sec, 10);
  return Number.isFinite(v) && v > 0 ? v : 300;
}

function showLock() {
  if (!hasPin()) return Promise.resolve();
  state.locked = true;
  const el = $('#lock');
  const len = pinLength();
  let entered = '';
  let timer = null;
  el.hidden = false;
  el.innerHTML = `<img src="icons/icon-192.png" alt="" class="lock-logo"><h1>Diana</h1><p id="lockMsg">Enter your PIN</p>
    <div class="dots" id="lockDots">${'<i></i>'.repeat(len)}</div>
    <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join('')}
    <span></span><button data-k="0">0</button><button data-k="del" aria-label="Delete">⌫</button></div>`;
  const dots = $('#lockDots', el);
  const msg = $('#lockMsg', el);
  const paint = () => $$('i', dots).forEach((d, i) => d.classList.toggle('on', i < entered.length));
  const lockoutTick = () => {
    const r = lockoutRemaining();
    if (r > 0) { msg.textContent = `Too many wrong attempts. Try again in ${r}s.`; timer = setTimeout(lockoutTick, 1000); }
    else { msg.textContent = 'Enter your PIN'; timer = null; }
  };
  if (lockoutRemaining() > 0) lockoutTick();

  return new Promise((resolve) => {
    el.onclick = async (e) => {
      const k = e.target.closest('button')?.dataset.k;
      if (!k || lockoutRemaining() > 0) return;
      if (k === 'del') { entered = entered.slice(0, -1); paint(); return; }
      if (entered.length >= len) return;
      entered += k;
      paint();
      if (entered.length < len) return;
      const res = await verifyPin(entered);
      if (res.ok) {
        state.locked = false;
        el.hidden = true;
        el.innerHTML = '';
        clearTimeout(timer);
        clearHidden();
        resolve();
        return;
      }
      entered = '';
      dots.classList.remove('shake');
      void dots.offsetWidth;
      dots.classList.add('shake');
      paint();
      if (res.lockout) lockoutTick();
      else msg.textContent = `Wrong PIN. ${res.remaining} attempts left.`;
    };
  });
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') { markHidden(); return; }
  if (setupDone() && !state.locked && shouldRelock(lockAfterSec())) {
    await showLock();
    render();
  }
  clearHidden();
});

window.addEventListener('hashchange', render);

async function start() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // a new version takes over: reload once, at a safe moment (no open sheet, not typing a new transaction)
    const hadController = !!navigator.serviceWorker.controller;
    let reloadWanted = false;
    const reloadIfSafe = () => {
      if (!reloadWanted) return;
      if (document.querySelector('.sheet-back') || currentRoute().name === 'add') return;
      reloadWanted = false;
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) { reloadWanted = true; reloadIfSafe(); } });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reloadIfSafe(); });
    window.addEventListener('hashchange', reloadIfSafe);
    navigator.serviceWorker.register('sw.js').then((reg) => {
      // iOS keeps a home-screen app alive in the background: look for a new version each time it comes back
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
  }
  if (setupDone()) {
    // start loading while the PIN is typed: last known data first, the fresh copy in parallel
    const cachedBoot = await cacheGet('bootstrap');
    if (cachedBoot && !state.boot) state.boot = cachedBoot;
    ctx.refresh(false).catch(() => { /* shown by the screen */ });
    await showLock();
  }
  render();
  syncOutbox();
}

// offline entries: send them when the phone is back online, when the app comes to the front, and at start
async function syncOutbox() {
  if (!setupDone() || state.locked) return;
  const r = await flush().catch(() => null);
  if (!r) return;
  if (r.sent) {
    toast(`✓ ${r.sent} offline entr${r.sent === 1 ? 'y' : 'ies'} synced`);
    window.dispatchEvent(new CustomEvent('diana:changed'));
  }
  r.dropped.forEach((d) => toast(`Couldn't save ${d.data.merchant || 'an offline entry'}: ${errorText({ code: d.error })}`, 4500));
}
window.addEventListener('online', syncOutbox);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && pendingCount()) setTimeout(syncOutbox, 800); });

window.addEventListener('diana:toast', (e) => toast(e.detail));
// an edit happened (detail sheet, review, parser lab): refresh data, then redraw the screen (Review and Import keep their own state)
window.addEventListener('diana:changed', async () => {
  try { await Promise.all([ctx.refresh(false), revalidate()]); } catch { /* shown on next render */ }
  if (!['review', 'import'].includes(currentRoute().name)) render({ keepScroll: true }); // these keep their own state
});
start();
