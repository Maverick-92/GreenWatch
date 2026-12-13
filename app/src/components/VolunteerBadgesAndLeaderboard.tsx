import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

interface LeaderRow {
  user_id: string;
  name: string | null;
  org_or_usn: string | null;
  verified_saplings: number;
  total_planted: number;
}

export const SAPLING_MILESTONES = [
  { count: 1, icon: '🌱', title: 'First Sprout', cheer: 'Congrats on planting your very first sapling!' },
  { count: 5, icon: '🌿', title: 'Green Guardian', cheer: 'Congrats on reaching 5 saplings planted!' },
  { count: 10, icon: '🌳', title: 'Grove Builder', cheer: 'Congrats on planting your 10th sapling!' },
  { count: 25, icon: '🏆', title: 'Canopy Champion', cheer: 'Incredible! Congrats on your 25th sapling!' },
  { count: 50, icon: '🌍', title: 'Urban Forester', cheer: 'Legendary! 50 saplings planted for Bengaluru!' },
];

export function getMilestoneCheer(newCount: number): { icon: string; title: string; cheer: string } | null {
  return SAPLING_MILESTONES.find((m) => m.count === newCount) || null;
}

export function VolunteerBadgesAndLeaderboard({
  supabase,
  userId,
}: {
  supabase: SupabaseClient;
  userId: string;
}) {
  const [leaders, setLeaders] = useState<LeaderRow[]>([]);
  const [myCount, setMyCount] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [lbRes, myRes] = await Promise.all([
          supabase
            .from('volunteer_leaderboard')
            .select('user_id, name, org_or_usn, verified_saplings, total_planted')
            .limit(20),
          supabase
            .from('trees')
            .select('id', { count: 'exact', head: true })
            .eq('planted_by', userId),
        ]);
        if (!active) return;
        if (lbRes.data) setLeaders(lbRes.data as LeaderRow[]);
        setMyCount(myRes.count ?? 0);
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [supabase, userId]);

  const unlocked = SAPLING_MILESTONES.filter((m) => myCount >= m.count);
  const nextMilestone = SAPLING_MILESTONES.find((m) => myCount < m.count);
  const latestBadge = unlocked[unlocked.length - 1] || null;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="gw-card-title">My Plantation Badges</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              {myCount} {myCount === 1 ? 'sapling' : 'saplings'} logged
              {nextMilestone ? ` · ${nextMilestone.count - myCount} more for ${nextMilestone.title}` : ' · All badges unlocked!'}
            </p>
          </div>
          <span className="gw-badge ok">{unlocked.length} / {SAPLING_MILESTONES.length}</span>
        </div>

        {latestBadge && (
          <div className="gw-alert ok" style={{ marginBottom: 12 }}>
            {latestBadge.icon} <strong>{latestBadge.title}:</strong> {latestBadge.cheer}
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 10 }}>
          {SAPLING_MILESTONES.map((m) => {
            const isEarned = myCount >= m.count;
            return (
              <div
                key={m.count}
                style={{
                  padding: '12px 8px',
                  borderRadius: 12,
                  textAlign: 'center',
                  border: isEarned ? '1.5px solid #2d6a4f' : '1px dashed var(--border)',
                  background: isEarned ? '#eef8f2' : '#f9fafb',
                  opacity: isEarned ? 1 : 0.55,
                }}
              >
                <div style={{ fontSize: 24, lineHeight: 1.1 }}>{m.icon}</div>
                <div style={{ fontSize: 12.5, fontWeight: 700, marginTop: 6, color: isEarned ? '#1b4332' : 'var(--ink-secondary)' }}>
                  {m.title}
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-tertiary)', marginTop: 2 }}>
                  {m.count} {m.count === 1 ? 'sapling' : 'saplings'}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="gw-card-title">Volunteer Leaderboard</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>Top student & community planters (volunteers only)</p>
          </div>
        </div>

        {loading ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>Loading rankings...</p>
        ) : leaders.length === 0 ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>
            No volunteer saplings logged yet. Plant the first sapling to claim #1!
          </p>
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
                        {row.name || 'Volunteer'} {isMe ? '(You)' : ''}
                      </div>
                      {row.org_or_usn && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>{row.org_or_usn}</div>
                      )}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontWeight: 800, fontSize: 14, color: '#1b4332' }}>
                      {row.verified_saplings} verified
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ink-tertiary)' }}>
                      {row.total_planted} logged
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