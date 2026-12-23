import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { t, useLang } from '../lib/i18n';
import { reverseGeocode } from '../lib/geocoding';
import { acquireDeviceGps } from '../lib/location';
import { materializeFileInRam } from '../lib/fileMemory';
import { stripExifToJpeg } from '../lib/imageCompress';

interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number | null;
  placeName: string;
}

export function CuttingAlert({ supabase }: { supabase: SupabaseClient }) {
  const lang = useLang();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [coords, setCoords] = useState<GpsFix | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function clearPhoto() {
    setFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function grabGps() {
    setMsg({ type: 'info', text: t(lang, 'cutting.gps_fetching') });
    try {
      const fix = await acquireDeviceGps(() => {
        setMsg({ type: 'info', text: t(lang, 'capture.gps_prompt_opened') });
      });
      setCoords({ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, placeName: 'Resolving area name...' });
      setMsg(null);
      const placeName = await reverseGeocode(fix.lat, fix.lng);
      setCoords((prev) => (prev ? { ...prev, placeName } : null));
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to lock location' });
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!coords) {
      setMsg({ type: 'err', text: t(lang, 'cutting.gps_required') });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      let photoUrl: string | null = null;
      if (file) {
        const cleanBlob = await stripExifToJpeg(file);
        const uid = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        const path = `cutting-alerts/${uid}.jpg`;
        const up = await supabase.storage.from('sapling-photos').upload(path, cleanBlob, {
          contentType: 'image/jpeg',
          upsert: false,
        });
        if (!up.error) {
          photoUrl = supabase.storage.from('sapling-photos').getPublicUrl(path).data.publicUrl;
        }
      }

      const { error } = await supabase.from('cutting_reports').insert({
        description: description.trim() || 'Illegal tree cutting reported',
        note: description.trim() || 'Illegal tree cutting reported',
        photo_url: photoUrl,
        location_geom: `SRID=4326;POINT(${coords.lng} ${coords.lat})`,
      });
      if (error) throw error;

      clearPhoto();
      setDescription('');
      setMsg({ type: 'ok', text: t(lang, 'cutting.success') });
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to submit alert.',
      });
    } finally {
      setBusy(false);
    }
  }

  const accuracyColor =
    coords?.accuracy == null
      ? '#475569'
      : coords.accuracy <= 25
        ? '#1b4332'
        : coords.accuracy <= 75
          ? '#b45309'
          : '#dc2626';

  return (
    <div className="gw-card">
      <h2 className="gw-card-title">{t(lang, 'cutting.heading')}</h2>
      <p className="gw-card-sub" style={{ marginTop: 4, marginBottom: 16 }}>
        {t(lang, 'cutting.sub')}
      </p>

      {msg && (
        <div className={`gw-alert ${msg.type === 'ok' ? 'ok' : msg.type === 'err' ? 'danger' : 'info'}`} style={{ marginBottom: 14 }}>
          {msg.text}
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
        <div className="gw-field">
          <label className="gw-label">{t(lang, 'cutting.photo')}</label>
          <input
            ref={fileInputRef}
            className="gw-input"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={async (e) => { const raw = e.target.files?.[0]; if (!raw) { setFile(null); return; } try { setFile(await materializeFileInRam(raw)); } catch { setMsg({ type: 'err', text: 'Could not read photo. Please select it again.' }); } }}
          />
          {previewUrl && (
            <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
              <img
                src={previewUrl}
                alt="Selected evidence preview"
                style={{
                  width: '100%',
                  maxHeight: 240,
                  objectFit: 'cover',
                  borderRadius: 10,
                  border: '1px solid rgba(0,0,0,0.12)',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--ink-secondary)' }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {file?.name || 'Evidence photo'}
                </span>
                <button type="button" className="gw-btn sm" onClick={clearPhoto}>
                  {t(lang, 'cutting.remove_photo')}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="gw-field">
          <label className="gw-label">{t(lang, 'cutting.desc')}</label>
          <textarea
            className="gw-input"
            rows={3}
            required
            placeholder={t(lang, 'cutting.desc_placeholder')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            padding: 10,
            borderRadius: 10,
            background: 'rgba(0,0,0,0.03)',
          }}
        >
          <button type="button" className="gw-btn sm" onClick={grabGps}>
            {t(lang, 'cutting.gps')}
          </button>
          {coords && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
              <span style={{ fontWeight: 600, color: '#1b4332' }}>{coords.placeName}</span>
              {coords.accuracy !== null && (
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'rgba(255,255,255,0.85)',
                    border: `1px solid ${accuracyColor}`,
                    color: accuracyColor,
                    fontWeight: 600,
                    fontSize: 11.5,
                  }}
                >
                  {t(lang, 'cutting.gps_accuracy')}: ±{coords.accuracy} m
                </span>
              )}
            </div>
          )}
        </div>

        <button type="submit" className="gw-btn primary" disabled={busy || !coords} style={{ width: '100%' }}>
          {busy ? t(lang, 'cutting.submitting') : t(lang, 'cutting.submit')}
        </button>
      </form>
    </div>
  );
}