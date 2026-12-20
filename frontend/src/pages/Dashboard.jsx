import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import Skeleton from '../components/Skeleton';
import Tabs from '../components/Tabs';
import OverviewDashboard from '../components/dashboard/OverviewDashboard';
import TypeDashboard from '../components/dashboard/TypeDashboard';
import OccasionDashboard from '../components/dashboard/OccasionDashboard';
import FacilityDashboard from '../components/dashboard/FacilityDashboard';
import GateDashboard from '../components/dashboard/GateDashboard';

/**
 * Tabbed financial dashboard.
 *
 * Tabs: Overview (the classic aggregated dashboard, unchanged) plus one tab
 * per contribution type (Monthly / Float / Projects / End of Year / Welfare),
 * each showing the same widget set scoped to that type's data.
 *
 * The active tab is kept in the URL (?tab=float) so it survives refresh and
 * can be shared/bookmarked. Missing or invalid values fall back to the
 * default tab. Data for each tab is fetched once per page visit and cached
 * for the lifetime of the visit, so switching back and forth is instant
 * while every fresh visit still sees fresh numbers.
 */
const DASH_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'float', label: 'Float' },
  { key: 'projects', label: 'Projects' },
  { key: 'end-of-year', label: 'End of Year' },
  { key: 'welfare', label: 'Welfare' },
];

const DEFAULT_TAB = 'overview';

// Occasional funds (1-3 activations per year) get the occasion-based
// analytics view instead of the monthly-window view.
const OCCASION_FUNDS = ['float', 'projects', 'end-of-year', 'welfare'];

const TAB_LABEL = DASH_TABS.reduce((m, t) => ({ ...m, [t.key]: t.label }), {});

function TabbedDashboard() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();

  const requested = params.get('tab');
  const tab = TAB_LABEL[requested] ? requested : DEFAULT_TAB;

  const [data, setData] = useState(null);
  // Which tab the current `data` belongs to. React renders once with the NEW
  // tab but the OLD data before this effect resets state; occasion tabs store
  // a placeholder payload ({ occasion: true }) that would crash the
  // kpis-driven Overview/Type dashboards in that frame. Rendering is therefore
  // gated on dataTab === tab (skeleton otherwise), which also prevents a
  // one-frame flash of another tab's numbers.
  const [dataTab, setDataTab] = useState(null);
  const [error, setError] = useState('');
  const cacheRef = useRef(new Map());

  const isOccasion = OCCASION_FUNDS.includes(tab);

  // One fetch policy for every tab: overview and type tabs hit /dashboard,
  // occasion tabs hit /dashboard/occasions. Promises are cached per visit so
  // switching back is instant; failures are dropped so a retry can happen.
  const warm = (key) => {
    const cache = cacheRef.current;
    if (cache.has(key)) return;
    const promise = key === 'overview'
      ? api('/dashboard')
      : OCCASION_FUNDS.includes(key)
        ? api(`/dashboard/occasions?type=${encodeURIComponent(key)}`)
        : api(`/dashboard?type=${encodeURIComponent(key)}`);
    promise.catch(() => cache.delete(key));
    cache.set(key, promise);
  };

  useEffect(() => {
    let alive = true;
    setData(null);
    setDataTab(null);
    setError('');

    warm(tab);

    cacheRef.current.get(tab)
      .then((d) => {
        if (!alive) return;
        // Safety guard: a backend that doesn't know ?type= would return the
        // estate-wide aggregate, which must never be displayed as if it were
        // type-scoped. The contract requires a scope echo on type responses;
        // without it we show an error instead of wrong numbers.
        if (tab !== 'overview' && d?.scope?.type !== tab) {
          cache.delete(tab);
          setError('Scoped data for this tab is not available yet. The backend needs the "?type=" update described in docs/BACKEND_CONTRACT.md.');
          return;
        }
        setData(d);
        setDataTab(tab);
      })
      .catch((e) => { if (alive) setError(e.message); });

    return () => { alive = false; };
  }, [tab]);

  // Background warm-up: once the visible tab has landed, quietly fetch the
  // tabs the user is most likely to click next so even a FIRST click feels
  // cached. Staggered so the database sees one small query batch at a time.
  useEffect(() => {
    const order = ['monthly', ...OCCASION_FUNDS].filter((k) => k !== tab);
    const timers = order.map((k, i) => setTimeout(() => warm(k), 1200 + i * 600));
    return () => timers.forEach((t) => clearTimeout(t));
    // mount-only: the warm list is decided from the tab we opened on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeTab = (key) => {
    if (key === tab) return;
    // replace:true keeps rapid tab-switching from flooding browser history
    setParams(key === DEFAULT_TAB ? {} : { tab: key }, { replace: true });
  };

  const isMember = user?.role === 'member';

  if (error) {
    return (
      <div style={{ maxWidth: '1400px', margin: '0 auto', padding: '32px 24px' }}>
        <Tabs tabs={DASH_TABS} active={tab} onChange={changeTab} />
        <div style={{ padding: '40px', color: '#ef4444', textAlign: 'center' }}>
          <h2>Error Loading Dashboard</h2>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  if (!data || dataTab !== tab) {
    return (
      <div style={{ maxWidth: '1400px', margin: '0 auto', padding: '32px 24px' }}>
        <Skeleton height="40px" width="300px" style={{ marginBottom: '24px' }} />
        <div style={{ marginBottom: '24px' }}>
          <Tabs tabs={DASH_TABS} active={tab} onChange={() => {}} style={{ pointerEvents: 'none', opacity: 0.6 }} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '20px' }}>
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} height="140px" width="100%" />)}
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '1400px', margin: '0 auto', padding: '32px 24px' }}>
      {/* Header */}
      <div style={{ marginBottom: '24px' }}>
        <h1 style={{ margin: '0 0 8px 0', fontSize: '2rem', fontWeight: '700', color: '#111827', letterSpacing: '-0.02em' }}>
          {isMember ? `Welcome back, ${user?.name || 'Resident'}` : 'Financial Dashboard'}
        </h1>
        <p style={{ margin: 0, color: '#6b7280', fontSize: '1.05rem' }}>
          Real-time overview of estate finances • {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
        </p>
      </div>

      <div data-tour="dash-tabs">
        <Tabs tabs={DASH_TABS} active={tab} onChange={changeTab} />
      </div>

      {isOccasion
        ? <OccasionDashboard data={data} typeKey={tab} typeLabel={TAB_LABEL[tab]} />
        : tab === 'overview'
          ? <OverviewDashboard data={data} />
          : <TypeDashboard data={data} typeKey={tab} typeLabel={TAB_LABEL[tab]} />}
    </div>
  );
}

// Role-aware entry point: Facility and Gate open their own desks;
// everyone else gets the tabbed financial dashboard.
export default function Dashboard() {
  const { user } = useAuth();
  if (user?.role === 'facility') return <FacilityDashboard />;
  if (user?.role === 'gate') return <GateDashboard />;
  return <TabbedDashboard />;
}
