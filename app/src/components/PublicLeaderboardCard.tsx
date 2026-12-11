import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSavedLang, type LangCode, subscribeLang, t } from '../lib/i18n';

interface VolunteerRow {
  user_id: string;
  name: string | null;
  org_or_usn: string | null;
  verified_saplings: number;
  survival_rate_pct: number | null;
}

interface DriveRow {
  drive_id: string;
  area_name: string;
  verified_saplings: number;
  total_planted: number;
  survival_rate_pct: number | null;
}

interface SpeciesRow {
  species: string;
  total_planted: number;
  alive_count: number;
  survival_rate_pct: number | null;
}

export function PublicLeaderboardCard({ supabase }: { supabase: SupabaseClient }) {
  const [lang, setLang] = useState<LangCode>(() => getSavedLang());
  const [volunteers, setVolunteers] = useState<VolunteerRow[]>([]);
  const [drives, setDrives] = useState<DriveRow[]>([]);
  const [species, setSpecies] = useState<SpeciesRow[]>([]);

  useEffect(() => subscribeLang(setLang), []);

  useEffect(() => {
    let active = true;
    async function load() {
      const [vRes, dRes, sRes] = await Promise.all([
        supabase.from('volunteer_leaderboard').select('user_id, name, org_or_usn, verified_saplings, survival_rate_pct').limit(8),
        supabase.from('drive_leaderboard').select('drive_id, area_name, verified_saplings, total_planted, survival_rate_pct').limit(8),
        supabase.from('species_survival_stats').select('species, total_planted, alive_count, survival_rate_pct').limit(8),
      ]);
      if (!active) return;
      if (vRes.data) setVolunteers(vRes.data as VolunteerRow[]);
      if (dRes.data) setDrives(dRes.data as DriveRow[]);
      if (sRes.data) setSpecies(sRes.data as SpeciesRow[]);
    }
    void load();
    return () => {
      active = false;
    };
  }, [supabase]);

  if (!volunteers.length && !drives.length && !species.length) return null;

  return (
    <div style={{ display: 'grid', gap: 16, marginTop: 18 }}>
      <div className="gw-card" style={{ margin: 0 }}>
        <h3 className="gw-card-title" style={{ marginBottom: 12 }}>
          {t(lang, 'section.leaderboard', 'Top Volunteers & Areas')}
        </h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-secondary)', marginBottom: 6 }}>VOLUNTEERS</div>
            {volunteers.map((v, idx) => (
              <div key={v.user_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(0,0,0,0.06)', fontSize: 13 }}>
                <span><strong>#{idx + 1}</strong> {v.name || 'Volunteer'}</span>
                <span>{v.verified_saplings} verified • {Number(v.survival_rate_pct ?? 0).toFixed(0)}%</span>
              </div>
            ))}
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-secondary)', marginBottom: 6 }}>AREAS / DRIVES</div>
            {drives.map((d, idx) => (
              <div key={d.drive_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(0,0,0,0.06)', fontSize: 13 }}>
                <span><strong>#{idx + 1}</strong> {d.area_name}</span>
                <span>{d.verified_saplings}/{d.total_planted} • {Number(d.survival_rate_pct ?? 0).toFixed(0)}%</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {species.length > 0 && (
        <div className="gw-card" style={{ margin: 0 }}>
          <h3 className="gw-card-title" style={{ marginBottom: 12 }}>
            {t(lang, 'section.species', 'Survival Rate by Species')}
          </h3>
          <div style={{ display: 'grid', gap: 10 }}>
            {species.map((sp) => {
              const pct = Number(sp.survival_rate_pct ?? 0);
              return (
                <div key={sp.species}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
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
    </div>
  );
}
