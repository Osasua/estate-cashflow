import React from 'react';

/**
 * Last line of defence against blank pages.
 *
 * If any component throws while rendering (unexpected payload shape, null
 * where an object was expected, ...), React unmounts the WHOLE tree and the
 * user is left staring at an empty, coloured screen with no clue and no way
 * out except knowing to hard-refresh. This boundary catches the error at the
 * top of the tree and renders a recovery card that names the problem and
 * offers the same escape hatches as the boot watchdog in index.html:
 * reload, or clear the offline cache and reload.
 *
 * The error text is shown in a collapsed <details> block so residents can
 * screenshot it for support without the page looking broken-on-purpose.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // Keep a forensic trail in the console for remote diagnosis.
    console.error('Ferrano Court Portal render crash:', error, info && info.componentStack);
  }

  clearCacheAndReload = () => {
    const done = () => window.location.reload();
    const clear = window.caches
      ? caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k))))
      : Promise.resolve();
    clear
      .then(() => (navigator.serviceWorker ? navigator.serviceWorker.getRegistration() : null))
      .then((reg) => (reg ? reg.unregister() : null))
      .then(done, done);
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ maxWidth: 440, margin: '12vh auto', padding: 28, background: '#fff', borderRadius: 12, boxShadow: '0 8px 30px rgba(15,23,42,.12)', fontFamily: "system-ui, 'Segoe UI', sans-serif", textAlign: 'center' }}>
        <div style={{ fontSize: '2.2rem', marginBottom: 8 }}>⚠️</div>
        <h2 style={{ margin: '0 0 8px', color: '#111827', fontSize: '1.25rem' }}>Something went wrong inside the app</h2>
        <p style={{ color: '#6b7280', fontSize: '.95rem', lineHeight: 1.5, margin: '0 0 18px' }}>
          The page crashed while drawing itself. Your records and payments are safe on the server &mdash; reloading usually fixes it.
        </p>
        <button onClick={() => window.location.reload()} style={{ padding: '10px 18px', margin: '0 6px 6px', border: '1px solid #d1d5db', background: '#fff', borderRadius: 8, cursor: 'pointer', fontWeight: 600, color: '#374151' }}>
          Reload
        </button>
        <button onClick={this.clearCacheAndReload} style={{ padding: '10px 18px', margin: '0 6px 6px', border: 'none', background: '#6366f1', color: '#fff', borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}>
          Clear offline cache &amp; reload
        </button>
        <details style={{ marginTop: 12, color: '#9ca3af', fontSize: '.8rem', textAlign: 'left' }}>
          <summary style={{ cursor: 'pointer' }}>Technical details (for support)</summary>
          <pre style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{String(this.state.error && this.state.error.stack || this.state.error)}</pre>
        </details>
      </div>
    );
  }
}
