/**
 * Period-deactivation tests: an occasional activation made by mistake can be
 * undone — but only while no money touches it. Monthly bills are excluded.
 *
 * Runs the REAL contributions router with db/auth/audit mocked.
 *
 * Run: node test/deactivate.test.js
 */
const assert = require('assert');
const path = require('path');

let contributions, payments, auditLog;
function reset() {
  contributions = [
    { id: 31, member_id: 1, period_year: 2026, period_month: 12, type: 'end-of-year', amount_due: 75000, amount_paid: 0 },
    { id: 32, member_id: 2, period_year: 2026, period_month: 12, type: 'end-of-year', amount_due: 75000, amount_paid: 0 },
    { id: 21, member_id: 1, period_year: 2026, period_month: 11, type: 'end-of-year', amount_due: 100000, amount_paid: 100000 },
    { id: 41, member_id: 1, period_year: 2026, period_month: 12, type: 'monthly', amount_due: 75000, amount_paid: 0 },
  ];
  payments = [];
  auditLog = [];
}
reset();

const norm = (s) => s.replace(/\s+/g, ' ').trim();

async function fakeQuery(sql, params = []) {
  const s = norm(sql);

  if (s.startsWith('SELECT COUNT(*)::int AS n FROM contributions c WHERE c.type = $1')) {
    const [type, y, m] = params;
    const n = contributions.filter((c) =>
      c.type === type && c.period_year === y && c.period_month === m &&
      (c.amount_paid > 0 || payments.some((p) => p.contribution_id === c.id))
    ).length;
    return { rows: [{ n }] };
  }

  if (s.startsWith('DELETE FROM contributions WHERE type = $1')) {
    const [type, y, m] = params;
    const before = contributions.length;
    contributions = contributions.filter((c) => !(c.type === type && c.period_year === y && c.period_month === m));
    return { rows: [], rowCount: before - contributions.length };
  }

  throw new Error('Unmocked SQL: ' + s);
}

const dbPath = require.resolve('../src/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { query: fakeQuery }, query: fakeQuery } };
const authPath = require.resolve('../src/auth');
const asStaff = (req, res, next) => { req.user = { id: 5, role: 'admin' }; next(); };
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { authenticate: asStaff, staff: asStaff } };
const auditPath = require.resolve('../src/audit');
require.cache[auditPath] = {
  id: auditPath, filename: auditPath, loaded: true,
  exports: { audit: async (userId, action, table, recordId, oldV, newV) => { auditLog.push({ action, newV }); } },
};

const express = require('express');
const router = require('../src/routes/contributions');
const app = express();
app.use(express.json());
app.use('/contributions', router);

const results = [];
function check(name, fn) {
  try { fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name + ' — ' + e.message]); }
}

(async () => {
  const server = await new Promise((r) => { const sv = app.listen(0, '127.0.0.1', () => r(sv)); });
  const base = `http://127.0.0.1:${server.address().port}/contributions`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  let r = await post('/deactivate', { type: 'monthly', year: 2026, month: 12 });
  check('monthly deactivation refused with 400', () => assert.strictEqual(r.status, 400));

  r = await post('/deactivate', { type: 'end-of-year', month: 12 });
  check('missing year refused with 400', () => assert.strictEqual(r.status, 400));

  r = await post('/deactivate', { type: 'end-of-year', year: 2026, month: 11 });
  check('period with payments recorded refused with 409', () => {
    assert.strictEqual(r.status, 409);
    assert.ok(contributions.some((c) => c.id === 21));
  });

  payments.push({ id: 901, contribution_id: 31, amount: 0 });
  r = await post('/deactivate', { type: 'end-of-year', year: 2026, month: 12 });
  check('period with any payment row refused even at zero amount', () => assert.strictEqual(r.status, 409));
  payments = [];

  r = await post('/deactivate', { type: 'end-of-year', year: 2026, month: 12 });
  const body = await r.json();
  check('clean period deactivates and reports deleted count', () => {
    assert.strictEqual(r.status, 200);
    assert.strictEqual(body.deleted, 2);
    assert.ok(!contributions.some((c) => c.period_month === 12 && c.type === 'end-of-year'));
    assert.ok(contributions.some((c) => c.id === 41)); // monthly untouched
    assert.ok(contributions.some((c) => c.id === 21)); // paid November untouched
  });
  check('deactivation writes a PERIOD_DEACTIVATED audit entry', () => {
    const a = auditLog.find((x) => x.action === 'PERIOD_DEACTIVATED');
    assert.ok(a);
    assert.strictEqual(a.newV.bills_removed, 2);
  });

  server.close();
  let failed = 0;
  for (const [st, name] of results) {
    if (st === 'FAIL') failed++;
    console.log(st, '-', name);
  }
  console.log(failed ? `\n${failed} FAILURES` : `\nAll ${results.length} deactivate tests passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
