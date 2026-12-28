import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '../lib/supabaseClient';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import { getPendingSaplings } from '../lib/offlineSync';
import { t, useLang } from '../lib/i18n';

const API_BASE = (
  import.meta.env.VITE_API_BASE_URL ||
  import.meta.env.VITE_IMAGE_API_URL ||
  'https://greenwatch-api-6gmf.onrender.com'
).replace(/\/$/, '');

interface TreeCoordRow {
  id: string | number;
  species?: string | null;
  status?: string | null;
  photo_url?: string | null;
  admin_verified?: boolean | null;
  duplicate_flag?: boolean | null;
  lat?: number | null;
  lng?: number | null;
  created_at?: string | null;
}

interface CuttingRow {
  id: string | number;
  description?: string | null;
  photo_url?: string | null;
  status?: string | null;
  lat?: number | null;
  lng?: number | null;
  created_at?: string | null;
  violator_category?: string | null;
  permit_notice_posted?: boolean | null;
  tree_count_estimate?: number | null;
  linked_drive_id?: number | null;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '\u0026amp;',
  '<': '\u0026lt;',
  '>': '\u0026gt;',
  '"': '\u0026quot;',
  "'": '\u0026#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] || ch);
}

const SUPABASE_BASE = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const ALLOWED_MEDIA_PREFIX = SUPABASE_BASE
  ? `${SUPABASE_BASE}/storage/v1/object/public/sapling-photos/`
  : '';

function safeThumbHtml(photoUrl?: string | null, alt = 'Photo'): string {
  if (!ALLOWED_MEDIA_PREFIX || !photoUrl || !photoUrl.startsWith(ALLOWED_MEDIA_PREFIX)) return '';
  return `<div style="margin-top:6px;"><img src="${escapeHtml(photoUrl)}" alt="${escapeHtml(alt)}" loading="lazy" onerror="this.style.display='none'" style="width:168px;max-width:100%;height:104px;object-fit:cover;border-radius:6px;display:block;border:1px solid #e5e7eb;" /></div>`;
}

function pinIcon(color: string) {
  return L.divIcon({
    className: '',
    html: `<div style="width:14px;height:14px;border-radius:50%;background:${color};border:2px solid #ffffff;box-shadow:0 1px 4px rgba(0,0,0,0.45);"></div>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

export function MapView({ supabase }: { supabase: SupabaseClient }) {
  const lang = useLang();
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const geeLayerRef = useRef<L.TileLayer | null>(null);

  const [showSentinel, setShowSentinel] = useState(false);
  const [sentinelNotice, setSentinelNotice] = useState<{ type: 'info' | 'err'; text: string } | null>(null);
  const [counts, setCounts] = useState({ verified: 0, pending: 0, cutting: 0 });

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    // Default locked onto Bengaluru
    const BENGALURU_CENTER: [number, number] = [12.9716, 77.5946];
    const BENGALURU_ZOOM = 12;
    const map = L.map(mapElRef.current, { zoomControl: true, minZoom: 6 }).setView(BENGALURU_CENTER, BENGALURU_ZOOM);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 20,
      attribution: 'Tiles © Esri',
    }).addTo(map);
    mapRef.current = map;

    const resizeTimer = window.setTimeout(() => map.invalidateSize(), 180);

    const cluster = L.markerClusterGroup({
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      maxClusterRadius: 28,
    });
    map.addLayer(cluster);

    let active = true;
    async function loadLayers() {
      const [treesRes, cutRes, pendingList] = await Promise.all([
        supabase.from('trees_with_coords').select('*').limit(1000),
        supabase.from('public_cutting_reports').select('*').limit(300),
        getPendingSaplings().catch(() => []),
      ]);
      if (!active) return;

      const bounds: L.LatLngExpression[] = [];
      let vCount = 0;
      let pCount = 0;
      let cCount = 0;

      for (const row of (treesRes.data || []) as TreeCoordRow[]) {
        if (typeof row.lat !== 'number' || typeof row.lng !== 'number') continue;
        const isVerified = Boolean(row.admin_verified) && !row.duplicate_flag;
        if (isVerified) vCount += 1;
        else pCount += 1;
        const speciesLabel = escapeHtml(row.species || 'Sapling');
        const statusLabel = escapeHtml(row.status || 'Alive');
        const badgeColor = isVerified ? '#1b4332' : '#d97706';
        const badgeText = isVerified ? 'Verified' : 'Pending Review';
        const m = L.marker([row.lat, row.lng], {
          icon: pinIcon(badgeColor),
        }).bindPopup(
          `<div style="min-width:168px;max-width:210px;font-size:12.5px;line-height:1.4;">` +
            `<strong>${speciesLabel}</strong><br/>` +
            `<span>Status: ${statusLabel}</span><br/>` +
            `<span style="display:inline-block;margin-top:3px;padding:1px 6px;border-radius:999px;background:${badgeColor};color:#fff;font-size:11px;font-weight:600;">${badgeText}</span>` +
            safeThumbHtml(row.photo_url, row.species || 'Sapling') +
            `</div>`
        );
        cluster.addLayer(m);
        bounds.push([row.lat, row.lng]);
      }

      for (const item of pendingList as Array<{ lat?: number; lng?: number; species?: string }>) {
        if (typeof item.lat !== 'number' || typeof item.lng !== 'number') continue;
        pCount += 1;
        const m = L.marker([item.lat, item.lng], { icon: pinIcon('#d97706') }).bindPopup(
          `<div style="font-size:12.5px;line-height:1.4;"><strong>${escapeHtml(item.species || 'Offline Sapling')}</strong><br/>Queued for Sync</div>`
        );
        cluster.addLayer(m);
        bounds.push([item.lat, item.lng]);
      }

      for (const cut of (cutRes.data || []) as CuttingRow[]) {
        if (typeof cut.lat !== 'number' || typeof cut.lng !== 'number') continue;
        cCount += 1;
        const descLabel = escapeHtml(cut.description || 'Reported incident');
        const violatorLabels: Record<string, string> = {
          private_builder: 'Private Builder',
          civic_contractor: 'Civic Contractor',
          civic_agency: 'Civic Agency / Infra',
          root_concretization: 'Root Concretization',
          unknown: 'Unidentified Crew',
        };
        const isRestored = cut.status === 'restored';
        const pinColor = isRestored ? '#1b4332' : '#dc2626';
        const vLabel = escapeHtml(
          violatorLabels[cut.violator_category || 'unknown'] || cut.violator_category || 'Unidentified Crew'
        );
        const treesEst = Math.max(1, Number(cut.tree_count_estimate) || 1);
        const debtSaplings = treesEst * 10;
        const permitTag = cut.permit_notice_posted
          ? '<span style="color:#b45309;font-weight:600;">Permit Claimed</span>'
          : '<span style="color:#dc2626;font-weight:600;">No Permit Notice</span>';
        const statusTag = escapeHtml(cut.status || 'open');
        const m = L.marker([cut.lat, cut.lng], { icon: pinIcon(pinColor) }).bindPopup(
          `<div style="min-width:176px;max-width:225px;font-size:12.5px;line-height:1.4;">` +
            `<strong style="color:${pinColor};">KPTA Alert · ${vLabel}</strong><br/>` +
            `<span>${descLabel}</span><br/>` +
            `<span style="font-size:11.5px;">${treesEst} tree(s) · <strong>1:10 debt: ${debtSaplings}</strong></span><br/>` +
            `<span style="font-size:11.5px;">${permitTag} · Status: <strong>${statusTag}</strong></span>` +
            (cut.linked_drive_id
              ? `<br/><span style="font-size:11px;color:#1b4332;font-weight:600;">Linked Restoration Drive #${escapeHtml(String(cut.linked_drive_id))}</span>`
              : '') +
            safeThumbHtml(cut.photo_url, 'Cutting Alert') +
            `</div>`
        );
        cluster.addLayer(m);
        bounds.push([cut.lat, cut.lng]);
      }

      setCounts({ verified: vCount, pending: pCount, cutting: cCount });
      const blrBounds = bounds.filter((pt) => {
        const [la, ln] = pt as [number, number];
        return Number.isFinite(la) && Number.isFinite(ln) && la >= 12.6 && la <= 13.4 && ln >= 77.2 && ln <= 78.0;
      });
      if (blrBounds.length > 0) {
        map.fitBounds(L.latLngBounds(blrBounds).pad(0.18), { maxZoom: 16 });
      } else {
        map.setView(BENGALURU_CENTER, BENGALURU_ZOOM);
      }
    }

    void loadLayers();

    return () => {
      active = false;
      window.clearTimeout(resizeTimer);
      try {
        if (geeLayerRef.current) { map.removeLayer(geeLayerRef.current); geeLayerRef.current = null; }
        map.remove();
      } catch {
        // Ignore Leaflet teardown race on rapid tab switch
      }
      mapRef.current = null;
    };
  }, [supabase]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!showSentinel) {
      if (geeLayerRef.current) {
        map.removeLayer(geeLayerRef.current);
        geeLayerRef.current = null;
      }
      setSentinelNotice(null);
      return;
    }

    let cancelled = false;
    setSentinelNotice({ type: 'info', text: t(lang, 'map.loading_tiles') });
    supabase.auth
      .getSession()
      .then(({ data }) => {
        const token = data.session?.access_token;
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        return fetch(`${API_BASE}/greenery-tiles?days=90&max_cloud=20`, { headers });
      })
      .then(async (r) => {
        if (!r.ok) {
          throw new Error(`HTTP ${r.status}`);
        }
        return (await r.json()) as { status?: string; tile_url?: string; url?: string; message?: string };
      })
      .then((data) => {
        if (cancelled) return;
        const tileUrl = data.tile_url || data.url;
        if (!tileUrl || data.status === 'gee_not_configured' || data.status === 'no_imagery' || data.status === 'error') {
          setSentinelNotice({
            type: 'err',
            text: data.message || t(lang, 'map.sentinel_unavailable'),
          });
          setShowSentinel(false);
          return;
        }
        if (geeLayerRef.current) map.removeLayer(geeLayerRef.current);
        let tileErrCount = 0;
        const layer = L.tileLayer(tileUrl, { opacity: 0.62, maxZoom: 18 });
        layer.on('tileerror', () => {
          tileErrCount += 1;
          if (!cancelled && tileErrCount === 1) {
            setSentinelNotice({ type: 'err', text: t(lang, 'map.sentinel_tile_error') });
          }
        });
        geeLayerRef.current = layer.addTo(map);
        setSentinelNotice({ type: 'info', text: t(lang, 'map.sentinel_active') });
      })
      .catch(() => {
        if (!cancelled) {
          setSentinelNotice({ type: 'err', text: t(lang, 'map.sentinel_unavailable') });
          setShowSentinel(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [showSentinel, lang]);

  const legendItems = [
    { color: '#1b4332', label: t(lang, 'map.verified'), count: counts.verified },
    { color: '#d97706', label: t(lang, 'map.pending'), count: counts.pending },
    { color: '#dc2626', label: t(lang, 'map.cutting'), count: counts.cutting },
  ];

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div
        className="gw-card"
        style={{
          margin: 0,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-secondary)', textTransform: 'uppercase', letterSpacing: 0.4 }}>
            {t(lang, 'map.legend')}:
          </span>
          {legendItems.map((item) => (
            <span
              key={item.color}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                background: 'rgba(0,0,0,0.04)',
                fontSize: 12.5,
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: item.color,
                  display: 'inline-block',
                  flexShrink: 0,
                }}
              />
              <span>{item.label}:</span>
              <strong>{item.count}</strong>
            </span>
          ))}
        </div>

        <button
          type="button"
          className={`gw-btn sm ${showSentinel ? 'primary' : ''}`}
          onClick={() => setShowSentinel((v) => !v)}
        >
          {t(lang, 'map.sentinel_toggle')}
        </button>
      </div>

      {sentinelNotice && (
        <div className={`gw-alert ${sentinelNotice.type === 'err' ? 'err' : 'info'}`} style={{ margin: 0, fontSize: 13 }}>
          {sentinelNotice.text}
        </div>
      )}

      <div className="gw-card" style={{ margin: 0, padding: 8 }}>
        <div ref={mapElRef} style={{ width: '100%', height: '62vh', minHeight: 340, borderRadius: 10 }} />
      </div>
    </div>
  );
}