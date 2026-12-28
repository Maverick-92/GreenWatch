import { LatticeLoader, StatusMark } from '../components/motion';
import { type ChangeEvent, type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { compressPhoto } from '../lib/imageCompress';
import { materializeFileInRam } from '../lib/fileMemory';
import { supabase } from '../lib/supabaseClient';
import {
  type TreeRecord,
  queueOfflineSurvival,
  submitSurvivalOnline,
} from '../lib/offlineSync';
import { VolunteerRemindersBanner } from '../components/VolunteerRemindersBanner';
import { t, useLang } from '../lib/i18n';

interface SurvivalProps {
  userId: string;
  onQueueChange: () => void;
}

const TREES_CACHE_KEY = 'greenwatch_trees_cache_v1';

export default function Survival({ userId, onQueueChange }: SurvivalProps) {
  const lang = useLang();
  const [trees, setTrees] = useState<TreeRecord[]>([]);
  const [search, setSearch] = useState('');
  const [selectedTree, setSelectedTree] = useState<TreeRecord | null>(null);
  const [statusChoice, setStatusChoice] = useState<'Alive' | 'Dead'>('Alive');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'ok' | 'warn' | 'danger'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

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
      (tree) =>
        tree.species.toLowerCase().includes(q) ||
        String(tree.id).includes(q) ||
        (tree.volunteer_name || '').toLowerCase().includes(q)
    );
  }, [trees, search]);

  async function handlePhotoChange(e: ChangeEvent<HTMLInputElement>) {
    const rawPicked = e.target.files?.[0];
    if (!rawPicked) {
      setFile(null);
      return;
    }
    const picked = await materializeFileInRam(rawPicked);
    const { file: optimized } = await compressPhoto(picked);
    setFile(optimized);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedTree || !file) {
      setFeedback({ type: 'warn', text: t(lang, 'survival.msg_select_first') });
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
          text: `Offline: follow-up for #${selectedTree.id} (${statusChoice}) queued for auto-sync.`,
        });
        setFile(null);
        setSelectedTree(null);
        return;
      }

      setFeedback({ type: 'info', text: t(lang, 'survival.msg_checking') });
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
      if (fileRef.current) fileRef.current.value = '';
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
        text: `API unreachable (${(err as Error).message}). Queued offline for retry.`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <VolunteerRemindersBanner supabase={supabase} userId={userId} />
      {selectedTree && (
        <div className="gw-card" style={{ marginBottom: 18, borderColor: 'var(--accent)' }}>
          <div className="gw-card-head">
            <div>
              <h3 className="gw-card-title">
                {t(lang, 'survival.checkin_title')} · #{selectedTree.id} {selectedTree.species}
              </h3>
              <p className="gw-card-sub">{t(lang, 'survival.checkin_sub')}</p>
            </div>
            <button
              type="button"
              className="gw-btn sm secondary"
              onClick={() => {
                setSelectedTree(null);
                setFile(null);
              }}
            >
              {t(lang, 'survival.close')}
            </button>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="gw-field">
              <label className="gw-label">{t(lang, 'survival.condition')}</label>
              <div className="gw-segmented" style={{ marginBottom: 0 }}>
                <button
                  type="button"
                  className={`gw-seg-btn ${statusChoice === 'Alive' ? 'active' : ''}`}
                  onClick={() => setStatusChoice('Alive')}
                >
                  {t(lang, 'survival.alive_growing')}
                </button>
                <button
                  type="button"
                  className={`gw-seg-btn ${statusChoice === 'Dead' ? 'active' : ''}`}
                  onClick={() => setStatusChoice('Dead')}
                >
                  {t(lang, 'survival.dead_missing')}
                </button>
              </div>
            </div>

            <div className="gw-field">
              <label className="gw-label">{t(lang, 'survival.current_photo')}</label>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handlePhotoChange}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="gw-btn sm secondary"
                  onClick={() => fileRef.current?.click()}
                >
                  {file ? t(lang, 'survival.change_photo') : t(lang, 'survival.attach_photo')}
                </button>
                <span style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  {file ? file.name : t(lang, 'survival.no_photo')}
                </span>
              </div>
            </div>

            <button className="gw-btn primary" type="submit" disabled={busy || !file}>
              {busy
                ? t(lang, 'survival.verifying')
                : statusChoice === 'Alive'
                  ? t(lang, 'survival.record_alive')
                  : t(lang, 'survival.record_dead')}
            </button>
            {busy && (
              <div style={{ marginTop: 12, display: 'flex', justifyContent: 'center' }}>
                <LatticeLoader label={t(lang, 'survival.verifying')} />
              </div>
            )}
          </form>
        </div>
      )}

      {feedback && (
        <div className={`gw-alert ${feedback.type}`} style={{ marginTop: 0, marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span>{feedback.text}</span>
          <StatusMark
            status={feedback.type === 'danger' ? 'error' : feedback.type === 'ok' ? 'success' : 'idle'}
            labels={{ success: 'Logged', error: 'Check Photo', idle: 'Queued' }}
          />
        </div>
      )}

      <div className="gw-card">
        <div className="gw-card-head">
          <div>
            <h2 className="gw-card-title">
              {t(lang, 'survival.registry_title')} ({filtered.length})
            </h2>
            <p className="gw-card-sub">{t(lang, 'survival.registry_sub')}</p>
          </div>
          <button type="button" className="gw-btn sm secondary" onClick={loadTrees}>
            {t(lang, 'survival.refresh')}
          </button>
        </div>

        <input
          className="gw-input"
          style={{ marginBottom: 14 }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t(lang, 'survival.search_placeholder')}
        />

        {filtered.length === 0 ? (
          <p style={{ fontSize: 13, color: 'var(--ink-tertiary)', margin: 0 }}>
            {t(lang, 'survival.empty')}
          </p>
        ) : (
          filtered.map((tree) => (
            <div key={tree.id} className="gw-tree-row">
              <img src={tree.photo_url} alt={tree.species} className="gw-tree-thumb" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, fontSize: 14 }}>
                    #{tree.id} {tree.species}
                  </span>
                  <span className={`gw-badge ${tree.status === 'Alive' ? 'ok' : 'danger'}`}>
                    {tree.status === 'Alive' ? t(lang, 'survival.status_alive') : t(lang, 'survival.status_dead')}
                  </span>
                  {tree.duplicate_flag && <span className="gw-badge warn">{t(lang, 'survival.duplicate_flag')}</span>}
                  {tree.out_of_drive_zone && <span className="gw-badge warn">{t(lang, 'survival.outside_geofence')}</span>}
                </div>
                <div className="gw-mono" style={{ fontSize: 11.5, color: 'var(--ink-tertiary)', marginTop: 4 }}>
                  {tree.lat.toFixed(5)}, {tree.lng.toFixed(5)} · {tree.planted_date}
                </div>
              </div>
              <button
                type="button"
                className="gw-btn sm secondary"
                onClick={() => {
                  setSelectedTree(tree);
                  setStatusChoice(tree.status);
                  setFeedback(null);
                }}
              >
                {t(lang, 'survival.check_in')}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}