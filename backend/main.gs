/**
 * Diana — router Web App.
 * Semua request: POST, body JSON {key, action, data}. Content-Type text/plain (tanpa CORS preflight).
 * Response selalu {ok, data?, error?, notify?}.
 */
var DIANA_VERSION = '0.1.0';

function doGet() {
  // Tidak membocorkan apa pun.
  return json_({ ok: true, data: { name: 'Diana' } });
}

function doPost(e) {
  Repo.resetRequestCache();
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_request' });
  }
  if (!body || typeof body !== 'object') return json_({ ok: false, error: 'bad_request' });

  // Webhook Telegram (tanpa key; divalidasi di Telegram.handleUpdate)
  if (body.update_id !== undefined) return Telegram.handleUpdate(body, e);

  var apiKey = PropertiesService.getScriptProperties().getProperty('API_KEY');
  if (!apiKey || typeof body.key !== 'string' || !safeEqual_(body.key, apiKey)) {
    return json_({ ok: false, error: 'unauthorized' });
  }

  var action = String(body.action || '');
  var route = ROUTES_[action];
  if (!route) return json_({ ok: false, error: 'unknown_action' });

  try {
    var data = body.data;
    // iOS Shortcuts may send a Dictionary variable placed in a Text field as a JSON string.
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (e2) { data = null; }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
    // the 21:00 "Diana Review Harian" automation reuses the Diana Capture shortcut (which holds the URL + key):
    // it sends {kind: "digest"} as the capture input
    if (action === 'capture' && data.kind === 'digest') { action = 'digest'; route = ROUTES_.digest; }
    if (action === 'capture' && data.kind === 'morning') { action = 'morning'; route = ROUTES_.morning; }
    // every request uses the table cache (writes verify each row before changing it); Refresh (fresh:true) bypasses it
    Repo.setTableCache(!data.fresh);
    var result = route.write ? withLock_(function () { return route.fn(data); }, route.onBusy && function () {
      Repo.logError(action, new Error('lock_busy: saved as queued'));
      return route.onBusy(data);
    }) : route.fn(data);
    if (route.write) Repo.readCacheBust();
    result = result || {};
    return json_({ ok: true, data: result.data === undefined ? null : result.data, notify: result.notify || null });
  } catch (err) {
    if (!err.userMessage) Repo.logError(action, err);
    return json_({ ok: false, error: err.userMessage || 'server_error' });
  }
}

var ROUTES_ = {
  'ping': { fn: function () { return Api.ping(); } },
  'capture': { write: true, fn: function (d) { return Api.capture(d); }, onBusy: function (d) { return Api.captureQueued(d); } },
  'bootstrap': { fn: function (d) { return Api.bootstrap(d); } },
  'tx.list': { fn: function (d) { return Api.txList(d); } },
  'tx.create': { write: true, fn: function (d) { return Api.txCreate(d, 'manual'); } },
  'tx.get': { fn: function (d) { return TxEdit.get(d); } },
  'tx.update': { write: true, fn: function (d) { return TxEdit.update(d); } },
  'tx.void': { write: true, fn: function (d) { return TxEdit.voidTx(d); } },
  'tx.split': { write: true, fn: function (d) { return TxEdit.split(d); } },
  'tx.merge': { write: true, fn: function (d) { return TxEdit.merge(d); } },
  'tx.unmerge': { write: true, fn: function (d) { return TxEdit.unmerge(d); } },
  'tx.link': { write: true, fn: function (d) { return TxEdit.link(d); } },
  'review.list': { fn: function () { return TxEdit.reviewList(); } },
  'review.sweep': { write: true, fn: function () { return TxEdit.reviewSweep(); } },
  'rule.list': { fn: function () { return TxEdit.ruleList(); } },
  'rule.upsert': { write: true, fn: function (d) { return TxEdit.ruleUpsert(d); } },
  'rule.delete': { write: true, fn: function (d) { return TxEdit.ruleDelete(d); } },
  'template.list': { fn: function () { return TxEdit.templateList(); } },
  'template.upsert': { write: true, fn: function (d) { return TxEdit.templateUpsert(d); } },
  'template.test': { fn: function (d) { return TxEdit.templateTest(d); } },
  'raw.reparse': { write: true, fn: function (d) { return TxEdit.rawReparse(d); } },
  'raw.ignore': { write: true, fn: function (d) { return TxEdit.rawIgnore(d); } },
  'raw.list': { fn: function (d) { return Api.rawList(d); } },
  'parser.test': { fn: function (d) { return Api.parserTest(d); } },
  'account.upsert': { write: true, fn: function (d) { return Api.accountUpsert(d); } },
  'budget.list': { fn: function (d) { return Plan.budgetList(d); } },
  'budget.set': { write: true, fn: function (d) { return Plan.budgetSet(d); } },
  'plan.list': { fn: function (d) { return Plans.list(d); } },
  'plan.save': { write: true, fn: function (d) { return Plans.save(d); } },
  'plan.remove': { write: true, fn: function (d) { return Plans.remove(d); } },
  'plan.saving': { write: true, fn: function (d) { return Plans.saving(d); } },
  'plan.pause': { write: true, fn: function (d) { return Plans.pause(d); } },
  'period.start': { write: true, fn: function (d) { return Plan.periodStart(d); } },
  'period.reset': { write: true, fn: function (d) { return Plan.periodReset(d); } },
  'health': { fn: function () { return Plan.health(); } },
  'digest': { write: true, fn: function () { return Plan.digest(); } },
  'morning': { fn: function () { return Api.morning(); } },
  'recon.list': { fn: function () { return Recon.list(); } },
  'recon.submit': { write: true, fn: function (d) { return Recon.submit(d); } },
  'installment.create': { write: true, fn: function (d) { return Recon.installmentCreate(d); } },
  'installment.cancel': { write: true, fn: function (d) { return Recon.installmentCancel(d); } },
  'insights.get': { fn: function (d) { return Insights.get(d); } },
  'export.csv': { fn: function (d) { return Insights.exportCsv(d); } },
  'statement.preview': { fn: function (d) { return Statement.preview(d); } },
  'statement.apply': { write: true, fn: function (d) { return Statement.apply(d); } },
  'settings.get': { fn: function () { return { data: Repo.settings() }; } },
  'settings.update': { write: true, fn: function (d) { return Api.settingsUpdate(d); } }
};

var LOCK_WAIT_MS_ = 10000; // PRD: 10 s (owner, 2026-12-22); capture falls back to `queued`

/** Run fn under the script lock. If the lock stays busy, run onBusy (if given) instead of failing. */
function withLock_(fn, onBusy) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS_)) {
    if (onBusy) return onBusy();
    throw Repo.userError('busy');
  }
  try { return fn(); } finally { lock.releaseLock(); }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
