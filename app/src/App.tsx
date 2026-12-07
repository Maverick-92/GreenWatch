import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabaseClient';
import { getPendingTotalCount, syncAllPending } from './lib/offlineSync';
import Auth from './pages/Auth';
import Capture from './pages/Capture';
import Survival from './pages/Survival';

type TabKey = 'capture' | 'survival' | 'map' | 'admin';

interface UserProfile {
  name: string;
  role: string;
  org_or_usn: string | null;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [tab, setTab] = useState<TabKey>('capture');
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const refreshPending = useCallback(async () => {
    const count = await getPendingTotalCount();
    setPendingCount(count);
  }, []);

  const runSync = useCallback(
    async (uid: string) => {
      if (!navigator.onLine) return;
      const count = await getPendingTotalCount();
      if (count === 0) return;

      setSyncing(true);
      try {
        const res = await syncAllPending(uid);
        await refreshPending();
        setSyncNotice(
          `Sync complete: ${res.synced} synced, ${res.rejected} rejected (blur), ${res.failed} still pending.`
        );
      } finally {
        setSyncing(false);
      }
    },
    [refreshPending]
  );

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session?.user) {
      setProfile(null);
      return;
    }
    supabase
      .from('users')
      .select('name, role, org_or_usn')
      .eq('id', session.user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (data) setProfile(data as UserProfile);
      });
    refreshPending();
  }, [session, refreshPending]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (session?.user?.id) runSync(session.user.id);
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [session, runSync]);

  if (!authReady) {
    return <div style={{ padding: 24, fontFamily: 'sans-serif' }}>Loading GreenWatch...</div>;
  }

  if (!session) {
    return <Auth onAuthSuccess={() => supabase.auth.getSession().then(({ data }) => setSession(data.session))} />;
  }

  return (
    <div className="gw-shell">
      <header className="gw-topbar">
        <div>
          <div className="gw-brand">GreenWatch</div>
          <div className="gw-sub">
            {profile ? `${profile.name} (${profile.role})` : session.user.email}
          </div>
        </div>

        <div className="gw-status-row">
          <span className={`gw-pill ${isOnline ? 'online' : 'offline'}`}>
            {isOnline ? 'Online' : 'Offline'}
          </span>

          {pendingCount > 0 && (
            <button
              type="button"
              className="gw-pill pending"
              style={{ border: 'none', cursor: 'pointer' }}
              disabled={!isOnline || syncing}
              onClick={() => runSync(session.user.id)}
            >
              {syncing ? 'Syncing...' : `Sync ${pendingCount}`}
            </button>
          )}

          <button
            type="button"
            className="gw-btn small secondary"
            onClick={() => supabase.auth.signOut()}
          >
            Logout
          </button>
        </div>
      </header>

      <nav className="gw-tabs">
        <button className={`gw-tab ${tab === 'capture' ? 'active' : ''}`} onClick={() => setTab('capture')}>
          Log Sapling
        </button>
        <button className={`gw-tab ${tab === 'survival' ? 'active' : ''}`} onClick={() => setTab('survival')}>
          Survival
        </button>
        <button className={`gw-tab ${tab === 'map' ? 'active' : ''}`} onClick={() => setTab('map')}>
          Map
        </button>
        <button className={`gw-tab ${tab === 'admin' ? 'active' : ''}`} onClick={() => setTab('admin')}>
          Admin
        </button>
      </nav>

      <main className="gw-main">
        {syncNotice && (
          <div className="gw-alert info" style={{ marginTop: 0, marginBottom: 12 }}>
            {syncNotice}
          </div>
        )}

        {tab === 'capture' && <Capture userId={session.user.id} onQueueChange={refreshPending} />}
        {tab === 'survival' && <Survival userId={session.user.id} onQueueChange={refreshPending} />}

        {tab === 'map' && (
          <div className="gw-card">
            <h2>Interactive Map & Satellite Greenery (Track B Slot)</h2>
            <p style={{ fontSize: 13, color: '#526559' }}>
              Ready to mount <code>MapView.tsx</code> from <code>feat/satellite-map</code> using{' '}
              <code>trees_with_coords</code>, IndexedDB pending pins, MarkerCluster Spiderfy, and{' '}
              <code>/greenery-tiles</code>.
            </p>
          </div>
        )}

        {tab === 'admin' && (
          <div className="gw-card">
            <h2>Admin Command Center & Cutting Alerts (Track B Slot)</h2>
            <p style={{ fontSize: 13, color: '#526559' }}>
              Ready to mount <code>AdminDashboard.tsx</code>, <code>CuttingAlert.tsx</code>, and{' '}
              <code>exports.ts</code> (summary stats, duplicate review, PDF/CSV export).
            </p>
          </div>
        )}
      </main>
    </div>
  );
}