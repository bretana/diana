import { rp, esc } from '../format.js';

/**
 * How it works: the one number to watch, how Home's cards add up (with the owner's live numbers),
 * the routine, and every feature in short sections that open one at a time.
 */
export async function render(el, ctx, route) {
  const b = ctx.boot || {};
  const x = b.safe;
  const from = route.params?.[0] === 'home' ? '#/home' : '#/more';
  const line = (label, v, op = '', strong = false) =>
    `<div class="help-line${strong ? ' strong' : ''}"><span>${op ? `<i>${op}</i>` : ''}${label}</span><span class="num">${v}</span></div>`;
  const aside = x ? (x.bills || 0) + (x.planned || 0) + (x.goals || 0) + (x.fixed || 0) : 0;
  const live = x ? `
    <div class="card help-formula">
      <div class="small muted" style="margin-bottom:8px">Your numbers right now</div>
      ${line('Balance (money in your accounts)', rp(x.cash))}
      ${x.debt ? line('Card debt still owed', '−' + rp(x.debt), '−') : ''}
      ${aside ? line('Set aside before payday', '−' + rp(aside), '−') : ''}
      ${line('Safe to spend', (x.safe < 0 ? '−' : '') + rp(Math.abs(x.safe)), '=', true)}
      ${line(`÷ ${x.days_left} days to payday`, x.safe > 0 ? `${rp(x.per_day)} a day` : '—', '', true)}
    </div>` : '';

  const sec = (icon, title, body, open = false) =>
    `<details class="help-sec"${open ? ' open' : ''}><summary><span class="ic">${icon}</span><span>${title}</span></summary><div class="help-body">${body}</div></details>`;

  el.innerHTML = `<a href="${from}" class="back">‹ ${from === '#/home' ? 'Home' : 'More'}</a>
    <h1 class="page-title">How it works</h1>
    <div class="card help-hero">
      <div class="label">The one number to watch</div>
      <p>The <b>"about Rp… a day"</b> line in the black card on Home. Spend under it each day and the month works out:
      bills, plans and savings are already taken care of.</p>
    </div>
    ${live}

    <h2 class="section">Home, card by card</h2>
    <div class="help-list">
    ${sec('⬛', 'Left to spend', `
      <p>What is left of your <b>day-to-day budgets</b> this period: food, fuel, transport, shopping, fun, health.</p>
      <p>Fixed costs (instalments, family, bills, rent, tax, renovation) are not in it: they have their own place.</p>
      <p>The per-day amount is also capped by your cash: when your budgets leave more than the cash that is really free (Safe to spend), you see the smaller one.</p>`, true)}
    ${sec('🏦', 'Balance', `
      <p>Money in your own accounts now (BCA, OVO, GoPay…), with card debt below it.</p>
      <p>Diana works it out from your last balance check plus every transaction since. If it differs from your bank app,
      do a balance check in <a href="#/accounts">Accounts</a>.</p>`)}
    ${sec('🛡️', 'Safe to spend', `
      <p>Cash that is <b>really free</b> until payday: Balance − card debt − everything set aside.</p>
      <p>Before buying something big, look here, not at Balance: most of Balance already has a job.</p>
      <p>Red or negative means your cash is fully promised. Slow down until payday.</p>`)}
    ${sec('📌', 'Set aside before payday', `
      <p>Money that already has an owner before the next salary: planned payments (tax, renovation), this month's savings,
      repeating bills, and fixed budgets not paid yet (family, bills…).</p>
      <p>It goes down by itself when you pay: a transfer to the contractor in <i>Home Renovation</i> pays the renovation plan.</p>`)}
    ${sec('🧾', 'Spent · Income · Saved', `
      <p><b>Spent ›</b> this period's spending (minus refunds). Tap it: by category, then down to each transaction.</p>
      <p><b>Income</b> money that came in (salary, bonus, cashback).</p>
      <p><b>Saved ›</b> Income − Spent. It is <b>not</b> your balance: your balance also holds money from before payday,
      and paying an old card bill lowers your balance but isn't spending this month.</p>`)}
    ${sec('⚠️', 'Notices', `
      <p>Short warnings on Home: things to review, a balance check due, card interest or late fees, card spending above
      what's left of your day-to-day budget. Tap one to fix it.</p>`)}
    </div>

    <h2 class="section">Your routine</h2>
    <div class="card help-routine">
      <div><b>Every day</b><span>Look at the per-day number. If <a href="#/review">Review</a> has a badge, confirm the category.</span></div>
      <div><b>After a big payment</b><span>Check its category (tax, renovation, family) so the plan counts it as paid.</span></div>
      <div><b>Every Sunday</b><span><a href="#/accounts">Accounts</a> → check each balance against your bank app.</span></div>
      <div><b>After saving</b><span><a href="#/plan">Plan</a> → the goal → <i>Set aside</i>.</span></div>
      <div><b>Payday</b><span>A new period starts by itself. Budget → <i>Last period</i> shows how the month went.</span></div>
      <div><b>Card bill</b><span>Pay it in full. Interest and late fees show up on Home.</span></div>
    </div>

    <h2 class="section">Features</h2>
    <div class="help-list">
    ${sec('📲', 'How transactions get in', `
      <p><b>Automatically</b> from bank and e-wallet notifications (myBCA, BCA mobile, OVO, GoPay, Kredivo…) through the
      iPhone Shortcuts. A purchase seen in two apps is recorded once.</p>
      <p><b>By hand</b> with the <b>+</b> button (e.g. <i>coffee 25k</i>), or by messaging the Telegram bot.</p>
      <p><b>From a bank statement</b>: More → <a href="#/import">Import bank statement</a> fills gaps and confirms amounts.</p>`)}
    ${sec('✅', 'Review', `
      <p>Transactions Diana isn't sure about: unknown merchant, possible duplicate, a top-up that may be a transfer.
      Pick the right category once; Diana remembers the merchant next time.</p>`)}
    ${sec('📊', 'Budget', `
      <p>A monthly limit per category, counted from payday to payday. Tap a category to see its transactions or change the limit.
      You get a notice at 80% and 100%.</p>
      <p>A card purchase counts in the month you made it, not when the bill is paid.</p>`)}
    ${sec('🎯', 'Plan: payments & goals', `
      <p><b>Coming payments</b>: one-off costs with a due date (tax, renovation). They are set aside until paid.</p>
      <p><b>Savings goals</b>: wedding, emergency fund. Each month's amount is set aside; <i>Set aside</i> records that you
      saved it, <i>Skip this month</i> pauses it.</p>`)}
    ${sec('🏦', 'Accounts & balance check', `
      <p>Every account with its expected balance. The weekly check compares it with your bank app; a difference can be a
      missed transaction, a fee, cash spending or an adjustment.</p>`)}
    ${sec('💳', 'Credit card & Kredivo', `
      <p>Card purchases add to card debt; paying the card bill is a transfer, not new spending.</p>
      <p>Kredivo pays water, electricity and internet, so paying Kredivo counts as <i>Bills & Utilities</i>.</p>`)}
    ${sec('📈', 'Insights', `
      <p>Your pace, biggest categories and merchants (tap one to see its transactions), repeating payments (subscriptions) and fees. Switch between this and last period at the top. From Home: <a href="#/insights">Insights ›</a>.</p>`)}
    ${sec('👆', 'Moving around', `
      <p>Tapping something opens its page from the right. <b>Swipe right</b> or tap <b>‹ Back</b> to return.</p>
      <p>The app updates itself; if something looks old, close it and open it again.</p>`)}
    </div>
    <p class="help" style="margin-top:18px">Amounts are in whole rupiah. Your data stays in your own Google Sheet.</p>`;
}
