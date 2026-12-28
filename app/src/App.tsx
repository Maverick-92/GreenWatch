import { type ComponentProps, lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { RestorationSeed } from './pages/CreateDrive';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GoogleOtpGate } from './components/GoogleOtpGate';
import { startDriveNotificationWatcher } from './lib/appNotifications';
import type { Session } from './lib/supabaseClient';
import { supabase } from './lib/supabaseClient';
import { getPendingTotalCount, syncAllPending } from './lib/offlineSync';
import Auth from './pages/Auth';
import Capture from './pages/Capture';
import { Capacitor } from '@capacitor/core';
import { toast } from 'sonner';
import DownloadAppModal from './components/DownloadAppModal';
import VolunteerWebGate from './components/VolunteerWebGate';
import WebLandingPage from './pages/WebLandingPage';
import {
  AnimatePresence,
  DeleteCollapseItem,
  SwipeActionRow,
  ThemeWipeToggle,
} from './components/motion';

const LazyMapView = lazy(() => import('./pages/MapView').then((m) => ({ default: m.MapView })));
const LazyCuttingAlert = lazy(() => import('./pages/CuttingAlert').then((m) => ({ default: m.CuttingAlert })));
const LazyAdminDashboard = lazy(() => import('./pages/AdminDashboard').then((m) => ({ default: m.AdminDashboard })));
const LazyCreateDrive = lazy(() => import('./pages/CreateDrive'));
const LazyDroneAudit = lazy(() => import('./pages/DroneAudit'));
const LazyVolunteerBadgesAndLeaderboard = lazy(() =>
  import('./components/VolunteerBadgesAndLeaderboard').then((m) => ({ default: m.VolunteerBadgesAndLeaderboard }))
);

const LazyFallback = ({ label }: { label: string }) => (
  <div className="gw-card" style={{ margin: '16px auto', maxWidth: 560, textAlign: 'center', fontSize: 13.5 }}>
    Loading {label}...
  </div>
);

function MapView(props: ComponentProps<typeof LazyMapView>) {
  return (
    <Suspense fallback={<LazyFallback label="map" />}>
      <LazyMapView {...props} />
    </Suspense>
  );
}
function CuttingAlert(props: ComponentProps<typeof LazyCuttingAlert>) {
  return (
    <Suspense fallback={<LazyFallback label="cutting alert workflow" />}>
      <LazyCuttingAlert {...props} />
    </Suspense>
  );
}
function AdminDashboard(props: ComponentProps<typeof LazyAdminDashboard>) {
  return (
    <Suspense fallback={<LazyFallback label="admin workspace" />}>
      <LazyAdminDashboard {...props} />
    </Suspense>
  );
}
function CreateDrive(props: ComponentProps<typeof LazyCreateDrive>) {
  return (
    <Suspense fallback={<LazyFallback label="drive planner" />}>
      <LazyCreateDrive {...props} />
    </Suspense>
  );
}
function DroneAudit() {
  return (
    <Suspense fallback={<LazyFallback label="drone audit" />}>
      <LazyDroneAudit />
    </Suspense>
  );
}
function VolunteerBadgesAndLeaderboard(props: ComponentProps<typeof LazyVolunteerBadgesAndLeaderboard>) {
  return (
    <Suspense fallback={<LazyFallback label="leaderboard" />}>
      <LazyVolunteerBadgesAndLeaderboard {...props} />
    </Suspense>
  );
}
import PublicHome from './pages/PublicHome';
import Survival from './pages/Survival';
import ProfileSetup from './pages/ProfileSetup';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { SuperAdminOverlay } from './components/SuperAdminOverlay';
import { getSavedLang, LANG_LABELS, type LangCode, saveLang, t } from './lib/i18n';

type TabKey = 'home' | 'capture' | 'survival' | 'ranks' | 'drone' | 'map' | 'cutting' | 'admin';
type AppRole = 'public' | 'volunteer' | 'ngo_admin';

interface UserProfile {
  name: string;
  role: string;
  org_or_usn: string | null;
  organization_id: string | null;
  org_name: string | null;
  org_type: string | null;
  branch: string | null;
  semester: number | null;
}

interface DriveNotif {
  id: number;
  message: string;
  created_at: string;
}

const TAB_META: Record<TabKey, { label: string; title: string }> = {
  home: { label: 'Overview', title: 'Welcome to GreenWatch' },
  capture: { label: 'Log Sapling', title: 'Log New Sapling' },
  survival: { label: 'Survival', title: 'Survival Follow-Ups' },
  ranks: { label: 'Badges', title: 'Volunteer Badges & Leaderboard' },
  drone: { label: 'Drone Audit', title: 'UAV Aerial Canopy Audit' },
  map: { label: 'Map', title: 'Interactive Greenery Map' },
  cutting: { label: 'Report Cutting', title: 'Identity-Protected Cutting Alert' },
  admin: { label: 'Admin', title: 'Admin Verification & Exports' },
};

const ROLE_TABS: Record<AppRole, TabKey[]> = {
  public: ['home', 'map', 'cutting'],
  volunteer: ['capture', 'survival', 'ranks', 'map', 'cutting'],
  ngo_admin: ['admin', 'drone', 'map', 'capture', 'survival'],
};

function NavIcon({ tab }: { tab: TabKey }) {
  if (tab === 'home') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 10.5L12 3l9 7.5" />
        <path d="M5 9.5V20h14V9.5" />
      </svg>
    );
  }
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
  if (tab === 'ranks') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="8" r="5" />
        <path d="M8.5 13.5L7 22l5-3 5 3-1.5-8.5" />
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
  if (tab === 'cutting') {
    return (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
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
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [googleOtpPassed, setGoogleOtpPassed] = useState(false);
  const [driveNotifs, setDriveNotifs] = useState<DriveNotif[]>([]);
  const [authModal, setAuthModal] = useState<{ mode: 'login' | 'signup'; role: 'volunteer' | 'ngo_admin' } | null>(
    null
  );
  const [tab, setTab] = useState<TabKey>('home');
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [pendingCount, setPendingCount] = useState(0);
  const [showCreateDrive, setShowCreateDrive] = useState(false);
  const [driveSeed, setDriveSeed] = useState<RestorationSeed | null>(null);
  const [drivesVersion, setDrivesVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [lang, setLang] = useState<LangCode>(() => getSavedLang());
  const [superAdminOpen, setSuperAdminOpen] = useState(false);

  function handleLangChange(next: LangCode) {
    setLang(next);
    saveLang(next);
  }

  const appRole: AppRole = useMemo(() => {
    if (!session) return 'public';
    if (profile?.role === 'ngo_admin') return 'ngo_admin';
    return 'volunteer';
  }, [session, profile]);

  const allowedTabs = ROLE_TABS[appRole];

  useEffect(() => {
    if (!allowedTabs.includes(tab)) {
      setTab(allowedTabs[0]);
    }
  }, [allowedTabs, tab]);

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
      if (nextSession) setAuthModal(null);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    const sub = CapApp.addListener('appUrlOpen', async ({ url }) => {
      if (!url.startsWith('com.rnsit.greenwatch://login-callback')) return;
      await Browser.close().catch(() => {});

      const parsed = new URL(url);
      const code = parsed.searchParams.get('code');
      if (code) {
        await supabase.auth.exchangeCodeForSession(code);
        return;
      }

      const hash = new URLSearchParams(url.split('#')[1] || '');
      const access_token = hash.get('access_token');
      const refresh_token = hash.get('refresh_token');
      if (access_token && refresh_token) {
        await supabase.auth.setSession({ access_token, refresh_token });
      }
    });

    return () => {
      sub.then((h) => h.remove());
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (!code) return;
    window.history.replaceState({}, document.title, window.location.pathname);
    void supabase.auth.exchangeCodeForSession(code);
  }, []);

  useEffect(() => {
    if (!session?.user) {
      setProfile(null);
      setProfileLoaded(false);
      setGoogleOtpPassed(false);
      setDriveNotifs([]);
      return;
    }

    const uid = session.user.id;
    const isGoogle = session.user.app_metadata?.provider === 'google';
    const alreadyOk = localStorage.getItem(`gw_google_otp_verified_${uid}`) === '1';
    setGoogleOtpPassed(!isGoogle || alreadyOk);

    supabase
      .from('users')
      .select('name, role, org_or_usn, organization_id, branch, semester')
      .eq('id', uid)
      .maybeSingle()
      .then(async ({ data }) => {
        if (data) {
          let orgName: string | null = null;
          let orgType: string | null = null;
          if (data.organization_id) {
            const { data: orgRow } = await supabase
              .from('public_organizations')
              .select('name, org_type')
              .eq('id', data.organization_id)
              .maybeSingle();
            if (orgRow) {
              orgName = orgRow.name as string;
              orgType = orgRow.org_type as string;
            }
          }
          setProfile({
            name: data.name as string,
            role: data.role as string,
            org_or_usn: (data.org_or_usn as string | null) ?? null,
            organization_id: (data.organization_id as string | null) ?? null,
            org_name: orgName,
            org_type: orgType,
            branch: (data.branch as string | null) ?? null,
            semester: (data.semester as number | null) ?? null,
          });
        }
        setProfileLoaded(true);
      });

    // Load unread org drive notifications for this user
    supabase
      .from('drive_notifications')
      .select('id, message, created_at')
      .eq('recipient_user_id', uid)
      .eq('is_read', false)
      .order('created_at', { ascending: false })
      .limit(5)
      .then(({ data }) => {
        if (data) setDriveNotifs(data as DriveNotif[]);
      });

    refreshPending();
  }, [session, refreshPending, drivesVersion]);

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

  const isWeb = !Capacitor.isNativePlatform();
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('gw_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('gw_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);
  const [showWebLanding, setShowWebLanding] = useState(isWeb);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const joinDriveId = params.get('join_drive');
    if (!joinDriveId) return;
    window.history.replaceState({}, document.title, window.location.pathname);
    toast.info(`Plantation Drive #${joinDriveId}`, {
      description: isWeb
        ? 'Sign in or open the GreenWatch Android app to join this plantation drive.'
        : 'Open Log Sapling to participate in this plantation drive.',
    });
    if (isWeb) setShowWebLanding(false);
  }, [isWeb]);
  const [profileDeferred, setProfileDeferred] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setSuperAdminOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []); // gw-operator-shortcut
  useEffect(() => {
    if (syncNotice) toast.success(syncNotice);
  }, [syncNotice]);

  useEffect(() => {
    if (!isWeb) return;
    window.history.replaceState({ gwLanding: true, gwAuth: false }, '');
    const onPopState = (e: PopStateEvent) => {
      const st = e.state as { gwLanding?: boolean; gwAuth?: boolean } | null;
      if (!st) {
        setAuthModal(null);
        setShowWebLanding(true);
        return;
      }
      setAuthModal(st.gwAuth ? { mode: 'login', role: 'ngo_admin' } : null);
      setShowWebLanding(Boolean(st.gwLanding));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isWeb]);

  async function markNotifRead(id: number) {
    setDriveNotifs((prev) => prev.filter((n) => n.id !== id));
    await supabase.from('drive_notifications').update({ is_read: true }).eq('id', id);
    toast('Notification dismissed');
  }


  useEffect(() => {
    const p = profile as { organization_id?: string | null; semester?: number | null } | null;
    if (!session?.user || !p?.organization_id) return;
    return startDriveNotificationWatcher({
      organizationId: p.organization_id,
      userSemester: p.semester ?? null,
    });
  }, [session?.user?.id, profile?.organization_id]);
  if (authModal && !session) {
    return (
      <Auth
        initialMode={authModal.mode}
        initialRole={authModal.role}
        onAuthSuccess={() => {
          supabase.auth.getSession().then(({ data }) => {
            if (isWeb) {
              window.history.replaceState({ gwLanding: false, gwAuth: false }, '');
            }
            setProfileDeferred(false);
            setShowWebLanding(false);
            setSession(data.session);
            setAuthModal(null);
          });
        }}
        onCancel={() => {
          if (isWeb && (window.history.state as { gwAuth?: boolean } | null)?.gwAuth) {
            window.history.back();
          } else {
            setAuthModal(null);
          }
        }}
      />
    );
  }

  if (isWeb && showWebLanding) {
    return (
      <>
        <WebLandingPage
          onOpenDownload={() => setDownloadModalOpen(true)}
          onOpenAdminLogin={() => {
            if (session) {
              window.history.pushState({ gwLanding: false, gwAuth: false }, '');
              setProfileDeferred(false);
              setShowWebLanding(false);
            } else {
              window.history.pushState({ gwLanding: true, gwAuth: true }, '');
              setAuthModal({ mode: 'login', role: 'ngo_admin' });
            }
          }}
          onEnterPublicPortal={(target) => {
            window.history.pushState({ gwLanding: false, gwAuth: false }, '');
            setProfileDeferred(true);
            setShowWebLanding(false);
            setTab(target);
          }}
        />
        <DownloadAppModal open={downloadModalOpen} onClose={() => setDownloadModalOpen(false)} />
      </>
    );
  }

  if (session?.user && session.user.app_metadata?.provider === 'google' && profileLoaded && (!profile || !profile.org_or_usn || !profile.organization_id) && !googleOtpPassed) {
    return (
      <GoogleOtpGate
        userId={session.user.id}
        email={session.user.email || ''}
        displayName={profile?.name || (session.user.user_metadata?.full_name as string | undefined)}
        onVerified={() => setGoogleOtpPassed(true)}
        onSignOut={() => void supabase.auth.signOut()}
      />
    );
  }

  if (session && profileLoaded && profile && (!profile.org_or_usn || !profile.organization_id) && !profileDeferred) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--gw-surface)' }}>
        <div
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '12px 20px',
            background: 'var(--gw-surface-elevated)',
            borderBottom: '1px solid var(--gw-border)',
          }}
        >
          <button
            type="button"
            className="gw-btn sm secondary"
            onClick={() => {
              setProfileDeferred(true);
              if (isWeb) {
                window.history.pushState({ gwLanding: true, gwAuth: false }, '');
                setShowWebLanding(true);
              } else {
                setTab('map');
              }
            }}
          >
            {'\u2190'} Back to Home
          </button>
          <button
            type="button"
            className="gw-btn sm secondary"
            onClick={() => {
              setProfileDeferred(false);
              void supabase.auth.signOut();
              if (isWeb) {
                window.history.replaceState({ gwLanding: true, gwAuth: false }, '');
                setShowWebLanding(true);
              }
            }}
          >
            Sign Out
          </button>
        </div>
        <ProfileSetup
          userId={session.user.id}
          defaultName={profile.name || session.user.email?.split('@')[0] || 'Volunteer'}
          defaultRole={profile.role}
          defaultOrgOrUsn={profile.org_or_usn}
          onDone={(updated) => {
            setProfileDeferred(false);
            setProfile(updated);
          }}
        />
      </div>
    );
  }

  if (isWeb && session && profileLoaded && appRole === 'volunteer' && Boolean(profile?.organization_id)) {
    return (
      <>
        <VolunteerWebGate
          userName={profile?.name || session.user.email}
          onOpenDownloadModal={() => setDownloadModalOpen(true)}
          onSignOut={() => {
            void supabase.auth.signOut();
            setShowWebLanding(true);
          }}
        />
        <DownloadAppModal open={downloadModalOpen} onClose={() => setDownloadModalOpen(false)} />
      </>
    );
  }

  if (showCreateDrive && session && appRole === 'ngo_admin') {
    return (
      <CreateDrive
        supabase={supabase}
        organizerId={session.user.id}
        organizationId={profile?.organization_id}
        orgName={profile?.org_name}
        orgType={profile?.org_type}
        initialSeed={driveSeed}
        onBack={() => {
          setDriveSeed(null);
          setShowCreateDrive(false);
        }}
        onCreated={(summary) => {
          setDriveSeed(null);
          setShowCreateDrive(false);
          setDrivesVersion((v) => v + 1);
          setSyncNotice(summary || 'New plantation drive created and live across your organization.');
        }}
      />
    );
  }

  return (
    <div className={`gw-layout ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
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
            <div style={{ minWidth: 0 }}>
              <div className="gw-logo-title">GreenWatch</div>
              <div className="gw-logo-tag">
                {profile?.org_name || (appRole === 'public' ? 'Public Citizen Portal' : 'Field Verification Portal')}
              </div>
            </div>
            <button
              type="button"
              className="gw-sidebar-close"
              onClick={toggleSidebar}
              aria-label="Close sidebar"
              title="Close sidebar"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          </div>

          <nav className="gw-nav">
            {allowedTabs.map((key) => {
              const lockedOnWeb = isWeb && (key === 'capture' || key === 'survival');
              return (
                <button
                  key={key}
                  type="button"
                  className={`gw-nav-btn ${tab === key ? 'active' : ''}`}
                  onClick={() => setTab(key)}
                  title={lockedOnWeb ? 'Locked on Web — Use Android App' : undefined}
                >
                  <NavIcon tab={key} />
                  <span>{t(lang, `tab.${key}`, TAB_META[key].label)}</span>
                  {lockedOnWeb && (
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-label="App only"
                      style={{ marginLeft: 'auto', opacity: 0.7 }}
                    >
                      <rect x="4" y="11" width="16" height="10" rx="2" />
                      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                    </svg>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="gw-user-box">
          {session ? (
            <>
              <div>
                <div className="gw-user-name">{profile?.name || session.user.email}</div>
                <div className="gw-user-role">
                  {appRole === 'ngo_admin' ? 'ORG ADMIN' : 'VOLUNTEER'}
                  {profile?.org_name ? ` \u00b7 ${profile.org_name}` : ''}
                  {profile?.org_or_usn && appRole === 'volunteer' ? ` \u00b7 ${profile.org_or_usn}` : ''}
                </div>
              </div>
              <button
                type="button"
                className="gw-btn ghost-dark full"
                onClick={() => {
                  void supabase.auth.signOut();
                  if (isWeb) {
                    window.history.replaceState({ gwLanding: true, gwAuth: false }, '');
                    setShowWebLanding(true);
                  }
                }}
              >
                Sign Out
              </button>
            </>
          ) : (
            <>
              <div className="gw-user-role">PUBLIC FREE EDITION</div>
              <button
                type="button"
                className="gw-btn primary full"
                onClick={() => setAuthModal({ mode: 'signup', role: 'volunteer' })}
              >
                Join as Volunteer
              </button>
              <button
                type="button"
                className="gw-btn ghost-dark full"
                onClick={() => setAuthModal({ mode: 'login', role: 'volunteer' })}
              >
                Sign In
              </button>
            </>
          )}
        </div>
      </aside>

      <div className="gw-content-wrap">
        <header className="gw-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="gw-sidebar-toggle"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? 'Open sidebar' : 'Close sidebar'}
              title={sidebarCollapsed ? 'Open sidebar' : 'Close sidebar'}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <line x1="9" y1="4" x2="9" y2="20" />
              </svg>
            </button>
            <button
              type="button"
              onClick={(e) => {
                if (e.altKey && e.shiftKey) {
                  setSuperAdminOpen(true);
                } else if (isWeb) {
                  window.history.pushState({ gwLanding: true, gwAuth: false }, '');
                  setShowWebLanding(true);
                } else {
                  setTab('home');
                }
              }}
              aria-label="GreenWatch Home"
              title="GreenWatch"
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: '#1b4332',
                border: '1px solid #2d6a4f',
                padding: 0,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 6px rgba(27, 67, 50, 0.35)',
                flexShrink: 0,
              }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path
                  d="M7 17 C5 11, 9 5, 19 5 C19 15, 13 19, 7 17 Z"
                  fill="#52b788"
                  stroke="#d8f3dc"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
                <path
                  d="M4.5 19.5 C7.5 16.5, 11 13, 14.8 9.2"
                  stroke="#f0fdf4"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <h1 className="gw-header-title">{t(lang, `title.${tab}`, TAB_META[tab].title)}</h1>
          </div>

          <div className="gw-header-actions">
            <ThemeWipeToggle />
            {isWeb && (
              <button
                type="button"
                className="gw-btn sm secondary"
                onClick={() => setDownloadModalOpen(true)}
              >
                Download App
              </button>
            )}
            {isWeb && (
              <button
                type="button"
                className="gw-btn sm secondary"
                onClick={() => {
                  window.history.pushState({ gwLanding: true, gwAuth: false }, '');
                  setShowWebLanding(true);
                }}
              >
                Overview
              </button>
            )}
            <div style={{ display: 'inline-flex', gap: 4 }}>
              {(['en', 'kn'] as LangCode[]).map((code) => (
                <button
                  key={code}
                  type="button"
                  className={`gw-btn sm ${lang === code ? 'primary' : ''}`}
                  onClick={() => handleLangChange(code)}
                >
                  {LANG_LABELS[code]}
                </button>
              ))}
            </div>

            <span className={`gw-badge ${isOnline ? 'ok' : 'warn'}`}>
              <span className="gw-dot" />
              {isOnline ? t(lang, 'label.online') : t(lang, 'label.offline')}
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
              <button
                type="button"
                className="gw-btn sm primary"
                onClick={() => setAuthModal({ mode: 'login', role: 'volunteer' })}
              >
                Sign In
              </button>
            )}

            {session && (
              <button
                type="button"
                className="gw-btn sm secondary"
                onClick={() => {
                  void supabase.auth.signOut();
                  if (isWeb) {
                    window.history.replaceState({ gwLanding: true, gwAuth: false }, '');
                    setShowWebLanding(true);
                  }
                }}
              >
                Sign Out
              </button>
            )}
          </div>
        </header>

        <main className="gw-main">
          {syncNotice && (
            <div className="gw-alert info" style={{ marginTop: 0, marginBottom: 14 }}>
              {syncNotice}
            </div>
          )}

          {/* Targeted Organization Drive Notifications (only for this volunteer's org & cohort) */}
          {session && driveNotifs.length > 0 && (
            <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
              <AnimatePresence initial={false}>
                {driveNotifs.map((n) => (
                  <DeleteCollapseItem key={n.id}>
                    <SwipeActionRow
                      leftLabel="Mark Read"
                      rightLabel="Dismiss"
                      onSwipeRight={() => void markNotifRead(n.id)}
                      onSwipeLeft={() => void markNotifRead(n.id)}
                    >
                      <div
                        className="gw-alert ok"
                        style={{
                          margin: 0,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 10,
                        }}
                      >
                        <span style={{ fontSize: 13 }}>{n.message}</span>
                        <button
                          type="button"
                          className="gw-btn sm secondary"
                          onClick={() => void markNotifRead(n.id)}
                        >
                          Dismiss
                        </button>
                      </div>
                    </SwipeActionRow>
                  </DeleteCollapseItem>
                ))}
              </AnimatePresence>
            </div>
          )}

          {tab === 'home' && appRole === 'public' && (
            <PublicHome
              onOpenAuth={(mode, role) => setAuthModal({ mode, role })}
              onNavigate={(target) => setTab(target)}
            />
          )}

          <ErrorBoundary resetKey={`${tab}-${drivesVersion}`}>
            {(tab === 'capture' || tab === 'survival') && isWeb && (
              <div
                className="gw-card"
                style={{
                  maxWidth: 540,
                  margin: '28px auto',
                  textAlign: 'center',
                  padding: '32px 24px',
                  display: 'grid',
                  gap: 14,
                  justifyItems: 'center',
                }}
              >
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: 'var(--gw-surface-subtle, var(--surface-subtle))',
                    border: '1px solid var(--gw-border, var(--border))',
                    color: 'var(--gw-accent, #1b4332)',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="4" y="11" width="16" height="10" rx="2" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                  </svg>
                </div>
                <div style={{ display: 'grid', gap: 6 }}>
                  <h3 className="gw-card-title" style={{ margin: 0, fontSize: 19 }}>
                    Locked — Please Use the GreenWatch App
                  </h3>
                  <p className="gw-card-sub" style={{ margin: 0, lineHeight: 1.55, maxWidth: 420 }}>
                    <strong>{TAB_META[tab].title}</strong> is locked on Web because field logging requires live
                    camera and GPS verification. Please use the GreenWatch Android app for this feature.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
                  <button
                    type="button"
                    className="gw-btn primary"
                    onClick={() => setDownloadModalOpen(true)}
                  >
                    Download Android App
                  </button>
                  <button
                    type="button"
                    className="gw-btn secondary"
                    onClick={() => setTab(appRole === 'ngo_admin' ? 'admin' : 'map')}
                  >
                    Back to {appRole === 'ngo_admin' ? 'Admin' : 'Map'}
                  </button>
                </div>
              </div>
            )}

            {tab === 'capture' && session && !isWeb && (
              <Capture key={`cap-${drivesVersion}`} userId={session.user.id} onQueueChange={refreshPending} />
            )}

            {tab === 'survival' && session && !isWeb && (
              <Survival userId={session.user.id} onQueueChange={refreshPending} />
            )}

            {tab === 'ranks' && session && appRole === 'volunteer' && (
              <VolunteerBadgesAndLeaderboard supabase={supabase} userId={session.user.id} />
            )}

            {tab === 'drone' && appRole !== 'public' && <DroneAudit />}

            {tab === 'map' && <MapView key={`map-${drivesVersion}`} supabase={supabase} />}

            {tab === 'cutting' && <CuttingAlert supabase={supabase} />}

            {tab === 'admin' && appRole === 'ngo_admin' && session && (
              <AdminDashboard
                key={`adm-${drivesVersion}`}
                supabase={supabase}
                userId={session.user.id}
                organizationId={profile?.organization_id}
                orgName={profile?.org_name}
                orgType={profile?.org_type}
                onOpenCreateDrive={(seed) => { setDriveSeed(seed ?? null); setShowCreateDrive(true); }}
              />
            )}
          </ErrorBoundary>
        </main>
      </div>

      <nav className="gw-mobile-nav">
        {allowedTabs.map((key) => (
          <button
            key={key}
            type="button"
            className={`gw-mob-btn ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            <NavIcon tab={key} />
            <span>{t(lang, `tab.${key}`, TAB_META[key].label)}</span>
          </button>
        ))}
      </nav>
      <SuperAdminOverlay
        open={superAdminOpen}
        onClose={() => setSuperAdminOpen(false)}
        supabase={supabase}
      />
      <DownloadAppModal
        open={downloadModalOpen}
        onClose={() => setDownloadModalOpen(false)}
      />
    </div>
  );
}
