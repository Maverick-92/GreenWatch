import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { API_BASE_URL, supabase } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';
import { materializeFileInRam } from '../lib/fileMemory';

interface AnalyzeResponse {
  green_cover_pct: number;
  barren_pct: number;
  canopy_clusters: number;
  mean_exg: number;
  mean_vari: number;
  exg_threshold: number;
  image_dimensions: { width: number; height: number };
  exif_gps: { has_exif_gps: boolean; lat: number | null; lng: number | null; timestamp: string | null };
  heatmap_overlay_b64: string;
  mask_preview_b64: string;
}

interface CompareResponse {
  before_green_pct: number;
  after_green_pct: number;
  net_change_pct: number;
  gain_pct: number;
  loss_pct: number;
  alert_status: 'CANOPY_LOSS_ALERT' | 'GROWTH_VERIFIED' | 'STABLE';
  aligned_with_orb: boolean;
  diff_overlay_b64: string;
}

type AuditMode = 'single' | 'compare';
type ViewLayer = 'heatmap' | 'mask' | 'original';

async function generateSamplePlotBlob(variant: 'before' | 'after'): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 520;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#9c8b78';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(130, 112, 92, 0.35)' : 'rgba(176, 160, 140, 0.28)';
    ctx.fillRect((i * 73) % 780, (i * 47) % 500, 42, 24);
  }

  ctx.fillStyle = '#7c8185';
  ctx.fillRect(0, 238, 800, 46);

  const clusters: Array<[number, number, number]> =
    variant === 'before'
      ? [
          [140, 120, 46],
          [320, 110, 52],
          [530, 130, 40],
          [210, 390, 48],
          [620, 395, 58],
        ]
      : [
          [140, 120, 52],
          [320, 110, 58],
          [530, 130, 46],
          [690, 115, 42],
          [210, 390, 54],
          [395, 385, 44],
          [510, 410, 38],
          [620, 395, 62],
        ];

  for (const [cx, cy, r] of clusters) {
    ctx.beginPath();
    ctx.fillStyle = '#2d6e36';
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.fillStyle = '#3f8c47';
    ctx.arc(cx - r * 0.2, cy - r * 0.15, r * 0.65, 0, Math.PI * 2);
    ctx.fill();
  }

  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.92));
  return new File([blob], `sample_uav_${variant}.jpg`, { type: 'image/jpeg' });
}

export default function DroneAudit() {
  const lang = useLang();
  const [mode, setMode] = useState<AuditMode>('single');
  const [exgThreshold, setExgThreshold] = useState(0.08);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [singleFile, setSingleFile] = useState<File | null>(null);
  const [singlePreview, setSinglePreview] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [viewLayer, setViewLayer] = useState<ViewLayer>('heatmap');

  const [beforeFile, setBeforeFile] = useState<File | null>(null);
  const [afterFile, setAfterFile] = useState<File | null>(null);
  const [compareRes, setCompareRes] = useState<CompareResponse | null>(null);

  const singleInputRef = useRef<HTMLInputElement | null>(null);
  const beforeInputRef = useRef<HTMLInputElement | null>(null);
  const afterInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (singlePreview) URL.revokeObjectURL(singlePreview);
    };
  }, [singlePreview]);

  async function runSingleAnalysis(fileToScan: File, threshold: number) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', fileToScan);
      form.append('exg_threshold', String(threshold));
      form.append('min_canopy_px', '120');

      const token = (await supabase.auth.getSession()).data.session?.access_token;
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`${API_BASE_URL}/drone/analyze`, { method: 'POST', headers, body: form });
      if (!res.ok) throw new Error(`Drone API returned ${res.status}`);
      const data = (await res.json()) as AnalyzeResponse;
      setAnalysis(data);
    } catch (err) {
      setError(`Could not analyze aerial frame: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSinglePick(e: ChangeEvent<HTMLInputElement>) {
    const rawPicked = e.target.files?.[0];
    if (!rawPicked) return;
    const picked = await materializeFileInRam(rawPicked);
    setSingleFile(picked);
    if (singlePreview) URL.revokeObjectURL(singlePreview);
    setSinglePreview(URL.createObjectURL(picked));
    await runSingleAnalysis(picked, exgThreshold);
  }

  async function loadSampleSingle() {
    const sample = await generateSamplePlotBlob('after');
    setSingleFile(sample);
    if (singlePreview) URL.revokeObjectURL(singlePreview);
    setSinglePreview(URL.createObjectURL(sample));
    await runSingleAnalysis(sample, exgThreshold);
  }

  async function runCompare(bFile: File, aFile: File) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('before_file', bFile);
      form.append('after_file', aFile);
      form.append('exg_threshold', String(exgThreshold));

      const token = (await supabase.auth.getSession()).data.session?.access_token;
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`${API_BASE_URL}/drone/compare`, { method: 'POST', headers, body: form });
      if (!res.ok) throw new Error(`Compare API returned ${res.status}`);
      const data = (await res.json()) as CompareResponse;
      setCompareRes(data);
    } catch (err) {
      setError(`Comparison failed: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function loadSamplePair() {
    const [b, a] = await Promise.all([
      generateSamplePlotBlob('before'),
      generateSamplePlotBlob('after'),
    ]);
    setBeforeFile(b);
    setAfterFile(a);
    await runCompare(b, a);
  }

  const activeImageSrc =
    viewLayer === 'heatmap'
      ? analysis?.heatmap_overlay_b64
      : viewLayer === 'mask'
        ? analysis?.mask_preview_b64
        : singlePreview;

  return (
    <div>
      <div className="gw-card" style={{ marginBottom: 18 }}>
        <div className="gw-card-head" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="gw-card-title">{t(lang, 'drone.title')}</h2>
            <p className="gw-card-sub">{t(lang, 'drone.sub')}</p>
          </div>
          <div className="gw-segmented" style={{ marginBottom: 0, minWidth: 220 }}>
            <button
              type="button"
              className={`gw-seg-btn ${mode === 'single' ? 'active' : ''}`}
              onClick={() => {
                setMode('single');
                setError(null);
              }}
            >
              {t(lang, 'drone.mode_single')}
            </button>
            <button
              type="button"
              className={`gw-seg-btn ${mode === 'compare' ? 'active' : ''}`}
              onClick={() => {
                setMode('compare');
                setError(null);
              }}
            >
              {t(lang, 'drone.mode_compare')}
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label className="gw-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>{t(lang, 'drone.threshold')}</span>
              <span className="gw-mono">{exgThreshold.toFixed(2)}</span>
            </label>
            <input
              type="range"
              min="0.02"
              max="0.22"
              step="0.01"
              value={exgThreshold}
              onChange={(e) => setExgThreshold(Number(e.target.value))}
              className="gw-range" title="Lower for shaded/cloudy flights, higher for harsh midday sunlight"
            />
          </div>

          {mode === 'single' ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                ref={singleInputRef}
                type="file"
                accept="image/*"
                onChange={handleSinglePick}
                style={{ display: 'none' }}
              />
              <button
                type="button"
                className="gw-btn primary sm"
                disabled={busy}
                onClick={() => singleInputRef.current?.click()}
              >
                {t(lang, 'drone.upload_frame')}
              </button>
              {singleFile && (
                <button
                  type="button"
                  className="gw-btn sm secondary"
                  disabled={busy}
                  onClick={() => runSingleAnalysis(singleFile, exgThreshold)}
                >
                  {t(lang, 'drone.rerun')}
                </button>
              )}
              <button
                type="button"
                className="gw-btn sm secondary"
                disabled={busy}
                onClick={loadSampleSingle}
              >
                {t(lang, 'drone.sample_plot')}
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                ref={beforeInputRef}
                type="file"
                accept="image/*"
                onChange={async (e) => { const raw = e.target.files?.[0]; setBeforeFile(raw ? await materializeFileInRam(raw) : null); }}
                style={{ display: 'none' }}
              />
              <input
                ref={afterInputRef}
                type="file"
                accept="image/*"
                onChange={async (e) => { const raw = e.target.files?.[0]; setAfterFile(raw ? await materializeFileInRam(raw) : null); }}
                style={{ display: 'none' }}
              />
              <button type="button" className="gw-btn sm secondary" onClick={() => beforeInputRef.current?.click()}>
                {beforeFile ? `Before: ${beforeFile.name.slice(0, 14)}` : t(lang, 'drone.pick_before')}
              </button>
              <button type="button" className="gw-btn sm secondary" onClick={() => afterInputRef.current?.click()}>
                {afterFile ? `After: ${afterFile.name.slice(0, 14)}` : t(lang, 'drone.pick_after')}
              </button>
              <button
                type="button"
                className="gw-btn sm primary"
                disabled={busy || !beforeFile || !afterFile}
                onClick={() => beforeFile && afterFile && runCompare(beforeFile, afterFile)}
              >
                {busy ? t(lang, 'drone.computing') : t(lang, 'drone.run_diff')}
              </button>
              <button type="button" className="gw-btn sm secondary" disabled={busy} onClick={loadSamplePair}>
                {t(lang, 'drone.sample_pair')}
              </button>
            </div>
          )}
        </div>

        {error && <div className="gw-alert danger">{error}</div>}
      </div>

      {mode === 'single' && (
        <div className="gw-grid-2">
          <div className="gw-card">
            <div className="gw-card-head">
              <h3 className="gw-card-title">{t(lang, 'drone.visual_title')}</h3>
              {analysis && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(['heatmap', 'mask', 'original'] as ViewLayer[]).map((layer) => (
                    <button
                      key={layer}
                      type="button"
                      className={`gw-btn sm ${viewLayer === layer ? 'primary' : 'secondary'}`}
                      onClick={() => setViewLayer(layer)}
                    >
                      {layer === 'heatmap'
                        ? t(lang, 'drone.layer_heatmap')
                        : layer === 'mask'
                          ? t(lang, 'drone.layer_mask')
                          : t(lang, 'drone.layer_original')}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {activeImageSrc ? (
              <div className="gw-preview-frame">
                <img
                  src={activeImageSrc}
                  alt="Drone vegetation output"
                  style={{ display: 'block', width: '100%', maxHeight: 420, objectFit: 'contain' }}
                />
              </div>
            ) : (
              <div className="gw-dropzone" style={{ padding: '44px 16px' }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{t(lang, 'drone.no_frame')}</div>
                <div style={{ fontSize: 12.5, color: 'var(--ink-tertiary)', marginTop: 4 }}>
                  {t(lang, 'drone.no_frame_sub')}
                </div>
              </div>
            )}
          </div>

          <div className="gw-card">
            <div className="gw-card-head">
              <h3 className="gw-card-title">{t(lang, 'drone.telemetry_title')}</h3>
              {analysis && (
                <span className={`gw-badge ${analysis.green_cover_pct >= 25 ? 'ok' : 'warn'}`}>
                  {analysis.green_cover_pct >= 25 ? t(lang, 'drone.vegetated') : t(lang, 'drone.sparse')}
                </span>
              )}
            </div>

            <div className="gw-telemetry">
              <div className="gw-metric">
                <div className="gw-metric-k">{t(lang, 'drone.green_cover')}</div>
                <div className="gw-metric-v">{analysis ? `${analysis.green_cover_pct}%` : '--'}</div>
              </div>
              <div className="gw-metric">
                <div className="gw-metric-k">{t(lang, 'drone.barren_built')}</div>
                <div className="gw-metric-v">{analysis ? `${analysis.barren_pct}%` : '--'}</div>
              </div>
              <div className="gw-metric">
                <div className="gw-metric-k">{t(lang, 'drone.clusters')}</div>
                <div className="gw-metric-v">{analysis ? analysis.canopy_clusters : '--'}</div>
              </div>
              <div className="gw-metric">
                <div className="gw-metric-k">{t(lang, 'drone.mean_indices')}</div>
                <div className="gw-metric-v">
                  {analysis ? `${analysis.mean_exg} / ${analysis.mean_vari}` : '--'}
                </div>
              </div>
              <div className="gw-metric" style={{ gridColumn: '1 / -1' }}>
                <div className="gw-metric-k">{t(lang, 'drone.exif_coords')}</div>
                <div className="gw-metric-v">
                  {analysis
                    ? analysis.exif_gps.has_exif_gps
                      ? `${analysis.exif_gps.lat}, ${analysis.exif_gps.lng}`
                      : t(lang, 'drone.no_exif')
                    : '--'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {mode === 'compare' && (
        <div className="gw-card">
          <div className="gw-card-head">
            <div>
              <h3 className="gw-card-title">{t(lang, 'drone.compare_title')}</h3>
              <p className="gw-card-sub">{t(lang, 'drone.compare_sub')}</p>
            </div>
            {compareRes && (
              <span
                className={`gw-badge ${
                  compareRes.alert_status === 'CANOPY_LOSS_ALERT'
                    ? 'danger'
                    : compareRes.alert_status === 'GROWTH_VERIFIED'
                      ? 'ok'
                      : 'neutral'
                }`}
              >
                {compareRes.alert_status.replace(/_/g, ' ')}
              </span>
            )}
          </div>

          {compareRes ? (
            <>
              <div className="gw-telemetry" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', marginBottom: 14 }}>
                <div className="gw-metric">
                  <div className="gw-metric-k">{t(lang, 'drone.before_cover')}</div>
                  <div className="gw-metric-v">{compareRes.before_green_pct}%</div>
                </div>
                <div className="gw-metric">
                  <div className="gw-metric-k">{t(lang, 'drone.after_cover')}</div>
                  <div className="gw-metric-v">{compareRes.after_green_pct}%</div>
                </div>
                <div className="gw-metric">
                  <div className="gw-metric-k">{t(lang, 'drone.net_change')}</div>
                  <div className="gw-metric-v">
                    {compareRes.net_change_pct > 0 ? `+${compareRes.net_change_pct}%` : `${compareRes.net_change_pct}%`}
                  </div>
                </div>
                <div className="gw-metric">
                  <div className="gw-metric-k">{t(lang, 'drone.gain_loss')}</div>
                  <div className="gw-metric-v">
                    +{compareRes.gain_pct}% / -{compareRes.loss_pct}%
                  </div>
                </div>
              </div>

              <div className="gw-preview-frame">
                <img
                  src={compareRes.diff_overlay_b64}
                  alt="Before vs After Canopy Diff"
                  style={{ display: 'block', width: '100%', maxHeight: 440, objectFit: 'contain' }}
                />
              </div>

              <div className="gw-legend">
                <span className="gw-legend-item">
                  <span className="gw-swatch" style={{ background: '#6ee15f' }} /> {t(lang, 'drone.legend_growth')}
                </span>
                <span className="gw-legend-item">
                  <span className="gw-swatch" style={{ background: '#eb4848' }} /> {t(lang, 'drone.legend_loss')}
                </span>
                <span className="gw-legend-item">
                  <span className="gw-swatch" style={{ background: '#488a5c' }} /> {t(lang, 'drone.legend_stable')}
                </span>
                <span className="gw-legend-item gw-mono">
                  ORB Homography Alignment: {compareRes.aligned_with_orb ? 'ACTIVE' : 'DIRECT'}
                </span>
              </div>
            </>
          ) : (
            <div className="gw-dropzone" style={{ padding: '40px 16px' }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{t(lang, 'drone.select_pair')}</div>
              <div style={{ fontSize: 12.5, color: 'var(--ink-tertiary)', marginTop: 4 }}>
                {t(lang, 'drone.select_pair_sub')}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}