/**
 * Contribution-gap tests: a household marked moved-out at generation time
 * must never vanish silently from the monthly table.
 *  - GET /contributions reports active households with no bill (`missing`)
 *  - POST /contributions/ensure-bill repairs the gap once (idempotent),
 *    refuses moved-out households, and writes an audit entry
 *  - POST /contributions/generate reports which households it skipped
 *
 * Runs the REAL contributions router with db/auth/audit mocked.
 *
 * Run: node test/contributions-gap.test.js
 */
const assert = require('assert');
const path = require('path');

// ---------------- in-memory fixtures ----------------
let members, contributions, nextId, auditLog;
function reset() {
  members = [
    { id: 1, house_number: '4', household_name: 'The Olukoyas', active: true, monthly_due: 75000 },
    { id: 2, house_number: '5', household_name: 'The Moveds', active: false, monthly_due: 75000 },
    { id: 3, house_number: '6', household_name: 'The Billeds', active: true, monthly_due: 75000 },
  ];
  contributions = [
    { id: 101, member_id: 1, period_year: 2026, period_month: 10, type: 'monthly', amount_due: 75000, amount_paid: 75000 },
    { id: 102, member_id: 3, period_year: 2026, period_month: 11, type: 'monthly', amount_due: 75000, amount_paid: 0 },
  ];
  nextId = 500;
  auditLog = [];
}
reset();

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const hasBill = (memberId, type, y, m) =>
  contributions.some((c) => c.member_id === memberId && c.type === type && c.period_year === y && c.period_month === m);

async function fakeQuery(sql, params = []) {
  const s = norm(sql);

  if (s.startsWith('SELECT c.*, m.household_name')) {
    const [y, m, type] = params;
    const rows = contributions
      .filter((c) => c.period_year === y && c.period_month === m && c.type === type)
      .map((c) => {
        const mem = members.find((x) => x.id === c.member_id) || {};
        return { ...c, household_name: mem.household_name, house_number: mem.house_number, active: mem.active, references: null };
      });
    return { rows };
  }

  if (s.startsWith('SELECT m.id, m.house_number, m.household_name, m.monthly_due FROM members m WHERE m.active = true AND NOT EXISTS')) {
    const [y, m, type] = params;
    const rows = members
      .filter((mem) => mem.active && !hasBill(mem.id, type, y, m))
      .map((mem) => ({ id: mem.id, house_number: mem.house_number, household_name: mem.household_name, monthly_due: mem.monthly_due }));
    return { rows };
  }

  if (s.startsWith('SELECT COUNT(*) as count FROM contributions WHERE type = $1')) {
    const [type, y, m] = params;
    return { rows: [{ count: contributions.filter((c) => c.type === type && c.period_year === y && c.period_month === m).length }] };
  }

  if (s.startsWith('INSERT INTO contributions (member_id, type, period_year, period_month, amount_due) SELECT id,')) {
    const [type, y, m, amount] = params;
    let rowCount = 0;
    for (const mem of members.filter((x) => x.active)) {
      if (hasBill(mem.id, type, y, m)) continue;
      contributions.push({ id: nextId++, member_id: mem.id, period_year: y, period_month: m, type, amount_due: amount > 0 ? amount : mem.monthly_due, amount_paid: 0 });
      rowCount++;
    }
    return { rows: [], rowCount };
  }

  if (s.startsWith('SELECT house_number, household_name FROM members WHERE active = false')) {
    return { rows: members.filter((m) => !m.active).map((m) => ({ house_number: m.house_number, household_name: m.household_name })) };
  }

  if (s.startsWith('SELECT id, household_name, house_number, active FROM members WHERE id = $1')) {
    const mem = members.find((m) => m.id === params[0]);
    return { rows: mem ? [{ ...mem }] : [] };
  }

  if (s.startsWith('INSERT INTO contributions (member_id, type, period_year, period_month, amount_due, amount_paid) SELECT $1,')) {
    const [memberId, type, y, m, amount] = params;
    if (hasBill(memberId, type, y, m)) return { rows: [] };
    const mem = members.find((x) => x.id === memberId);
    const id = nextId++;
    contributions.push({ id, member_id: memberId, period_year: y, period_month: m, type, amount_due: amount > 0 ? amount : mem.monthly_due, amount_paid: 0 });
    return { rows: [{ id }] };
  }

  throw new Error('Unmocked SQL: ' + s);
}

// ---------------- inject mocks ----------------
const dbPath = require.resolve('../src/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { query: fakeQuery }, query: fakeQuery } };
const authPath = require.resolve('../src/auth');
const asStaff = (req, res, next) => { req.user = { id: 5, role: 'admin' }; next(); };
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { authenticate: asStaff, staff: asStaff } };
const auditPath = require.resolve('../src/audit');
require.cache[auditPath] = {
  id: auditPath, filename: auditPath, loaded: true,
  exports: { audit: async (userId, action, table, recordId, oldV, newV) => { auditLog.push({ userId, action, table, recordId, newV }); } },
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
  const get = (p) => fetch(base + p).then((r) => r.json());
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // 1) GET reports the gap: Olukoyas active but unbilled for Nov; Moveds excluded (inactive)
  let list = await get('/?year=2026&month=11&type=monthly');
  check('GET / lists active unbilled households as missing', () => {
    assert.deepStrictEqual(list.missing.map((m) => m.household_name), ['The Olukoyas']);
  });
  check('GET / still returns existing bills for the period', () => {
    assert.deepStrictEqual(list.contributions.map((c) => c.household_name), ['The Billeds']);
  });

  // 2) ensure-bill repairs the gap once, audited
  let fix = await post('/ensure-bill', { member_id: 1, year: 2026, month: 11, type: 'monthly' });
  let fixBody = await fix.json();
  check('ensure-bill creates the missing bill', () => {
    assert.strictEqual(fix.status, 200);
    assert.strictEqual(fixBody.created, true);
    assert.ok(hasBill(1, 'monthly', 2026, 11));
  });
  check('ensure-bill writes a BILL_CREATED_MANUAL audit entry', () => {
    assert.strictEqual(auditLog.filter((a) => a.action === 'BILL_CREATED_MANUAL').length, 1);
  });
  let again = await post('/ensure-bill', { member_id: 1, year: 2026, month: 11, type: 'monthly' });
  let againBody = await again.json();
  check('ensure-bill second call returns existing:true, no duplicate', () => {
    assert.strictEqual(againBody.existing, true);
    assert.strictEqual(contributions.filter((c) => c.member_id === 1 && c.period_year === 2026 && c.period_month === 11).length, 1);
  });
  let moved = await post('/ensure-bill', { member_id: 2, year: 2026, month: 11, type: 'monthly' });
  check('ensure-bill 409 for inactive member', () => assert.strictEqual(moved.status, 409));

  // 3) gap is gone from the listing after repair
  list = await get('/?year=2026&month=11&type=monthly');
  check('missing list empty after repair', () => assert.deepStrictEqual(list.missing, []));

  // 4) generate reports skipped moved-out households
  let gen = await post('/generate', { month: 12, year: 2026, type: 'monthly' });
  let genBody = await gen.json();
  check('generate bills all active households', () => {
    assert.strictEqual(genBody.generated, 2);
    assert.ok(hasBill(1, 'monthly', 2026, 12) && hasBill(3, 'monthly', 2026, 12));
  });
  check('generate reports skipped moved-out households', () => {
    assert.deepStrictEqual(genBody.skipped.map((s) => s.household_name), ['The Moveds']);
  });

  server.close();
  let failed = 0;
  for (const [st, name] of results) {
    if (st === 'FAIL') failed++;
    console.log(st, '-', name);
  }
  console.log(failed ? `\n${failed} FAILURES` : `\nAll ${results.length} contributions-gap tests passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
