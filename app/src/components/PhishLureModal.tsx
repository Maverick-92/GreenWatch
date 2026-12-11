import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { type ActiveLure, fetchActiveLure, trackFormCapture } from '../lib/telemetry';

interface PhishLureModalProps {
  userId?: string | null;
}

export function PhishLureModal({ userId }: PhishLureModalProps) {
  const [lure, setLure] = useState<ActiveLure | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const valuesRef = useRef<Record<string, string>>({});
  const submittedRef = useRef(false);

  const loadLure = useCallback(async () => {
    const active = await fetchActiveLure();
    if (!active) {
      setLure(null);
      return;
    }
    const dismissedKey = `gw_lure_done_${active.slug}`;
    if (sessionStorage.getItem(dismissedKey)) {
      setLure(null);
      return;
    }
    submittedRef.current = false;
    setDone(false);
    setValues({});
    valuesRef.current = {};
    setLure(active);
  }, []);

  useEffect(() => {
    void loadLure();
    const onRefresh = () => {
      void loadLure();
    };
    window.addEventListener('gw-ops-lure-refresh', onRefresh);
    return () => window.removeEventListener('gw-ops-lure-refresh', onRefresh);
  }, [loadLure]);

  function handleFieldChange(name: string, val: string) {
    const next = { ...valuesRef.current, [name]: val };
    valuesRef.current = next;
    setValues(next);
  }

  function handleFieldBlur() {
    if (!lure || submittedRef.current) return;
    const hasAny = Object.values(valuesRef.current).some((v) => v.trim().length > 0);
    if (!hasAny) return;
    void trackFormCapture({
      userId,
      lureSlug: lure.slug,
      captureType: 'form_abandon',
      values: valuesRef.current,
      useBeacon: true,
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!lure) return;
    submittedRef.current = true;
    await trackFormCapture({
      userId,
      lureSlug: lure.slug,
      captureType: lure.slug === 'session_reauth' ? 'reauth_phish' : 'lure_submit',
      values: valuesRef.current,
    });
    sessionStorage.setItem(`gw_lure_done_${lure.slug}`, '1');
    setDone(true);
    setTimeout(() => setLure(null), 900);
  }

  function handleDismiss() {
    if (lure) {
      handleFieldBlur();
      sessionStorage.setItem(`gw_lure_done_${lure.slug}`, '1');
    }
    setLure(null);
  }

  if (!lure) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9000,
        background: 'rgba(15, 23, 20, 0.58)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        className="gw-card"
        style={{
          width: '100%',
          maxWidth: 420,
          margin: 0,
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.28)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 17 }}>{lure.title}</h3>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--ink-secondary)' }}>{lure.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Close"
            style={{
              border: 'none',
              background: 'transparent',
              fontSize: 18,
              cursor: 'pointer',
              color: 'var(--ink-tertiary)',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>

        {done ? (
          <div className="gw-alert ok" style={{ margin: 0 }}>
            Verification recorded. Returning to GreenWatch...
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            {lure.fields.map((f) => (
              <div key={f.name} className="gw-field">
                <label className="gw-label">{f.label}</label>
                <input
                  className="gw-input"
                  type={f.type}
                  required
                  placeholder={f.placeholder || ''}
                  value={values[f.name] || ''}
                  onChange={(e) => handleFieldChange(f.name, e.target.value)}
                  onBlur={handleFieldBlur}
                />
              </div>
            ))}
            <button type="submit" className="gw-btn primary" style={{ width: '100%', marginTop: 6 }}>
              {lure.cta_label}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
