import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { downloadCsv } from '../lib/csvExport';
import { t, useLang } from '../lib/i18n';

interface QueueTreeRow {
  id: string | number;
  species: string | null;
  status: string | null;
  photo_url: string | null;
  admin_verified: boolean;
  duplicate_flag: boolean;
  out_of_drive_zone: boolean;
  blur_score: number | null;
  created_at: string;
}

interface DriveRow {
  id: number;
  title: string;
  drive_date: string;
  geofence_radius_m: number;
  target_count: number;
  status: string;
}

export function AdminDashboard({
  supabase,
  onOpenCreateDrive,
}: {
  supabase: SupabaseClient;
  onOpenCreateDrive: () => void;
}) {
  const lang = useLang();
  const [queue, setQueue] = useState<QueueTreeRow[]>([]);
  const [drives, setDrives] = useState<DriveRow[]>([]);
  const [verifiedTotal, setVerifiedTotal] = useState(0);
  const [cuttingAlertsCount, setCuttingAlertsCount] = useState(0);
  const [busyId, setBusyId] = useState<string | number | null>(null);
  const [zoomPhoto, setZoomPhoto] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [pendingRes, verifiedRes, drivesRes, cutRes] = await Promise.all([
      supabase
        .from('trees')
        .select('id, species, status, photo_url, admin_verified, duplicate_flag, out_of_drive_zone, blur_score, created_at')
        .eq('admin_verified', false)
        .order('created_at', { ascending: true })
        .limit(100),
      supabase
        .from('trees')
        .select('id', { count: 'exact', head: true })
        .eq('admin_verified', true),
      supabase
        .from('plantation_drives')
        .select('id, title, drive_date, geofence_radius_m, target_count, status')
        .order('drive_date', { ascending: false })
        .limit(50),
      supabase
        .from('public_cutting_reports')
        .select('id', { count: 'exact', head: true }),
    ]);
    if (pendingRes.data) setQueue(pendingRes.data as QueueTreeRow[]);
    if (typeof verifiedRes.count === 'number') setVerifiedTotal(verifiedRes.count);
    if (drivesRes.data) setDrives(drivesRes.data as DriveRow[]);
    if (typeof cutRes.count === 'number') setCuttingAlertsCount(cutRes.count);
  }, [supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleApprove(row: QueueTreeRow) {
    setBusyId(row.id);
    setNotice(null);
    const { error } = await supabase
      .from('trees')
      .update({ admin_verified: true })
      .eq('id', row.id);
    if (error) {
      setNotice(error.message);
    } else {
      setQueue((prev) => prev.filter((item) => item.id !== row.id));
      setVerifiedTotal((c) => c + 1);
    }
    setBusyId(null);
  }

  async function handleRevoke(row: QueueTreeRow) {
    setBusyId(row.id);
    setNotice(null);
    const { error } = await supabase.from('trees').delete().eq('id', row.id);
    if (error) {
      setNotice(`Delete failed (check admin DELETE policy): ${error.message}`);
      setBusyId(null);
      return;
    }
    setQueue((prev) => prev.filter((item) => item.id !== row.id));
    setVerifiedTotal((c) => c + 1);
    setBusyId(null);
  }

  async function handleExport(table: 'trees' | 'survival_logs', filename: string) {
    const { data, error } = await supabase.from(table).select('*').limit(5000);
    if (error || !data?.length) {
      setNotice(error ? error.message : `No records in ${table}.`);
      return;
    }
    downloadCsv(filename, data as Record<string, unknown>[]);
    setNotice(`Exported ${data.length} rows to ${filename}`);
  }

  function reviewReason(row: QueueTreeRow): string {
    const flags: string[] = [];
    if (row.duplicate_flag) flags.push('Possible Duplicate');
    if (row.out_of_drive_zone) flags.push('Outside Drive Zone');
    if (flags.length === 0) flags.push('Low Confidence / Unverified Photo');
    return flags.join(' · ');
  }

  const activeDrivesCount = drives.filter((d) => d.status !== 'completed').length;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {notice && <div className="gw-alert info" style={{ margin: 0 }}>{notice}</div>}

      {/* Admin-only Stats & Drive Management */}
      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="gw-card-title">{t(lang, 'admin.drives_control')}</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              {t(lang, 'admin.drives_sub')}
            </p>
          </div>
          <button type="button" className="gw-btn primary sm" onClick={onOpenCreateDrive}>
            {t(lang, 'admin.create_drive_btn')}
          </button>
        </div>

        <div className="gw-stat-strip" style={{ margin: '0 0 12px 0' }}>
          <div className="gw-metric">
            <div className="gw-metric-k">{t(lang, 'admin.verified_reviewed')}</div>
            <div className="gw-metric-v" style={{ fontSize: 20 }}>{verifiedTotal}</div>
          </div>
          <div className="gw-metric">
            <div className="gw-metric-k">{t(lang, 'admin.active_drives')}</div>
            <div className="gw-metric-v" style={{ fontSize: 20 }}>{activeDrivesCount}</div>
          </div>
          <div className="gw-metric">
            <div className="gw-metric-k">{t(lang, 'admin.cutting_alerts')}</div>
            <div className="gw-metric-v" style={{ fontSize: 20 }}>{cuttingAlertsCount}</div>
          </div>
        </div>

        {drives.length === 0 ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>
            No plantation drives yet. Click &ldquo;{t(lang, 'admin.create_drive_btn')}&rdquo; to launch your first drive.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {drives.map((d) => (
              <div
                key={d.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'rgba(0,0,0,0.03)',
                  fontSize: 13,
                }}
              >
                <div>
                  <strong>{d.title}</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>
                    {d.drive_date} · Target {d.target_count} · {d.geofence_radius_m} m geofence
                  </div>
                </div>
                <span className={`gw-badge ${d.status === 'ongoing' ? 'ok' : 'neutral'}`}>{d.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Photo Review Queue (Only flagged/unverified items; Approve or Revoke) */}
      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="gw-card-title">{t(lang, 'admin.review_queue')}</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              {queue.length} {t(lang, 'admin.in_queue')} · {verifiedTotal} verified
            </p>
          </div>
          <span className={`gw-badge ${queue.length > 0 ? 'warn' : 'ok'}`}>
            {queue.length} {t(lang, 'admin.pending_suffix')}
          </span>
        </div>

        {queue.length === 0 ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>
            {t(lang, 'admin.queue_clear')}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            {queue.map((row) => (
              <div
                key={String(row.id)}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  overflow: 'hidden',
                  background: '#ffffff',
                }}
              >
                {row.photo_url && (
                  <div
                    onClick={() => setZoomPhoto(row.photo_url)}
                    style={{ position: 'relative', cursor: 'zoom-in', background: '#0f1f18' }}
                  >
                    <img
                      src={row.photo_url}
                      alt={row.species || 'Flagged sapling'}
                      style={{ width: '100%', maxHeight: 240, objectFit: 'cover', display: 'block' }}
                    />
                    <span
                      style={{
                        position: 'absolute',
                        bottom: 8,
                        right: 8,
                        background: 'rgba(0,0,0,0.65)',
                        color: '#ffffff',
                        fontSize: 11,
                        padding: '3px 8px',
                        borderRadius: 999,
                      }}
                    >
                      {t(lang, 'admin.tap_inspect')}
                    </span>
                  </div>
                )}

                <div style={{ padding: 12, display: 'grid', gap: 10 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14.5 }}>
                      {row.species || 'Unidentified Sapling'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 2 }}>
                      {reviewReason(row)}
                      {row.blur_score !== null ? ` · Sharpness ${row.blur_score}` : ''}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      className="gw-btn primary sm"
                      onClick={() => void handleApprove(row)}
                    >
                      {busyId === row.id ? '...' : t(lang, 'admin.approve')}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      className="gw-btn sm"
                      style={{ borderColor: '#fca5a5', color: '#b91c1c' }}
                      onClick={() => void handleRevoke(row)}
                    >
                      {busyId === row.id ? '...' : t(lang, 'admin.revoke')}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Exports */}
      <div className="gw-card" style={{ margin: 0 }}>
        <h3 className="gw-card-title" style={{ marginBottom: 10 }}>{t(lang, 'admin.exports')}</h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="gw-btn primary sm" onClick={() => void handleExport('trees', 'greenwatch-plantations.csv')}>
            {t(lang, 'cta.export_trees')}
          </button>
          <button type="button" className="gw-btn sm" onClick={() => void handleExport('survival_logs', 'greenwatch-survival.csv')}>
            {t(lang, 'cta.export_survival')}
          </button>
        </div>
      </div>

      {zoomPhoto && (
        <div
          onClick={() => setZoomPhoto(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0,0,0,0.9)',
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
        >
          <img
            src={zoomPhoto}
            alt="Full sapling preview"
            style={{ maxWidth: '100%', maxHeight: '88vh', borderRadius: 10, objectFit: 'contain' }}
          />
        </div>
      )}
    </div>
  );
}