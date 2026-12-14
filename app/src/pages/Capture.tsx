import { t, useLang } from '../lib/i18n';
import { type ChangeEvent, type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import exifr from 'exifr';
import { compressPhoto } from '../lib/imageCompress';
import { materializeFileInRam } from '../lib/fileMemory';
import { supabase } from '../lib/supabaseClient';
import { reverseGeocode } from '../lib/geocoding';
import { acquireDeviceGps } from '../lib/location';
import { getMilestoneCheer } from '../components/VolunteerBadgesAndLeaderboard';
import {
  type DriveRecord,
  type PendingSapling,
  type VerifyResult,
  getPendingSaplings,
  haversineMeters,
  queueOfflineSapling,
  submitSaplingOnline,
} from '../lib/offlineSync';

interface CaptureProps {
  userId: string;
  onQueueChange: () => void;
}

const DRIVES_CACHE_KEY = 'greenwatch_drives_cache_v1';

function formatEngineSource(source?: string | null): string {
  if (!source) return '--';
  if (source === 'consensus') return 'Pl@ntNet + Gemini Consensus';
  if (source === 'plantnet') return 'Pl@ntNet v2';
  if (source === 'plantnet_low') return 'Pl@ntNet (Low Conf)';
  if (source === 'gemini') return 'Gemini Vision';
  if (source === 'opencv_foliage_gate') return 'OpenCV Foliage Gate';
  if (source === 'gemini_reject' || source === 'gemini_reject_people' || source === 'gemini_reject_fraud' || source === 'opencv_face_gate') return 'Anti-Fraud Vision Guard';
  if (source === 'skipped_blur') return 'Blur Gate';
  return source;
}

export default function Capture({ userId, onQueueChange }: CaptureProps) {
  const lang = useLang();
  const [lastSnapshot, setLastSnapshot] = useState<{ lat: number; lng: number; distanceM: number | null; source: string; placeName: string; driveTitle: string | null } | null>(null);
  const [placeName, setPlaceName] = useState<string>('');
  const [milestoneBanner, setMilestoneBanner] = useState<{ icon: string; title: string; cheer: string } | null>(null);
  const [drives, setDrives] = useState<DriveRecord[]>([]);
  const [driveId, setDriveId] = useState<string>('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [coords, setCoords] = useState<{ lat: number; lng: number; source: 'exif' | 'live_gps' } | null>(null);
  const [lastCv, setLastCv] = useState<VerifyResult | null>(null);
  const [lastAutoVerified, setLastAutoVerified] = useState<boolean | null>(null);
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

  useEffect(() => {
    if (!coords) {
      setPlaceName('');
      return;
    }
    let active = true;
    setPlaceName('Resolving location...');
    void reverseGeocode(coords.lat, coords.lng).then((name) => {
      if (active) setPlaceName(name);
    });
    return () => {
      active = false;
    };
  }, [coords]);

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

  async function lockLiveGps(sizeNote = '') {
    setFeedback({ type: 'info', text: `Acquiring device location${sizeNote}...` });
    try {
      const fix = await acquireDeviceGps(() => {
        setFeedback({ type: 'info', text: t(lang, 'capture.gps_prompt_opened') });
      });
      setCoords({
        lat: fix.lat,
        lng: fix.lng,
        source: 'live_gps',
      });
      setFeedback({ type: 'ok', text: t(lang, 'capture.msg_gps_locked') });
    } catch (err) {
      setFeedback({
        type: 'danger',
        text: err instanceof Error ? err.message : t(lang, 'capture.msg_gps_denied'),
      });
    }
  }

  async function handlePhotoChange(e: ChangeEvent<HTMLInputElement>) {
    const rawPicked = e.target.files?.[0];
    if (!rawPicked) return;
    let picked: File;
    try {
      picked = await materializeFileInRam(rawPicked);
    } catch {
      setFeedback({ type: 'danger', text: 'Could not read photo from storage. Please select it again.' });
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(picked));
    setCoords(null);
    setLastCv(null);
    setLastAutoVerified(null);
    setFeedback({ type: 'info', text: t(lang, 'capture.msg_inspecting') });

    // 1. Read EXIF GPS from the original file BEFORE canvas downscaling
    let exifLocked = false;
    try {
      const gps = await exifr.gps(picked);
      if (gps?.latitude && gps?.longitude) {
        setCoords({
          lat: Number(gps.latitude.toFixed(6)),
          lng: Number(gps.longitude.toFixed(6)),
          source: 'exif',
        });
        exifLocked = true;
      }
    } catch {
      // Fallback to live GPS below
    }

    // 2. Downscale large camera photos to <= 1600px JPEG (~250-350 KB)
    const { file: optimized, originalBytes, compressedBytes, wasCompressed } = await compressPhoto(picked);
    setFile(optimized);
    const sizeNote = wasCompressed
      ? ` (${(originalBytes / 1024).toFixed(0)} KB -> ${(compressedBytes / 1024).toFixed(0)} KB)`
      : '';

    if (exifLocked) {
      setFeedback({
        type: 'ok',
        text: `Coordinates extracted from photo EXIF${sizeNote}.`,
      });
      return;
    }

    await lockLiveGps(sizeNote);
  }

  async function saveToOfflineQueue(reasonPrefix: string) {
    if (!file || !coords) return;
    await queueOfflineSapling({
      drive_id: selectedDrive ? selectedDrive.id : null,
      drive_lat: selectedDrive?.lat ?? null,
      drive_lng: selectedDrive?.lng ?? null,
      geofence_radius_m: selectedDrive?.geofence_radius_m ?? 500,
      species: 'Auto-ID on sync',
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
      text: `${reasonPrefix} Saved to offline outbox (${list.length} pending). Species will auto-identify on sync.`,
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file || !coords) {
      setFeedback({ type: 'warn', text: t(lang, 'capture.msg_need_photo') });
      return;
    }

    const snapCoords = { lat: coords.lat, lng: coords.lng, source: coords.source };
    const snapDist = geofenceDistance;
    const snapPlace = placeName || (await reverseGeocode(coords.lat, coords.lng));
    const snapDriveTitle = selectedDrive?.title || null;
    setMilestoneBanner(null);

    setBusy(true);
    setFeedback(null);
    setLastCv(null);
    try {
      if (!navigator.onLine) {
        await saveToOfflineQueue('Offline mode:');
        return;
      }

      const result = await submitSaplingOnline({
        userId,
        driveId: selectedDrive ? selectedDrive.id : null,
        driveLat: selectedDrive?.lat ?? null,
        driveLng: selectedDrive?.lng ?? null,
        geofenceRadiusM: selectedDrive?.geofence_radius_m ?? 500,
        lat: snapCoords.lat,
        lng: snapCoords.lng,
        locationSource: snapCoords.source,
        photoBlob: file,
        photoName: file.name,
      });

      setLastSnapshot({
        lat: snapCoords.lat,
        lng: snapCoords.lng,
        distanceM: result.distanceM !== undefined && result.distanceM !== null ? result.distanceM : snapDist,
        source: snapCoords.source,
        placeName: snapPlace,
        driveTitle: snapDriveTitle,
      });

      if (result.cv) {
        setLastCv(result.cv);
      }
      setLastAutoVerified(result.rejected ? false : Boolean(result.autoVerified));

      if (result.rejected) {
        setFeedback({ type: 'danger', text: result.message });
        return;
      }

      setFeedback({
        type: result.autoVerified ? 'ok' : 'warn',
        text: result.message,
      });
      clearSelectedPhoto();
      onQueueChange();
      try {
        const { count } = await supabase
          .from('trees')
          .select('id', { count: 'exact', head: true })
          .eq('planted_by', userId);
        if (typeof count === 'number') {
          const cheer = getMilestoneCheer(count);
          if (cheer) setMilestoneBanner(cheer);
        }
      } catch {
        // Non-blocking milestone check
      }
    } catch (err) {
      await saveToOfflineQueue(`Backend unreachable (${(err as Error).message}).`);
    } finally {
      setBusy(false);
    }
  }

  const statusBadge = useMemo(() => {
    if (lastCv) {
      if (lastCv.verification_status === 'rejected' || lastCv.is_blurry || lastCv.is_plant === false) {
        return { cls: 'warn', label: t(lang, 'capture.badge_rejected') };
      }
      if (lastAutoVerified) {
        return { cls: 'ok', label: t(lang, 'capture.badge_verified') };
      }
      return { cls: 'warn', label: t(lang, 'capture.badge_review') };
    }
    if (coords) {
      return isOutOfZone
        ? { cls: 'warn', label: t(lang, 'capture.badge_out_zone') }
        : { cls: 'ok', label: t(lang, 'capture.badge_gps_ready') };
    }
    return null;
  }, [lastCv, lastAutoVerified, coords, isOutOfZone, lang]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <style>{`
        @keyframes gwOrbitSpin {
          0% { transform: perspective(360px) rotateX(26deg) rotateY(0deg) rotateZ(0deg) scale(0.94); }
          50% { transform: perspective(360px) rotateX(-26deg) rotateY(180deg) rotateZ(90deg) scale(1.08); }
          100% { transform: perspective(360px) rotateX(26deg) rotateY(360deg) rotateZ(180deg) scale(0.94); }
        }
        @keyframes gwGlowPulse {
          0%, 100% { opacity: 0.45; transform: scale(0.9); }
          50% { opacity: 0.95; transform: scale(1.14); }
        }
        @keyframes gwTextShimmer {
          0%, 100% { opacity: 0.55; }
          50% { opacity: 1; }
        }
      `}</style>

      <div className="gw-card">
        <div className="gw-card-head">
          <div>
            <h2 className="gw-card-title">{t(lang, 'capture.title')}</h2>
            <p className="gw-card-sub">{t(lang, 'capture.sub')}</p>
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="gw-field">
            <label className="gw-label">{t(lang, 'capture.drive_label')}</label>
            <select
              className="gw-select"
              value={driveId}
              onChange={(e) => setDriveId(e.target.value)}
            >
              {drives.length === 0 && <option value="">{t(lang, 'capture.no_drive')}</option>}
              {drives.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.geofence_radius_m} {t(lang, 'capture.geofence')})
                </option>
              ))}
            </select>
          </div>

          <div className="gw-field">
            <label className="gw-label">{t(lang, 'capture.photo_label')}</label>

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
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>{t(lang, 'capture.drop_title')}</div>
                <div style={{ fontSize: 12, color: 'var(--ink-tertiary)', marginTop: 3 }}>
                  {t(lang, 'capture.drop_sub')}
                </div>
                <div className="gw-dropzone-actions">
                  <button
                    type="button"
                    className="gw-btn sm"
                    onClick={() => cameraRef.current?.click()}
                  >
                    {t(lang, 'capture.open_camera')}
                  </button>
                  <button
                    type="button"
                    className="gw-btn sm secondary"
                    onClick={() => galleryRef.current?.click()}
                  >
                    {t(lang, 'capture.choose_file')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="gw-preview-frame">
                <img src={previewUrl} alt="Captured sapling" className="gw-preview-img" />
                <div className="gw-preview-overlay">
                  <span>
                    {coords
                      ? `${placeName || 'Locating area...'}${geofenceDistance !== null ? ` \u00b7 ${geofenceDistance} m ${t(lang, 'capture.from_drive')}` : ''}`
                      : t(lang, 'capture.locking_gps')}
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
                    {t(lang, 'capture.replace')}
                  </button>
                </div>
              </div>
            )}
          </div>

          {file && !coords && (
            <button
              type="button"
              className="gw-btn secondary full"
              style={{ marginBottom: 10 }}
              onClick={() => void lockLiveGps()}
            >
              {t(lang, 'capture.retry_gps')}
            </button>
          )}

          <button className="gw-btn primary full" type="submit" disabled={busy || !file || !coords}>
            {busy
              ? t(lang, 'capture.thinking_title')
              : navigator.onLine
                ? t(lang, 'cta.verify_log')
                : t(lang, 'cta.queue_offline')}
          </button>
        </form>

        {!busy && milestoneBanner && (
          <div className="gw-alert ok" style={{ fontWeight: 600 }}>
            {milestoneBanner.icon} {milestoneBanner.title} {'\u2014'} {milestoneBanner.cheer}
          </div>
        )}
        {!busy && feedback && <div className={`gw-alert ${feedback.type}`}>{feedback.text}</div>}
      </div>

      {/* 3D Thinking Loader shown ONLY while verifying */}
      {busy && (
        <div
          className="gw-card"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '40px 20px',
            textAlign: 'center',
            background: 'linear-gradient(145deg, #f4fbf7 0%, #e7f5ee 100%)',
          }}
        >
          <div style={{ position: 'relative', width: 70, height: 70, display: 'grid', placeItems: 'center', marginBottom: 14 }}>
            <div
              style={{
                position: 'absolute',
                inset: 6,
                borderRadius: '50%',
                background: 'radial-gradient(circle, rgba(82,183,136,0.44) 0%, rgba(27,67,50,0) 72%)',
                animation: 'gwGlowPulse 1.8s ease-in-out infinite',
              }}
            />
            <svg
              width="54"
              height="54"
              viewBox="0 0 64 64"
              fill="none"
              style={{ animation: 'gwOrbitSpin 2.5s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite' }}
            >
              <g stroke="#1b4332" strokeWidth="4.2" strokeLinecap="round">
                <line x1="32" y1="7" x2="32" y2="57" />
                <line x1="7" y1="32" x2="57" y2="32" />
                <line x1="14.3" y1="14.3" x2="49.7" y2="49.7" stroke="#2d6a4f" />
                <line x1="49.7" y1="14.3" x2="14.3" y2="49.7" stroke="#40916c" />
              </g>
              <circle cx="32" cy="32" r="6" fill="#52b788" />
            </svg>
          </div>
          <div style={{ fontSize: 16.5, fontWeight: 700, color: '#1b4332', letterSpacing: 0.2, animation: 'gwTextShimmer 1.6s ease-in-out infinite' }}>
            {t(lang, 'capture.thinking_title')}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--ink-tertiary)', marginTop: 4 }}>
            {t(lang, 'capture.thinking_sub')}
          </div>
        </div>
      )}

      {/* Verification Telemetry shown ONLY after verification finishes */}
      {!busy && lastCv && (
        <div className="gw-card">
          <div className="gw-card-head" style={{ marginBottom: 12 }}>
            <h3 className="gw-card-title">{t(lang, 'capture.telemetry_title')}</h3>
            {statusBadge && <span className={`gw-badge ${statusBadge.cls}`}>{statusBadge.label}</span>}
          </div>

          <div className="gw-telemetry">
            <div className="gw-metric">
              <div className="gw-metric-k">{t(lang, 'capture.species_label')}</div>
              <div className="gw-metric-v">
                {lastCv.is_plant === false
                  ? t(lang, 'capture.not_plant')
                  : lastCv.species_common || t(lang, 'capture.unidentified')}
              </div>
              {lastCv.species_scientific && (
                <div style={{ fontSize: 11, fontStyle: 'italic', color: 'var(--ink-tertiary)', marginTop: 2 }}>
                  {lastCv.species_scientific}
                </div>
              )}
            </div>

            <div className="gw-metric">
              <div className="gw-metric-k">{t(lang, 'capture.ai_confidence')}</div>
              <div className="gw-metric-v">
                {lastCv.species_confidence
                  ? `${Math.round(lastCv.species_confidence * 100)}%`
                  : '--'}
              </div>
              {lastCv.species_source && (
                <div style={{ fontSize: 11, color: 'var(--ink-tertiary)', marginTop: 2 }}>
                  {formatEngineSource(lastCv.species_source)}
                </div>
              )}
            </div>

            <div className="gw-metric">
              <div className="gw-metric-k">{t(lang, 'capture.sharpness')}</div>
              <div className="gw-metric-v">
                {lastCv.blur_score} ({lastCv.is_blurry ? t(lang, 'capture.blurry') : t(lang, 'capture.sharp')})
              </div>
            </div>

            <div className="gw-metric">
              <div className="gw-metric-k">{t(lang, 'capture.drive_distance')}</div>
              <div className="gw-metric-v">
                {lastSnapshot?.distanceM !== null && lastSnapshot?.distanceM !== undefined
                  ? `${Math.round(lastSnapshot.distanceM)} m`
                  : lastCv.distance_from_drive_m !== null && lastCv.distance_from_drive_m !== undefined
                    ? `${Math.round(lastCv.distance_from_drive_m)} m`
                    : t(lang, 'capture.no_drive_linked')}
              </div>
            </div>

            <div className="gw-metric">
              <div className="gw-metric-k">{t(lang, 'capture.location_label')}</div>
              <div className="gw-metric-v" style={{ fontSize: 13 }}>
                {lastSnapshot?.placeName || placeName || '--'}
              </div>
            </div>

            <div className="gw-metric">
              <div className="gw-metric-k">{t(lang, 'capture.verdict')}</div>
              <div className="gw-metric-v">{lastCv.verdict}</div>
            </div>
          </div>
        </div>
      )}

      {/* Offline Outbox only shows if there are actually pending offline items */}
      {queued.length > 0 && (
        <div className="gw-card">
          <div className="gw-card-head" style={{ marginBottom: 10 }}>
            <h3 className="gw-card-title">{t(lang, 'label.outbox')}</h3>
            <span className="gw-badge warn">
              {queued.length} {t(lang, 'capture.pending_suffix')}
            </span>
          </div>
          {queued.map((q) => (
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
          ))}
        </div>
      )}
    </div>
  );
}
