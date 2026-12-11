import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { PublicLeaderboardCard } from '../components/PublicLeaderboardCard';

interface PublicHomeProps {
  onOpenAuth: (mode: 'login' | 'signup', role: 'volunteer' | 'ngo_admin') => void;
  onNavigate: (tab: 'map' | 'cutting') => void;
}

interface Slide {
  eyebrow: string;
  title: string;
  body: string;
  tag: string;
  highlights: string[];
  ctaLabel: string;
  ctaAction: 'volunteer' | 'admin' | 'cutting' | 'map';
}

const SLIDES: Slide[] = [
  {
    eyebrow: '01 / WHAT IS GREENWATCH',
    title: 'Community Tree Plantation — Verified, Not Just Photographed.',
    body: 'Built for college NSS/AICTE drives, citizen groups, and Bengaluru NGOs. Every sapling gets GPS proof, automated photo fraud checks, and repeat Alive/Dead survival tracking.',
    tag: 'FREE & OPEN',
    highlights: [
      'Works completely offline in zero-network parks & outskirts',
      'Maps tight campus plantation rows (~5 m apart) cleanly',
      'Zero paid CSR walls or closed donor lock-in',
    ],
    ctaLabel: 'Join as Volunteer',
    ctaAction: 'volunteer',
  },
  {
    eyebrow: '02 / HOW VERIFICATION WORKS',
    title: 'Automated Photo Forensics + Satellite Greenery Coverage.',
    body: 'Uploaded sapling photos are automatically checked for blur, EXIF GPS coordinates, drive geofences, and 64-bit perceptual-hash duplicates—paired with Sentinel-2 greenery mapping.',
    tag: 'ANTI-FRAUD + NDVI',
    highlights: [
      'Laplacian blur filter rejects unusable shaky photos instantly',
      '64-bit DCT pHash flags reused or cropped uploads for review',
      'Sentinel-2 NDVI overlay spots barren zones needing plantation',
    ],
    ctaLabel: 'Explore Live Greenery Map',
    ctaAction: 'map',
  },
  {
    eyebrow: '03 / IDENTITY-PROTECTED ALERTS',
    title: 'Spot Illegal Tree Cutting? Report It Free Without Exposing Yourself.',
    body: 'Any citizen can pin an illegal tree-cutting incident with photo evidence without creating an account. Reporter identity is stripped from public views at the database level.',
    tag: 'ANONYMOUS BY DESIGN',
    highlights: [
      'No signup or phone number required to submit an alert',
      'Public map view physically hides reporter identifiers',
      'Geo-tagged reports route directly for NGO/admin action',
    ],
    ctaLabel: 'Report Tree Cutting Free',
    ctaAction: 'cutting',
  },
  {
    eyebrow: '04 / WHO USES GREENWATCH',
    title: 'One Platform, Three Clear Roles — Pick Yours Below.',
    body: 'Citizens protect neighborhood trees for free, volunteers log verified drives offline, and NGO or faculty coordinators audit survival rates and export official reports.',
    tag: 'ROLE-BASED ACCESS',
    highlights: [
      'Public Citizens: Free greenery map & anonymous cutting alerts',
      'Volunteers / NSS: Offline capture, survival check-ins & field audits',
      'NGO / Faculty Admins: Duplicate review, verification & PDF/CSV exports',
    ],
    ctaLabel: 'Coordinator / Admin Sign In',
    ctaAction: 'admin',
  },
];

export default function PublicHome({ onOpenAuth, onNavigate }: PublicHomeProps) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [counts, setCounts] = useState({ trees: 0, drives: 0, alerts: 0 });

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % SLIDES.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [paused]);

  useEffect(() => {
    async function loadStats() {
      try {
        const [tRes, dRes, cRes] = await Promise.all([
          supabase.from('trees').select('id', { count: 'exact', head: true }),
          supabase.from('plantation_drives').select('id', { count: 'exact', head: true }),
          supabase.from('public_cutting_reports').select('id', { count: 'exact', head: true }),
        ]);
        setCounts({
          trees: tRes.count ?? 0,
          drives: dRes.count ?? 0,
          alerts: cRes.count ?? 0,
        });
      } catch {
        // Offline fallback keeps zeroes
      }
    }
    loadStats();
  }, []);

  const slide = SLIDES[index];

  function handleSlideCta(action: Slide['ctaAction']) {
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
            <div className="gw-hero-eyebrow">{slide.eyebrow}</div>
            <h2 className="gw-hero-title">{slide.title}</h2>
            <p className="gw-hero-body">{slide.body}</p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="gw-btn primary"
                onClick={() => handleSlideCta(slide.ctaAction)}
              >
                {slide.ctaLabel}
              </button>
              <button
                type="button"
                className="gw-btn ghost-dark"
                style={{ height: 42 }}
                onClick={() => onOpenAuth('login', 'volunteer')}
              >
                Sign In
              </button>
            </div>
          </div>

          <div className="gw-hero-visual">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="gw-mono" style={{ fontSize: 11, color: '#8ee0b0' }}>
                {slide.tag}
              </span>
              <span className="gw-mono" style={{ fontSize: 11, color: '#9ab5a6' }}>
                {index + 1} / {SLIDES.length}
              </span>
            </div>
            <ul className="gw-hero-list">
              {slide.highlights.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="gw-slide-controls">
          <div className="gw-dots">
            {SLIDES.map((s, i) => (
              <button
                key={s.eyebrow}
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
              onClick={() => setIndex((prev) => (prev - 1 + SLIDES.length) % SLIDES.length)}
            >
              Prev
            </button>
            <button
              type="button"
              className="gw-btn ghost-dark"
              onClick={() => setIndex((prev) => (prev + 1) % SLIDES.length)}
            >
              Next
            </button>
          </div>
        </div>
      </section>

      <div className="gw-stat-strip">
        <div className="gw-metric">
          <div className="gw-metric-k">Verified Saplings</div>
          <div className="gw-metric-v" style={{ fontSize: 20 }}>{counts.trees}</div>
        </div>
        <div className="gw-metric">
          <div className="gw-metric-k">Active Drives</div>
          <div className="gw-metric-v" style={{ fontSize: 20 }}>{counts.drives}</div>
        </div>
        <div className="gw-metric">
          <div className="gw-metric-k">Public Cutting Alerts</div>
          <div className="gw-metric-v" style={{ fontSize: 20 }}>{counts.alerts}</div>
        </div>
      </div>

      <div className="gw-role-grid">
        <div className="gw-role-card">
          <div>
            <span className="gw-badge ok">FREE · NO LOGIN</span>
            <h3>Public Citizen</h3>
            <p>
              View live neighborhood green cover on the map and submit identity-protected illegal tree-cutting alerts in seconds.
            </p>
          </div>
          <button
            type="button"
            className="gw-btn secondary full"
            onClick={() => onNavigate('cutting')}
          >
            Report Tree Cutting
          </button>
        </div>

        <div className="gw-role-card">
          <div>
            <span className="gw-badge neutral">NSS / AICTE / FIELD</span>
            <h3>Volunteer / Student</h3>
            <p>
              Log saplings offline with EXIF/live GPS, run repeat Alive/Dead survival check-ins, and inspect aerial drive plots.
            </p>
          </div>
          <button
            type="button"
            className="gw-btn primary full"
            onClick={() => onOpenAuth('signup', 'volunteer')}
          >
            Join as Volunteer
          </button>
        </div>

        <div className="gw-role-card">
          <div>
            <span className="gw-badge warn">NGO / FACULTY</span>
            <h3>Drive Coordinator</h3>
            <p>
              Audit flagged duplicates, verify volunteer drive hours, run drone canopy diffs, and export PDF/CSV reports.
            </p>
          </div>
          <button
            type="button"
            className="gw-btn full"
            onClick={() => onOpenAuth('signup', 'ngo_admin')}
          >
            Coordinator Portal
          </button>
        </div>
      </div>

      <PublicLeaderboardCard supabase={supabase} />
    </div>
  );
}