import React, { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { naira } from '../format';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
  PieChart, Pie, Cell, LineChart, Line, Legend, AreaChart, Area,
} from 'recharts';
import Skeleton from '../components/Skeleton';

const COLORS = ['#6366f1', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#a855f7', '#64748b', '#84cc16', '#ec4899', '#14b8a6'];

function KPICard({ title, value, subtitle, color, icon }) {
  const colorMap = {
    indigo: { bg: '#eef2ff', text: '#4f46e5' },
    emerald: { bg: '#ecfdf5', text: '#059669' },
    rose: { bg: '#fff1f2', text: '#e11d48' },
    violet: { bg: '#f5f3ff', text: '#7c3aed' },
  };
  const c = colorMap[color] || colorMap.indigo;

  return (
    <div style={{
      background: '#fff',
      borderRadius: '16px',
      padding: '24px',
      border: '1px solid #e5e7eb',
      borderLeft: `4px solid ${c.text}`,
      boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
      position: 'relative',
      overflow: 'hidden'
    }}>
      <div style={{
        position: 'absolute',
        top: 0,
        right: 0,
        width: '120px',
        height: '120px',
        background: `radial-gradient(circle at top right, ${c.bg} 0%, transparent 70%)`,
        opacity: 0.6
      }} />
      <div style={{ position: 'relative', zIndex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
          <span style={{ fontSize: '0.75rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</span>
          <div style={{
            width: '36px',
            height: '36px',
            borderRadius: '8px',
            background: c.bg,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '1.1rem'
          }}>{icon}</div>
        </div>
        <div style={{ fontSize: '2rem', fontWeight: '700', color: '#111827', lineHeight: 1.1, marginBottom: '6px' }}>{value}</div>
        {subtitle && <div style={{ fontSize: '0.8rem', color: '#9ca3af' }}>{subtitle}</div>}
      </div>
    </div>
  );
}

function ChartPanel({ title, subtitle, children }) {
  return (
    <div style={{
      background: '#fff',
      borderRadius: '16px',
      border: '1px solid #e5e7eb',
      padding: '24px',
      boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
    }}>
      <div style={{ marginBottom: '20px' }}>
        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '600', color: '#111827' }}>{title}</h3>
        {subtitle && <p style={{ margin: '4px 0 0 0', fontSize: '0.85rem', color: '#6b7280' }}>{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

const FUND_TYPES = [
  { key: 'monthly', label: 'Monthly' },
  { key: 'float', label: 'Float' },
  { key: 'projects', label: 'Projects' },
  { key: 'end-of-year', label: 'End of Year' },
  { key: 'welfare', label: 'Welfare' },
];
const FUND_LABEL = FUND_TYPES.reduce((m, t) => ({ ...m, [t.key]: t.label }), {});

export default function Reports() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  // The date pickers edit DRAFTS; the report refetches only when the user
  // commits them with "Apply dates" (or Enter). A native date input fires a
  // change event on every segment click (day, month, year), so refetching on
  // each change both hammered the API and unmounted the picker mid-selection.
  const [draftStart, setDraftStart] = useState('');
  const [draftEnd, setDraftEnd] = useState('');
  const [dateHint, setDateHint] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedFund, setSelectedFund] = useState('');
  const [showOpeningBalanceForm, setShowOpeningBalanceForm] = useState(false);
  const [newOpeningBalance, setNewOpeningBalance] = useState('');
  const [newEffectiveDate, setNewEffectiveDate] = useState('2026-01-01');
  const [newNotes, setNewNotes] = useState('');
  const [openings, setOpenings] = useState(null); // per-fund manual openings
  const [formFund, setFormFund] = useState('estate');
  const [cve, setCve] = useState(null); // collections vs expenses, by month

  const loadOpenings = async () => {
    try {
      const r = await api('/reports/opening-balances');
      setOpenings(r.funds || []);
    } catch {
      setOpenings(null); // e.g. read-only role: hide the panel
    }
  };

  const handleSaveOpeningBalance = async () => {
    if (!newOpeningBalance) {
      alert('Please enter an amount');
      return;
    }
    try {
      await api('/reports/opening-balance', {
        method: 'POST',
        body: {
          amount: parseFloat(newOpeningBalance),
          effective_date: newEffectiveDate,
          notes: newNotes,
          fund: formFund
        }
      });
      alert('✅ Opening balance updated successfully!');
      setShowOpeningBalanceForm(false);
      setNewOpeningBalance('');
      setNewNotes('');
      loadOpenings();
      loadData(); // Refresh data
    } catch (err) {
      alert('❌ Error: ' + err.message);
    }
  };

  const startEditOpening = (o) => {
    setFormFund(o.fund);
    setNewOpeningBalance(String(o.opening_balance));
    setNewEffectiveDate(o.effective_date || '2026-01-01');
    setNewNotes(o.notes || '');
    setShowOpeningBalanceForm(true);
  };

  const handleDeleteOpening = async (o) => {
    const ok = window.confirm(
      `Delete the ${o.label} opening balance of ${naira(o.opening_balance)}?\n\n` +
      `That fund will then start from ₦0.00 brought forward. You can always re-enter it later.`
    );
    if (!ok) return;
    try {
      await api(`/reports/opening-balance/${o.fund}`, { method: 'DELETE' });
      alert('✅ Opening balance deleted.');
      loadOpenings();
      loadData(); // Refresh data
    } catch (err) {
      alert('❌ Error: ' + err.message);
    }
  };

  useEffect(() => { loadOpenings(); }, []);

  useEffect(() => {
    const now = new Date();
    const firstDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const lastDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()}`;
    setStartDate(firstDay);
    setEndDate(lastDay);
    setDraftStart(firstDay);
    setDraftEnd(lastDay);
  }, []);

  useEffect(() => {
    if (startDate && endDate) loadData();
  }, [startDate, endDate, selectedCategory, selectedFund]);

  // Commit the drafted date range. Validates first; an invalid range shows a
  // hint and fetches nothing.
  const applyDates = () => {
    if (!draftStart || !draftEnd) { setDateHint('Both dates are required.'); return; }
    if (draftStart > draftEnd) { setDateHint('Start date must be on or before the end date.'); return; }
    setDateHint('');
    setStartDate(draftStart);
    setEndDate(draftEnd);
  };
  const datesPending = draftStart !== startDate || draftEnd !== endDate;

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ startDate, endDate });
      if (selectedCategory) params.append('category_id', selectedCategory);
      if (selectedFund) params.append('type', selectedFund);
      const res = await api(`/reports/summary?${params.toString()}`);
      setData(res);
      // Collections vs expenses for the year of the selected start date
      const yr = (startDate || '').slice(0, 4);
      if (yr) {
        const q = `/reports/collections-vs-expenses?year=${yr}${selectedFund ? `&type=${selectedFund}` : ''}`;
        api(q).then(setCve).catch(() => setCve(null));
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const CustomTooltip = ({ active, payload, label }) => {
    if (active && payload && payload.length) {
      return (
        <div style={{
          background: 'white',
          padding: '12px 16px',
          border: '1px solid #e5e7eb',
          borderRadius: '10px',
          boxShadow: '0 10px 25px rgba(0,0,0,0.1)',
          fontSize: '0.85rem'
        }}>
          <p style={{ margin: '0 0 8px 0', fontWeight: '600', color: '#111827' }}>{label}</p>
          {payload.map((entry, index) => (
            <div key={index} style={{ display: 'flex', justifyContent: 'space-between', gap: '20px', margin: '4px 0' }}>
              <span style={{ color: '#6b7280', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: entry.color }}></span>
                {entry.name}
              </span>
              <span style={{ fontWeight: '600', color: '#111827' }}>{naira(entry.value)}</span>
            </div>
          ))}
        </div>
      );
    }
    return null;
  };

  // Hard stops only before the FIRST successful load. While refetching, the
  // previous report stays on screen (dimmed, with an "Updating report…" pill)
  // and — critically — the filter card stays mounted, so a date picker can
  // never vanish mid-selection the way an early return would cause.
  if (error && !data) return <div style={{ padding: '40px', color: '#ef4444', textAlign: 'center' }}><h2>Error</h2><p>{error}</p></div>;
  if (!data) return <div style={{ padding: '40px' }}><Skeleton height="40px" width="300px" style={{ marginBottom: '24px' }} /><div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '20px' }}>{[1,2,3,4].map(i => <Skeleton key={i} height="140px" width="100%" />)}</div></div>;

  const { kpis, expense_breakdown, daily_trend, top_expenses, categories, filters } = data;

  // Calculate total for percentages
  const breakdownTotal = expense_breakdown.reduce((sum, item) => sum + item.total, 0);

  return (
    <div style={{ maxWidth: '1400px', margin: '0 auto', padding: '32px 24px' }}>
      {/* Header */}
      <div style={{ marginBottom: '32px' }}>
        <h1 style={{ margin: '0 0 8px 0', fontSize: '2rem', fontWeight: '700', color: '#111827', letterSpacing: '-0.02em' }}>
          Reports & Analytics
        </h1>
        <p style={{ margin: 0, color: '#6b7280', fontSize: '1.05rem' }}>
          Comprehensive financial insights and expense tracking
        </p>
      </div>

            {/* Filters */}
      <div style={{
        background: '#fff',
        borderRadius: '16px',
        border: '2px solid #e5e7eb',
        borderTop: `4px solid #6366f1`,
        padding: '24px',
        marginBottom: '24px',
        boxShadow: '0 2px 8px rgba(99, 102, 241, 0.08)'
      }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '20px', alignItems: 'end' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.8rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Start Date</label>
            <input
              type="date"
              value={draftStart}
              onChange={(e) => setDraftStart(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') applyDates(); }}
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.8rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>End Date</label>
            <input
              type="date"
              value={draftEnd}
              onChange={(e) => setDraftEnd(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') applyDates(); }}
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.8rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Category Filter</label>
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
            >
              <option value="">All Categories</option>
              {categories.map(cat => (
                <option key={cat.id} value={cat.id}>{cat.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.8rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Fund Filter</label>
            <select
              value={selectedFund}
              onChange={(e) => setSelectedFund(e.target.value)}
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #d1d5db', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
            >
              <option value="">All Funds</option>
              {FUND_TYPES.map(f => (
                <option key={f.key} value={f.key}>{f.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.8rem', fontWeight: '600', color: 'transparent', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Apply</label>
            <button
              onClick={applyDates}
              disabled={!datesPending}
              title={datesPending ? 'Load the report for the drafted date range' : 'Change a date above to enable'}
              style={{
                width: '100%', padding: '10px 12px', borderRadius: '8px', fontSize: '0.9rem', fontWeight: '600',
                border: 'none', cursor: datesPending ? 'pointer' : 'not-allowed',
                background: datesPending ? '#6366f1' : '#e5e7eb', color: datesPending ? '#fff' : '#9ca3af',
              }}
            >
              {datesPending ? 'Apply dates' : 'Dates applied'}
            </button>
            {dateHint && <div style={{ marginTop: '6px', fontSize: '0.78rem', color: '#ef4444' }}>{dateHint}</div>}
          </div>
        </div>
      </div>

      {error && (
        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', borderRadius: '10px', padding: '12px 16px', marginBottom: '20px', fontSize: '0.9rem' }}>
          {error}
        </div>
      )}
      {loading && data && (
        <div style={{ display: 'inline-block', background: '#eef2ff', color: '#4338ca', borderRadius: '999px', padding: '4px 14px', fontSize: '0.8rem', fontWeight: '600', marginBottom: '16px' }}>
          Updating report…
        </div>
      )}

      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '20px', marginBottom: '32px', opacity: loading ? 0.55 : 1, transition: 'opacity .15s' }}>
       <KPICard
  title="Opening Balance"
  value={naira(kpis.opening_balance)}
  subtitle={(kpis.opening_manual || kpis.opening_prior_activity)
    ? `Manual ${naira(kpis.opening_manual || 0)} + prior activity ${naira(kpis.opening_prior_activity || 0)}${filters.type ? ` · ${FUND_LABEL[filters.type] || filters.type} fund` : ''}`
    : (kpis.is_system_start
      ? 'System start — no prior data'
      : `As of ${filters.start_date}${filters.type ? ` · ${FUND_LABEL[filters.type] || filters.type} fund` : ''}`)}
  color="indigo"
  icon=""
/>
        <KPICard
          title="Total Received"
          value={naira(kpis.total_received)}
          subtitle={filters.type ? `${FUND_LABEL[filters.type] || filters.type} collections` : 'Contributions collected'}
          color="emerald"
          icon="📥"
        />
        <KPICard
          title="Total Expenses"
          value={naira(kpis.total_expenses)}
          subtitle={`${expense_breakdown.length} categories`}
          color="rose"
          icon="📤"
        />
        <KPICard
          title="Closing Balance"
          value={naira(kpis.closing_balance)}
          subtitle={`As of ${filters.end_date} (end of selected period)${filters.type ? ` · ${FUND_LABEL[filters.type] || filters.type} fund` : ''}`}
          color="violet"
          icon=""
        />
      </div>

{/* Opening Balances — per fund: the brought-forward cash behind every figure */}
{openings && (
<div style={{
  background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
  borderRadius: '16px',
  padding: '24px',
  marginBottom: '24px',
  color: 'white',
  boxShadow: '0 4px 6px rgba(0,0,0,0.1)'
}}>
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
    <div>
      <h3 style={{ margin: '0 0 8px 0', fontSize: '1.1rem', fontWeight: '600' }}>Opening Balances (brought forward)</h3>
      <p style={{ margin: 0, fontSize: '0.9rem', opacity: 0.9 }}>
        The manual cash each fund starts with. Added to prior activity, it produces the Opening Balance card above —
        the same figure the Dashboard uses for every fund.
      </p>
    </div>
    <button
      onClick={() => { setFormFund(selectedFund || 'estate'); setShowOpeningBalanceForm(true); }}
      style={{
        padding: '10px 20px',
        background: 'white',
        color: '#667eea',
        border: 'none',
        borderRadius: '8px',
        fontWeight: '600',
        cursor: 'pointer',
        fontSize: '0.9rem'
      }}
    >
      Update Opening Balance
    </button>
  </div>

  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '16px' }}>
    {openings.map((o) => {
      const active = (selectedFund || 'estate') === o.fund;
      return (
        <div key={o.fund} style={{
          padding: '10px 14px',
          borderRadius: '10px',
          background: active ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.1)',
          border: active ? '1px solid rgba(255,255,255,0.65)' : '1px solid rgba(255,255,255,0.18)',
          fontSize: '0.85rem',
        }}>
          <span style={{ opacity: 0.85, fontWeight: '600' }}>{o.label}:</span>{' '}
          <strong>{naira(o.opening_balance)}</strong>
          {o.opening_balance !== 0 && o.effective_date && (
            <span style={{ opacity: 0.75 }}> · eff. {o.effective_date}</span>
          )}
          <span style={{ display: 'inline-flex', gap: '6px', marginLeft: '10px' }}>
            <button
              onClick={() => startEditOpening(o)}
              title={`Edit the ${o.label} opening balance`}
              style={{
                padding: '2px 10px', fontSize: '0.72rem', fontWeight: '600', cursor: 'pointer',
                color: 'white', background: 'rgba(255,255,255,0.18)',
                border: '1px solid rgba(255,255,255,0.45)', borderRadius: '6px',
              }}
            >
              Edit
            </button>
            {o.opening_balance !== 0 && (
              <button
                onClick={() => handleDeleteOpening(o)}
                title={`Delete the ${o.label} opening balance`}
                style={{
                  padding: '2px 10px', fontSize: '0.72rem', fontWeight: '600', cursor: 'pointer',
                  color: 'white', background: 'rgba(220,38,38,0.55)',
                  border: '1px solid rgba(255,255,255,0.45)', borderRadius: '6px',
                }}
              >
                Delete
              </button>
            )}
          </span>
        </div>
      );
    })}
  </div>

  {showOpeningBalanceForm && (
    <div style={{
      marginTop: '20px',
      padding: '20px',
      background: 'rgba(255,255,255,0.1)',
      borderRadius: '12px',
      backdropFilter: 'blur(10px)'
    }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px', alignItems: 'end' }}>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', fontWeight: '500' }}>Fund</label>
          <select
            value={formFund}
            onChange={(e) => setFormFund(e.target.value)}
            style={{ width: '100%', padding: '10px 12px', border: 'none', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
          >
            {openings.map((o) => (
              <option key={o.fund} value={o.fund}>{o.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', fontWeight: '500' }}>Amount (₦)</label>
          <input
            type="number"
            value={newOpeningBalance}
            onChange={(e) => setNewOpeningBalance(e.target.value)}
            placeholder="e.g., 500000"
            style={{ width: '100%', padding: '10px 12px', border: 'none', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', fontWeight: '500' }}>Effective Date</label>
          <input
            type="date"
            value={newEffectiveDate}
            onChange={(e) => setNewEffectiveDate(e.target.value)}
            style={{ width: '100%', padding: '10px 12px', border: 'none', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', fontWeight: '500' }}>Notes</label>
          <input
            type="text"
            value={newNotes}
            onChange={(e) => setNewNotes(e.target.value)}
            placeholder="e.g., 2025 float brought forward"
            style={{ width: '100%', padding: '10px 12px', border: 'none', borderRadius: '8px', fontSize: '0.9rem', boxSizing: 'border-box' }}
          />
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            onClick={handleSaveOpeningBalance}
            style={{
              padding: '10px 20px',
              background: '#10b981',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '600',
              cursor: 'pointer'
            }}
          >
            Save
          </button>
          <button
            onClick={() => setShowOpeningBalanceForm(false)}
            style={{
              padding: '10px 20px',
              background: 'rgba(255,255,255,0.2)',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              fontWeight: '600',
              cursor: 'pointer'
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )}
</div>
)}

      {/* Charts Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(480px, 1fr))', gap: '24px', marginBottom: '32px' }}>
        {/* Expense Breakdown - Fixed: no overlapping labels */}
        <ChartPanel title="Expense Breakdown" subtitle="By category">
          {expense_breakdown && expense_breakdown.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', alignItems: 'center' }}>
              <div style={{ height: '300px' }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={expense_breakdown}
                      dataKey="total"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius="40%"
                      outerRadius="60%"
                      paddingAngle={2}
                      // ✅ FIX: Removed inline labels to prevent overlap
                    >
                      {expense_breakdown.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                    </Pie>
                    <Tooltip content={<CustomTooltip />} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              {/* ✅ FIX: Clean legend table instead of overlapping labels */}
              <div>
                {expense_breakdown.map((item, i) => {
                  const percentage = breakdownTotal > 0 ? ((item.total / breakdownTotal) * 100).toFixed(1) : 0;
                  return (
                    <div key={i} style={{ 
                      display: 'flex', 
                      alignItems: 'center', 
                      justifyContent: 'space-between',
                      padding: '10px 0',
                      borderBottom: i < expense_breakdown.length - 1 ? '1px solid #f3f4f6' : 'none'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1 }}>
                        <div style={{ 
                          width: '12px', 
                          height: '12px', 
                          borderRadius: '3px', 
                          background: COLORS[i % COLORS.length] 
                        }}></div>
                        <span style={{ fontSize: '0.9rem', color: '#374151', fontWeight: '500' }}>{item.name}</span>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '0.9rem', fontWeight: '600', color: '#111827' }}>{naira(item.total)}</div>
                        <div style={{ fontSize: '0.75rem', color: '#9ca3af' }}>{percentage}%</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '300px', color: '#9ca3af' }}>
              No expenses in selected period
            </div>
          )}
        </ChartPanel>

        {/* Expense Trend */}
        <ChartPanel title="Expense Trend" subtitle="Spending over time">
          {daily_trend && daily_trend.length > 0 ? (
            <ResponsiveContainer width="100%" height={320}>
              <AreaChart data={daily_trend} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorExpense" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#ef4444" stopOpacity={0.4}/>
                    <stop offset="95%" stopColor="#ef4444" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#6b7280' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} tickFormatter={(v) => v >= 1000 ? `₦${(v/1000).toFixed(0)}k` : `₦${v}`} />
                <Tooltip content={<CustomTooltip />} />
                <Area type="monotone" dataKey="total" name="Expenses" stroke="#ef4444" strokeWidth={2.5} fillOpacity={1} fill="url(#colorExpense)" dot={{ r: 4, fill: '#ef4444', strokeWidth: 2, stroke: '#fff' }} />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '320px', color: '#9ca3af' }}>
              No daily data available
            </div>
          )}
        </ChartPanel>
      </div>

      {/* Collections vs Expenses — the year's cash in vs cash out, side by side */}
      {cve && (
        <div style={{ marginBottom: '32px' }}>
          <ChartPanel
            title="Collections vs Expenses"
            subtitle={`${cve.year} · ${cve.type ? `${FUND_LABEL[cve.type] || cve.type} fund` : 'all funds'} · collected ${naira(cve.totals.collected)} vs spent ${naira(cve.totals.spent)} (net ${naira(cve.totals.net)})`}
          >
            <ResponsiveContainer width="100%" height={320}>
              <BarChart data={cve.months} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#6b7280', fontWeight: '600' }} axisLine={false} tickLine={false} interval={0} />
                <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} tickFormatter={(v) => (v >= 1000 ? `₦${(v / 1000).toFixed(0)}k` : `₦${v}`)} />
                <Tooltip content={<CustomTooltip />} cursor={{ fill: 'rgba(99, 102, 241, 0.08)' }} />
                <Legend wrapperStyle={{ paddingTop: '12px', fontSize: '13px', fontWeight: '500' }} />
                <Bar dataKey="collected" name="Collected" fill="#22c55e" radius={[6, 6, 0, 0]} maxBarSize={26} />
                <Bar dataKey="spent" name="Spent" fill="#f43f5e" radius={[6, 6, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </ChartPanel>
        </div>
      )}

      {/* Top Expenses Table */}
      <div style={{ background: '#fff', borderRadius: '16px', border: '1px solid #e5e7eb', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid #e5e7eb', background: 'linear-gradient(to right, #f9fafb, #ffffff)' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '600', color: '#111827' }}>Top Expenses</h3>
          <p style={{ margin: '4px 0 0 0', fontSize: '0.85rem', color: '#6b7280' }}>Largest transactions in selected period</p>
        </div>

        {top_expenses && top_expenses.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: '#f9fafb' }}>
                  <th style={{ padding: '14px 24px', textAlign: 'left', fontSize: '0.7rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #e5e7eb' }}>Date</th>
                  <th style={{ padding: '14px 24px', textAlign: 'left', fontSize: '0.7rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #e5e7eb' }}>Description</th>
                  <th style={{ padding: '14px 24px', textAlign: 'left', fontSize: '0.7rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #e5e7eb' }}>Category</th>
                  <th style={{ padding: '14px 24px', textAlign: 'left', fontSize: '0.7rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #e5e7eb' }}>Vendor</th>
                  <th style={{ padding: '14px 24px', textAlign: 'right', fontSize: '0.7rem', fontWeight: '600', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #e5e7eb' }}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {top_expenses.map((expense, idx) => (
                  <tr key={expense.id} style={{ transition: 'background 0.2s' }}
                    onMouseEnter={(e) => e.currentTarget.style.background = '#f9fafb'}
                    onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                  >
                    <td style={{ padding: '14px 24px', fontSize: '0.85rem', color: '#6b7280', borderBottom: '1px solid #f3f4f6' }}>
                      {new Date(expense.spent_on).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </td>
                    <td style={{ padding: '14px 24px', fontSize: '0.9rem', fontWeight: '500', color: '#111827', borderBottom: '1px solid #f3f4f6', maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {expense.description}
                    </td>
                    <td style={{ padding: '14px 24px', borderBottom: '1px solid #f3f4f6' }}>
                      <span style={{
                        display: 'inline-block',
                        padding: '4px 10px',
                        background: COLORS[idx % COLORS.length] + '15',
                        color: COLORS[idx % COLORS.length],
                        borderRadius: '6px',
                        fontSize: '0.75rem',
                        fontWeight: '600'
                      }}>
                        {expense.category_name || 'Uncategorized'}
                      </span>
                    </td>
                    <td style={{ padding: '14px 24px', fontSize: '0.85rem', color: '#6b7280', borderBottom: '1px solid #f3f4f6' }}>
                      {expense.vendor || '—'}
                    </td>
                    <td style={{ padding: '14px 24px', textAlign: 'right', fontSize: '0.9rem', fontWeight: '700', color: '#ef4444', borderBottom: '1px solid #f3f4f6', fontVariantNumeric: 'tabular-nums' }}>
                      {naira(expense.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ padding: '60px 20px', textAlign: 'center', color: '#9ca3af' }}>
            <div style={{ fontSize: '3rem', marginBottom: '12px' }}>📊</div>
            <p style={{ fontSize: '1rem', fontWeight: '600', color: '#6b7280' }}>No expenses found</p>
            <p style={{ fontSize: '0.85rem' }}>Try adjusting your date range or category filter</p>
          </div>
        )}
      </div>
    </div>
  );
}