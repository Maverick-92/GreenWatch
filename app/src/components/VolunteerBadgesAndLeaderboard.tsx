import { LineSidebar, OdometerNumber } from './motion';
import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';

interface LeaderRow {
  user_id: string;
  name: string | null;
  org_or_usn: string | null;
  verified_saplings: number;
  total_planted: number;
}

interface VolunteerStats {
  totalPlanted: number;
  verifiedCount: number;
  uniqueSpecies: number;
  uniqueDrives: number;
  survivalChecks: number;
}

interface BadgeDef {
  id: string;
  icon: string;
  title: string;
  category: 'Planting' | 'Quality' | 'Species' | 'Care' | 'Drives';
  requirement: string;
  cheer: string;
  metric: keyof VolunteerStats;
  target: number;
}

export const ALL_BADGES: BadgeDef[] = [
  // 1. Planting Milestones (10)
  { id: 'p1', icon: '🌱', title: 'First Sprout', category: 'Planting', requirement: '1 sapling', cheer: 'Congrats on planting your very first sapling!', metric: 'totalPlanted', target: 1 },
  { id: 'p2', icon: '🌿', title: 'Double Roots', category: 'Planting', requirement: '2 saplings', cheer: 'Congrats on planting your 2nd sapling!', metric: 'totalPlanted', target: 2 },
  { id: 'p3', icon: '🍀', title: 'Green Hat-Trick', category: 'Planting', requirement: '3 saplings', cheer: '3 saplings strong — awesome momentum!', metric: 'totalPlanted', target: 3 },
  { id: 'p5', icon: '🪴', title: 'Seedling Starter', category: 'Planting', requirement: '5 saplings', cheer: 'Congrats on reaching 5 saplings planted!', metric: 'totalPlanted', target: 5 },
  { id: 'p10', icon: '🌳', title: 'Grove Builder', category: 'Planting', requirement: '10 saplings', cheer: 'Congrats on planting your 10th sapling!', metric: 'totalPlanted', target: 10 },
  { id: 'p15', icon: '🌲', title: 'Canopy Crew', category: 'Planting', requirement: '15 saplings', cheer: '15 saplings in the ground — amazing work!', metric: 'totalPlanted', target: 15 },
  { id: 'p25', icon: '🏆', title: 'Canopy Champion', category: 'Planting', requirement: '25 saplings', cheer: 'Incredible! Congrats on your 25th sapling!', metric: 'totalPlanted', target: 25 },
  { id: 'p40', icon: '🌴', title: 'Green Architect', category: 'Planting', requirement: '40 saplings', cheer: '40 saplings planted — you are transforming Bengaluru!', metric: 'totalPlanted', target: 40 },
  { id: 'p60', icon: '🏅', title: 'Forest Maker', category: 'Planting', requirement: '60 saplings', cheer: '60 saplings! True urban forestry leadership!', metric: 'totalPlanted', target: 60 },
  { id: 'p100', icon: '🌍', title: 'Century Forester', category: 'Planting', requirement: '100 saplings', cheer: 'Legendary! 100 saplings planted for Bengaluru!', metric: 'totalPlanted', target: 100 },

  // 2. Verified Quality (5)
  { id: 'v1', icon: '✅', title: 'First Verified', category: 'Quality', requirement: '1 verified', cheer: 'Your first sapling passed full verification!', metric: 'verifiedCount', target: 1 },
  { id: 'v5', icon: '🛡️', title: 'Trusted Planter', category: 'Quality', requirement: '5 verified', cheer: '5 verified saplings — high-trust contributor!', metric: 'verifiedCount', target: 5 },
  { id: 'v10', icon: '💎', title: 'Pure Proof', category: 'Quality', requirement: '10 verified', cheer: '10 verified saplings with zero fraud flags!', metric: 'verifiedCount', target: 10 },
  { id: 'v25', icon: '⭐', title: 'Gold Auditor', category: 'Quality', requirement: '25 verified', cheer: '25 verified saplings — Gold standard!', metric: 'verifiedCount', target: 25 },
  { id: 'v50', icon: '👑', title: 'Platinum Steward', category: 'Quality', requirement: '50 verified', cheer: '50 verified saplings — Platinum Steward unlocked!', metric: 'verifiedCount', target: 50 },

  // 3. Species Explorer (4)
  { id: 's2', icon: '🌺', title: 'Species Curious', category: 'Species', requirement: '2 species', cheer: 'You have logged 2 different plant species!', metric: 'uniqueSpecies', target: 2 },
  { id: 's4', icon: '🌻', title: 'Botany Scout', category: 'Species', requirement: '4 species', cheer: '4 unique species — boosting biodiversity!', metric: 'uniqueSpecies', target: 4 },
  { id: 's7', icon: '🦜', title: 'Biodiversity Hero', category: 'Species', requirement: '7 species', cheer: '7 unique species logged!', metric: 'uniqueSpecies', target: 7 },
  { id: 's10', icon: '🧬', title: 'Master Botanist', category: 'Species', requirement: '10 species', cheer: '10 distinct species — Master Botanist!', metric: 'uniqueSpecies', target: 10 },

  // 4. Survival Caretaker (4)
  { id: 'c1', icon: '💧', title: 'First Check-In', category: 'Care', requirement: '1 check-in', cheer: 'Thanks for checking on sapling survival!', metric: 'survivalChecks', target: 1 },
  { id: 'c3', icon: '☀️', title: 'Sapling Keeper', category: 'Care', requirement: '3 check-ins', cheer: '3 survival follow-ups completed!', metric: 'survivalChecks', target: 3 },
  { id: 'c10', icon: '🩺', title: 'Canopy Medic', category: 'Care', requirement: '10 check-ins', cheer: '10 survival check-ins — real post-planting care!', metric: 'survivalChecks', target: 10 },
  { id: 'c25', icon: '💚', title: 'Lifelong Guardian', category: 'Care', requirement: '25 check-ins', cheer: '25 survival check-ins — Lifelong Guardian!', metric: 'survivalChecks', target: 25 },

  // 5. Drive Pioneer (2)
  { id: 'd1', icon: '📍', title: 'Drive Pioneer', category: 'Drives', requirement: '1 drive', cheer: 'You joined your first official plantation drive!', metric: 'uniqueDrives', target: 1 },
  { id: 'd3', icon: '🚀', title: 'City Ranger', category: 'Drives', requirement: '3 drives', cheer: 'Active across 3 plantation drives!', metric: 'uniqueDrives', target: 3 },
];

export function getMilestoneCheer(newCount: number): { icon: string; title: string; cheer: string } | null {
  const match = ALL_BADGES.find((b) => b.metric === 'totalPlanted' && b.target === newCount);
  return match ? { icon: match.icon, title: match.title, cheer: match.cheer } : null;
}

export function VolunteerBadgesAndLeaderboard({
  supabase,
  userId,
}: {
  supabase: SupabaseClient;
  userId: string;
}) {
  const lang = useLang();
  const [leaders, setLeaders] = useState<LeaderRow[]>([]);
  const [stats, setStats] = useState<VolunteerStats>({
    totalPlanted: 0,
    verifiedCount: 0,
    uniqueSpecies: 0,
    uniqueDrives: 0,
    survivalChecks: 0,
  });
  const [filter, setFilter] = useState<'all' | 'unlocked' | 'locked'>('all');
  const [category, setCategory] = useState<'All' | BadgeDef['category']>('All');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [lbRes, myTreesRes, mySurvRes] = await Promise.all([
          supabase
            .from('volunteer_leaderboard')
            .select('user_id, name, verified_saplings, total_planted')
            .limit(20),
          supabase
            .from('trees')
            .select('species, admin_verified, drive_id')
            .eq('planted_by', userId)
            .limit(1000),
          supabase
            .from('survival_logs')
            .select('id', { count: 'exact', head: true })
            .eq('checked_by', userId),
        ]);
        if (!active) return;
        if (lbRes.data) setLeaders(lbRes.data as LeaderRow[]);

        const rows = (myTreesRes.data || []) as Array<{
          species: string | null;
          admin_verified: boolean;
          drive_id: number | null;
        }>;
        const speciesSet = new Set(
          rows
            .map((r) => (r.species || '').trim().toLowerCase())
            .filter((s) => s && s !== 'unidentified sapling')
        );
        const driveSet = new Set(rows.map((r) => r.drive_id).filter((d) => d !== null));
        setStats({
          totalPlanted: rows.length,
          verifiedCount: rows.filter((r) => r.admin_verified).length,
          uniqueSpecies: speciesSet.size,
          uniqueDrives: driveSet.size,
          survivalChecks: mySurvRes.count ?? 0,
        });
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [supabase, userId]);

  const enriched = useMemo(
    () =>
      ALL_BADGES.map((b) => {
        const current = stats[b.metric];
        const earned = current >= b.target;
        const pct = Math.min(100, Math.round((current / b.target) * 100));
        return { ...b, current, earned, pct };
      }),
    [stats]
  );

  const unlockedCount = enriched.filter((b) => b.earned).length;
  const latestEarned = [...enriched].reverse().find((b) => b.earned) || null;
  const visibleBadges = enriched.filter((b) => {
    const matchStatus = filter === 'unlocked' ? b.earned : filter === 'locked' ? !b.earned : true;
    const matchCat = category === 'All' || b.category === category;
    return matchStatus && matchCat;
  });

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="gw-card-title">{t(lang, 'badges.title')}</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              {unlockedCount} / {ALL_BADGES.length} {t(lang, 'badges.unlocked_of')} · {stats.totalPlanted} {t(lang, 'badges.logged_word')} · {stats.uniqueSpecies} species
            </p>
          </div>
          <span className="gw-badge ok"><OdometerNumber value={unlockedCount} suffix={` / ${ALL_BADGES.length}`} /></span>
        </div>

        {latestEarned && (
          <div className="gw-alert ok" style={{ marginBottom: 12 }}>
            {latestEarned.icon} <strong>{latestEarned.title}:</strong> {latestEarned.cheer}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14, marginBottom: 14 }}>
          <LineSidebar
            layoutId="badges-status-sidebar"
            activeId={filter}
            onSelect={(id) => setFilter(id as 'all' | 'unlocked' | 'locked')}
            items={[
              { id: 'all', label: t(lang, 'badges.filter_all'), badge: String(ALL_BADGES.length) },
              { id: 'unlocked', label: t(lang, 'badges.filter_unlocked'), badge: String(unlockedCount) },
              { id: 'locked', label: t(lang, 'badges.filter_locked'), badge: String(ALL_BADGES.length - unlockedCount) },
            ]}
          />
          <LineSidebar
            layoutId="badges-category-sidebar"
            activeId={category}
            onSelect={(id) => setCategory(id as 'All' | BadgeDef['category'])}
            items={[
              { id: 'All', label: 'All Categories' },
              { id: 'Planting', label: 'Planting' },
              { id: 'Quality', label: 'Quality' },
              { id: 'Species', label: 'Species' },
              { id: 'Care', label: 'Care' },
              { id: 'Drives', label: 'Drives' },
            ]}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))', gap: 10 }}>
          {visibleBadges.map((b) => (
            <div
              key={b.id}
              style={{
                padding: '11px 8px',
                borderRadius: 12,
                textAlign: 'center',
                border: b.earned ? '1.5px solid #2d6a4f' : '1px dashed var(--border)',
                background: b.earned ? '#eef8f2' : '#f9fafb',
                opacity: b.earned ? 1 : 0.65,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 4,
              }}
            >
              <div style={{ fontSize: 23, lineHeight: 1.1 }}>{b.icon}</div>
              <div style={{ fontSize: 12, fontWeight: 700, color: b.earned ? '#1b4332' : 'var(--ink-secondary)' }}>
                {b.title}
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--ink-tertiary)' }}>
                {b.requirement}
              </div>
              <div style={{ height: 4, background: '#e5e7eb', borderRadius: 999, overflow: 'hidden', marginTop: 2 }}>
                <div style={{ width: `${b.pct}%`, height: '100%', background: b.earned ? '#2d6a4f' : '#9ca3af' }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="gw-card-title">{t(lang, 'badges.leaderboard_title')}</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>{t(lang, 'badges.leaderboard_sub')}</p>
          </div>
        </div>

        {loading ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>Loading...</p>
        ) : leaders.length === 0 ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>{t(lang, 'badges.empty_lb')}</p>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {leaders.map((row, idx) => {
              const isMe = row.user_id === userId;
              const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `#${idx + 1}`;
              return (
                <div
                  key={row.user_id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: isMe ? '#eef8f2' : 'rgba(0,0,0,0.025)',
                    border: isMe ? '1px solid #52b788' : '1px solid transparent',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span style={{ fontWeight: 800, fontSize: 14, width: 28 }}>{medal}</span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {row.name || 'Volunteer'} {isMe ? t(lang, 'badges.you') : ''}
                      </div>
                      {row.org_or_usn && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>{row.org_or_usn}</div>
                      )}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 14, color: '#1b4332' }}>
                      {row.verified_saplings} {t(lang, 'badges.verified_word')}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-tertiary)' }}>
                      {row.total_planted} {t(lang, 'badges.logged_word')}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}