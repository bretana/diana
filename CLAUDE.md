# Diana — notes for Claude Code

Single-user personal money tracker for iPhone: iOS notification → Shortcut → Apps Script Web App →
Google Sheets; the UI is a PWA on GitHub Pages (https://bretana.github.io/diana/).
The full PRD is with the owner (not in the public repo); ask the owner to paste it when details are needed.

## Language
- **App UI and bot replies: English** (owner's decision, overrides the PRD's "Bahasa UI: Indonesia").
  This covers PWA screens, toasts, errors, Telegram replies, Shortcut notify texts, seed category/account names
  and Apps Script logs. Talk to the owner in English.
- Money format: `Rp25,000`, short `Rp1.2M` / `Rp800K`. Months: English (`25 Nov – 24 Dec`).
- Keep Indonesian where it is *data*, not UI: notification-parser keywords (`berhasil`, `didebit`, `transfer ke` …),
  ignore words, keyword rules matching Indonesian merchants, and amount input like `2rb` / `1,5jt` (still accepted
  alongside `2k` / `1.5m`). Telegram accepts `/balance` `/undo` plus the old `/saldo` `/batal`.
- `setup()` renames rows that still carry an old Indonesian seed name (`DianaSchema.legacyNames`) to English;
  names the owner edited are kept. Category/account **ids** stay Indonesian (stable keys).
- `docs/setup-guide.md` and `docs/shortcuts-guide.md` are still in Indonesian.

## Status
- **Phase 0 (foundation & capture): ACCEPTED by the owner on 2026-12-21.** Phase 1 may start (needs the PRD's
  Phase 1 section from the owner).
- **Parts A (Apps Script) & E (Telegram) of `docs/setup-guide.md` are DONE**: "Diana" spreadsheet created,
  `dist/Code.gs` deployed, `setup()`/`showApiKey()` run, Web App deployed (Execute as Me / Anyone) and
  Script Properties (`API_KEY`, `SPREADSHEET_ID`, `WEBAPP_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`)
  set; Telegram webhook set and tested manually (`ngopi 25000` got a bot reply).
- English switch is live on the backend (verified 2026-12-21): Apps Script holds the current `dist/Code.gs`,
  Web App is at Version 2 (deployed 2026-12-20), `setup()` ran (sheet names are English), Errors tab empty.
- Frequent `doPost` executions are Telegram re-sending updates (Apps Script answers 302, not 200); they are
  deduped by `update_id` and create no duplicate rows. Expected, not a bug.
- Part C DONE (2026-12-21): PWA installed on the owner's iPhone, wizard filled, a manual entry reached the sheet.
- Part D in progress (2026-12-21): **Diana Capture** shortcut built and verified end to end (a test
  shortcut sent myBCA "Test" → RawNotifications row, parse_status `parsed`). Web App is now Version 3
  (`doPost` accepts `data` as a JSON string, because Shortcuts sends a Dictionary variable in a Text field as text).
- Per-app automations DONE (2026-12-21) for myBCA, mBCA (app "BCA mobile"), Kredivo, OVO, GoPay, Krom: shortcuts
  "Diana <app>" with a Notification trigger (Automation on, Notify off) → Dictionary {source_app, title=Title,
  body=Body} → Run Diana Capture. On this iOS version an automation is a shortcut whose first action is a trigger
  (Automation category); duplicate an existing "Diana <app>" to add more apps.
  Mirroring cannot open a variable's property menu (Title/Body); the owner taps that on the phone.
- Cross-app merge live (Web App Version 4, 2026-12-21): a notification matching a transaction from a DIFFERENT app
  of the same account (same direction + amount, ≤3 min) is linked to it (raw `duplicate`, raw_ids appended) instead
  of doubling. Reason: BCA "Financial Diary" arrives in both myBCA and mBCA. Owner confirmed "IDR 50.00" = Rp50
  (BCA writes decimals with "."). The extra Rp50 row (myBCA copy, 21 Dec 21:39) and the Rp1,000 test transaction were set to status `void` in the sheet (2026-12-21).
- Lock fix live (Web App Version 5, 2026-12-21): on 21 Dec 22:05 one capture hung >5 min holding the script lock and
  the other captures (BCA + OVO top-up) failed with `busy` after 10 s and were LOST. Now a capture waits 25 s, and if
  the lock is still busy it is saved as `queued` (logged as `lock_busy` in Errors) and processed by the next capture.
  Root cause of the hang is unknown; watch Errors for `lock_busy` and Executions for long-running doPost.
- Phase 0 acceptance PASSED (2026-12-21): ≥3 apps ✅ (myBCA, mBCA, OVO top-up fee notice), manual entry ✅,
  Telegram ✅, no secrets ✅ (repo + history checked), PIN lock/lockout/relock ✅ (owner tested on iPhone).
- Real notification texts seen (for Phase 1 templates): BCA "Financial Diary" in both apps — myBCA "You spent IDR
  50,000.00 at Payment." (generic parser fails: no direction word), mBCA "Financial Diary: Pengeluaran sebesar IDR
  50,000.00 di kategori Pembayaran." OVO "Rp1.000 telah dipotong dari OVO Cash untuk biaya top up dari Bank BCA"
  (parsed as transfer_internal; should be a fee). OVO sent no notice for the top-up amount itself.
- Driving the iPhone via iPhone Mirroring: the Shortcuts editor cannot be scrolled (wheel ignored, drags reorder
  actions); work top-down and let the owner do steps far down a long shortcut. The owner taps iOS permission prompts.
- Phase 0 passed and confirmed; Phase 1 is next. Keep working phase by phase.
- **Phase 1 (data correctness) built and deployed (Web App Version 6, 2026-12-22)**, waiting for the owner's acceptance on
  the iPhone. Backend: `core/templates.js` (built-in templates ONLY from real texts: myBCA "You spent IDR … at …",
  mBCA "Pengeluaran sebesar IDR … di kategori …", OVO "… biaya top up dari Bank X"), `core/match.js` (8.3–8.6),
  `core/review.js`, `capture.gs`, `svc.gs`, `txedit.gs`. PWA: Review, editable detail, Parser Lab, Rules (SW v6).
  Owner decisions: OVO top-up fee notice pairs the bank `out` as a transfer to OVO (+ fee = Bank Fees); without a
  notice, Review offers "Top-up to my own account". Write lock waits 10 s + `queued` fallback (was 25 s; owner switched back to 10 s on 2026-12-22, Version 11).
  App timeout: reads 10 s (cached data stays shown), writes 20 s (avoid double saves on retry).
- 21 Dec data fixed on 2026-12-22 with the new tools: the two failed myBCA notices re-parsed and merged; BCA Rp50,000
  and Rp10,000 → transfers to OVO (OVO in rows added); OVO Rp1,000 → fee / Bank Fees; Rp50 → Transfers to People.
- Phase 1 acceptance on the iPhone (22 Dec): BCA payment recorded once (mBCA + myBCA) ✅. BCA → GoPay top-up: real
  texts myBCA "You spent IDR 11,000.00 at Shopping.", mBCA "… di kategori Belanja.", GoPay "Top up Rp10.000 via BCA
  Mobile banking udah masuk." The generic parser read GoPay as `out`; fixed with template `tpl_gopay_topup_in`
  (Web App Version 7) and the row re-parsed: BCA 11,000 ↔ GoPay 10,000 transfer pair + Rp1,000 Bank Fees ✅.
  Second real top-up (22 Dec 01:01) handled automatically on Version 7: pair + fee, nothing to review ✅. The earlier
  "can't review" report was the empty inbox ("Nothing to review") after the only card was fixed — not a bug.
  Owner accepted Phase 1 implicitly by asking for Phase 2 ("start phase 2", 2026-12-22).
- **Phase 2 (budgets & periods) built (2026-12-22)**: `core/period.js` (salary in [20th, 25th) starts the period if
  ≥20 days since the last start; else the 25th; manual starts via Budget → Change), `core/budget.js` (usage = expense
  + fee + installment charges − refund/reimbursement; alerts 80/100 once per category+period, cleared when usage
  drops), `core/health.js`, `plan.gs` (budget.list/set, period.start/reset, health, digest). Alerts ride on the
  capture reply (`notify`, iPhone notification) only when the tx is NOT needs_review (a myBCA "You spent" can become a
  GoPay top-up seconds later); otherwise channel `app` (PWA toast + 21:00 digest). `Repo.header()` appends missing
  schema columns automatically (AlertsSent got `channel`, `digested_at`). PWA: Budget tab, Health, Home budget card
  (SW v7). The digest needs the "Diana Review Harian" automation (docs/shortcuts-guide.md) on the iPhone.

- **Speed + UI redesign (2026-12-22, owner: "UI/UX not nice, screens load slowly")**. Measured on the real
  server: every sheet read costs 0.2–0.7 s regardless of size (open 0.6 s, fresh bootstrap 2.9 s, budget.list 1.8 s).
  Fixes: `Repo` table cache in CacheService (read-only routes only; writes read the sheet and drop the copy; TTL 30 min;
  `fresh:true` bypasses; version key guards read/write races). PWA is local-first (`pwa/js/data.js`: memory →
  IndexedDB → server, prefetch of Budget/Transactions/Review after Home, bootstrap starts during PIN entry, detail
  sheet opens instantly, optimistic add). Design system v2 in `pwa/css/app.css`: monochrome "ink & ivory" (owner: no green, "elegant"),
  accent = ink #141414 (ivory in dark mode), spending in normal text, income slate blue, ochre 80% / brick over; Home leads with "Left to spend"
  + per-day amount; Transactions has one Filter sheet.
- **Lock-queue fix (Version 10, 2026-12-22)**: the owner still saw "took too long" (25 s timeout). Executions showed a
  staircase (6.8 → 10 → 15 → 20 → 26 → 28.8 s): requests queued on the script lock because `review.list` was a write
  route (it swept first) and was prefetched after every refresh, and writes read every sheet (~3–4 s each).
  Now: `review.list` is read-only, `review.sweep` (write) runs when Review is opened (≤ every 5 min) and in
  every capture/digest; writes also use the table cache, and `Repo.updateRow/verified` re-reads the single row before
  writing (reloads the table if it differs, so manual edits / shifted rows are safe); the PWA reuses answers < 20 s
  old, prefetches each key at most once a minute, and after an edit only Home + the current screen re-fetch. SW v10.
  Measured floor (2026-12-22, from Chrome, request rejected before any work): 1.4–2.2 s per Apps Script Web App
  round trip. That is Google's overhead and cannot be reduced on Apps Script; the app hides it by painting cached data
  first. "Native-fast" fresh data would need moving the API off Apps Script (e.g. Cloudflare Workers + D1, free tier)
  — offered to the owner, not decided. Owner prefers Supabase (Singapore region, free, no card) if it ever moves;
  asked only, postponed ("nanti aja", 2026-12-22).

- **Phase 2 ACCEPTED by the owner on 2026-12-22** ("phase 2 ok"). "Diana Review Harian" automation built on the iPhone
  (21:00 daily → Dictionary {kind: digest} → Run Diana Capture; the server routes a capture with kind=digest to the
  digest, so the automation holds no key). Web App Version 12.
- **Phase 3 (accurate to the rupiah) built (2026-12-22, Web App Version 13)**: `core/recon.js` + `recon.gs`.
  Weekly balance check (Accounts screen): expected = last check/opening + tx since; a difference is resolved by a
  missed tx, Bank Fee, cash spending, adjustment (Penyesuaian, not in budgets) or, on the first check, fixing the
  opening balance; "Check later" saves an `open` row. Editing a tx dated before a check (amount/account/date/void)
  re-opens later checks and falls back to the previous one; inserting back-dated tx does not (the real balance
  already includes it). Instalments: tx → `installment_parent` + InstallmentCharges per monthly period (P y-m + k);
  interest = extra `installment_parent` tx on the debt account + charges in Bank Fees, spread monthly (owner's
  choice). Owner uses Kredivo and the BCA credit card: their parser templates need REAL texts from the Raw Inbox.
  Sunday digest + Home notice remind the weekly check. Waiting for the owner's acceptance.
- **Phase 4 (insights & extras) built (2026-12-22, Web App Version 14, deployed 2026-12-22 10:23)**, owner asked for it before accepting Phase 3 on the
  iPhone. `core/insights.js` + `insights.gs`: Insights screen (`insights.get`, Home "Insights ›" link + More) with all 11
  PRD §12 items; "spent" = budget rules; chart/average without exclude_from_avg rows; projection vs budget uses only
  budgeted categories. Subscriptions: same merchant, amount ±5%, 25–35 days apart, ≥ 2 times, last ≤ 40 days ago, next =
  same day next month; generic merchants in Settings `subscription_ignore` (BCA "Payment"/"Shopping" …). Digest: 🔁 reminder
  3 days before, 📈 projection on reconcile day, 🗓️ period summary on day 1 of a new period. `export.csv` (More → Export
  CSV, share sheet / Files; formula cells neutralised). Offline queue `pwa/js/outbox.js`: tx.create that fails with
  network/timeout/busy is kept in IndexedDB, shown "not synced" on Home, re-sent on online/foreground/start; server dedupes
  by `client_ref` (new Transactions column, appended automatically). SW v13. Not built: Web Push (needs ES256/ECDH
  encryption that Apps Script can't do for free; Shortcut notifications already cover it) and the 18-month archive
  (not needed until mid-2028).
- **Statement import built (2026-12-22, owner: "upload e-statement / mutasi, match date + amount, overwrite")**: More → Import
  bank statement (`#/import`). The phone reads the file (`pwa/js/stmt.js`: pdf.js text layer; pages without text and images go
  through Tesseract OCR, both self-hosted in `pwa/vendor/`, loaded only on this screen) and sends text lines (cells) to
  `statement.preview` / `statement.apply` (`statement.gs`, logic in `core/statement.js`). Formats ONLY from the owner's real files:
  BCA e-statement "REKENING TAHAPAN" (balances + totals verified to the rupiah, foreign-currency pages skipped), BCA credit card
  statement (per-card subtotals + total verified; card-to-card transfers skipped; CICILAN rows → `cicilan`; REVERSAL CICILAN =
  refund in the purchase's category), myBCA "Mutasi Rekening" export (a PDF of images → OCR; PEND rows; no balances; an
  unreadable amount is typed by the owner). Matching: same account + direction + exact amount, ±3 days (original date from
  TGL / TANGGAL / ddmm prefix), then "near" (same day, ≤2%/Rp5k, fixes the amount). Match → `stmt_ref` (new Transactions
  column), pending → confirmed, generic merchant (Payment/Shopping/Belanja…) → statement merchant (+ category if not the
  owner's). New rows `source: statement` (rows dated before the account's opening date are confirmed, not sent to Review).
  Recorded but not on a COMPLETE statement → Review card "not_on_statement" (Keep it → `stmt_ref: kept` / Remove). Re-importing
  is idempotent (row keys). Screenshots of myBCA's in-app history are NOT a known layout yet (need a real sample).
  Deployed 2026-12-22: Web App Version 15 (12:36), SW v14 on GitHub Pages. Tested locally with the owner's 3 real files
  (savings + card verified to the rupiah, mutasi 28/28 rows read, 1 overlapping amount typed). Waiting for the owner's use.
- **BCA incoming money fix (2026-12-22, Web App Version 16, SW v15)**: the first real incoming BCA notices (Rp30,540,592,
  myBCA "You received IDR … from … at Account Transfer category." / mBCA "Pemasukan sebesar IDR … dari … di kategori Transfer
  Rekening.") had no template; the generic parser read them as `out` (spending). Added `tpl_mybca_received` / `tpl_mbca_pemasukan`
  (direction in). Raw Inbox → "Read again" (`raw.reparse {id, force:true}`) voids the tx a notice made and re-parses all its
  notices (refused if the owner edited it / linked / statement-matched). The 30.5M row was fixed this way.
- **Card / Kredivo payment double count fixed (2026-12-22, Web App Version 17)**: real texts — mBCA "Pengeluaran sebesar IDR
  4,882,396.00 di kategori Pembayaran Kartu Kredit/Paylater BCA.", myBCA "You spent IDR 4,882,396.00 at Credit Card/Paylater BCA
  Payment." (the words "Credit Card" sent the myBCA copy to bca_cc, so the cross-app merge missed), Kredivo "Pembayaranmu sejumlah
  Rp887.641 sudah kami terima dan akan diproses …" (read as pending spending). Now: myBCA templates are fixed to account `bca`;
  plain templates still run the type words (card payment → transfer to bca_cc, card side created at once since the card sends no
  notice); `tpl_kredivo_payment_in` (in, transfer_internal, status success) pairs with the bank `out`. Templates may carry `status`.
- **Several statements in one import + budget drill-down (2026-12-22, Web App Version 18, SW v16)**: the owner picked 3 card
  statements (Oct/Nov/Dec 2026) at once; they were read as ONE statement, so Nov/Dec rows got the first statement's year (2025).
  Now each PDF's pages carry `doc` and `DianaStatement.parse` reads every file on its own when each is a statement of the same
  kind (screenshots of one mutasi are still read together). The 2025-dated rows were moved to 2026 (date + stmt_ref).
  Budget: tapping a category opens its counted transactions for the period (+ instalment charges note) and "Set a budget".
- **Data cleanup + transfer-fee fix (2026-12-22, Web App Version 19)**: 4 Telegram test "ngopi" voided; 29 card rows categorised
  (merchant rules learned; ALFAMRT keyword); account `bca_tapres` (BCA Tapres, opening Rp886,804 on 30 Nov, from the BCA
  portfolio report); Nov BCA e-statement (105 rows) and myBCA mutasi 16–22 Dec (23 new, 5 matched) imported into the Sheet.
  Bug fixed: a transfer paired with a fee (BCA 11,000 → GoPay 10,000) kept the out at 11,000 AND added a 1,000 fee (bank −12,000).
  Now `pairTransfer` lowers the out to what arrived; statement matching adds a linked "Transfer fee" back to its transfer.
- **Kredivo = bills (2026-12-22, Web App Version 20)**: owner: Kredivo is only used for water, electricity and internet, so
  paying Kredivo from the bank is an EXPENSE in Bills & Utilities (`tagihan`, counted in the budget), not a transfer.
  `Svc.billPayment` (map `BILL_PAYLATER` in svc.gs) turns the bank out into "Kredivo payment" and voids Kredivo's own notice
  side; statements read a Kredivo VA payment the same way. The BCA credit card payment stays a transfer (card purchases
  come from card statements). Remaining "Other" rows were categorised from the owner's answers.
- **Safe to spend (2026-12-22, Web App Version 21, SW v18)**: owner + "senior financial manager" decision: the BUDGET follows the
  purchase date (card purchases count in the month made); the CASH view is a Home card "Safe to spend" = balances of own accounts
  − card debt owed − repeating bills due before payday (`core/safe.js`, `bootstrap.safe`). Excluded: settings `safe_exclude`
  (bca_tapres, locked savings) and pay-later paid as bills (Kredivo). Under "Saved" a note shows card bills paid this period for
  earlier spending ("cash kept"). Accuracy depends on balances: BCA opening / weekly check, card opening set from myBCA.
- **Plan + honest Home (2026-12-22, Web App Version 22, SW v20)**: owner ("pasang aja"): `core/plans.js` + `plans.gs`, Plans tab
  (auto-created). Planned payments (tax, renovation) are paid by spending in their category since start_at, oldest due first;
  savings goals (monthly, target, paused_period, savings rows kept_in an account). Safe to spend also subtracts payments due
  before payday, goal amounts still to set aside + set-aside money kept in a counted account, and unused fixed budgets
  (`settings.fixed_categories`: cicilan, keluarga, tagihan, tabungan, pajak, renovasi). Home "Left to spend" = day-to-day
  (non-fixed) budgets only, per day capped by Safe to spend; "Set aside before payday" card → `#/plan`; card guard notices
  (card interest/fees in 60 days; card spending > day-to-day left). New categories `renovasi` (Home Renovation), `pajak` (Taxes), `sewa` (Rent, Rp1M). Charity (sedekah) is part of Family & Social (keluarga Rp2M = parents 1.5M + charity 0.5M); the short-lived `sedekah` category was deactivated.
  Owner disliked bottom sheets: `sheet()` (ui.js, same API) now opens a full-screen detail page that slides in from the
  right, with "‹ Back", Escape and swipe-right to go back (direction decided on the first moves; sideways scrollers like
  chip rows are left alone unless the swipe starts at the left edge); the page behind is scroll-locked. New app versions reload by
  themselves (controllerchange → reload at a safe moment; `reg.update()` each time the app comes back to the foreground).
  Budgets have optional `from_period` (row counts only from that period on; `Svc.budgetsFor`): Rent Rp1M from P2027-01.
  Home "Spent ›" opens where the money went (all categories, `summary.spent_by_category`) → a category → its transactions.
  Home "Balance" card (own accounts' balances + card debt, → Accounts); "Saved ›" explains Saved = income − spending this period
  (not a balance). Trio items are plain divs (an <a> lost its padding when an old cached CSS met new JS).
  How it works page `#/help` (More → first row; Home topbar "?" → `#/help/home`): the per-day number, the live
  Balance → Safe to spend formula, Home cards, routine, features (accordions). Update it when features change.
  Morning notification (Web App Version 25, 2026-12-22): "Diana Pagi" automation 07:00 → Dictionary {kind: morning} → Run Diana
  Capture; the server answers `notify` with Home's per-day amount + Safe to spend (`DianaSafe.morning`, read only).
  Raw Inbox → a failed notification without a tx has "Remove" (`raw.ignore`, Version 26): status `ignored` (row kept), optional
  word appended to settings `ignore_words` (≥4 letters; ignore words run BEFORE templates, so only ad-only words).
  Salary rule (owner, 2026-12-25, Version 27): money IN ≥ settings `salary_auto_min` (23,000,000) on the 20th–25th (Jakarta,
  25th included), not a card account → category `gaji` (source `salary_rule`, before merchant rules) → `maybeSalaryStart`.
  Compact Home (owner, 2026-12-22: "too busy"): no Balance / Safe / Set aside cards; Safe to spend is one tappable line inside the
  black hero card (→ breakdown); notices show 2 + "more"; Budgets top 3 by % used; Recent 5; no Insights link (More). Keep How it works in sync.
  Budget keeps the chosen period in the address (`#/budget/P2026-11`); redraws after an edit keep the scroll position.
  Web App Version 24 (2026-12-22 17:35). Account `bca_tapres` = TAPRES 4589845975 in the BCA portfolio report = the owner's
  BCA RDN for Ajaib (stock-trading cash), NOT a locked savings plan; renamed "BCA RDN (Ajaib)" and deactivated (owner moved
  the rest to the main account on 22 Dec; the BCA balance check of 18,669,045 already includes it).

## Next steps
Follow part D (`docs/shortcuts-guide.md`, iOS Shortcuts). This needs the owner's
physical iPhone, not Chrome.
- Never copy the API key / tokens into chat, commits or URLs. The owner copies them into the PWA & Shortcut.
- Google permission screens ("Allow") and BotFather are done by the owner.

## Mandatory rules (from the PRD)
1. Never invent bank/e-wallet notification formats. Fixtures in `tests/fixtures` are FICTITIOUS. Per-app parser
   templates are built from real text in the Raw Inbox (Phase 1).
2. Zero cost: no paid services/AI/servers.
3. All amounts are integer rupiah.
4. Core logic = pure functions in `backend/core/`, tested in Node.
5. No sensitive data in URLs; every request is POST with a JSON body. (Owner-approved exception: Telegram
   webhook secret in query `?s=`, because Apps Script cannot read headers.)
6. Never commit the API key, Telegram token, Spreadsheet ID or Script ID (`.clasp.json` is gitignored).
7. Work phase by phase; ask when something is ambiguous, don't guess.

## Small decisions (owner: "up to you")
- Telegram webhook secret in the URL: used.
- Keywords: vape, Indomaret, Alfamart → Personal Shopping & Toiletries (minimarkets low priority);
  Gojek/Grab → Transport. English words (coffee, parking, fuel …) were added for typed entries.
  The old tracker's dictionary is unavailable; add new keywords in the KeywordRules tab / Rules screen (Phase 1).

## Code
- Apps Script backend: all files share one global scope. `repo.gs` is the only file touching SpreadsheetApp.
  Core modules are `var DianaX = (function(){...})();` with no load-time dependencies.
- After changing `backend/`, run `npm run bundle` (CI checks `dist/Code.gs` is in sync).
- `npm test` (Apps Script emulator in `tools/gas-mock.js`), `npm run dev` (PWA + emulated backend on :8787).
- PWA: vanilla ES modules, no build; the shell file list is in `pwa/sw.js` (bump VERSION when the shell changes).
- Commit/push straight to `main` (owner's repo, no PRs).
