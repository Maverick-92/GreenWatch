import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import {
  AccordionGallery,
  AvatarFanOut,
  ElasticMesh,
  FoldText,
  LineSidebar,
  MaskedHeading,
  OdometerNumber,
  ScrollExpand,
  ThemeWipeToggle,
  VariableProximity,
} from '../components/motion';
import type { AccordionGalleryItem, AvatarItem } from '../components/motion';
import './WebLandingPage.css';

interface WebLandingPageProps {
  onOpenDownload: () => void;
  onOpenAdminLogin: () => void;
  onEnterPublicPortal: (tab: 'map' | 'cutting') => void;
}

interface LiveStats {
  saplings: number;
  orgs: number;
  survivalPct: number;
  cuttingAlerts: number;
  orgAvatars: AvatarItem[];
}

const STORY_PANELS: AccordionGalleryItem[] = [
  {
    id: 'plant',
    tag: '01 · PLANTING DAY',
    title: 'Real Photos, Real Places',
    description: 'Every tree is snapped right where it is planted—even when there is no mobile signal on the ground.',
    stat: 'Works Offline',
    gradient: 'linear-gradient(155deg, #1a5838 0%, #0d3220 60%, #06180f 100%)',
    imageUrl: '/images/step-plant.svg',
  },
  {
    id: 'species',
    tag: '02 · KNOW THE TREE',
    title: 'Instant Species Recognition',
    description: 'Volunteers do not need to be botanists—the app helps identify the sapling right from its leaves.',
    stat: 'Native Tree Guide',
    gradient: 'linear-gradient(155deg, #276e4c 0%, #14432d 58%, #092016 100%)',
    imageUrl: '/images/step-species.svg',
  },
  {
    id: 'care',
    tag: '03 · MONTHS LATER',
    title: 'Follow-Up Survival Checks',
    description: 'Planting takes five minutes; growing a tree takes seasons. Reminders bring volunteers back at 1, 3, and 6 months.',
    stat: 'Long-Term Care',
    gradient: 'linear-gradient(155deg, #1d5d56 0%, #0f3834 56%, #071c1b 100%)',
    imageUrl: '/images/step-care.svg',
  },
  {
    id: 'protect',
    tag: '04 · PROTECT CANOPY',
    title: 'Report Illegal Felling',
    description: 'Spot unpermitted tree cutting in your neighbourhood? Pin the location, attach photos, and create a clear public record.',
    stat: 'Citizen Alerts',
    gradient: 'linear-gradient(155deg, #355e40 0%, #1c3823 58%, #0c1910 100%)',
    imageUrl: '/images/step-protect.svg',
  },
];

const MILESTONES = [
  {
    id: 'first',
    label: 'First Sprout',
    badge: '1 tree',
    title: 'Put your first tree on the city map',
    detail: 'Join a neighbourhood or college drive, snap your newly planted sapling, and watch it appear on Bengaluru’s shared greenery map.',
    note: 'Open to every volunteer on the Android app',
  },
  {
    id: 'caretaker',
    label: 'Canopy Keeper',
    badge: 'Follow-ups',
    title: 'Come back and prove it thrived',
    detail: 'Return after a season to log a quick survival check. Trees that are revisited and watered are far more likely to reach maturity.',
    note: 'Builds lasting neighbourhood shade',
  },
  {
    id: 'guardian',
    label: 'Tree Watch',
    badge: 'Alerts',
    title: 'Speak up when mature trees are threatened',
    detail: 'Document sudden clearing, note whether an official notice is displayed, and help local groups plan replacement planting.',
    note: 'Publicly viewable without creating an account',
  },
  {
    id: 'host',
    label: 'Community Lead',
    badge: 'Groups',
    title: 'Coordinate student & resident drives',
    detail: 'Colleges, NSS teams, and resident welfare groups organize weekend drives and keep every volunteer updated in one place.',
    note: 'Verified community organizers',
  },
];

export default function WebLandingPage({
  onOpenDownload,
  onOpenAdminLogin,
  onEnterPublicPortal,
}: WebLandingPageProps) {
  const [stats, setStats] = useState<LiveStats>({
    saplings: 0,
    orgs: 0,
    survivalPct: 0,
    cuttingAlerts: 0,
    orgAvatars: [],
  });
  const [activeMilestoneId, setActiveMilestoneId] = useState('first');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [orgsRes, speciesRes, treesRes, cuttingRes] = await Promise.all([
          supabase.from('public_organizations').select('id, name, org_type').limit(20),
          supabase.from('species_survival_stats').select('total_planted, survival_rate_pct').limit(50),
          supabase.from('trees_with_coords').select('id').limit(500),
          supabase.from('public_cutting_reports').select('id').limit(200),
        ]);
        if (!alive) return;

        const orgRows = Array.isArray(orgsRes.data) ? orgsRes.data : [];
        const speciesRows = Array.isArray(speciesRes.data) ? speciesRes.data : [];
        const treeRows = Array.isArray(treesRes.data) ? treesRes.data : [];
        const cuttingRows = Array.isArray(cuttingRes.data) ? cuttingRes.data : [];

        const totalPlanted =
          treeRows.length ||
          speciesRows.reduce((acc: number, r: Record<string, any>) => acc + Number(r.total_planted || 0), 0);

        const rates = speciesRows
          .map((r: Record<string, any>) => Number(r.survival_rate_pct))
          .filter((n: number) => Number.isFinite(n) && n > 0);
        const avgSurvival = rates.length
          ? rates.reduce((a: number, b: number) => a + b, 0) / rates.length
          : 0;

        const palette = ['#143627', '#1e6b45', '#2a7b53', '#388e64', '#0f4c3a'];
        const avatars: AvatarItem[] =
          orgRows.length > 0
            ? orgRows.slice(0, 5).map((o: Record<string, any>, i: number) => ({
                id: String(o.id || i),
                label: String(o.name || 'GW'),
                bg: palette[i % palette.length],
              }))
            : [];

        setStats({
          saplings: totalPlanted,
          orgs: orgRows.length,
          survivalPct: Math.round(avgSurvival * 10) / 10,
          cuttingAlerts: cuttingRows.length,
          orgAvatars: avatars,
        });
      } catch {
        // Offline-safe defaults
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const activeMilestone = MILESTONES.find((m) => m.id === activeMilestoneId) || MILESTONES[0];

  return (
    <div className="gwl-root">
      <header className="gwl-header">
        <div className="gwl-header-inner">
          <a href="#top" className="gwl-logo">
            <span className="gwl-logo-box">
              <img src="/icon.svg" alt="GreenWatch" />
            </span>
            <span>GreenWatch</span>
          </a>

          <nav className="gwl-nav-links" aria-label="Main navigation">
            <a href="#canopy">Live Map</a>
            <a href="#journey">How It Works</a>
            <a href="#milestones">Community</a>
          </nav>

          <div className="gwl-nav-right">
            <ThemeWipeToggle />
            <button type="button" className="gwl-btn" onClick={onOpenAdminLogin}>
              Sign In
            </button>
            <button type="button" className="gwl-btn primary" onClick={onOpenDownload}>
              Get the App
            </button>
          </div>
        </div>
      </header>

      {/* SECTION 1: Centered GREENWATCH Hero */}
      <section id="top" className="gwl-hero">
        <div className="gwl-hero-inner">
          <div className="gwl-eyebrow">
            <span className="gwl-eyebrow-dot" />
            <span>Bengaluru Community Tree Network</span>
          </div>

          <div className="gwl-hero-wordmark">
            <ElasticMesh text="GREENWATCH" hint="Tap or pull the letters" />
          </div>

          <h1 className="gwl-hero-tagline">
            <FoldText text="Planting a tree is day one. Keeping it alive is the mission." delay={0.08} />
          </h1>

          <p className="gwl-hero-sub">
            A citizen-led greenery map for Bengaluru—track community plantations through the seasons, celebrate thriving saplings, and report unpermitted tree cutting in your neighbourhood.
          </p>

          <div className="gwl-hero-actions">
            <button type="button" className="gwl-btn primary lg" onClick={() => onEnterPublicPortal('map')}>
              Explore Live Map
            </button>
            <button type="button" className="gwl-btn lg" onClick={onOpenDownload}>
              Get Android App
            </button>
            <button type="button" className="gwl-btn lg" onClick={() => onEnterPublicPortal('cutting')}>
              Report Tree Cutting
            </button>
          </div>

          <div className="gwl-metrics-bar">
            <div className="gwl-metric-cell">
              <div className="gwl-metric-num"><OdometerNumber value={stats.saplings} /></div>
              <div className="gwl-metric-lbl">Trees on the map</div>
            </div>
            <div className="gwl-metric-cell">
              <div className="gwl-metric-num"><OdometerNumber value={stats.survivalPct} suffix="%" decimals={1} /></div>
              <div className="gwl-metric-lbl">Tracked survival</div>
            </div>
            <div className="gwl-metric-cell">
              <div className="gwl-metric-num"><OdometerNumber value={stats.orgs} /></div>
              <div className="gwl-metric-lbl">Local communities</div>
            </div>
            <div className="gwl-metric-cell">
              <div className="gwl-metric-num"><OdometerNumber value={stats.cuttingAlerts} /></div>
              <div className="gwl-metric-lbl">Clearing alerts</div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2: Original Scroll-Expand Bengaluru Canopy & Protection Scene */}
      <section id="canopy" className="gwl-canopy-sec">
        <ScrollExpand className="gwl-canopy-frame">
          <div>
            <span className="gwl-canopy-kicker">Open Neighbourhood Record</span>
            <MaskedHeading
              as="h2"
              className="gwl-canopy-title"
              lines={['See every living tree', 'and protect the ones', 'already standing.']}
            />
            <p className="gwl-canopy-copy">
              Anyone in Bengaluru can browse active plantation sites, see which native species are thriving nearby, or file a clear report when mature trees are being cut without notice.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              <button
                type="button"
                className="gwl-btn lg"
                style={{ background: '#86efac', color: '#082417', borderColor: 'transparent', fontWeight: 700 }}
                onClick={() => onEnterPublicPortal('map')}
              >
                Open Public Map
              </button>
              <button
                type="button"
                className="gwl-btn lg"
                style={{ background: 'rgba(255,255,255,0.1)', color: '#ffffff', borderColor: 'rgba(255,255,255,0.3)' }}
                onClick={() => onEnterPublicPortal('cutting')}
              >
                Flag Tree Cutting
              </button>
            </div>
          </div>

          {/* Original layered Bengaluru park & tree-pin illustration */}
          <div className="gwl-canopy-scene" aria-hidden="true">
            <svg viewBox="0 0 420 290" width="100%" fill="none">
              <defs>
                <linearGradient id="gwSky" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#1c593c" />
                  <stop offset="100%" stopColor="#0a2417" />
                </linearGradient>
              </defs>
              <rect width="420" height="290" rx="16" fill="url(#gwSky)" />
              {/* Distant hills & city treeline */}
              <path d="M0 210 Q105 150 220 192 T420 175 L420 290 L0 290 Z" fill="#123d28" />
              <path d="M0 238 Q140 198 280 230 T420 215 L420 290 L0 290 Z" fill="#0d2e1e" />
              {/* Stylized canopy trees */}
              <g>
                <rect x="82" y="168" width="10" height="58" rx="4" fill="#5c4033" />
                <circle cx="87" cy="148" r="34" fill="#2d7d57" />
                <circle cx="67" cy="162" r="22" fill="#40916c" />
                <circle cx="108" cy="162" r="20" fill="#1f6343" />
              </g>
              <g>
                <rect x="208" y="138" width="14" height="90" rx="5" fill="#4f362a" />
                <circle cx="215" cy="112" r="46" fill="#40916c" />
                <circle cx="184" cy="134" r="30" fill="#52b788" />
                <circle cx="246" cy="134" r="28" fill="#2d6a4f" />
                <circle cx="215" cy="92" r="24" fill="#74c69d" opacity="0.85" />
              </g>
              <g>
                <rect x="330" y="176" width="10" height="52" rx="4" fill="#5c4033" />
                <circle cx="335" cy="158" r="28" fill="#52b788" />
                <circle cx="316" cy="170" r="18" fill="#2d7d57" />
              </g>
              {/* Soft location markers */}
              <g transform="translate(87, 94)">
                <circle r="12" fill="#86efac" opacity="0.24" />
                <circle r="5" fill="#86efac" />
              </g>
              <g transform="translate(215, 52)">
                <circle r="15" fill="#86efac" opacity="0.26" />
                <circle r="6" fill="#d8f3dc" />
              </g>
              <g transform="translate(335, 114)">
                <circle r="11" fill="#fbbf24" opacity="0.25" />
                <circle r="4.5" fill="#fde68a" />
              </g>
            </svg>
          </div>
        </ScrollExpand>
      </section>

      {/* SECTION 3: Plain-Language Accordion Gallery */}
      <section id="journey" className="gwl-section">
        <div className="gwl-sec-head">
          <div>
            <span className="gwl-sec-kicker">How GreenWatch Works</span>
            <MaskedHeading
              as="h2"
              className="gwl-sec-title"
              lines={['Four simple steps from', 'seedling to shade.']}
            />
          </div>
          {stats.orgAvatars.length > 0 && <AvatarFanOut items={stats.orgAvatars} />}
        </div>

        <AccordionGallery items={STORY_PANELS} />
      </section>

      {/* SECTION 4: Community Milestones with Line Sidebar */}
      <section id="milestones" className="gwl-section">
        <div className="gwl-sec-head">
          <div>
            <span className="gwl-sec-kicker">Ways to Take Part</span>
            <h2 className="gwl-sec-title">Every pair of hands counts.</h2>
          </div>
        </div>

        <div className="gwl-milestones-grid">
          <LineSidebar
            items={MILESTONES.map((m) => ({ id: m.id, label: m.label, badge: m.badge }))}
            activeId={activeMilestoneId}
            onSelect={setActiveMilestoneId}
            layoutId="gw-milestones-bar"
          />

          <div className="gwl-milestone-card">
            <div>
              <span className="gwl-sec-kicker">{activeMilestone.badge}</span>
              <h3>{activeMilestone.title}</h3>
              <p>{activeMilestone.detail}</p>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--gw-accent)' }}>
                {activeMilestone.note}
              </span>
              <button type="button" className="gwl-btn primary" onClick={onOpenDownload}>
                Get the Android App
              </button>
            </div>
          </div>
        </div>

        <div className="gwl-closing-band">
          <VariableProximity text="Every street deserves its own shade." />
        </div>
      </section>

      <footer className="gwl-footer-wrap">
        <div className="gwl-footer-grid">
          <div className="gwl-footer-brand">
            <div className="gwl-footer-logo-row">
              <span className="gwl-logo-box">
                <img src="/icon.svg" alt="GreenWatch" />
              </span>
              <div>
                <div className="gwl-footer-name">GREENWATCH</div>
                <div className="gwl-footer-sub">BENGALURU URBAN CANOPY NETWORK</div>
              </div>
            </div>
            <p className="gwl-footer-desc">
              GreenWatch is a citizen-built greenery platform connecting Bengaluru volunteers, student groups, and neighbourhoods. Log newly planted saplings on the ground, revisit them across seasons, and keep a transparent public record of urban trees.
            </p>
            <div className="gwl-footer-pills">
              <span className="gwl-footer-pill">Community Verified</span>
              <span className="gwl-footer-pill">Open Bengaluru Canopy</span>
            </div>
          </div>

          <div className="gwl-footer-col">
            <div className="gwl-footer-heading">PUBLIC MODULES</div>
            <button type="button" className="gwl-footer-link" onClick={() => onEnterPublicPortal('map')}>
              Interactive Canopy Map
            </button>
            <button type="button" className="gwl-footer-link" onClick={() => onEnterPublicPortal('cutting')}>
              Report Illegal Tree Cutting
            </button>
            <a href="#journey" className="gwl-footer-link">
              How Sapling Tracking Works
            </a>
            <a href="#milestones" className="gwl-footer-link">
              Volunteer Milestones
            </a>
            <button type="button" className="gwl-footer-link" onClick={onOpenDownload}>
              Download Android App
            </button>
          </div>

          <div className="gwl-footer-col">
            <div className="gwl-footer-heading">BENGALURU CORRIDORS</div>
            <div className="gwl-footer-zone">South — Banashankari, Jayanagar & RR Nagar</div>
            <div className="gwl-footer-zone">East — Indiranagar, Whitefield & KR Puram</div>
            <div className="gwl-footer-zone">West — Malleshwaram, Rajajinagar & Vijayanagar</div>
            <div className="gwl-footer-zone">North — Hebbal, Yelahanka & Jakkur</div>
          </div>
        </div>

        <div className="gwl-footer-bottom">
          <span>© 2026 GreenWatch. Built for urban canopy transparency in Bengaluru.</span>
          <div className="gwl-footer-bottom-right">
            <span>Bengaluru Canopy Edition</span>
            <span>·</span>
            <button type="button" className="gwl-footer-bottom-btn" onClick={onOpenAdminLogin}>
              Coordinator Sign In
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}