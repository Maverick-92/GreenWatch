import { type ChangeEvent, type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import exifr from 'exifr';
import { supabase } from '../lib/supabaseClient';
import {
  type DriveRecord,
  type PendingSapling,
  getPendingSaplings,
  haversineMeters,
  queueOfflineSapling,
  submitSaplingOnline,
} from '../lib/offlineSync';

interface CaptureProps {
  userId: string;
  onQueueChange: () => void;
}

const SPECIES_SUGGESTIONS = [
  'Neem',
  'Honge (Pongamia)',
  'Mango',
  'Jamun',
  'Jackfruit',
  'Banyan',
  'Peepal',
  'Rain Tree',
  'Tamarind',
  'Mahogany',
  'Teak',
  'Unidentified Sapling',
];

const DRIVES_CACHE_KEY = 'greenwatch_drives_cache_v1';

export default function Capture({ userId, onQueueChange }: CaptureProps) {
  const [drives, setDrives] = useState<DriveRecord[]>([]);
  const [driveId, setDriveId] = useState<string>('');
  const [species, setSpecies] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ lat: number; lng: number; source: 'exif' | 'live_gps' } | null>(null);
  const [lastCv, setLastCv] = useState<{ blur: number; phash: string; verdict: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'ok' | 'warn' | 'danger'; text: string } | null>(null);
  const [queued, setQueued] = useState<PendingSapling[]>([]);

  const cameraRef = useRef<HTMLInputElement | null>(null);
  const galleryRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    async function loadDrives() {
      try {
        const { data, error } = await supabase
          .from('drives_with_coords')
          .select('*')
          .order('drive_date', { ascending: false });
        if (!error && data && data.length > 0) {
          setDrives(data as DriveRecord[]);
          setDriveId(String(data[0].id));
          localStorage.setItem(DRIVES_CACHE_KEY, JSON.stringify(data));
          return;
        }
      } catch {
        // Fallback to cached drives when offline
      }
      const cached = localStorage.getItem(DRIVES_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as DriveRecord[];
        setDrives(parsed);
        if (parsed.length > 0) setDriveId(String(parsed[0].id));
      }
    }
    loadDrives();
    getPendingSaplings().then(setQueued);
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const selectedDrive = useMemo(
    () => drives.find((d) => String(d.id) === driveId) || null,
    [drives, driveId]
  );

  const geofenceDistance = useMemo(() => {
    if (!coords || !selectedDrive || selectedDrive.lat === null || selectedDrive.lng === null) {
      return null;
    }
    return haversineMeters(coords.lat, coords.lng, selectedDrive.lat, selectedDrive.lng);
  }, [coords, selectedDrive]);

  const isOutOfZone =
    geofenceDistance !== null &&
    selectedDrive !== null &&
    geofenceDistance > (selectedDrive.geofence_radius_m || 500);

  function clearSelectedPhoto() {
    setFile(null);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setCoords(null);
    if (cameraRef.current) cameraRef.current.value = '';
    if (galleryRef.current) galleryRef.current.value = '';
  }

  async function handlePhotoChange(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    if (!picked) return;

    setFile(picked);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(picked));
    setCoords(null);
    setLastCv(null);
    setFeedback({ type: 'info', text: 'Inspecting EXIF GPS metadata...' });

    try {
      const gps = await exifr.gps(picked);
      if (gps?.latitude && gps?.longitude) {
        setCoords({
          lat: Number(gps.latitude.toFixed(6)),
          lng: Number(gps.longitude.toFixed(6)),
          source: 'exif',
        });
        setFeedback({ type: 'ok', text: 'Coordinates extracted directly from photo EXIF.' });
        return;
      }
    } catch {
      // Fallback to live GPS
    }

    setFeedback({ type: 'info', text: 'No EXIF GPS in file — acquiring live device GPS...' });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          source: 'live_gps',
        });
        setFeedback({ type: 'ok', text: 'Live device GPS locked as fallback.' });
      },
      () => {
        setFeedback({
          type: 'danger',
          text: 'Location access denied. Allow GPS in browser settings and retry.',
        });
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function saveToOfflineQueue(reasonPrefix: string) {
    if (!file || !coords) return;
    await queueOfflineSapling({
      drive_id: selectedDrive ? selectedDrive.id : null,
      drive_lat: selectedDrive?.lat ?? null,
      drive_lng: selectedDrive?.lng ?? null,
      geofence_radius_m: selectedDrive?.geofence_radius_m ?? 500,
      species: species.trim() || 'Unidentified Sapling',
      lat: coords.lat,
      lng: coords.lng,
      location_source: coords.source,
      photo_blob: file,
      photo_name: file.name,
    });
    const list = await getPendingSaplings();
    setQueued(list);
    onQueueChange();
    clearSelectedPhoto();
    setFeedback({
      type: 'warn',
      text: `${reasonPrefix} Stored in offline outbox (${list.length} pending). Syncs automatically when online.`,
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file || !coords) {
      setFeedback({ type: 'warn', text: 'Add a sapling photo and wait for GPS lock first.' });
      return;
    }

    const finalSpecies = species.trim() || 'Unidentified Sapling';
    setBusy(true);
    try {
      if (!navigator.onLine) {
        await saveToOfflineQueue('Offline mode:');
        return;
      }

      setFeedback({ type: 'info', text: 'Running blur inspection, 64-bit pHash scan, and upload...' });
      const result = await submitSaplingOnline({
        userId,
        driveId: selectedDrive ? selectedDrive.id : null,
        driveLat: selectedDrive?.lat ?? null,
        driveLng: selectedDrive?.lng ?? null,
        geofenceRadiusM: selectedDrive?.geofence_radius_m ?? 500,
        species: finalSpecies,
        lat: coords.lat,
        lng: coords.lng,
        locationSource: coords.source,
        photoBlob: file,
        photoName: file.name,
      });

      if (result.cv) {
        setLastCv({
          blur: result.cv.blur_score,
          phash: result.cv.image_phash,
          verdict: result.cv.verdict,
        });
      }

      if (result.rejected) {
        setFeedback({ type: 'danger', text: result.message });
        return;
      }

      setFeedback({
        type: result.cv?.is_duplicate || result.outOfZone ? 'warn' : 'ok',
        text: result.message,
      });
      clearSelectedPhoto();
      onQueueChange();
    } catch (err) {
      await saveToOfflineQueue(`Backend unreachable (${(err as Error).message}).`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gw-grid-2">
      <div className="gw-card">
        <div className="gw-card-head">
          <div>
            <h2 className="gw-card-title">Sapling Evidence Capture</h2>
            <p className="gw-card-sub">Any tree species accepted — verified for sharpness, location, and uniqueness.</p>
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="gw-field">
            <label className="gw-label">Plantation Drive</label>
            <select
              className="gw-select"
              value={driveId}
              onChange={(e) => setDriveId(e.target.value)}
            >
              {drives.length === 0 && <option value="">No drive loaded</option>}
              {drives.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.geofence_radius_m} m geofence)
                </option>
              ))}
            </select>
          </div>

          <div className="gw-field">
            <label className="gw-label">Species (type any tree name, or leave blank if unsure)</label>
            <input
              className="gw-input"
              list="gw-species-list"
              value={species}
              onChange={(e) => setSpecies(e.target.value)}
              placeholder="e.g. Neem, Mango, Honge, Oak, or leave blank"
            />
            <datalist id="gw-species-list">
              {SPECIES_SUGGESTIONS.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>

          <div className="gw-field">
            <label className="gw-label">Field Photograph</label>

            <input
              ref={cameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handlePhotoChange}
              style={{ display: 'none' }}
            />
            <input
              ref={galleryRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoChange}
              style={{ display: 'none' }}
            />

            {!previewUrl ? (
              <div className="gw-dropzone">
                <div className="gw-dropzone-icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
                    <circle cx="12" cy="13" r="3" />
                  </svg>
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>Capture or attach geo-tagged photo</div>
                <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 3 }}>
                  EXIF GPS is read first; live GPS is used automatically as backup.
                </div>
                <div className="gw-dropzone-actions">
                  <button
                    type="button"
                    className="gw-btn sm"
                    onClick={() => cameraRef.current?.click()}
                  >
                    Open Camera
                  </button>
                  <button
                    type="button"
                    className="gw-btn sm secondary"
                    onClick={() => galleryRef.current?.click()}
                  >
                    Choose File
                  </button>
                </div>
              </div>
            ) : (
              <div className="gw-preview-frame">
                <img src={previewUrl} alt="Captured sapling" className="gw-preview-img" />
                <div className="gw-preview-overlay">
                  <span>
                    {coords
                      ? `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)} · ${coords.source === 'exif' ? 'EXIF' : 'LIVE'}`
                      : 'Locking GPS...'}
                  </span>
                  <button
                    type="button"
                    onClick={clearSelectedPhoto}
                    style={{
                      background: 'rgba(255,255,255,0.16)',
                      color: '#fff',
                      border: 'none',
                      borderRadius: 6,
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    Replace
                  </button>
                </div>
              </div>
            )}
          </div>

          <button className="gw-btn primary full" type="submit" disabled={busy || !file || !coords}>
            {busy
              ? 'Screening & Uploading...'
              : navigator.onLine
                ? 'Verify & Log Sapling'
                : 'Queue Offline for Sync'}
          </button>
        </form>

        {feedback && <div className={`gw-alert ${feedback.type}`}>{feedback.text}</div>}
      </div>

      {/* Right Column: Live Telemetry & Offline Queue */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="gw-card">
          <div className="gw-card-head" style={{ marginBottom: 12 }}>
            <h3 className="gw-card-title">Verification Telemetry</h3>
            {coords && (
              <span className={`gw-badge ${isOutOfZone ? 'warn' : 'ok'}`}>
                {isOutOfZone ? 'Out of Zone' : 'GPS Ready'}
              </span>
            )}
          </div>

          <div className="gw-telemetry">
            <div className="gw-metric">
              <div className="gw-metric-k">Coordinates</div>
              <div className="gw-metric-v">
                {coords ? `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}` : 'Awaiting photo'}
              </div>
            </div>
            <div className="gw-metric">
              <div className="gw-metric-k">GPS Source</div>
              <div className="gw-metric-v">
                {coords ? (coords.source === 'exif' ? 'Photo EXIF' : 'Device GPS') : '--'}
              </div>
            </div>
            <div className="gw-metric">
              <div className="gw-metric-k">Drive Distance</div>
              <div className="gw-metric-v">
                {geofenceDistance !== null ? `${geofenceDistance} m` : '--'}
              </div>
            </div>
            <div className="gw-metric">
              <div className="gw-metric-k">Last CV Check</div>
              <div className="gw-metric-v">
                {lastCv ? `${lastCv.verdict} (${lastCv.blur})` : '--'}
              </div>
            </div>
          </div>

          {lastCv && (
            <div style={{ marginTop: 10, fontSize: 11.5, color: 'var(--ink-secondary)' }}>
              64-bit pHash: <span className="gw-mono">{lastCv.phash}</span>
            </div>
          )}
        </div>

        <div className="gw-card">
          <div className="gw-card-head" style={{ marginBottom: 10 }}>
            <h3 className="gw-card-title">Offline Outbox</h3>
            <span className={`gw-badge ${queued.length > 0 ? 'warn' : 'neutral'}`}>
              {queued.length} pending
            </span>
          </div>

          {queued.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-tertiary)' }}>
              All local captures are synced. Submissions made without internet are held safely in IndexedDB.
            </p>
          ) : (
            queued.map((q) => (
              <div
                key={q.client_id}
                style={{
                  padding: '8px 0',
                  borderTop: '1px solid var(--border)',
                  fontSize: 12.5,
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{q.species}</div>
                  <div className="gw-mono" style={{ fontSize: 11, color: 'var(--ink-tertiary)' }}>
                    {q.lat.toFixed(5)}, {q.lng.toFixed(5)}
                  </div>
                </div>
                <span className="gw-badge warn">{q.location_source}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}