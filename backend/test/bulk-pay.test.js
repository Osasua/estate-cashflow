/**
 * Bulk arrears payment tests: one online payment settles several months.
 * Runs the REAL payments router with db/auth/axios/member-lookup mocked.
 *
 * Run: node test/bulk-pay.test.js
 */
const assert = require('assert');

// ---------------- in-memory fixtures ----------------
let state;
function reset() {
  state = {
    contributions: [
      { id: 11, member_id: 7, period_year: 2026, period_month: 6, type: 'monthly', amount_due: 75000, amount_paid: 0 },
      { id: 12, member_id: 7, period_year: 2026, period_month: 7, type: 'monthly', amount_due: 75000, amount_paid: 0 },
      { id: 13, member_id: 7, period_year: 2026, period_month: 8, type: 'monthly', amount_due: 75000, amount_paid: 0 },
      { id: 14, member_id: 7, period_year: 2026, period_month: 9, type: 'monthly', amount_due: 50000, amount_paid: 0 },
      { id: 15, member_id: 7, period_year: 2026, period_month: 10, type: 'monthly', amount_due: 40000, amount_paid: 0 },
      { id: 21, member_id: 99, period_year: 2026, period_month: 6, type: 'monthly', amount_due: 75000, amount_paid: 0 },
    ],
    payments: [],
  };
}
reset();

let currentUser = { id: 5, role: 'member' };
let lastInit = null;
let verifyTxn = null;

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const byIds = (ids) => state.contributions
  .filter((c) => ids.includes(c.id))
  .sort((a, b) => a.period_year - b.period_year || a.period_month - b.period_month);

async function fakeQuery(sql, params = []) {
  const s = norm(sql);

  if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };

  if (s.startsWith('SELECT id, member_id, period_year, period_month, type::text AS type, amount_due, amount_paid FROM contributions WHERE id = ANY($1)'))
    return { rows: byIds(params[0]) };

  if (s.startsWith('SELECT id, period_year, period_month, type::text AS type, amount_due, amount_paid FROM contributions WHERE id = ANY($1)'))
    return { rows: byIds(params[0]) };

  if (s === 'SELECT id FROM payments WHERE reference = $1 OR reference LIKE $2 LIMIT 1')
    return { rows: state.payments.filter((p) => p.reference === params[0] || p.reference.startsWith(params[1].replace('%', ''))).slice(0, 1) };

  if (s === 'UPDATE contributions SET amount_paid = amount_paid + $1 WHERE id = $2') {
    const c = state.contributions.find((x) => x.id === Number(params[1]));
    if (c) c.amount_paid = Math.round((c.amount_paid + Number(params[0])) * 100) / 100;
    return { rows: [], rowCount: c ? 1 : 0 };
  }

  if (s.startsWith('INSERT INTO payments (contribution_id, amount, method, reference, note, recorded_by)')) {
    state.payments.push({ contribution_id: params[0], amount: params[1], method: 'paystack', reference: params[2], note: params[3], recorded_by: params[4] });
    return { rows: [], rowCount: 1 };
  }

  if (s.startsWith('SELECT c.period_year, c.period_month, c.type::text AS type, m.household_name FROM contributions c JOIN members m'))
    return { rows: byIds(params[0]).map((c) => ({ period_year: c.period_year, period_month: c.period_month, type: c.type, household_name: 'The Oladirans' })) };

  throw new Error('Unexpected SQL: ' + s);
}

// ---------------- inject mocks ----------------
const dbPath = require.resolve('../src/db');
const authPath = require.resolve('../src/auth');
const lookupPath = require.resolve('../src/member-lookup');
const axiosPath = require.resolve('axios');

require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query: fakeQuery,
    pool: { connect: async () => ({ query: fakeQuery, release() {} }) },
  },
};
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: {
    authenticate: (req, res, next) => { req.user = currentUser; next(); },
    staff: (req, res, next) => next(),
    sign: () => 'tok', comms: (req, res, next) => next(), facilities: (req, res, next) => next(),
  },
};
require.cache[lookupPath] = {
  id: lookupPath, filename: lookupPath, loaded: true,
  exports: { findMemberForUser: async (uid) => (uid === 5 ? { id: 7, house_number: '11A', household_name: 'The Oladirans' } : null) },
};
require.cache[axiosPath] = {
  id: axiosPath, filename: axiosPath, loaded: true,
  exports: {
    post: async (url, body) => {
      lastInit = body;
      return { data: { status: true, data: { authorization_url: 'https://pay.test/pay', reference: body.reference } } };
    },
    get: async () => ({ data: { data: verifyTxn } }),
  },
};

const express = require('express');
const router = require('../src/routes/payments');
const { allocateOldestFirst } = require('../src/routes/payments');

const app = express();
app.use(express.json());
app.use('/payments', router);

const results = [];
function check(name, fn) {
  try { fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name + ' — ' + e.message]); }
}

(async () => {
  const server = await new Promise((r) => { const sv = app.listen(0, '127.0.0.1', () => r(sv)); });
  const base = `http://127.0.0.1:${server.address().port}/payments`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // 1) pure allocation maths
  check('allocateOldestFirst: settles oldest first, partial last', () => {
    const { allocations, unallocated } = allocateOldestFirst(byIds([11, 12, 13]), 180000);
    assert.deepStrictEqual(allocations.map((a) => a.amount), [75000, 75000, 30000]);
    assert.strictEqual(unallocated, 0);
  });
  check('allocateOldestFirst: overpayment returned as unallocated', () => {
    const { allocations, unallocated } = allocateOldestFirst(byIds([11]), 90000);
    assert.strictEqual(allocations.length, 1);
    assert.strictEqual(unallocated, 15000);
  });
  check('allocateOldestFirst: skips fully paid bills', () => {
    state.contributions.find((c) => c.id === 12).amount_paid = 75000;
    const { allocations } = allocateOldestFirst(byIds([12, 13]), 10000);
    assert.deepStrictEqual(allocations.map((a) => a.contrib_id), [13]);
    state.contributions.find((c) => c.id === 12).amount_paid = 0;
  });

  // 2) initialize: bulk as the resident who owns the bills
  let res = await post('/initialize', { contribution_ids: [11, 12, 13], email: 'r@x.co' });
  let body = await res.json();
  check('initialize bulk → 200 with total & bill count', () => {
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.total, 225000);
    assert.strictEqual(body.bills, 3);
    assert.ok(body.authorization_url);
  });
  check('Paystack charged in kobo with bulk metadata', () => {
    assert.strictEqual(lastInit.amount, 22500000);
    assert.deepStrictEqual(lastInit.metadata.contribution_ids, [11, 12, 13]);
    assert.strictEqual(lastInit.metadata.bulk, true);
  });

  // 3) initialize: resident cannot pay another household's bills
  res = await post('/initialize', { contribution_ids: [21], email: 'r@x.co' });
  check('initialize foreign bills → 403', () => assert.strictEqual(res.status, 403));

  // 4) initialize: smaller amount is capped/allowed (partial arrears payment)
  res = await post('/initialize', { contribution_ids: [11, 12, 13], amount: 100000, email: 'r@x.co' });
  body = await res.json();
  check('initialize honours a smaller requested amount', () => {
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.total, 100000);
    assert.strictEqual(lastInit.amount, 10000000);
  });

  // 5) verify: bulk allocation oldest-first, split references
  verifyTxn = { status: 'success', amount: 22500000, reference: 'REF-1', paid_at: '2026-11-07T10:00:00Z', metadata: { contribution_ids: [11, 12, 13], user_id: 5 } };
  res = await post('/verify', { reference: 'REF-1' });
  body = await res.json();
  check('verify bulk → 200 with 3 allocations', () => {
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.allocations.length, 3);
    assert.strictEqual(body.receipt.amount, 225000);
    assert.match(body.receipt.period, /June 2026/);
    assert.match(body.receipt.period, /\(3 bills\)/);
  });
  check('payment rows written with split references', () => {
    const refs = state.payments.map((p) => p.reference);
    assert.deepStrictEqual(refs, ['REF-1-1', 'REF-1-2', 'REF-1-3']);
  });
  check('contributions marked paid in full', () => {
    for (const id of [11, 12, 13]) {
      assert.strictEqual(state.contributions.find((c) => c.id === id).amount_paid, 75000);
    }
  });

  // 6) idempotency: verify again (reload / webhook race) books nothing twice
  const before = state.payments.length;
  res = await post('/verify', { reference: 'REF-1' });
  body = await res.json();
  check('repeat verify → duplicate flag, no new payments', () => {
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.duplicate, true);
    assert.strictEqual(state.payments.length, before);
  });

  // 7) legacy single-bill metadata still works
  verifyTxn = { status: 'success', amount: 5000000, reference: 'REF-2', paid_at: '2026-11-07T11:00:00Z', metadata: { contribution_id: 14, user_id: 5 } };
  res = await post('/verify', { reference: 'REF-2' });
  body = await res.json();
  check('legacy single contribution_id metadata still records', () => {
    assert.strictEqual(res.status, 200);
    assert.strictEqual(state.payments[state.payments.length - 1].reference, 'REF-2');
    assert.strictEqual(state.contributions.find((c) => c.id === 14).amount_paid, 50000);
    assert.match(body.receipt.period, /September 2026/);
  });

  // 8) partial payment leaves the remainder outstanding
  verifyTxn = { status: 'success', amount: 2500000, reference: 'REF-3', paid_at: '2026-11-07T12:00:00Z', metadata: { contribution_ids: [15], user_id: 5 } };
  res = await post('/verify', { reference: 'REF-3' });
  check('partial pay leaves remainder outstanding', () => {
    const c = state.contributions.find((c) => c.id === 15);
    assert.strictEqual(c.amount_paid, 25000);
    assert.strictEqual(c.amount_due - c.amount_paid, 15000);
  });

  server.close();
  let failed = 0;
  for (const [st, name] of results) {
    if (st === 'FAIL') failed++;
    console.log(`${st === 'PASS' ? '✅' : '❌'} ${st}  ${name}`);
  }
  console.log(failed ? `\n${failed} test(s) failed` : '\nAll bulk-payment tests passed.');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Harness error:', e); process.exit(1); });
