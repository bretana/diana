/**
 * Diana — Phase 4: Insights screen (PRD 12) and CSV export. Pure logic in core/insights.js.
 */
var Insights = (function () {
  /** The period with id periodId, walking back from the current one (≤ 24 periods); else the current one. */
  function findPeriod(periodId, now) {
    var cur = Svc.currentPeriod(now);
    if (!periodId || periodId === cur.id) return { period: cur, isCurrent: true };
    var stored = Repo.all('Periods'), settings = Repo.settings(), p = cur;
    for (var i = 0; i < 24 && p.id !== periodId; i++) p = DianaPeriod.previousOf(stored, p, settings);
    return p.id === periodId ? { period: p, isCurrent: false } : { period: cur, isCurrent: true };
  }

  function budgetLimits(periodId) {
    var m = {};
    Svc.budgetsFor(periodId).forEach(function (b) { if (b.active !== false && String(b.active) !== 'false' && b.limit > 0) m[b.category_id] = b.limit; });
    return m;
  }

  function accountsWithBalance(txs) {
    return Repo.all('Accounts').map(function (a) {
      return { id: a.id, name: a.name, is_liability: a.is_liability, active: a.active !== false, balance: DianaTx.expectedBalance(a, txs) };
    });
  }

  /** Everything the Insights screen shows for one period. Also used by the digest. */
  function build(periodId, now) {
    now = now || DianaUtil.nowIso();
    var f = findPeriod(periodId, now);
    var txs = Repo.all('Transactions');
    var live = txs.filter(function (t) { return t.status !== 'void'; });
    var prev = DianaPeriod.previousOf(Repo.all('Periods'), f.period, Repo.settings());
    return DianaInsights.compute({
      txs: txs, charges: Repo.all('InstallmentCharges'), cats: Svc.categoriesById(), period: f.period, previous: prev,
      isCurrent: f.isCurrent, now: now, budgetLimits: budgetLimits(f.period.id), accounts: accountsWithBalance(live),
      installments: Recon.installmentRows(now), settings: Repo.settings()
    });
  }

  /** insights.get { period_id? } */
  function get(d) {
    var x = build(d && d.period_id);
    x.current_id = Svc.currentPeriod(DianaUtil.nowIso()).id;
    return { data: x };
  }

  // ---------------------------------------------------------------- CSV export
  var HEAD = ['Date', 'Time', 'Account', 'Direction', 'Type', 'Amount', 'Signed amount', 'Merchant', 'Category', 'Status', 'Note', 'Period', 'ID'];

  /** Quote a cell; text that a spreadsheet would run as a formula gets a leading apostrophe. */
  function cell(v, isText) {
    var s = v === null || v === undefined ? '' : String(v);
    if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** export.csv { from?: date, to?: date (inclusive), include_void? } — default: the current period. */
  function exportCsv(d) {
    d = d || {};
    var now = DianaUtil.nowIso();
    var cur = Svc.currentPeriod(now);
    var from = DianaUtil.normalizeIso(d.from) || cur.start_at;
    var toIso = DianaUtil.normalizeIso(d.to);
    var fromMs = DianaUtil.ms(DianaUtil.startOfDayIso(from));
    var toMs = toIso ? DianaUtil.ms(DianaUtil.startOfDayIso(toIso)) + 86400000 : DianaUtil.ms(now) + 1;
    if (!(toMs > fromMs)) throw Repo.userError('invalid_date');
    var cats = Svc.categoriesById();
    var accs = {};
    Repo.all('Accounts').forEach(function (a) { accs[a.id] = a.name; });
    var rows = Repo.all('Transactions').filter(function (t) {
      var at = DianaUtil.ms(t.occurred_at);
      return at >= fromMs && at < toMs && (d.include_void || t.status !== 'void');
    }).sort(function (a, b) { return DianaUtil.ms(a.occurred_at) - DianaUtil.ms(b.occurred_at); });
    var lines = [HEAD.join(',')];
    rows.forEach(function (t) {
      var p = DianaUtil.jktParts(t.occurred_at);
      var date = p.y + '-' + DianaUtil.pad(p.m) + '-' + DianaUtil.pad(p.d);
      var time = DianaUtil.pad(p.h) + ':' + DianaUtil.pad(p.mi);
      var c = cats[t.category_id];
      lines.push([
        cell(date), cell(time), cell(accs[t.account_id] || t.account_id, true), cell(t.direction), cell(t.type),
        cell(t.amount), cell(t.direction === 'in' ? t.amount : -t.amount), cell(t.merchant_raw, true),
        cell(c ? c.name : t.category_id, true), cell(t.status), cell(t.note, true), cell(t.period_id), cell(t.id)
      ].join(','));
    });
    var a = DianaUtil.jktParts(new Date(fromMs + 3600000)), b = DianaUtil.jktParts(new Date(toMs - 3600000));
    var name = 'diana-' + a.y + DianaUtil.pad(a.m) + DianaUtil.pad(a.d) + '-' + b.y + DianaUtil.pad(b.m) + DianaUtil.pad(b.d) + '.csv';
    return { data: { filename: name, rows: rows.length, csv: lines.join('\r\n') + '\r\n' } };
  }

  return { get: get, build: build, exportCsv: exportCsv };
})();
