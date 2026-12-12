import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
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
  admin_verified?: boolean | null;
  duplicate_flag?: boolean | null;
  lat?: number | null;
  lng?: number | null;
  created_at?: string | null;
}

interface CuttingRow {
  id: string | number;
  description?: string | null;
  status?: string | null;
  lat?: number | null;
  lng?: number | null;
  created_at?: string | null;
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
  const [sentinelMsg, setSentinelMsg] = useState<string | null>(null);
  const [counts, setCounts] = useState({ verified: 0, pending: 0, cutting: 0 });

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    // Default centered on RNSIT Bengaluru
    const map = L.map(mapElRef.current, { zoomControl: true }).setView([12.9022, 77.5186], 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    mapRef.current = map;

    const clusterFactory = (L as unknown as {
      markerClusterGroup: (opts?: Record<string, unknown>) => L.FeatureGroup;
    }).markerClusterGroup;
    const cluster = clusterFactory({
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
        const m = L.marker([row.lat, row.lng], {
          icon: pinIcon(isVerified ? '#1b4332' : '#d97706'),
        }).bindPopup(
          `<strong>${row.species || 'Sapling'}</strong><br/>Status: ${row.status || 'Alive'}<br/>${
            isVerified ? 'Verified' : 'Pending Review'
          }`
        );
        cluster.addLayer(m);
        bounds.push([row.lat, row.lng]);
      }

      for (const item of pendingList as Array<{ lat?: number; lng?: number; species?: string }>) {
        if (typeof item.lat !== 'number' || typeof item.lng !== 'number') continue;
        pCount += 1;
        const m = L.marker([item.lat, item.lng], { icon: pinIcon('#f59e0b') }).bindPopup(
          `<strong>${item.species || 'Offline Sapling'}</strong><br/>Queued for Sync`
        );
        cluster.addLayer(m);
        bounds.push([item.lat, item.lng]);
      }

      for (const cut of (cutRes.data || []) as CuttingRow[]) {
        if (typeof cut.lat !== 'number' || typeof cut.lng !== 'number') continue;
        cCount += 1;
        const m = L.marker([cut.lat, cut.lng], { icon: pinIcon('#dc2626') }).bindPopup(
          `<strong>Tree-Cutting Alert</strong><br/>${cut.description || 'Reported incident'}`
        );
        cluster.addLayer(m);
        bounds.push([cut.lat, cut.lng]);
      }

      setCounts({ verified: vCount, pending: pCount, cutting: cCount });
      if (bounds.length > 0) {
        map.fitBounds(L.latLngBounds(bounds).pad(0.18), { maxZoom: 17 });
      }
    }

    void loadLayers();

    return () => {
      active = false;
      map.remove();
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
      setSentinelMsg(null);
      return;
    }

    let cancelled = false;
    setSentinelMsg(t(lang, 'map.loading_tiles'));
    fetch(`${API_BASE}/greenery-tiles?days=90&max_cloud=20`)
      .then((r) => r.json())
      .then((data: { tile_url?: string; url?: string; message?: string }) => {
        if (cancelled) return;
        const tileUrl = data.tile_url || data.url;
        if (!tileUrl) {
          setSentinelMsg(data.message || 'Set GEE_PROJECT, GEE_SERVICE_ACCOUNT & GEE_KEY_JSON in Render.');
          return;
        }
        if (geeLayerRef.current) map.removeLayer(geeLayerRef.current);
        geeLayerRef.current = L.tileLayer(tileUrl, { opacity: 0.62, maxZoom: 18 }).addTo(map);
        setSentinelMsg('Sentinel-2 NDVI greenery layer active (10 m resolution).');
      })
      .catch(() => {
        if (!cancelled) setSentinelMsg('Could not reach /greenery-tiles on backend.');
      });

    return () => {
      cancelled = true;
    };
  }, [showSentinel, lang]);

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="gw-card" style={{ margin: 0, display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 13 }}>
          <span><strong style={{ color: '#1b4332' }}>●</strong> {t(lang, 'map.verified')}: <strong>{counts.verified}</strong></span>
          <span><strong style={{ color: '#d97706' }}>●</strong> {t(lang, 'map.pending')}: <strong>{counts.pending}</strong></span>
          <span><strong style={{ color: '#dc2626' }}>●</strong> {t(lang, 'map.cutting')}: <strong>{counts.cutting}</strong></span>
        </div>
        <button
          type="button"
          className={`gw-btn sm ${showSentinel ? 'primary' : ''}`}
          onClick={() => setShowSentinel((v) => !v)}
        >
          {t(lang, 'map.sentinel_toggle')}
        </button>
      </div>

      {sentinelMsg && (
        <div className="gw-alert info" style={{ margin: 0, fontSize: 13 }}>
          {sentinelMsg}
        </div>
      )}

      <div className="gw-card" style={{ margin: 0, padding: 8 }}>
        <div ref={mapElRef} style={{ width: '100%', height: '62vh', minHeight: 380, borderRadius: 10 }} />
      </div>
    </div>
  );
}