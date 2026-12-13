import { type FormEvent, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { reverseGeocode } from '../lib/geocoding';
import { acquireDeviceGps } from '../lib/location';
import { t, useLang } from '../lib/i18n';

interface CreateDriveProps {
  supabase: SupabaseClient;
  organizerId: string;
  onBack: () => void;
  onCreated: () => void;
}

export default function CreateDrive({ supabase, organizerId, onBack, onCreated }: CreateDriveProps) {
  const lang = useLang();
  const today = new Date().toISOString().slice(0, 10);
  const [title, setTitle] = useState('');
  const [driveDate, setDriveDate] = useState(today);
  const [targetCount, setTargetCount] = useState('100');
  const [radiusM, setRadiusM] = useState('500');
  const [status, setStatus] = useState<'ongoing' | 'upcoming' | 'completed'>('ongoing');
  const [lat, setLat] = useState('12.9022');
  const [lng, setLng] = useState('77.5186');
  const [areaName, setAreaName] = useState('RNSIT Campus, Channasandra, Bengaluru');
  const [busy, setBusy] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function useCurrentGps() {
    setGpsLoading(true);
    setError(null);
    try {
      const fix = await acquireDeviceGps();
      setLat(String(fix.lat));
      setLng(String(fix.lng));
      const name = await reverseGeocode(fix.lat, fix.lng);
      setAreaName(name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to lock GPS');
    } finally {
      setGpsLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!trimmed) {
      setError('Enter a plantation drive title.');
      return;
    }
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
      setError('Provide a valid GPS location for the drive geofence.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const { error: insertErr } = await supabase.from('plantation_drives').insert({
        title: trimmed,
        organizer_id: organizerId,
        location_geom: `SRID=4326;POINT(${numLng} ${numLat})`,
        geofence_radius_m: Math.max(50, Number(radiusM) || 500),
        drive_date: driveDate || today,
        target_count: Math.max(1, Number(targetCount) || 50),
        status,
      });
      if (insertErr) throw insertErr;

      localStorage.removeItem('greenwatch_drives_cache_v1');
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create drive.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', padding: '20px 16px' }}>
      <div style={{ maxWidth: 560, margin: '0 auto', display: 'grid', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <button type="button" className="gw-btn sm" onClick={onBack}>
            ← Back to Admin
          </button>
          <span className="gw-badge ok">NGO Admin</span>
        </div>

        <div className="gw-card" style={{ margin: 0 }}>
          <h2 className="gw-card-title" style={{ marginBottom: 4 }}>{t(lang, 'create_drive.title')}</h2>
          <p className="gw-card-sub" style={{ marginBottom: 18 }}>
            {t(lang, 'create_drive.sub')}
          </p>

          {error && <div className="gw-alert danger" style={{ marginBottom: 14 }}>{error}</div>}

          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
            <div className="gw-field">
              <label className="gw-label">{t(lang, 'create_drive.name_label')}</label>
              <input
                className="gw-input"
                type="text"
                required
                placeholder={t(lang, 'create_drive.name_placeholder')}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="gw-field">
                <label className="gw-label">{t(lang, 'create_drive.date_label')}</label>
                <input
                  className="gw-input"
                  type="date"
                  required
                  value={driveDate}
                  onChange={(e) => setDriveDate(e.target.value)}
                />
              </div>

              <div className="gw-field">
                <label className="gw-label">{t(lang, 'create_drive.status_label')}</label>
                <select
                  className="gw-select"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as 'ongoing' | 'upcoming' | 'completed')}
                >
                  <option value="ongoing">{t(lang, 'create_drive.status_ongoing')}</option>
                  <option value="upcoming">{t(lang, 'create_drive.status_upcoming')}</option>
                  <option value="completed">{t(lang, 'create_drive.status_completed')}</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="gw-field">
                <label className="gw-label">{t(lang, 'create_drive.target_label')}</label>
                <input
                  className="gw-input"
                  type="number"
                  min={1}
                  max={100000}
                  value={targetCount}
                  onChange={(e) => setTargetCount(e.target.value)}
                />
              </div>

              <div className="gw-field">
                <label className="gw-label">{t(lang, 'create_drive.radius_label')}</label>
                <input
                  className="gw-input"
                  type="number"
                  min={50}
                  max={10000}
                  value={radiusM}
                  onChange={(e) => setRadiusM(e.target.value)}
                />
              </div>
            </div>

            <div
              className="gw-field"
              style={{ padding: 12, borderRadius: 10, background: 'rgba(27,67,50,0.05)', display: 'grid', gap: 10 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <label className="gw-label" style={{ margin: 0 }}>{t(lang, 'create_drive.site_label')}</label>
                <button type="button" className="gw-btn sm" disabled={gpsLoading} onClick={useCurrentGps}>
                  {gpsLoading ? t(lang, 'create_drive.locating') : t(lang, 'create_drive.use_gps')}
                </button>
              </div>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#1b4332' }}>{areaName}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input
                  className="gw-input"
                  type="text"
                  placeholder="Latitude"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                />
                <input
                  className="gw-input"
                  type="text"
                  placeholder="Longitude"
                  value={lng}
                  onChange={(e) => setLng(e.target.value)}
                />
              </div>
            </div>

            <button type="submit" className="gw-btn primary full" disabled={busy}>
              {busy ? t(lang, 'create_drive.submitting') : t(lang, 'create_drive.submit')}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}