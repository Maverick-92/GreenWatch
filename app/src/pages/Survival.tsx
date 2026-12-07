import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import {
  type TreeRecord,
  queueOfflineSurvival,
  submitSurvivalOnline,
} from '../lib/offlineSync';

interface SurvivalProps {
  userId: string;
  onQueueChange: () => void;
}

const TREES_CACHE_KEY = 'greenwatch_trees_cache_v1';

export default function Survival({ userId, onQueueChange }: SurvivalProps) {
  const [trees, setTrees] = useState<TreeRecord[]>([]);
  const [search, setSearch] = useState('');
  const [selectedTree, setSelectedTree] = useState<TreeRecord | null>(null);
  const [statusChoice, setStatusChoice] = useState<'Alive' | 'Dead'>('Alive');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'ok' | 'warn' | 'danger'; text: string } | null>(null);

  async function loadTrees() {
    try {
      const { data, error } = await supabase
        .from('trees_with_coords')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);
      if (!error && data) {
        setTrees(data as TreeRecord[]);
        localStorage.setItem(TREES_CACHE_KEY, JSON.stringify(data));
        return;
      }
    } catch {
      // Fallback to cache
    }
    const cached = localStorage.getItem(TREES_CACHE_KEY);
    if (cached) setTrees(JSON.parse(cached) as TreeRecord[]);
  }

  useEffect(() => {
    loadTrees();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return trees;
    return trees.filter(
      (t) =>
        t.species.toLowerCase().includes(q) ||
        String(t.id).includes(q) ||
        (t.volunteer_name || '').toLowerCase().includes(q)
    );
  }, [trees, search]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTree || !file) {
      setFeedback({ type: 'warn', text: 'Select a sapling and take a follow-up photo first.' });
      return;
    }

    setBusy(true);
    try {
      if (!navigator.onLine) {
        await queueOfflineSurvival({
          tree_id: selectedTree.id,
          tree_species: selectedTree.species,
          status: statusChoice,
          photo_blob: file,
          photo_name: file.name,
        });
        onQueueChange();
        setFeedback({
          type: 'warn',
          text: `Offline: survival check for #${selectedTree.id} (${statusChoice}) queued for auto-sync.`,
        });
        setFile(null);
        setSelectedTree(null);
        return;
      }

      setFeedback({ type: 'info', text: 'Screening follow-up photo for blur & recycled uploads...' });
      const res = await submitSurvivalOnline({
        userId,
        treeId: selectedTree.id,
        status: statusChoice,
        photoBlob: file,
        photoName: file.name,
      });

      if (res.rejected) {
        setFeedback({ type: 'danger', text: res.message });
        return;
      }

      setFeedback({ type: res.cv?.is_duplicate ? 'warn' : 'ok', text: res.message });
      setFile(null);
      setSelectedTree(null);
      await loadTrees();
    } catch (err) {
      await queueOfflineSurvival({
        tree_id: selectedTree.id,
        tree_species: selectedTree.species,
        status: statusChoice,
        photo_blob: file,
        photo_name: file.name,
      });
      onQueueChange();
      setFeedback({
        type: 'warn',
        text: `API unreachable (${(err as Error).message}). Queued offline for automatic retry.`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {selectedTree && (
        <div className="gw-card" style={{ borderColor: '#166534' }}>
          <h3>
            Survival Follow-Up — #{selectedTree.id} {selectedTree.species}
          </h3>
          <form onSubmit={handleSubmit}>
            <div className="gw-field">
              <label>Current Health Status</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`gw-btn small ${statusChoice === 'Alive' ? '' : 'secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => setStatusChoice('Alive')}
                >
                  Alive
                </button>
                <button
                  type="button"
                  className={`gw-btn small ${statusChoice === 'Dead' ? 'danger' : 'secondary'}`}
                  style={{ flex: 1 }}
                  onClick={() => setStatusChoice('Dead')}
                >
                  Dead
                </button>
              </div>
            </div>

            <div className="gw-field">
              <label>Follow-Up Photo (checked against Day-1 photo to prevent reuse)</label>
              <input
                className="gw-input"
                type="file"
                accept="image/*"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
              />
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button className="gw-btn" style={{ flex: 1 }} type="submit" disabled={busy}>
                {busy ? 'Submitting...' : `Save as ${statusChoice}`}
              </button>
              <button
                type="button"
                className="gw-btn secondary"
                onClick={() => {
                  setSelectedTree(null);
                  setFile(null);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {feedback && (
        <div className={`gw-alert ${feedback.type}`} style={{ marginBottom: 12 }}>
          {feedback.text}
        </div>
      )}

      <div className="gw-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Planted Saplings ({filtered.length})</h2>
          <button type="button" className="gw-btn small secondary" onClick={loadTrees}>
            Refresh
          </button>
        </div>

        <input
          className="gw-input"
          style={{ marginBottom: 12 }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by species, sapling #, or volunteer..."
        />

        {filtered.length === 0 && (
          <p style={{ fontSize: 13, color: '#526559' }}>No saplings recorded yet. Log one in the first tab!</p>
        )}

        {filtered.map((tree) => (
          <div key={tree.id} className="gw-tree-item">
            <img src={tree.photo_url} alt={tree.species} className="gw-tree-thumb" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <b>
                  #{tree.id} {tree.species}
                </b>
                <span className={`gw-pill ${tree.status === 'Alive' ? 'ok' : 'danger'}`}>{tree.status}</span>
                {tree.duplicate_flag && <span className="gw-pill warn">Duplicate Flag</span>}
                {tree.out_of_drive_zone && <span className="gw-pill warn">Out of Zone</span>}
              </div>
              <div style={{ fontSize: 12, color: '#526559', marginTop: 3 }}>
                {tree.lat.toFixed(5)}, {tree.lng.toFixed(5)} • {tree.planted_date}
              </div>
            </div>
            <button
              type="button"
              className="gw-btn small"
              onClick={() => {
                setSelectedTree(tree);
                setStatusChoice(tree.status);
                setFeedback(null);
              }}
            >
              Check-In
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}