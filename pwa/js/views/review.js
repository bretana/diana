import { call, errorText } from '../api.js';
import { esc, rp, fullDate } from '../format.js';
import { $, catMap, accMap, catChips, changed, pickAccount, txDetail, toast, skeletonBlock } from '../ui.js';
import { swr, fetchFresh } from '../data.js';

let lastSweep = 0;

/**
 * Review inbox (PRD 14.5): one card at a time, one tap per transaction.
 * Card kinds come from the server: category, duplicate, not_on_statement, pending_timeout, pay_with, transfer_person.
 */
export async function render(el, ctx, route) {
  if (!ctx.boot) { try { await ctx.refresh(false); } catch { /* error shown below */ } }
  el.innerHTML = `<h1 class="page-title">Review</h1><div id="rv">${skeletonBlock(320)}</div>`;
  let items = [], chips = {}, i = 0;
  const box = $('#rv', el);

  let touched = false; // after the first action the local list is the truth (no repaint from a late answer)
  async function load(freshOnly = false) {
    const apply = (res) => {
      if (!route.isCurrent() || touched) return;
      items = res.items; chips = res.chips; i = 0;
      paint();
    };
    try {
      if (freshOnly) { touched = false; apply(await fetchFresh('review.list', {})); }
      else await swr('review.list', {}, apply);
    } catch (e) { if (!items.length) box.innerHTML = `<div class="empty">${esc(errorText(e))}</div>`; }
    // timed-out "processing" transfers and unmatched Gojek/Grab notices are swept by every capture;
    // when the Review screen is opened, sweep once in the background (at most every 5 minutes)
    if (!freshOnly && Date.now() - lastSweep > 300000) {
      lastSweep = Date.now();
      call('review.sweep').then((res) => { if (res.items.length !== items.length) apply(res); }).catch(() => {});
    }
  }

  function paint() {
    const b = ctx.boot;
    if (!items.length) { box.innerHTML = '<div class="card empty"><span class="big">🎉</span><b style="color:var(--text)">All caught up</b><br>Diana will ask here when it isn\'t sure about a transaction.</div>'; return; }
    if (i >= items.length) i = 0;
    const it = items[i], t = it.tx;
    const acc = accMap(b)[t.account_id] || { name: t.account_id };
    const cat = catMap(b)[t.category_id];
    const kind = t.direction === 'in' ? 'income' : 'expense';
    let actions = '';
    if (it.kind === 'duplicate') {
      actions = `<p class="q">Same amount as ${esc(it.linked ? (it.linked.merchant_raw || '') + ' · ' + fullDate(it.linked.occurred_at) : 'another transaction')}. Is this a duplicate?</p>
        <div class="btn-row"><button class="btn secondary" data-a="keep">2 transactions</button><button class="btn" data-a="merge">Duplicate</button></div>`;
    } else if (it.kind === 'not_on_statement') {
      actions = `<p class="q">This isn't on your bank statement for those dates. Keep it or remove it?</p>
        <div class="btn-row"><button class="btn secondary" data-a="void">Remove</button><button class="btn" data-a="confirm">Keep it</button></div>`;
    } else if (it.kind === 'pending_timeout') {
      actions = `<p class="q">This was still "processing". Did it go through?</p>
        <div class="btn-row"><button class="btn secondary" data-a="void">Didn't go through</button><button class="btn" data-a="confirm">Went through</button></div>`;
    } else if (it.kind === 'pay_with') {
      actions = `<p class="q">Paid with what?</p><div class="chips">${(b.accounts || []).filter((a) => a.active !== false).map((a) => `<button class="chip" data-acc="${esc(a.id)}">${esc(a.name)}</button>`).join('')}</div>`;
    } else if (it.kind === 'transfer_person') {
      actions = `<p class="q">Money sent to someone. What was it?</p>
        <div class="btn-row"><button class="btn" data-a="person_expense">Expense</button><button class="btn secondary" data-a="loan">Loan</button><button class="btn secondary" data-a="splitbill">Split bill</button></div>
        <div class="btn-row"><button class="btn ghost" data-a="topup">It went to my own account</button></div>`;
    } else {
      actions = `<p class="q">Category?</p><div class="chips" id="chips">${catChips(b, kind, null, (chips[kind] || []).slice(0, 8))}
        <button class="chip" data-a="allcats">More…</button></div>
        ${t.direction === 'out' && ['bank', 'ewallet'].includes(it.account_type) ? '<div class="btn-row"><button class="btn ghost" data-a="topup">Top-up / transfer to my own account</button></div>' : ''}`;
    }
    box.innerHTML = `<p class="muted small" style="margin:-6px 2px 8px">${i + 1} of ${items.length} · swipe to skip</p>
      <div class="review-progress">${items.slice(0, 12).map((_, k) => `<i class="${k <= i ? 'on' : ''}"></i>`).join('')}</div>
      <div class="card review-card" id="card">
        <div class="amount-display num ${t.direction === 'in' ? 'in' : 'out'}">${t.direction === 'in' ? '+' : '−'}${rp(t.amount)}</div>
        <div style="text-align:center;font-size:18px;font-weight:700;letter-spacing:-0.015em">${esc(t.merchant_raw || 'No merchant name')}</div>
        <div class="small muted" style="text-align:center;margin-top:2px">${esc(acc.name)} · ${esc(fullDate(t.occurred_at))}</div>
        ${it.snippet ? `<pre class="raw small">${esc(it.snippet)}</pre>` : ''}
        ${actions}
        <div class="btn-row"><button class="btn ghost" data-a="detail">Details</button><button class="btn ghost" data-a="skip">Skip ›</button></div>
      </div>`;
    swipe($('#card', box), () => { i++; paint(); });
  }

  async function act(action, data, msg, reload) {
    try {
      touched = true;
      await call(action, data);
      toast(msg);
      if (reload) await load(true); else { items.splice(i, 1); paint(); }
      changed();
    } catch (e) { toast(errorText(e)); }
  }

  box.addEventListener('click', (e) => {
    const it = items[i];
    if (!it) return;
    const t = it.tx;
    const catBtn = e.target.closest('[data-cat]');
    if (catBtn) return act('tx.update', { id: t.id, category_id: catBtn.dataset.cat }, 'Saved ✓');
    const accBtn = e.target.closest('[data-acc]');
    if (accBtn) return act('tx.update', { id: t.id, account_id: accBtn.dataset.acc }, 'Saved ✓');
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    if (a === 'skip') { i++; paint(); }
    else if (a === 'detail') txDetail(t, ctx.boot);
    else if (a === 'keep') act('tx.unmerge', { id: t.id }, 'Kept as 2 transactions ✓', true);
    else if (a === 'merge') act('tx.merge', { id: t.id }, 'Merged ✓');
    else if (a === 'confirm') act('tx.update', { id: t.id, status: 'confirmed' }, 'Confirmed ✓');
    else if (a === 'void') act('tx.void', { id: t.id }, 'Removed');
    else if (a === 'person_expense') act('tx.update', { id: t.id, category_id: 'transfer_orang', remember_merchant: false }, 'Saved ✓');
    else if (a === 'loan') act('tx.update', { id: t.id, type: 'transfer_internal', note: 'Loan to ' + (t.merchant_raw || 'someone') }, 'Saved as a loan (not spending) ✓');
    else if (a === 'splitbill') { $('#card', box).querySelector('.q').textContent = 'Split bill: which category was it?'; showAll(t); }
    else if (a === 'allcats') showAll(t);
    else if (a === 'topup') pickAccount(ctx.boot, t.account_id, (to) => act('tx.update', { id: t.id, to_account_id: to }, 'Marked as transfer ✓'));
  });

  function showAll(t) {
    const kind = t.direction === 'in' ? 'income' : 'expense';
    const card = $('#card', box);
    card.querySelectorAll('.chips, .btn-row:not(:last-child)').forEach((x) => x.remove());
    card.querySelector('.q').insertAdjacentHTML('afterend', `<div class="chips">${catChips(ctx.boot, kind, null, chips[kind])}</div>`);
  }

  load();
}

/** Swipe left/right on the card = skip. */
function swipe(el, onSkip) {
  if (!el) return;
  let x0 = null;
  el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 80) onSkip();
  });
}
