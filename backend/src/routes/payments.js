const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const { query, pool } = require('../db');
const { frontendUrl } = require('../frontend-url');
const { findMemberForUser } = require('../member-lookup');

const router = express.Router();

// Pure helper: spread a paid amount over bills, oldest first, never past
// what each bill still owes. Returns the leftovers (overpayment) if any.
function allocateOldestFirst(rows, amount) {
  let remaining = Math.round(Number(amount) * 100) / 100;
  const allocations = [];
  for (const c of rows) {
    if (remaining <= 0.004) break;
    const owed = Number(c.amount_due) - Number(c.amount_paid);
    if (owed <= 0) continue;
    const take = Math.min(remaining, owed);
    allocations.push({
      contrib_id: c.id,
      amount: Math.round(take * 100) / 100,
      year: c.period_year,
      month: c.period_month,
      type: c.type,
    });
    remaining = Math.round((remaining - take) * 100) / 100;
  }
  return { allocations, unallocated: remaining };
}

// Record one online payment across one or more contributions (bulk arrears).
// Idempotent: a reference — or its `-1..-N` split rows — is only booked once,
// so verify + webhook racing (or a page reload) can never double-charge.
async function recordBulkPayment(contributionIds, amountPaid, reference, userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const dup = await client.query(
      `SELECT id FROM payments WHERE reference = $1 OR reference LIKE $2 LIMIT 1`,
      [reference, `${reference}-%`]
    );
    if (dup.rows.length) {
      await client.query('COMMIT');
      return { allocations: [], unallocated: 0, duplicate: true };
    }

    const { rows } = await client.query(
      `SELECT id, period_year, period_month, type::text AS type, amount_due, amount_paid
         FROM contributions WHERE id = ANY($1)
        ORDER BY period_year ASC, period_month ASC`,
      [contributionIds]
    );
    const { allocations, unallocated } = allocateOldestFirst(rows, amountPaid);

    for (let i = 0; i < allocations.length; i++) {
      const a = allocations[i];
      const ref = allocations.length > 1 ? `${reference}-${i + 1}` : reference;
      await client.query(
        `UPDATE contributions SET amount_paid = amount_paid + $1 WHERE id = $2`,
        [a.amount, a.contrib_id]
      );
      await client.query(
        `INSERT INTO payments (contribution_id, amount, method, reference, note, recorded_by)
         VALUES ($1, $2, 'paystack', $3, $4, $5)`,
        [a.contrib_id, a.amount, ref, 'Online payment', userId || null]
      );
    }

    await client.query('COMMIT');
    return { allocations, unallocated, duplicate: false };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Everything below requires a login, except the Paystack webhook (which
// authenticates by HMAC signature instead).
router.use((req, res, next) => {
  if (req.path === '/webhook/paystack') return next();
  const { authenticate } = require('../auth');
  authenticate(req, res, next);
});

// 1. Initialize Payment — single bill (legacy) OR several bills at once
//    (bulk arrears: body carries contribution_ids; the charged total is the
//    sum of what those bills still owe, capped if a smaller amount is sent).
router.post('/initialize', express.json(), async (req, res) => {
  const { contribution_id, contribution_ids, amount, email } = req.body;
  const ids = (Array.isArray(contribution_ids) && contribution_ids.length
    ? contribution_ids.map(Number)
    : [Number(contribution_id)]
  ).filter(Number.isInteger);

  if (!ids.length || !email) return res.status(400).json({ error: 'contribution_id(s) and email are required' });

  try {
    const { rows } = await query(
      `SELECT id, member_id, period_year, period_month, type::text AS type, amount_due, amount_paid
         FROM contributions WHERE id = ANY($1)
        ORDER BY period_year ASC, period_month ASC`,
      [ids]
    );
    if (!rows.length) return res.status(404).json({ error: 'No matching bills found' });

    // Residents may only pay their own household's bills; staff may pay any.
    const isStaff = ['admin', 'treasurer'].includes(req.user && req.user.role);
    if (!isStaff) {
      const me = await findMemberForUser(req.user.id);
      if (!me || rows.some((r) => r.member_id !== me.id)) {
        return res.status(403).json({ error: 'You can only pay bills belonging to your household' });
      }
    }

    const totalOwed = rows.reduce((sum, r) => sum + Math.max(0, Number(r.amount_due) - Number(r.amount_paid)), 0);
    if (totalOwed <= 0) return res.status(400).json({ error: 'Nothing outstanding on these bills' });
    const charge = Math.min(Number(amount) || totalOwed, totalOwed);
    if (!(charge > 0)) return res.status(400).json({ error: 'Invalid amount' });

    const reference = `ESTATE-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    const paystackResponse = await axios.post(
      'https://api.paystack.co/transaction/initialize',
      {
        email,
        amount: Math.round(charge * 100),
        reference,
        callback_url: `${frontendUrl()}/payment-success?reference=${reference}`,
        metadata: {
          contribution_ids: ids,
          contribution_id: ids[0], // legacy fallback for older verify/webhook code
          bulk: ids.length > 1,
          user_id: (req.user && req.user.id) || null,
        },
      },
      { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' }, timeout: 10000 }
    );

    if (!paystackResponse.data.status) throw new Error(paystackResponse.data.message || 'Paystack API error');
    res.json({
      authorization_url: paystackResponse.data.data.authorization_url,
      reference,
      total: charge,
      bills: ids.length,
    });
  } catch (error) {
    console.error('Paystack init failed:', error.response?.data || error.message);
    res.status(500).json({ error: 'Payment initialization failed' });
  }
});

// 2. Verify Payment — allocates the verified amount over the bills named in
//    the transaction metadata (one or many), oldest first. Returns a receipt
//    with the per-bill breakdown.
router.post('/verify', express.json(), async (req, res) => {
  const { reference } = req.body;
  if (!reference) return res.status(400).json({ error: 'Reference required' });

  try {
    const paystackResponse = await axios.get(
      `https://api.paystack.co/transaction/verify/${reference}`,
      { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }, timeout: 10000 }
    );

    const transaction = paystackResponse.data.data;

    if (transaction.status !== 'success') {
      return res.status(400).json({ error: 'Payment not successful', status: transaction.status });
    }

    const meta = transaction.metadata || {};
    const amountPaid = transaction.amount / 100;
    const ids = (Array.isArray(meta.contribution_ids) && meta.contribution_ids.length
      ? meta.contribution_ids.map(Number)
      : [Number(meta.contribution_id)]
    ).filter(Number.isInteger);

    if (!ids.length) return res.status(400).json({ error: 'Missing contribution_id' });

    const result = await recordBulkPayment(ids, amountPaid, reference, meta.user_id);

    const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const contribRes = await query(
      `SELECT c.period_year, c.period_month, c.type::text AS type, m.household_name
         FROM contributions c JOIN members m ON c.id = m.id
        WHERE c.id = ANY($1)
        ORDER BY c.period_year ASC, c.period_month ASC`,
      [ids]
    );
    const first = contribRes.rows[0];
    const last = contribRes.rows[contribRes.rows.length - 1];
    const period = contribRes.rows.length > 1
      ? `${MONTHS[first.period_month - 1]} ${first.period_year} to ${MONTHS[last.period_month - 1]} ${last.period_year} (${contribRes.rows.length} bills)`
      : (first ? `${MONTHS[first.period_month - 1]} ${first.period_year}` : 'Unknown Period');

    res.json({
      success: true,
      duplicate: result.duplicate,
      allocations: result.allocations,
      unallocated: result.unallocated,
      receipt: {
        reference: transaction.reference,
        amount: amountPaid,
        date: transaction.paid_at,
        period,
        type: first ? first.type : 'Monthly',
        household: first ? first.household_name : 'Resident',
      },
    });
  } catch (error) {
    console.error('Verification failed:', error.message);
    res.status(500).json({ error: 'Verification failed' });
  }
});

// 3. Webhook
router.post('/webhook/paystack', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const hash = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(req.body).digest('hex');
    if (hash !== req.headers['x-paystack-signature']) return res.status(401).send('Invalid signature');
    
    const event = JSON.parse(req.body.toString());
    if (event.event === 'charge.success') {
      const meta = event.data.metadata || {};
      const amountPaid = event.data.amount / 100;
      const ids = (Array.isArray(meta.contribution_ids) && meta.contribution_ids.length
        ? meta.contribution_ids.map(Number)
        : [Number(meta.contribution_id)]
      ).filter(Number.isInteger);
      if (ids.length) await recordBulkPayment(ids, amountPaid, event.data.reference, meta.user_id);
    }
    res.status(200).send('Webhook received');
  } catch (err) {
    res.status(500).send('Webhook error');
  }
});

module.exports = router;
module.exports.allocateOldestFirst = allocateOldestFirst;