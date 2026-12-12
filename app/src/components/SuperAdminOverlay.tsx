import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { downloadImpactCertificate } from '../lib/certificate';
import { downloadCsv } from '../lib/csvExport';

const API_BASE = (
  import.meta.env.VITE_API_BASE_URL ||
  import.meta.env.VITE_IMAGE_API_URL ||
  'https://greenwatch-api-6gmf.onrender.com'
).replace(/\/$/, '');

const OPS_TOKEN_KEY = 'gw_ops_token';

interface SpeciesStat {
  species: string;
  total_planted: number;
  verified_count: number;
  alive_count: number;
  dead_count: number;
  survival_rate_pct: number | null;
}

interface TrustRow {
  user_id: string;
  name: string | null;
  email: string | null;
  org_or_usn: string | null;
  role: string | null;
  total_uploads: number;
  verified_uploads: number;
  duplicate_hits: number;
  geofence_flags: number;
  low_blur_hits: number;
  burst_hits: number;
  avg_blur_score: number;
  trust_score: number;
  trust_tier?: string;
  requires_manual_review?: boolean;
}

interface ReminderRow {
  tree_id: string | number;
  drive_title: string | null;
  volunteer_name: string | null;
  volunteer_email: string | null;
  species: string | null;
  planted_on: string;
  days_since_planted: number;
  checkin_count: number;
  milestone_days_due: number;
}

interface VolunteerLeaderRow {
  user_id: string;
  name: string | null;
  org_or_usn: string | null;
  total_planted: number;
  verified_saplings: number;
  verified_alive: number;
  survival_rate_pct: number | null;
  first_planted_on?: string | null;
  last_planted_on?: string | null;
}

interface DriveLeaderRow {
  drive_id: string | number;
  area_name: string;
  target_count: number | null;
  total_planted: number;
  verified_saplings: number;
  alive_count: number;
  survival_rate_pct: number | null;
}

interface NdviSiteRow {
  drive_id: string | number;
  area_name: string;
  total_planted: number;
  reported_alive_pct: number;
  ndvi_baseline: number;
  ndvi_current: number;
  ndvi_delta: number;
  ndvi_source: string;
  status: 'NDVI_SURVIVAL_MISMATCH' | 'CONSISTENT';
}

type AdminTab = 'ndvi' | 'species_trust' | 'reminders_boards' | 'exports';

interface SuperAdminOverlayProps {
  open: boolean;
  onClose: () => void;
  supabase: SupabaseClient;
}

export function SuperAdminOverlay({ open, onClose, supabase }: SuperAdminOverlayProps) {
  const [token, setToken] = useState<string>(() => sessionStorage.getItem(OPS_TOKEN_KEY) || '');
  const [operator, setOperator] = useState<string>('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [passkey, setPasskey] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('ndvi');
  const [loadingData, setLoadingData] = useState(false);
  const [runningJob, setRunningJob] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [speciesStats, setSpeciesStats] = useState<SpeciesStat[]>([]);
  const [trustRows, setTrustRows] = useState<TrustRow[]>([]);
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [volunteerBoard, setVolunteerBoard] = useState<VolunteerLeaderRow[]>([]);
  const [driveBoard, setDriveBoard] = useState<DriveLeaderRow[]>([]);
  const [ndviSites, setNdviSites] = useState<NdviSiteRow[]>([]);

  const loadAnalytics = useCallback(async (opsToken: string) => {
    setLoadingData(true);
    setDataError(null);
    try {
      const [spRes, trRes, remRes, vbRes, dbRes, ndviResp] = await Promise.all([
        supabase.from('species_survival_stats').select('*'),
        supabase.from('volunteer_trust_scores').select('*'),
        supabase.from('followup_reminders_due').select('*'),
        supabase.from('volunteer_leaderboard').select('*'),
        supabase.from('drive_leaderboard').select('*'),
        fetch(`${API_BASE}/ops/ndvi-crosscheck`, {
          headers: { 'x-ops-token': opsToken },
        }).catch(() => null),
      ]);

      if (spRes.data) setSpeciesStats(spRes.data as SpeciesStat[]);
      if (trRes.data) setTrustRows(trRes.data as TrustRow[]);
      if (remRes.data) setReminders(remRes.data as ReminderRow[]);
      if (vbRes.data) setVolunteerBoard(vbRes.data as VolunteerLeaderRow[]);
      if (dbRes.data) setDriveBoard(dbRes.data as DriveLeaderRow[]);

      if (ndviResp && ndviResp.status === 401) {
        sessionStorage.removeItem(OPS_TOKEN_KEY);
        setToken('');
        setAuthError('Operator session expired. Please sign in again.');
        return;
      }

      if (ndviResp && ndviResp.ok) {
        const json = (await ndviResp.json()) as { sites?: NdviSiteRow[] };
        setNdviSites(json.sites || []);
      }

      const firstErr = spRes.error || trRes.error || remRes.error || vbRes.error || dbRes.error;
      if (firstErr) {
        setDataError(`Supabase view warning: ${firstErr.message}`);
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Failed to load analytics.');
    } finally {
      setLoadingData(false);
    }
  }, [supabase]);

  useEffect(() => {
    if (open && token) {
      void loadAnalytics(token);
    }
  }, [open, token, loadAnalytics]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const res = await fetch(`${API_BASE}/ops/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, passkey }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(body.detail || 'Invalid operator credentials');
      }
      const data = (await res.json()) as { token: string; operator: string };
      sessionStorage.setItem(OPS_TOKEN_KEY, data.token);
      setToken(data.token);
      setOperator(data.operator || username);
      setPassword('');
      setPasskey('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    sessionStorage.removeItem(OPS_TOKEN_KEY);
    setToken('');
    setOperator('');
  }

  async function handleRunReminderJob() {
    if (!token) return;
    setRunningJob(true);
    setDataError(null);
    try {
      const res = await fetch(`${API_BASE}/ops/reminders/run`, {
        method: 'POST',
        headers: { 'x-ops-token': token },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(body.detail || 'Reminder scheduler failed');
      }
      const out = (await res.json()) as { flagged_new?: number; auto_resolved?: number };
      setNotice(`Reminder job complete: ${out.flagged_new ?? 0} newly flagged, ${out.auto_resolved ?? 0} auto-resolved.`);
      await loadAnalytics(token);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Failed to run scheduler');
    } finally {
      setRunningJob(false);
    }
  }

  async function exportRawTable(table: 'trees' | 'survival_logs', filename: string) {
    const { data, error } = await supabase.from(table).select('*').limit(5000);
    if (error || !data?.length) {
      setDataError(error ? error.message : `No rows found in ${table}.`);
      return;
    }
    downloadCsv(filename, data as Record<string, unknown>[]);
    setNotice(`Exported ${data.length} rows from ${table}.`);
  }

  function handleIssueCert(v: VolunteerLeaderRow) {
    const trust = trustRows.find((t) => t.user_id === v.user_id)?.trust_score ?? 0;
    const range =
      v.first_planted_on && v.last_planted_on
        ? `${v.first_planted_on} to ${v.last_planted_on}`
        : null;
    const certId = downloadImpactCertificate({
      volunteerName: v.name || 'GreenWatch Volunteer',
      orgOrUsn: v.org_or_usn,
      verifiedSaplings: v.verified_saplings,
      totalPlanted: v.total_planted,
      survivalRatePct: Number(v.survival_rate_pct ?? 0),
      trustScore: trust,
      dateRange: range,
    });
    setNotice(`Generated PDF certificate (${certId}) for ${v.name || 'Volunteer'}.`);
  }

  if (!open) return null;

  const mismatchCount = ndviSites.filter((s) => s.status === 'NDVI_SURVIVAL_MISMATCH').length;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9500,
        background: '#0b1411',
        color: '#e6f4ee',
        overflowY: 'auto',
        padding: '20px 18px 40px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <div style={{ maxWidth: 1180, margin: '0 auto' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            borderBottom: '1px solid #1e3a2f',
            paddingBottom: 14,
            marginBottom: 20,
          }}
        >
          <div>
            <div style={{ fontSize: 11, letterSpacing: 1.4, color: '#52b788', fontWeight: 700 }}>
              GREENWATCH ANALYTICS CONSOLE
            </div>
            <h2 style={{ margin: '4px 0 0', fontSize: 21 }}>
              Super Admin Dashboard {operator ? `• ${operator}` : ''}
            </h2>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {token && (
              <>
                <button
                  type="button"
                  onClick={() => void loadAnalytics(token)}
                  disabled={loadingData}
                  style={btnStyle('#1b4332', '#d8f3dc')}
                >
                  {loadingData ? 'Refreshing...' : 'Refresh'}
                </button>
                <button type="button" onClick={handleLogout} style={btnStyle('#2b2121', '#f8b4b4')}>
                  Lock Console
                </button>
              </>
            )}
            <button type="button" onClick={onClose} style={btnStyle('#1f2937', '#e5e7eb')}>
              Close ×
            </button>
          </div>
        </div>

        {!token ? (
          <div
            style={{
              maxWidth: 420,
              margin: '50px auto',
              background: '#111f1a',
              border: '1px solid #1e3a2f',
              borderRadius: 12,
              padding: 24,
            }}
          >
            <h3 style={{ margin: '0 0 6px', fontSize: 18 }}>Operator Authentication</h3>
            <p style={{ margin: '0 0 18px', fontSize: 13, color: '#9ca3af' }}>
              Sign in with FastAPI operator credentials to access GreenWatch analytics and exports.
            </p>
            {authError && (
              <div style={{ background: '#3b1818', color: '#fca5a5', padding: '10px 12px', borderRadius: 8, marginBottom: 14, fontSize: 13 }}>
                {authError}
              </div>
            )}
            <form onSubmit={handleLogin}>
              <label style={labelStyle}>Operator Username</label>
              <input style={inputStyle} value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" />
              <label style={labelStyle}>Password</label>
              <input style={inputStyle} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
              <label style={labelStyle}>Passkey</label>
              <input style={inputStyle} type="password" value={passkey} onChange={(e) => setPasskey(e.target.value)} required />
              <button
                type="submit"
                disabled={authLoading}
                style={{ ...btnStyle('#2d6a4f', '#ffffff'), width: '100%', padding: '10px 14px', marginTop: 8 }}
              >
                {authLoading ? 'Verifying...' : 'Unlock Dashboard'}
              </button>
            </form>
          </div>
        ) : (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 18 }}>
              <StatCard label="Species Tracked" value={String(speciesStats.length)} />
              <StatCard label="Volunteers" value={String(trustRows.length)} />
              <StatCard label="Follow-Ups Due" value={String(reminders.length)} accent={reminders.length > 0 ? '#fbbf24' : '#52b788'} />
              <StatCard label="NDVI Mismatches" value={String(mismatchCount)} accent={mismatchCount > 0 ? '#f87171' : '#52b788'} />
              <StatCard label="Active Drives" value={String(driveBoard.length)} />
            </div>

            {dataError && (
              <div style={{ background: '#3b2b12', color: '#fde68a', padding: '10px 14px', borderRadius: 8, marginBottom: 14, fontSize: 13 }}>
                {dataError}
              </div>
            )}
            {notice && (
              <div style={{ background: '#123524', color: '#a7f3d0', padding: '10px 14px', borderRadius: 8, marginBottom: 14, fontSize: 13 }}>
                {notice}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
              {(
                [
                  ['ndvi', 'Satellite NDVI Cross-Check'],
                  ['species_trust', 'Species Survival & Trust'],
                  ['reminders_boards', 'Reminders & Leaderboards'],
                  ['exports', 'CSV Exports & Certificates'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  style={btnStyle(activeTab === id ? '#2d6a4f' : '#13241e', activeTab === id ? '#ffffff' : '#b7e4c7')}
                >
                  {label}
                </button>
              ))}
            </div>

            {activeTab === 'ndvi' && (
              <div style={panelStyle}>
                <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>Satellite NDVI vs. Reported Survival Cross-Check</h3>
                <p style={{ margin: '0 0 14px', fontSize: 12, color: '#9ca3af' }}>
                  Sentinel-2 operates at 10 m pixel resolution; NDVI deltas represent a site-level signal across clustered plantations (~60 m radius), not single-sapling verification.
                </p>
                {ndviSites.length === 0 ? (
                  <p style={{ color: '#9ca3af', fontSize: 13 }}>
                    No drive records returned by <code>/ops/ndvi-crosscheck</code> yet. Verify <code>SUPABASE_URL</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code> in Render.
                  </p>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={tableStyle}>
                      <thead>
                        <tr>
                          <th style={thStyle}>Drive / Area</th>
                          <th style={thStyle}>Planted</th>
                          <th style={thStyle}>Reported Alive %</th>
                          <th style={thStyle}>Baseline NDVI</th>
                          <th style={thStyle}>Current NDVI</th>
                          <th style={thStyle}>Delta</th>
                          <th style={thStyle}>Source</th>
                          <th style={thStyle}>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ndviSites.map((s) => (
                          <tr key={String(s.drive_id)}>
                            <td style={tdStyle}>{s.area_name}</td>
                            <td style={tdStyle}>{s.total_planted}</td>
                            <td style={tdStyle}>{s.reported_alive_pct}%</td>
                            <td style={tdStyle}>{s.ndvi_baseline}</td>
                            <td style={tdStyle}>{s.ndvi_current}</td>
                            <td style={{ ...tdStyle, color: s.ndvi_delta <= 0 ? '#fca5a5' : '#86efac' }}>
                              {s.ndvi_delta >= 0 ? `+${s.ndvi_delta}` : s.ndvi_delta}
                            </td>
                            <td style={tdStyle}>{s.ndvi_source}</td>
                            <td style={tdStyle}>
                              <span
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  fontSize: 11,
                                  fontWeight: 700,
                                  background: s.status === 'NDVI_SURVIVAL_MISMATCH' ? '#4c1d1d' : '#143b29',
                                  color: s.status === 'NDVI_SURVIVAL_MISMATCH' ? '#fca5a5' : '#86efac',
                                }}
                              >
                                {s.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'species_trust' && (
              <div style={{ display: 'grid', gap: 18 }}>
                <div style={panelStyle}>
                  <h3 style={{ margin: '0 0 14px', fontSize: 16 }}>Survival Rate by Species</h3>
                  {speciesStats.length === 0 ? (
                    <p style={{ color: '#9ca3af', fontSize: 13 }}>No species records found yet.</p>
                  ) : (
                    <div style={{ display: 'grid', gap: 10 }}>
                      {speciesStats.map((sp) => {
                        const pct = Number(sp.survival_rate_pct ?? 0);
                        return (
                          <div key={sp.species}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                              <strong>{sp.species}</strong>
                              <span style={{ color: '#b7e4c7' }}>
                                {pct.toFixed(1)}% alive ({sp.alive_count}/{sp.total_planted} planted, {sp.verified_count} verified)
                              </span>
                            </div>
                            <div style={{ height: 10, background: '#192d26', borderRadius: 999, overflow: 'hidden' }}>
                              <div
                                style={{
                                  width: `${Math.min(100, Math.max(0, pct))}%`,
                                  height: '100%',
                                  background: pct >= 75 ? '#52b788' : pct >= 50 ? '#fbbf24' : '#ef4444',
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div style={panelStyle}>
                  <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Volunteer Trust Scores</h3>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={tableStyle}>
                      <thead>
                        <tr>
                          <th style={thStyle}>Volunteer</th>
                          <th style={thStyle}>USN / Org</th>
                          <th style={thStyle}>Verified / Total</th>
                          <th style={thStyle}>Duplicates</th>
                          <th style={thStyle}>Geofence</th>
                          <th style={thStyle}>Low Blur</th>
                          <th style={thStyle}>Bursts</th>
                          <th style={thStyle}>Trust Score</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trustRows.map((r) => (
                          <tr key={r.user_id}>
                            <td style={tdStyle}>{r.name || r.email || r.user_id.slice(0, 8)}</td>
                            <td style={tdStyle}>{r.org_or_usn || '—'}</td>
                            <td style={tdStyle}>{r.verified_uploads} / {r.total_uploads}</td>
                            <td style={tdStyle}>{r.duplicate_hits}</td>
                            <td style={tdStyle}>{r.geofence_flags}</td>
                            <td style={tdStyle}>{r.low_blur_hits}</td>
                            <td style={tdStyle}>{r.burst_hits}</td>
                            <td style={{ ...tdStyle, fontWeight: 700, color: r.total_uploads === 0 ? '#9ca3af' : r.trust_score >= 80 ? '#86efac' : r.trust_score >= 55 ? '#fde68a' : '#fca5a5' }}>
                              {r.total_uploads === 0 ? 'Unrated (NEW)' : `${r.trust_score} / 100 (${(r.trust_tier || 'high').toUpperCase()})`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'reminders_boards' && (
              <div style={{ display: 'grid', gap: 18 }}>
                <div style={panelStyle}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                    <h3 style={{ margin: 0, fontSize: 16 }}>30 / 90 / 180-Day Follow-Up Reminders Due</h3>
                    <button
                      type="button"
                      disabled={runningJob}
                      style={btnStyle('#2d6a4f', '#ffffff')}
                      onClick={() => void handleRunReminderJob()}
                    >
                      {runningJob ? 'Running Scheduler...' : 'Run Reminder Job Now'}
                    </button>
                  </div>
                  {reminders.length === 0 ? (
                    <p style={{ color: '#9ca3af', fontSize: 13 }}>No overdue follow-up reminders.</p>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table style={tableStyle}>
                        <thead>
                          <tr>
                            <th style={thStyle}>Milestone</th>
                            <th style={thStyle}>Species</th>
                            <th style={thStyle}>Drive</th>
                            <th style={thStyle}>Volunteer</th>
                            <th style={thStyle}>Planted On</th>
                            <th style={thStyle}>Age (Days)</th>
                            <th style={thStyle}>Check-Ins</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reminders.map((rem) => (
                            <tr key={String(rem.tree_id)}>
                              <td style={{ ...tdStyle, fontWeight: 700, color: '#fde68a' }}>Day {rem.milestone_days_due}</td>
                              <td style={tdStyle}>{rem.species || 'Unidentified'}</td>
                              <td style={tdStyle}>{rem.drive_title || '—'}</td>
                              <td style={tdStyle}>{rem.volunteer_name || rem.volunteer_email || '—'}</td>
                              <td style={tdStyle}>{rem.planted_on}</td>
                              <td style={tdStyle}>{rem.days_since_planted}</td>
                              <td style={tdStyle}>{rem.checkin_count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 18 }}>
                  <div style={panelStyle}>
                    <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Volunteer Leaderboard</h3>
                    <table style={tableStyle}>
                      <thead>
                        <tr>
                          <th style={thStyle}>#</th>
                          <th style={thStyle}>Volunteer</th>
                          <th style={thStyle}>Verified</th>
                          <th style={thStyle}>Survival %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {volunteerBoard.map((v, i) => (
                          <tr key={v.user_id}>
                            <td style={tdStyle}>{i + 1}</td>
                            <td style={tdStyle}>{v.name || 'Volunteer'} {v.org_or_usn ? `(${v.org_or_usn})` : ''}</td>
                            <td style={tdStyle}>{v.verified_saplings}</td>
                            <td style={tdStyle}>{Number(v.survival_rate_pct ?? 0).toFixed(1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div style={panelStyle}>
                    <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Area / Drive Leaderboard</h3>
                    <table style={tableStyle}>
                      <thead>
                        <tr>
                          <th style={thStyle}>#</th>
                          <th style={thStyle}>Area</th>
                          <th style={thStyle}>Verified / Planted</th>
                          <th style={thStyle}>Survival %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {driveBoard.map((d, i) => (
                          <tr key={String(d.drive_id)}>
                            <td style={tdStyle}>{i + 1}</td>
                            <td style={tdStyle}>{d.area_name}</td>
                            <td style={tdStyle}>{d.verified_saplings} / {d.total_planted}</td>
                            <td style={tdStyle}>{Number(d.survival_rate_pct ?? 0).toFixed(1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'exports' && (
              <div style={{ display: 'grid', gap: 18 }}>
                <div style={panelStyle}>
                  <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>CSV Exports</h3>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    <button type="button" style={btnStyle('#2d6a4f', '#ffffff')} onClick={() => void exportRawTable('trees', 'greenwatch-plantations-raw.csv')}>
                      Export Raw Plantations (trees) CSV
                    </button>
                    <button type="button" style={btnStyle('#2d6a4f', '#ffffff')} onClick={() => void exportRawTable('survival_logs', 'greenwatch-survival-logs-raw.csv')}>
                      Export Raw Survival Logs CSV
                    </button>
                    <button type="button" style={btnStyle('#1b4332', '#d8f3dc')} onClick={() => downloadCsv('greenwatch-species-survival.csv', speciesStats as unknown as Record<string, unknown>[])}>
                      Species Survival CSV
                    </button>
                    <button type="button" style={btnStyle('#1b4332', '#d8f3dc')} onClick={() => downloadCsv('greenwatch-trust-scores.csv', trustRows as unknown as Record<string, unknown>[])}>
                      Trust Scores CSV
                    </button>
                    <button type="button" style={btnStyle('#1b4332', '#d8f3dc')} onClick={() => downloadCsv('greenwatch-followup-reminders.csv', reminders as unknown as Record<string, unknown>[])}>
                      Reminders CSV
                    </button>
                    <button type="button" style={btnStyle('#1b4332', '#d8f3dc')} onClick={() => downloadCsv('greenwatch-ndvi-crosscheck.csv', ndviSites as unknown as Record<string, unknown>[])}>
                      NDVI Cross-Check CSV
                    </button>
                  </div>
                </div>

                <div style={panelStyle}>
                  <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Volunteer PDF Impact Certificates</h3>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={tableStyle}>
                      <thead>
                        <tr>
                          <th style={thStyle}>Volunteer</th>
                          <th style={thStyle}>USN / Org</th>
                          <th style={thStyle}>Verified Saplings</th>
                          <th style={thStyle}>Survival %</th>
                          <th style={thStyle}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {volunteerBoard.map((v) => (
                          <tr key={v.user_id}>
                            <td style={tdStyle}>{v.name || 'GreenWatch Volunteer'}</td>
                            <td style={tdStyle}>{v.org_or_usn || '—'}</td>
                            <td style={tdStyle}>{v.verified_saplings}</td>
                            <td style={tdStyle}>{Number(v.survival_rate_pct ?? 0).toFixed(1)}%</td>
                            <td style={tdStyle}>
                              <button type="button" style={btnStyle('#2d6a4f', '#ffffff')} onClick={() => handleIssueCert(v)}>
                                Download PDF
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value, accent = '#52b788' }: { label: string; value: string; accent?: string }) {
  return (
    <div style={{ background: '#111f1a', border: '1px solid #1e3a2f', borderRadius: 10, padding: '14px 16px' }}>
      <div style={{ fontSize: 11, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: 0.8 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: accent, marginTop: 4 }}>{value}</div>
    </div>
  );
}

const panelStyle: React.CSSProperties = {
  background: '#111f1a',
  border: '1px solid #1e3a2f',
  borderRadius: 12,
  padding: 18,
};

const tableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 13,
};

const thStyle: React.CSSProperties = {
  textAlign: 'left',
  padding: '8px 10px',
  borderBottom: '1px solid #244638',
  color: '#95d5b2',
  fontWeight: 600,
};

const tdStyle: React.CSSProperties = {
  padding: '8px 10px',
  borderBottom: '1px solid #192d26',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12,
  color: '#b7e4c7',
  marginBottom: 4,
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '9px 11px',
  borderRadius: 8,
  border: '1px solid #244638',
  background: '#0b1411',
  color: '#e6f4ee',
  marginBottom: 12,
  fontSize: 14,
};

function btnStyle(bg: string, color: string): React.CSSProperties {
  return {
    background: bg,
    color,
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 8,
    padding: '7px 12px',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  };
}