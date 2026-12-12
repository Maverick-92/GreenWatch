import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { downloadCsv } from '../lib/csvExport';
import { t, useLang } from '../lib/i18n';

interface TreeRow {
  id: string | number;
  species: string | null;
  status: string | null;
  admin_verified: boolean;
  duplicate_flag: boolean;
  out_of_drive_zone: boolean;
  blur_score: number | null;
  created_at: string;
}

interface SpeciesRow {
  species: string;
  total_planted: number;
  alive_count: number;
  survival_rate_pct: number | null;
}

export function AdminDashboard({ supabase }: { supabase: SupabaseClient }) {
  const lang = useLang();
  const [trees, setTrees] = useState<TreeRow[]>([]);
  const [species, setSpecies] = useState<SpeciesRow[]>([]);
  const [busyId, setBusyId] = useState<string | number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [tRes, sRes] = await Promise.all([
      supabase
        .from('trees')
        .select('id, species, status, admin_verified, duplicate_flag, out_of_drive_zone, blur_score, created_at')
        .order('created_at', { ascending: false })
        .limit(100),
      supabase.from('species_survival_stats').select('species, total_planted, alive_count, survival_rate_pct'),
    ]);
    if (tRes.data) setTrees(tRes.data as TreeRow[]);
    if (sRes.data) setSpecies(sRes.data as SpeciesRow[]);
  }, [supabase]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleVerify(row: TreeRow) {
    setBusyId(row.id);
    const next = !row.admin_verified;
    const { error } = await supabase.from('trees').update({ admin_verified: next }).eq('id', row.id);
    if (!error) {
      setTrees((prev) => prev.map((r) => (r.id === row.id ? { ...r, admin_verified: next } : r)));
    } else {
      setNotice(error.message);
    }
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

  const verifiedCount = trees.filter((r) => r.admin_verified).length;
  const flaggedCount = trees.filter((r) => r.duplicate_flag || r.out_of_drive_zone).length;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {notice && <div className="gw-alert info" style={{ margin: 0 }}>{notice}</div>}

      <div className="gw-card" style={{ margin: 0 }}>
        <h3 className="gw-card-title" style={{ marginBottom: 10 }}>{t(lang, 'admin.exports')}</h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12, fontSize: 13 }}>
          <span>Total Loaded: <strong>{trees.length}</strong></span>
          <span>Verified: <strong>{verifiedCount}</strong></span>
          <span>Flagged (Duplicate/Geofence): <strong>{flaggedCount}</strong></span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="gw-btn primary sm" onClick={() => void handleExport('trees', 'greenwatch-plantations.csv')}>
            {t(lang, 'cta.export_trees')}
          </button>
          <button type="button" className="gw-btn sm" onClick={() => void handleExport('survival_logs', 'greenwatch-survival.csv')}>
            {t(lang, 'cta.export_survival')}
          </button>
        </div>
      </div>

      {species.length > 0 && (
        <div className="gw-card" style={{ margin: 0 }}>
          <h3 className="gw-card-title" style={{ marginBottom: 12 }}>{t(lang, 'section.species')}</h3>
          <div style={{ display: 'grid', gap: 8 }}>
            {species.map((sp) => {
              const pct = Number(sp.survival_rate_pct ?? 0);
              return (
                <div key={sp.species}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 3 }}>
                    <strong>{sp.species}</strong>
                    <span>{pct.toFixed(1)}% ({sp.alive_count}/{sp.total_planted})</span>
                  </div>
                  <div style={{ height: 8, background: '#e5e7eb', borderRadius: 999, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, Math.max(0, pct))}%`, height: '100%', background: pct >= 75 ? '#2d6a4f' : pct >= 50 ? '#d97706' : '#dc2626' }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="gw-card" style={{ margin: 0 }}>
        <h3 className="gw-card-title" style={{ marginBottom: 12 }}>{t(lang, 'admin.review_queue')}</h3>
        {trees.length === 0 ? (
          <p className="gw-card-sub">No sapling records found yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {trees.map((row) => (
              <div
                key={String(row.id)}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '10px 0',
                  borderBottom: '1px solid rgba(0,0,0,0.07)',
                  fontSize: 13,
                }}
              >
                <div>
                  <strong>{row.species || 'Unidentified Sapling'}</strong> • {row.status || 'Alive'}
                  <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                    Blur: {row.blur_score ?? '—'}
                    {row.duplicate_flag ? ' • DUPLICATE' : ''}
                    {row.out_of_drive_zone ? ' • OUT OF ZONE' : ''}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyId === row.id}
                  className={`gw-btn sm ${row.admin_verified ? '' : 'primary'}`}
                  onClick={() => void toggleVerify(row)}
                >
                  {row.admin_verified ? t(lang, 'admin.revoke') : t(lang, 'admin.approve')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}