import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { downloadImpactCertificate } from '../lib/certificate';
import { getSavedLang, type LangCode, subscribeLang, t } from '../lib/i18n';

interface ReminderItem {
  tree_id: string;
  species: string | null;
  drive_title: string | null;
  planted_on: string;
  days_since_planted: number;
  milestone_days_due: number;
}

interface VolunteerStats {
  name: string | null;
  org_or_usn: string | null;
  total_planted: number;
  verified_saplings: number;
  survival_rate_pct: number | null;
  first_planted_on?: string | null;
  last_planted_on?: string | null;
}

interface Props {
  supabase: SupabaseClient;
  userId: string;
  fallbackName?: string;
}

export function VolunteerRemindersBanner({ supabase, userId, fallbackName }: Props) {
  const [lang, setLang] = useState<LangCode>(() => getSavedLang());
  const [due, setDue] = useState<ReminderItem[]>([]);
  const [stats, setStats] = useState<VolunteerStats | null>(null);
  const [trust, setTrust] = useState<{ score: number; tier: string } | null>(null);
  const [certMsg, setCertMsg] = useState<string | null>(null);

  useEffect(() => subscribeLang(setLang), []);

  useEffect(() => {
    let active = true;
    async function load() {
      const [remRes, boardRes, trustRes] = await Promise.all([
        supabase
          .from('followup_reminders_due')
          .select('tree_id, species, drive_title, planted_on, days_since_planted, milestone_days_due')
          .eq('planted_by', userId)
          .limit(10),
        supabase
          .from('volunteer_leaderboard')
          .select('name, org_or_usn, total_planted, verified_saplings, survival_rate_pct, first_planted_on, last_planted_on')
          .eq('user_id', userId)
          .maybeSingle(),
        supabase
          .from('volunteer_trust_scores')
          .select('trust_score, trust_tier, total_uploads')
          .eq('user_id', userId)
          .maybeSingle(),
      ]);
      if (!active) return;
      if (remRes.data) setDue(remRes.data as ReminderItem[]);
      if (boardRes.data) setStats(boardRes.data as VolunteerStats);
      if (trustRes.data) {
        const row = trustRes.data as { trust_score: number; trust_tier?: string };
        setTrust({ score: row.trust_score, tier: row.trust_tier || 'high' });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [supabase, userId]);

  function handleDownloadCert() {
    const range =
      stats?.first_planted_on && stats?.last_planted_on
        ? `${stats.first_planted_on} to ${stats.last_planted_on}`
        : null;
    const id = downloadImpactCertificate({
      volunteerName: stats?.name || fallbackName || 'GreenWatch Volunteer',
      orgOrUsn: stats?.org_or_usn,
      verifiedSaplings: stats?.verified_saplings ?? 0,
      totalPlanted: stats?.total_planted ?? 0,
      survivalRatePct: Number(stats?.survival_rate_pct ?? 0),
      trustScore: trust?.score ?? 100,
      dateRange: range,
    });
    setCertMsg(`Certificate downloaded (${id})`);
  }

  return (
    <div style={{ display: 'grid', gap: 12, marginBottom: 16 }}>
      {/* Impact & Certificate Card */}
      <div className="gw-card" style={{ margin: 0, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 15 }}>
            {stats?.verified_saplings ?? 0} {t(lang, 'label.verified_saplings')} • {Number(stats?.survival_rate_pct ?? 0).toFixed(1)}% {t(lang, 'label.survival')}
          </div>
          {trust && (
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 2 }}>
              {t(lang, 'label.trust_score')}: {trust.tier === 'new' ? <strong>{t(lang, 'label.unrated')}</strong> : <><strong>{trust.score}/100</strong> ({trust.tier.toUpperCase()})</>}
            </div>
          )}
          {certMsg && <div style={{ fontSize: 12, color: '#1b4332', marginTop: 4 }}>{certMsg}</div>}
        </div>
        <button type="button" className="gw-btn primary sm" onClick={handleDownloadCert}>
          {t(lang, 'cta.certificate', 'Download Impact Certificate (PDF)')}
        </button>
      </div>

      {/* 30/90/180-Day Due Reminders */}
      {due.length > 0 && (
        <div className="gw-alert info" style={{ margin: 0 }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            {t(lang, 'section.reminders', 'Follow-Up Reminders Due')} ({due.length})
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {due.slice(0, 5).map((item) => (
              <li key={item.tree_id}>
                <strong>Day {item.milestone_days_due} due:</strong> {item.species || 'Sapling'} at {item.drive_title || 'Drive'} (planted {item.planted_on}, {item.days_since_planted}d ago)
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
