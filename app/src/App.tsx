import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './lib/supabaseClient';
import { getPendingTotalCount, syncAllPending } from './lib/offlineSync';
import Auth from './pages/Auth';
import Capture from './pages/Capture';
import DroneAudit from './pages/DroneAudit';
import Survival from './pages/Survival';

type TabKey = 'drone' | 'capture' | 'survival' | 'map' | 'admin';

interface UserProfile {
  name: string;
  role: string;
  org_or_usn: string | null;
}

const TAB_META: Record<TabKey, { label: string; title: string }> = {
  drone: { label: 'Drone Audit', title: 'UAV Aerial Canopy Audit' },
  capture: { label: 'Log Sapling', title: 'Log New Sapling' },
  survival: { label: 'Survival', title: 'Survival Follow-Ups' },
  map: { label: 'Map', title: 'Interactive Map & NDVI' },
  admin: { label: 'Admin', title: 'Admin & Cutting Alerts' },
};

function NavIcon({ tab }: { tab: TabKey }) {
  if (tab === 'drone') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="5" cy="5" r="2.5" />
        <circle cx="19" cy="5" r="2.5" />
        <circle cx="5" cy="19" r="2.5" />
        <circle cx="19" cy="19" r="2.5" />
        <path d="M7 7l3 3m4 0l3-3M7 17l3-3m4 0l3 3" />
        <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
      </svg>
    );
  }
  if (tab === 'capture') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
        <circle cx="12" cy="13" r="3" />
      </svg>
    );
  }
  if (tab === 'survival') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
      </svg>
    );
  }
  if (tab === 'map') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21" />
        <line x1="9" y1="3" x2="9" y2="18" />
        <line x1="15" y1="6" x2="15" y2="21" />
      </svg>
    );
  }
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [showAuth, setShowAuth] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [tab, setTab] = useState<TabKey>('drone');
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
          `Sync finished: ${res.synced} uploaded, ${res.rejected} rejected (blurry), ${res.failed} still pending.`
        );
      } finally {
        setSyncing(false);
      }
    },
    [refreshPending]
  );

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) setShowAuth(false);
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

  if (showAuth && !session) {
    return (
      <Auth
        onAuthSuccess={() => {
          supabase.auth.getSession().then(({ data }) => {
            setSession(data.session);
            setShowAuth(false);
          });
        }}
        onCancel={() => setShowAuth(false)}
      />
    );
  }

  const tabs: TabKey[] = ['drone', 'capture', 'survival', 'map', 'admin'];

  return (
    <div className="gw-layout">
      <aside className="gw-sidebar">
        <div>
          <div className="gw-logo-row">
            <div className="gw-logo-mark">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 22v-9" />
                <path d="M12 13C7 13 4 9.5 4 5c4.5 0 8 3 8 8Z" />
                <path d="M12 13c5 0 8-3.5 8-8-4.5 0-8 3-8 8Z" />
              </svg>
            </div>
            <div>
              <div className="gw-logo-title">GreenWatch</div>
              <div className="gw-logo-tag">Ground · UAV · Satellite</div>
            </div>
          </div>

          <nav className="gw-nav">
            {tabs.map((key) => (
              <button
                key={key}
                type="button"
                className={`gw-nav-btn ${tab === key ? 'active' : ''}`}
                onClick={() => setTab(key)}
              >
                <NavIcon tab={key} />
                <span>{TAB_META[key].label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="gw-user-box">
          {session ? (
            <>
              <div>
                <div className="gw-user-name">{profile?.name || session.user.email}</div>
                <div className="gw-user-role">
                  {profile?.role || 'volunteer'}
                  {profile?.org_or_usn ? ` · ${profile.org_or_usn}` : ''}
                </div>
              </div>
              <button
                type="button"
                className="gw-btn ghost-dark full"
                onClick={() => supabase.auth.signOut()}
              >
                Sign Out
              </button>
            </>
          ) : (
            <>
              <div className="gw-user-role">PUBLIC / GUEST MODE</div>
              <button
                type="button"
                className="gw-btn primary full"
                onClick={() => setShowAuth(true)}
              >
                Volunteer / Admin Sign In
              </button>
            </>
          )}
        </div>
      </aside>

      <div className="gw-content-wrap">
        <header className="gw-header">
          <h1 className="gw-header-title">{TAB_META[tab].title}</h1>

          <div className="gw-header-actions">
            <span className={`gw-badge ${isOnline ? 'online' : 'offline'}`}>
              <span className="gw-dot" />
              {isOnline ? 'Online' : 'Offline'}
            </span>

            {session && pendingCount > 0 && (
              <button
                type="button"
                className="gw-btn sm primary"
                disabled={!isOnline || syncing}
                onClick={() => runSync(session.user.id)}
              >
                {syncing ? 'Syncing...' : `Sync ${pendingCount}`}
              </button>
            )}

            {!session && (
              <button type="button" className="gw-btn sm secondary" onClick={() => setShowAuth(true)}>
                Sign In
              </button>
            )}
          </div>
        </header>

        <main className="gw-main">
          {syncNotice && (
            <div className="gw-alert info" style={{ marginTop: 0, marginBottom: 16 }}>
              {syncNotice}
            </div>
          )}

          {tab === 'drone' && <DroneAudit />}

          {tab === 'capture' &&
            (session ? (
              <Capture userId={session.user.id} onQueueChange={refreshPending} />
            ) : (
              <div className="gw-card">
                <h2 className="gw-card-title">Volunteer Sign-In Required for Database Writes</h2>
                <p className="gw-card-sub" style={{ marginTop: 6, marginBottom: 14 }}>
                  Sign in with your volunteer account so your saplings are linked to your USN / drive roster under PostGIS Row Level Security.
                </p>
                <button type="button" className="gw-btn primary" onClick={() => setShowAuth(true)}>
                  Sign In / Register
                </button>
              </div>
            ))}

          {tab === 'survival' &&
            (session ? (
              <Survival userId={session.user.id} onQueueChange={refreshPending} />
            ) : (
              <div className="gw-card">
                <h2 className="gw-card-title">Volunteer Sign-In Required for Survival Follow-Ups</h2>
                <p className="gw-card-sub" style={{ marginTop: 6, marginBottom: 14 }}>
                  Sign in to inspect planted saplings and submit verified Alive/Dead survival check-ins.
                </p>
                <button type="button" className="gw-btn primary" onClick={() => setShowAuth(true)}>
                  Sign In / Register
                </button>
              </div>
            ))}

          {tab === 'map' && (
            <div className="gw-card">
              <h2 className="gw-card-title">Interactive Map & Satellite NDVI (Track B Slot)</h2>
              <p className="gw-card-sub" style={{ marginTop: 6 }}>
                Ready to mount <code>MapView.tsx</code> from <code>feat/satellite-map</code> using{' '}
                <code>trees_with_coords</code>, MarkerCluster Spiderfy (~5 m pins), and{' '}
                <code>/greenery-tiles</code>.
              </p>
            </div>
          )}

          {tab === 'admin' && (
            <div className="gw-card">
              <h2 className="gw-card-title">Admin Review & Cutting Alerts (Track B Slot)</h2>
              <p className="gw-card-sub" style={{ marginTop: 6 }}>
                Ready to mount <code>AdminDashboard.tsx</code>, <code>CuttingAlert.tsx</code>, and{' '}
                <code>exports.ts</code> (PDF/CSV reports).
              </p>
            </div>
          )}
        </main>
      </div>

      <nav className="gw-mobile-nav">
        {tabs.map((key) => (
          <button
            key={key}
            type="button"
            className={`gw-mob-btn ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            <NavIcon tab={key} />
            <span>{TAB_META[key].label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}