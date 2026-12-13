import { useEffect, useState } from 'react';
import { t, useLang } from '../lib/i18n';

interface PublicHomeProps {
  onOpenAuth: (mode: 'login' | 'signup', role: 'volunteer' | 'ngo_admin') => void;
  onNavigate: (tab: 'map' | 'cutting') => void;
}

interface SlideDef {
  id: '1' | '2' | '3' | '4';
  ctaAction: 'volunteer' | 'admin' | 'cutting' | 'map';
}

const SLIDE_DEFS: SlideDef[] = [
  { id: '1', ctaAction: 'volunteer' },
  { id: '2', ctaAction: 'map' },
  { id: '3', ctaAction: 'cutting' },
  { id: '4', ctaAction: 'admin' },
];

export default function PublicHome({ onOpenAuth, onNavigate }: PublicHomeProps) {
  const lang = useLang();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % SLIDE_DEFS.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [paused]);

  const current = SLIDE_DEFS[index];
  const prefix = `slide.${current.id}`;
  const highlights = [
    t(lang, `${prefix}.h1`),
    t(lang, `${prefix}.h2`),
    t(lang, `${prefix}.h3`),
  ];

  function handleSlideCta(action: SlideDef['ctaAction']) {
    if (action === 'volunteer') {
      onOpenAuth('signup', 'volunteer');
    } else if (action === 'admin') {
      onOpenAuth('login', 'ngo_admin');
    } else {
      onNavigate(action);
    }
  }

  return (
    <div>
      <section
        className="gw-hero-deck"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <div className="gw-hero-inner">
          <div>
            <div className="gw-hero-eyebrow">{t(lang, `${prefix}.eyebrow`)}</div>
            <h2 className="gw-hero-title">{t(lang, `${prefix}.title`)}</h2>
            <p className="gw-hero-body">{t(lang, `${prefix}.body`)}</p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="gw-btn primary"
                onClick={() => handleSlideCta(current.ctaAction)}
              >
                {t(lang, `${prefix}.cta`)}
              </button>
              <button
                type="button"
                className="gw-btn ghost-dark"
                style={{ height: 42 }}
                onClick={() => onOpenAuth('login', 'volunteer')}
              >
                {t(lang, 'public.sign_in')}
              </button>
            </div>
          </div>

          <div className="gw-hero-visual">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="gw-mono" style={{ fontSize: 11, color: '#8ee0b0' }}>
                {t(lang, `${prefix}.tag`)}
              </span>
              <span className="gw-mono" style={{ fontSize: 11, color: '#9ab5a6' }}>
                {index + 1} / {SLIDE_DEFS.length}
              </span>
            </div>
            <ul className="gw-hero-list">
              {highlights.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="gw-slide-controls">
          <div className="gw-dots">
            {SLIDE_DEFS.map((s, i) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Slide ${i + 1}`}
                className={`gw-slide-dot ${i === index ? 'active' : ''}`}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="gw-btn ghost-dark"
              onClick={() => setIndex((prev) => (prev - 1 + SLIDE_DEFS.length) % SLIDE_DEFS.length)}
            >
              {t(lang, 'public.prev')}
            </button>
            <button
              type="button"
              className="gw-btn ghost-dark"
              onClick={() => setIndex((prev) => (prev + 1) % SLIDE_DEFS.length)}
            >
              {t(lang, 'public.next')}
            </button>
          </div>
        </div>
      </section>

      <div className="gw-role-grid" style={{ marginTop: 18 }}>
        <div className="gw-role-card">
          <div>
            <span className="gw-badge ok">{t(lang, 'public.role_public_badge')}</span>
            <h3>{t(lang, 'public.role_public_title')}</h3>
            <p>{t(lang, 'public.role_public_body')}</p>
          </div>
          <button
            type="button"
            className="gw-btn secondary full"
            onClick={() => onNavigate('cutting')}
          >
            {t(lang, 'public.role_public_cta')}
          </button>
        </div>

        <div className="gw-role-card">
          <div>
            <span className="gw-badge neutral">{t(lang, 'public.role_vol_badge')}</span>
            <h3>{t(lang, 'public.role_vol_title')}</h3>
            <p>{t(lang, 'public.role_vol_body')}</p>
          </div>
          <button
            type="button"
            className="gw-btn primary full"
            onClick={() => onOpenAuth('signup', 'volunteer')}
          >
            {t(lang, 'public.role_vol_cta')}
          </button>
        </div>

        <div className="gw-role-card">
          <div>
            <span className="gw-badge warn">{t(lang, 'public.role_admin_badge')}</span>
            <h3>{t(lang, 'public.role_admin_title')}</h3>
            <p>{t(lang, 'public.role_admin_body')}</p>
          </div>
          <button
            type="button"
            className="gw-btn full"
            onClick={() => onOpenAuth('signup', 'ngo_admin')}
          >
            {t(lang, 'public.role_admin_cta')}
          </button>
        </div>
      </div>
    </div>
  );
}