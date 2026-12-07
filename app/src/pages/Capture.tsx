import { useEffect, useMemo, useState } from 'react';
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

const SPECIES_PRESETS = ['Neem', 'Pongamia', 'Peepal', 'Banyan', 'Rain Tree', 'Jamun'];
const DRIVES_CACHE_KEY = 'greenwatch_drives_cache_v1';

export default function Capture({ userId, onQueueChange }: CaptureProps) {
  const [drives, setDrives] = useState<DriveRecord[]>([]);
  const [driveId, setDriveId] = useState<string>('');
  const [species, setSpecies] = useState('Neem');
  const [liveCameraOnly, setLiveCameraOnly] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ lat: number; lng: number; source: 'exif' | 'live_gps' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'ok' | 'warn' | 'danger'; text: string } | null>(null);
  const [queued, setQueued] = useState<PendingSapling[]>([]);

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
        // Fallback to cache below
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

  async function handlePhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    if (!picked) return;

    setFile(picked);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(picked));
    setCoords(null);
    setFeedback({ type: 'info', text: 'Extracting GPS from photo EXIF metadata...' });

    try {
      const gps = await exifr.gps(picked);
      if (gps?.latitude && gps?.longitude) {
        setCoords({
          lat: Number(gps.latitude.toFixed(6)),
          lng: Number(gps.longitude.toFixed(6)),
          source: 'exif',
        });
        setFeedback({ type: 'ok', text: '6-decimal EXIF GPS extracted directly from photo.' });
        return;
      }
    } catch {
      // Fall back to live device GPS
    }

    setFeedback({ type: 'info', text: 'No EXIF GPS tag in photo — locking live device GPS...' });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          source: 'live_gps',
        });
        setFeedback({ type: 'ok', text: 'Live GPS locked (fallback provenance recorded).' });
      },
      () => {
        setFeedback({
          type: 'danger',
          text: 'Could not read EXIF or live GPS. Allow location access in browser and re-select photo.',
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
      species: species.trim() || 'Unknown',
      lat: coords.lat,
      lng: coords.lng,
      location_source: coords.source,
      photo_blob: file,
      photo_name: file.name,
    });
    const list = await getPendingSaplings();
    setQueued(list);
    onQueueChange();
    setFile(null);
    setPreviewUrl(null);
    setCoords(null);
    setFeedback({
      type: 'warn',
      text: `${reasonPrefix} Saved safely to offline queue (${list.length} pending). Will auto-sync when online.`,
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !coords) {
      setFeedback({ type: 'warn', text: 'Capture a photo and wait for GPS lock before submitting.' });
      return;
    }

    setBusy(true);
    try {
      if (!navigator.onLine) {
        await saveToOfflineQueue('Offline mode:');
        return;
      }

      setFeedback({ type: 'info', text: 'Running blur check, 64-bit pHash duplicate scan, and uploading...' });
      const result = await submitSaplingOnline({
        userId,
        driveId: selectedDrive ? selectedDrive.id : null,
        driveLat: selectedDrive?.lat ?? null,
        driveLng: selectedDrive?.lng ?? null,
        geofenceRadiusM: selectedDrive?.geofence_radius_m ?? 500,
        species: species.trim() || 'Unknown',
        lat: coords.lat,
        lng: coords.lng,
        locationSource: coords.source,
        photoBlob: file,
        photoName: file.name,
      });

      if (result.rejected) {
        setFeedback({ type: 'danger', text: result.message });
        return;
      }

      setFeedback({
        type: result.cv?.is_duplicate || result.outOfZone ? 'warn' : 'ok',
        text: result.message,
      });
      setFile(null);
      setPreviewUrl(null);
      setCoords(null);
      onQueueChange();
    } catch (err) {
      // If FastAPI or network drops mid-upload, preserve record offline so field work is never lost
      await saveToOfflineQueue(`Network/API unreachable (${(err as Error).message}).`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="gw-card">
        <h2>Log New Sapling</h2>

        <form onSubmit={handleSubmit}>
          <div className="gw-field">
            <label>Plantation Drive</label>
            <select
              className="gw-select"
              value={driveId}
              onChange={(e) => setDriveId(e.target.value)}
            >
              {drives.length === 0 && <option value="">No drive loaded</option>}
              {drives.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.geofence_radius_m} m zone)
                </option>
              ))}
            </select>
          </div>

          <div className="gw-field">
            <label>Sapling Species</label>
            <div className="gw-chips">
              {SPECIES_PRESETS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`gw-chip ${species === s ? 'selected' : ''}`}
                  onClick={() => setSpecies(s)}
                >
                  {s}
                </button>
              ))}
            </div>
            <input
              className="gw-input"
              required
              value={species}
              onChange={(e) => setSpecies(e.target.value)}
              placeholder="Or type another species"
            />
          </div>

          <div className="gw-field">
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Sapling Photo (Geo-tagged)</span>
              <span style={{ fontWeight: 500, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={liveCameraOnly}
                  onChange={(e) => setLiveCameraOnly(e.target.checked)}
                />{' '}
                Force live camera (mobile)
              </span>
            </label>
            <input
              className="gw-input"
              type="file"
              accept="image/*"
              capture={liveCameraOnly ? 'environment' : undefined}
              onChange={handlePhotoChange}
            />
            {previewUrl && <img src={previewUrl} alt="Sapling preview" className="gw-preview" />}
          </div>

          {coords && (
            <div className={`gw-alert ${isOutOfZone ? 'warn' : 'ok'}`} style={{ marginBottom: 12 }}>
              <div>
                <b>GPS:</b> {coords.lat}, {coords.lng}{' '}
                <span className="gw-pill ok" style={{ marginLeft: 6 }}>
                  {coords.source === 'exif' ? 'EXIF TAG' : 'LIVE GPS'}
                </span>
              </div>
              {geofenceDistance !== null && (
                <div style={{ marginTop: 4 }}>
                  <b>Drive Distance:</b> {geofenceDistance} m{' '}
                  {isOutOfZone ? '(Outside drive geofence — will flag for Admin)' : '(Inside drive zone)'}
                </div>
              )}
            </div>
          )}

          <button className="gw-btn" style={{ width: '100%' }} type="submit" disabled={busy}>
            {busy ? 'Verifying & Saving...' : navigator.onLine ? 'Verify & Submit Sapling' : 'Save to Offline Queue'}
          </button>
        </form>

        {feedback && <div className={`gw-alert ${feedback.type}`}>{feedback.text}</div>}
      </div>

      {queued.length > 0 && (
        <div className="gw-card">
          <h3>Pending Offline Outbox ({queued.length})</h3>
          {queued.map((q) => (
            <div key={q.client_id} style={{ fontSize: 13, padding: '6px 0', borderBottom: '1px solid #e5ede7' }}>
              <b>{q.species}</b> — {q.lat}, {q.lng} ({q.location_source.toUpperCase()})
            </div>
          ))}
        </div>
      )}
    </div>
  );
}