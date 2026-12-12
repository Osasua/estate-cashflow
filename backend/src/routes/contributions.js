// backend/src/routes/contributions.js
require('dns').setDefaultResultOrder('ipv4first'); // ✅ Fix for Render IPv6 timeout

const express = require('express');
const { frontendUrl } = require('../frontend-url');
const { pool, query } = require('../db');
const { authenticate, staff } = require('../auth');
const { audit } = require('../audit');
const Paystack = require('paystack');
// ✅ nodemailer removed - switching to Brevo HTTP API

// Initialize Paystack with secret key from environment variables
const paystack = new Paystack(process.env.PAYSTACK_SECRET_KEY);

const router = express.Router();
router.use(authenticate);

const statusOf = (r) => {
  const paid = Number(r.amount_paid || 0);
  const due = Number(r.amount_due || 0);
  if (due > 0 && paid >= due) return 'paid';
  if (paid > 0) return 'partial';
  return 'pending';
};

// GET contributions
router.get('/', async (req, res) => {
  const year = +req.query.year || new Date().getFullYear();
  const month = +req.query.month || new Date().getMonth() + 1;
  const type = req.query.type || 'monthly';

  try {
    const { rows } = await query(
      `SELECT c.*, m.household_name, m.house_number, m.active,
              COALESCE(c.note, (SELECT string_agg(reference, ', ' ORDER BY id) 
                 FROM payments WHERE contribution_id = c.id)) AS references
         FROM contributions c JOIN members m ON m.id = c.member_id
        WHERE c.period_year = $1 AND c.period_month = $2 AND c.type = $3
        ORDER BY 
          CAST(regexp_replace(m.house_number, '[^0-9]', '', 'g') AS INTEGER),
          m.house_number`,
      [year, month, type]
    );
    // Active households with no bill for this period yet. A silent gap is
    // exactly how a household "disappears" from the monthly table (e.g. it
    // was marked moved-out when the period was generated, and reactivating
    // later does not back-fill). Surface them for one-click repair.
    const { rows: missing } = await query(
      `SELECT m.id, m.house_number, m.household_name, m.monthly_due
         FROM members m
        WHERE m.active = true
          AND NOT EXISTS (
                SELECT 1 FROM contributions c
                 WHERE c.member_id = m.id
                   AND c.type = $3
                   AND c.period_year = $1
                   AND c.period_month = $2)
        ORDER BY CAST(regexp_replace(m.house_number, '[^0-9]', '', 'g') AS INTEGER),
                 m.house_number`,
      [year, month, type]
    );

    res.json({
      month, year, type,
      contributions: rows.map((r) => ({ ...r, status: statusOf(r) })),
      missing: missing.map((m) => ({ ...m, monthly_due: parseFloat(m.monthly_due) || 0 })),
    });
  } catch (err) {
    console.error('GET contributions error:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET occasional contribution activation period
router.get('/activation-period', async (req, res) => {
  const type = req.query.type;
  if (!type) return res.status(400).json({ error: 'Type required' });

  try {
    const { rows } = await query(
      `SELECT DISTINCT period_year, period_month 
         FROM contributions 
        WHERE type = $1 
        ORDER BY period_year DESC, period_month DESC 
        LIMIT 1`,
      [type]
    );
    res.json(rows[0] || null);
  } catch (err) {
    console.error('GET activation period error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST generate bills
router.post('/generate', staff, async (req, res) => {
  const { month, year, type = 'monthly', amount } = req.body || {};
  if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2100))
    return res.status(400).json({ error: 'Valid month (1-12) and year are required' });

  try {
    if (type !== 'monthly') {
      const { rows: existing } = await query(
        `SELECT COUNT(*) as count FROM contributions WHERE type = $1 AND period_year = $2 AND period_month = $3`,
        [type, year, month]
      );
      
      if (existing[0].count > 0) {
        return res.status(409).json({ 
          error: `${type} contribution already activated for ${month}/${year}. Use Edit to modify amounts.` 
        });
      }
    }

    const { rowCount: generated } = await query(
      `INSERT INTO contributions (member_id, type, period_year, period_month, amount_due)
         SELECT id, $1, $2, $3, CASE WHEN $4 > 0 THEN $4 ELSE monthly_due END FROM members WHERE active = true
       ON CONFLICT (member_id, type, period_year, period_month) DO NOTHING`,
      [type, year, month, Number(amount) || 0]
    );
    
    // Households marked moved-out at generation time receive no bill, and a
    // period activates only once — report the skip so it is never silent.
    const { rows: skipped } = await query(
      `SELECT house_number, household_name FROM members
        WHERE active = false
        ORDER BY CAST(regexp_replace(house_number, '[^0-9]', '', 'g') AS INTEGER), house_number`
    );
    console.log(`✅ Generated ${generated} bills for ${type} ${month}/${year}`);
    res.json({ generated, skipped });
  } catch (err) {
    console.error('❌ Generate bills failed:', err);
    if (err.message.includes('invalid input value for enum')) {
      return res.status(400).json({ error: `Type '${type}' not allowed.` });
    }
    res.status(500).json({ error: err.message });
  }
});

// POST ensure-bill: create ONE missing bill for an ACTIVE household.
// Repair path for the gap case: a period generated while the household was
// marked moved-out never received its bill (generate only bills active
// households, and a period activates once), so reactivating later leaves a
// hole in the monthly table. Idempotent via the period unique constraint.
router.post('/ensure-bill', staff, async (req, res) => {
  const { member_id, year, month, type = 'monthly', amount } = req.body || {};
  const y = +year, mo = +month;
  if (!member_id || !(mo >= 1 && mo <= 12) || !(y >= 2000 && y <= 2100)) {
    return res.status(400).json({ error: 'member_id, year and month (1-12) are required' });
  }
  try {
    const { rows } = await query(
      'SELECT id, household_name, house_number, active FROM members WHERE id = $1',
      [member_id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Household not found' });
    if (!rows[0].active) {
      return res.status(409).json({ error: 'Household is marked moved out; reactivate it before creating bills.' });
    }
    const ins = await query(
      `INSERT INTO contributions (member_id, type, period_year, period_month, amount_due, amount_paid)
       SELECT $1, $2, $3, $4, CASE WHEN $5 > 0 THEN $5 ELSE monthly_due END, 0
         FROM members WHERE id = $1
       ON CONFLICT (member_id, type, period_year, period_month) DO NOTHING
       RETURNING id`,
      [member_id, type, y, mo, Number(amount) || 0]
    );
    if (!ins.rows.length) return res.json({ existing: true });
    await audit(req.user.id, 'BILL_CREATED_MANUAL', 'contributions', ins.rows[0].id, null,
      { member_id, type, period_year: y, period_month: mo, household: rows[0].household_name });
    res.json({ created: true, id: ins.rows[0].id });
  } catch (err) {
    console.error('ensure-bill error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST deactivate: undo a mistaken OCCASIONAL activation (float, projects,
// end-of-year, welfare). Deletes the period's bills — but ONLY while nothing
// has been paid against them: once money is recorded the period is financial
// history and must be corrected by editing, never by deletion. Monthly bills
// are never deletable through this path. Audited.
router.post('/deactivate', staff, async (req, res) => {
  const { type, year, month } = req.body || {};
  const y = +year, mo = +month;
  if (!type || !(mo >= 1 && mo <= 12) || !(y >= 2000 && y <= 2100)) {
    return res.status(400).json({ error: 'type, year and month (1-12) are required' });
  }
  if (type === 'monthly') {
    return res.status(400).json({ error: 'Monthly bills cannot be deactivated; edit individual contributions instead.' });
  }
  try {
    const { rows: paid } = await query(
      `SELECT COUNT(*)::int AS n FROM contributions c
        WHERE c.type = $1 AND c.period_year = $2 AND c.period_month = $3
          AND (c.amount_paid > 0
               OR EXISTS (SELECT 1 FROM payments p WHERE p.contribution_id = c.id))`,
      [type, y, mo]
    );
    if ((paid[0]?.n || 0) > 0) {
      return res.status(409).json({
        error: 'Payments are recorded against this period. Deactivation would destroy financial history; edit or delete the individual payments instead.',
      });
    }
    const del = await query(
      'DELETE FROM contributions WHERE type = $1 AND period_year = $2 AND period_month = $3',
      [type, y, mo]
    );
    await audit(req.user.id, 'PERIOD_DEACTIVATED', 'contributions', null, null,
      { type, period_year: y, period_month: mo, bills_removed: del.rowCount });
    res.json({ deleted: del.rowCount });
  } catch (err) {
    console.error('deactivate error:', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT edit contribution (WITH CARRY FORWARD LOGIC)
router.put('/:id', staff, async (req, res) => {
  try {
    const { amount_due, amount_paid, note } = req.body || {};
    
    const newDue = amount_due !== undefined ? Number(amount_due) : null;
    const newPaid = amount_paid !== undefined ? Number(amount_paid) : null;
    
    if (newDue !== null && newDue < 0) return res.status(400).json({ error: 'Amount due cannot be negative' });
    if (newPaid !== null && newPaid < 0) return res.status(400).json({ error: 'Amount paid cannot be negative' });

    let current = null;
    if (newPaid !== null) {
      const cur = await query(
        `SELECT member_id, type, period_year, period_month, amount_due, amount_paid FROM contributions WHERE id = $1`,
        [req.params.id]
      );
      current = cur.rows[0] || null;

      if (current) {
        const effectiveDue = newDue !== null ? newDue : current.amount_due;
        const overpayment = newPaid - effectiveDue;

        if (overpayment > 0 && current.type === 'monthly') {
          let nextMonth = current.period_month + 1;
          let nextYear = current.period_year;
          if (nextMonth > 12) { nextMonth = 1; nextYear++; }

          await query(
            `INSERT INTO contributions (member_id, type, period_year, period_month, amount_due, amount_paid)
             VALUES ($1, $2, $3, $4, $5, 0)
             ON CONFLICT (member_id, type, period_year, period_month) DO NOTHING`,
            [current.member_id, current.type, nextYear, nextMonth, current.amount_due]
          );

          await query(
            `UPDATE contributions 
             SET amount_paid = amount_paid + $1 
             WHERE member_id = $2 AND type = $3 AND period_year = $4 AND period_month = $5`,
            [overpayment, current.member_id, current.type, nextYear, nextMonth]
          );
          
          console.log(`💰 Carried forward ₦${overpayment.toLocaleString()} from ${current.period_month}/${current.period_year} to ${nextMonth}/${nextYear}`);
        }
      }
    }

    const { rows } = await query(
      `UPDATE contributions SET 
         amount_due = COALESCE($2, amount_due),
         amount_paid = COALESCE($3, amount_paid),
         note = COALESCE($4, note)
       WHERE id = $1 RETURNING *`,
      [req.params.id, newDue, newPaid, note !== undefined ? note : null]
    );
    
    if (rows.length === 0) return res.status(404).json({ error: 'Contribution not found' });

    // Audit guardrail: whenever a bill's paid amount is edited by hand, write a
    // matching payment-ledger row for the difference (negative for reductions)
    // so the payments book can never silently drift from the bill book again.
    if (newPaid !== null && current && Number(current.amount_paid) !== newPaid) {
      await query(
        `INSERT INTO payments (contribution_id, amount, method, reference, note, recorded_by)
         VALUES ($1, $2, 'adjustment', $3, $4, $5)`,
        [
          req.params.id,
          newPaid - Number(current.amount_paid),
          `BILL-EDIT-${req.params.id}-${Date.now()}`,
          'Auto-recorded bill-edit adjustment',
          req.user.id,
        ]
      );
    }

    res.json({ 
      contribution: { ...rows[0], status: statusOf(rows[0]) },
      message: 'Contribution updated successfully'
    });
  } catch (err) {
    console.error('PUT contribution error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST record manual payment (staff only)
router.post('/payments', staff, async (req, res) => {
  const { member_id, month, year, type = 'monthly', amount, method = 'cash', reference, note } = req.body || {};
  const amt = Number(amount);
  if (!member_id || !(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2100) || !(amt > 0))
    return res.status(400).json({ error: 'member_id, month, year and a positive amount are required' });
  
  if (reference) {
    const existing = await query('SELECT id FROM payments WHERE reference = $1', [reference]);
    if (existing.rows[0]) return res.status(409).json({ error: 'Duplicate payment reference' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: [member] } = await client.query(
      'SELECT id, monthly_due, email, household_name FROM members WHERE id = $1 AND active = true',
      [member_id]
    );
    if (!member) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot record payment for an inactive member.' });
    }

    const monthlyDue = Number(member.monthly_due || 0);
    let remaining = amt;
    const allocations = []; 

    // 1. Clear Previous-Year Arrears
    const { rows: [arrearsRow] } = await client.query(
      `SELECT id, period_year, period_month, amount_due, amount_paid FROM contributions WHERE member_id = $1 AND type = 'arrears'`,
      [member_id]
    );
    if (arrearsRow && remaining > 0) {
      const owed = Number(arrearsRow.amount_due) - Number(arrearsRow.amount_paid);
      if (owed > 0) {
        const allocate = Math.min(remaining, owed);
        allocations.push({ contrib_id: arrearsRow.id, amount: allocate, year: arrearsRow.period_year, month: arrearsRow.period_month, type: 'arrears' });
        remaining -= allocate;
      }
    }

    // 2. Allocate to oldest unpaid months
    const { rows: existingContribs } = await client.query(
      `SELECT id, period_year, period_month, amount_due, amount_paid FROM contributions WHERE member_id = $1 AND type = $2 ORDER BY period_year ASC, period_month ASC`,
      [member_id, type]
    );
    for (const c of existingContribs) {
      if (remaining <= 0) break;
      const owed = Number(c.amount_due) - Number(c.amount_paid);
      if (owed > 0) {
        const allocate = Math.min(remaining, owed);
        allocations.push({ contrib_id: c.id, amount: allocate, year: c.period_year, month: c.period_month, type });
        remaining -= allocate;
      }
    }

    // 3. Future months (Monthly only)
    if (remaining > 0 && type === 'monthly') {
      let anchorDate = new Date(year, month - 1, 1);
      const today = new Date(); today.setDate(1);
      if (anchorDate < today) anchorDate = today;

      let monthsAhead = 0;
      while (remaining > 0 && monthsAhead < 24) {
        const fYear = anchorDate.getFullYear();
        const fMonth = anchorDate.getMonth() + 1;

        await client.query(
          `INSERT INTO contributions (member_id, type, period_year, period_month, amount_due, amount_paid)
             VALUES ($1, $2, $3, $4, $5, 0)
           ON CONFLICT (member_id, type, period_year, period_month) DO NOTHING`,
          [member_id, type, fYear, fMonth, monthlyDue]
        );

        const { rows: [fc] } = await client.query(
          `SELECT id, amount_due, amount_paid FROM contributions
             WHERE member_id = $1 AND type = $2 AND period_year = $3 AND period_month = $4`,
          [member_id, type, fYear, fMonth]
        );

        if (fc) {
          const owed = Number(fc.amount_due) - Number(fc.amount_paid);
          if (owed > 0) {
            const allocate = Math.min(remaining, owed);
            allocations.push({ contrib_id: fc.id, amount: allocate, year: fYear, month: fMonth, type });
            remaining -= allocate;
          }
        }
        anchorDate.setMonth(anchorDate.getMonth() + 1);
        monthsAhead++;
      }
    }

    // 4. Fallback (Prevent overpayment bug)
    if (allocations.length === 0 && remaining > 0) {
      await client.query(
        `INSERT INTO contributions (member_id, type, period_year, period_month, amount_due, amount_paid)
           VALUES ($1, $2, $3, $4, $5, 0)
         ON CONFLICT (member_id, type, period_year, period_month) DO NOTHING`,
        [member_id, type, year, month, monthlyDue]
      );
      const { rows: [fallback] } = await client.query(
        `SELECT id, amount_due, amount_paid FROM contributions WHERE member_id = $1 AND type = $2 AND period_year = $3 AND period_month = $4`,
        [member_id, type, year, month]
      );
      
      if (fallback) {
        const owed = Number(fallback.amount_due) - Number(fallback.amount_paid);
        const maxAllowed = owed > 0 ? owed : Number(fallback.amount_due);
        const allocate = Math.min(remaining, maxAllowed);
        
        allocations.push({ contrib_id: fallback.id, amount: allocate, year, month, type });
        remaining -= allocate;
      }
    }

    // 5. Update and insert records
    const baseRef = reference || `MANUAL-${Date.now().toString().slice(-8)}-${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
    for (let i = 0; i < allocations.length; i++) {
      const alloc = allocations[i];
      const allocRef = allocations.length > 1 ? `${baseRef}-${i + 1}` : baseRef;
      
      await client.query(
        `UPDATE contributions SET amount_paid = amount_paid + $1 WHERE id = $2`,
        [alloc.amount, alloc.contrib_id]
      );

      await client.query(
        `INSERT INTO payments (contribution_id, amount, method, reference, note, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [alloc.contrib_id, alloc.amount, method, allocRef, note || null, req.user.id]
      );
    }

    await client.query('COMMIT');

    // ✅ Trigger email asynchronously
    if (member.email) {
      sendPaymentReceiptEmail(member.email, member.household_name, amt, baseRef, allocations, method).catch(err => 
        console.error('❌ Failed to send payment receipt email:', err)
      );
    }

    let message = `Payment of ₦${amt.toLocaleString()} allocated successfully.`;
    if (remaining > 0) {
      message += ` ⚠️ Note: ₦${remaining.toLocaleString()} was NOT allocated as it exceeds all known dues.`;
    }

    res.status(201).json({ 
      success: true,
      message,
      reference: baseRef,
      allocations,
      credit_balance: remaining
    });

  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Payment error:', e);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

// POST initialize Paystack payment
router.post('/payments/initialize', async (req, res) => {
  const { member_id, amount, email, reference } = req.body;
  
  if (!member_id || !amount || !email) {
    return res.status(400).json({ error: 'member_id, amount, and email are required' });
  }

  try {
    const isStaff = req.user?.role === 'treasurer' || req.user?.role === 'admin';
    const isSelf = String(req.user?.id) === String(member_id);
    
    if (!isStaff && !isSelf) {
      return res.status(403).json({ error: 'Unauthorized to initiate payment for this member' });
    }

    const { rows: [member] } = await query(
      'SELECT id, household_name, house_number FROM members WHERE id = $1 AND active = true',
      [member_id]
    );
    
    if (!member) {
      return res.status(404).json({ error: 'Active member not found' });
    }

    const response = await paystack.transaction.initialize({
      email: email,
      amount: Math.round(amount * 100),
      reference: reference || `ESTATE-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      metadata: {
        member_id: member_id,
        household_name: member.household_name,
        custom_fields: [
          {
            display_name: "House Number",
            variable_name: "house_number",
            value: member.house_number || "N/A"
          }
        ]
      },
      callback_url: `${frontendUrl()}/my-account?payment=success`,
      channels: ['card', 'bank_transfer', 'ussd']
    });

    res.json({
      authorization_url: response.data.authorization_url,
      access_code: response.data.access_code,
      reference: response.data.reference
    });

  } catch (err) {
    console.error('Paystack initialization error:', err);
    res.status(500).json({ error: 'Failed to initialize payment: ' + err.message });
  }
});

// ✅ PERMANENT FIX: Uses Brevo HTTP API instead of unreliable SMTP
async function sendPaymentReceiptEmail(email, householdName, amount, reference, allocations, method) {
  const BREVO_API_KEY = process.env.BREVO_API_KEY;
  
  if (!BREVO_API_KEY) {
    console.error('❌ BREVO_API_KEY is missing in environment variables');
    return;
  }

  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const allocationRows = allocations.map(alloc => `
    <tr>
      <td style="padding: 8px; border-bottom: 1px solid #e5e7eb;">${MONTHS[alloc.month - 1]} ${alloc.year} (${alloc.type})</td>
      <td style="padding: 8px; border-bottom: 1px solid #e5e7eb; text-align: right;">₦${Number(alloc.amount).toLocaleString()}</td>
    </tr>
  `).join('');

  // ⚠️ CRITICAL: Replace 'your-verified-email@domain.com' with the EXACT email address you verified in Brevo!
  const senderEmail = process.env.SMTP_FROM_EMAIL || 'osasua@gmail.com'; 
  const senderName = process.env.SMTP_FROM_NAME || 'Estate Management';

  const emailData = {
    sender: { 
      name: senderName,
      email: senderEmail
    },
    to: [{ email: email, name: householdName }],
    subject: `Payment Receipt - Reference: ${reference}`,
    htmlContent: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e5e7eb; border-radius: 8px;">
        <h2 style="color: #166534; text-align: center;">Payment Received</h2>
        <p>Dear <strong>${householdName}</strong>,</p>
        <p>Thank you for your payment. We have successfully recorded your contribution.</p>
        
        <div style="background: #f9fafb; padding: 16px; border-radius: 8px; margin: 20px 0;">
          <p style="margin: 4px 0;"><strong>Reference:</strong> ${reference}</p>
          <p style="margin: 4px 0;"><strong>Total Amount:</strong> ₦${Number(amount).toLocaleString()}</p>
          <p style="margin: 4px 0;"><strong>Method:</strong> ${method.charAt(0).toUpperCase() + method.slice(1)}</p>
          <p style="margin: 4px 0;"><strong>Date:</strong> ${new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })}</p>
        </div>

        <h3 style="font-size: 16px; margin-bottom: 12px; color: #374151;">Allocation Breakdown:</h3>
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <thead>
            <tr style="background: #f3f4f6;">
              <th style="padding: 8px; text-align: left; color: #6b7280;">Period / Type</th>
              <th style="padding: 8px; text-align: right; color: #6b7280;">Amount Applied</th>
            </tr>
          </thead>
          <tbody>${allocationRows}</tbody>
        </table>

        <p style="margin-top: 24px; color: #6b7280; font-size: 14px; text-align: center;">
          If you have any questions, please contact the estate management office.
        </p>
      </div>
    `
  };

  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'api-key': BREVO_API_KEY
      },
      body: JSON.stringify(emailData)
    });

    if (response.ok) {
      console.log('✅ Email sent successfully via Brevo API to:', email);
    } else {
      const errorData = await response.json();
      console.error('❌ Brevo API Error:', errorData);
    }
  } catch (error) {
    console.error('❌ Network error sending email:', error.message);
  }
}

module.exports = router;