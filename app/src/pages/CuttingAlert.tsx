import { type FormEvent, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { t, useLang } from '../lib/i18n';

export function CuttingAlert({ supabase }: { supabase: SupabaseClient }) {
  const lang = useLang();
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  function grabGps() {
    if (!navigator.geolocation) {
      setMsg({ type: 'err', text: 'GPS not supported on this device.' });
      return;
    }
    setMsg({ type: 'info', text: 'Fetching GPS coordinates...' });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
        });
        setMsg(null);
      },
      (err) => setMsg({ type: 'err', text: `GPS error: ${err.message}` }),
      { enableHighAccuracy: true, timeout: 12000 }
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!coords) {
      setMsg({ type: 'err', text: 'Please capture GPS location first.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      let photoUrl: string | null = null;
      if (file) {
        const ext = file.name.split('.').pop() || 'jpg';
        const path = `cutting-alerts/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const up = await supabase.storage.from('sapling-photos').upload(path, file, {
          contentType: file.type || 'image/jpeg',
          upsert: false,
        });
        if (!up.error) {
          photoUrl = supabase.storage.from('sapling-photos').getPublicUrl(path).data.publicUrl;
        }
      }

      const { error } = await supabase.from('cutting_reports').insert({
        description: description.trim() || 'Illegal tree cutting reported',
        photo_url: photoUrl,
        location_geom: `SRID=4326;POINT(${coords.lng} ${coords.lat})`,
      });
      if (error) throw error;

      setFile(null);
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

  return (
    <div className="gw-card">
      <h2 className="gw-card-title">{t(lang, 'cutting.heading')}</h2>
      <p className="gw-card-sub" style={{ marginTop: 4, marginBottom: 16 }}>
        {t(lang, 'cutting.sub')}
      </p>

      {msg && (
        <div className={`gw-alert ${msg.type === 'ok' ? 'ok' : msg.type === 'err' ? 'err' : 'info'}`} style={{ marginBottom: 14 }}>
          {msg.text}
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
        <div className="gw-field">
          <label className="gw-label">{t(lang, 'cutting.photo')}</label>
          <input
            className="gw-input"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />
        </div>

        <div className="gw-field">
          <label className="gw-label">{t(lang, 'cutting.desc')}</label>
          <textarea
            className="gw-input"
            rows={3}
            required
            placeholder="Landmark, road name, number of trees affected..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <button type="button" className="gw-btn" onClick={grabGps}>
            {t(lang, 'cutting.gps')}
          </button>
          {coords && (
            <span style={{ fontSize: 13, color: '#1b4332', fontWeight: 600 }}>
              {coords.lat}, {coords.lng}
            </span>
          )}
        </div>

        <button type="submit" className="gw-btn primary" disabled={busy || !coords}>
          {busy ? 'Submitting...' : t(lang, 'cutting.submit')}
        </button>
      </form>
    </div>
  );
}