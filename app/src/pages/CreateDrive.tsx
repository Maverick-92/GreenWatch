import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '../lib/supabaseClient';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { API_BASE_URL } from '../lib/supabaseClient';
import { reverseGeocode } from '../lib/geocoding';
import { acquireDeviceGps } from '../lib/location';
import { forwardGeocode, type GeocodeResult } from '../lib/orgs';
import { t, useLang } from '../lib/i18n';

export interface RestorationSeed {
  reportId: number;
  lat: number;
  lng: number;
  title: string;
  targetCount: number;
  violatorLabel?: string;
}

interface CreateDriveProps {
  supabase: SupabaseClient;
  organizerId: string;
  organizationId?: string | null;
  orgName?: string | null;
  orgType?: string | null;
  initialSeed?: RestorationSeed | null;
  onBack: () => void;
  onCreated: (summary?: string) => void;
}

const ALL_SEMS = [1, 2, 3, 4, 5, 6, 7, 8];

export default function CreateDrive({
  supabase,
  organizerId,
  organizationId = null,
  orgName = null,
  orgType = null,
  initialSeed = null,
  onBack,
  onCreated,
}: CreateDriveProps) {
  const lang = useLang();
  const today = new Date().toISOString().slice(0, 10);

  const [title, setTitle] = useState(initialSeed?.title || '');
  const [driveDate, setDriveDate] = useState(today);
  const [targetCount, setTargetCount] = useState(
    initialSeed ? String(Math.max(10, initialSeed.targetCount)) : '100'
  );
  const [radiusM, setRadiusM] = useState(initialSeed ? '250' : '500');
  const [status, setStatus] = useState<'ongoing' | 'upcoming' | 'completed'>('ongoing');

  // Pin state (defaults to Bengaluru center or KPTA cutting alert coordinates)
  const [lat, setLat] = useState<number>(initialSeed?.lat ?? 12.9022);
  const [lng, setLng] = useState<number>(initialSeed?.lng ?? 77.5186);
  const [areaName, setAreaName] = useState('Tap map or search a place to drop pin...');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);

  // Semester cohort targeting (empty = all org members)
  const [selectedSems, setSelectedSems] = useState<number[]>([]);
  const [notifyUnregistered, setNotifyUnregistered] = useState(true);

  const [busy, setBusy] = useState(false);
  const [rosterCount, setRosterCount] = useState<number | null>(organizationId ? null : 0);

  useEffect(() => {
    if (!organizationId) {
      setRosterCount(0);
      return;
    }
    let alive = true;
    supabase
      .from('org_student_roster')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .then(({ count }) => {
        if (alive) setRosterCount(typeof count === 'number' ? count : 0);
      });
    return () => {
      alive = false;
    };
  }, [supabase, organizationId]);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);

  // Resolve human-readable address whenever pin moves
  useEffect(() => {
    let active = true;
    setAreaName('Resolving address...');
    void reverseGeocode(lat, lng).then((name) => {
      if (active) setAreaName(name);
    });
    return () => {
      active = false;
    };
  }, [lat, lng]);

  // Plain OpenStreetMap pin picker (no NDVI overlay)
  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    const map = L.map(mapElRef.current, { zoomControl: true }).setView([lat, lng], 14);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 20,
      attribution: 'Tiles \u00a9 Esri',
    }).addTo(map);

    const pinIcon = L.divIcon({
      className: '',
      html: `<div style="width:26px;height:26px;border-radius:50% 50% 50% 0;background:#1b4332;border:3px solid #ffffff;transform:rotate(-45deg);box-shadow:0 3px 8px rgba(0,0,0,0.4);"></div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 26],
    });

    const marker = L.marker([lat, lng], { icon: pinIcon, draggable: true }).addTo(map);
    const circle = L.circle([lat, lng], {
      radius: Math.max(50, Number(radiusM) || 500),
      color: '#1b4332',
      fillColor: '#52b788',
      fillOpacity: 0.16,
      weight: 1.5,
    }).addTo(map);

    const updatePin = (nextLat: number, nextLng: number) => {
      const rLat = Number(nextLat.toFixed(6));
      const rLng = Number(nextLng.toFixed(6));
      setLat(rLat);
      setLng(rLng);
    };

    map.on('click', (ev: L.LeafletMouseEvent) => {
      updatePin(ev.latlng.lat, ev.latlng.lng);
    });

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      updatePin(pos.lat, pos.lng);
    });

    mapRef.current = map;
    markerRef.current = marker;
    circleRef.current = circle;

    const timer = window.setTimeout(() => map.invalidateSize(), 200);
    return () => {
      window.clearTimeout(timer);
      try {
        map.remove();
      } catch {
        // ignore teardown race
      }
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
    };
  }, []);

  // Keep marker & geofence radius circle synced with state
  useEffect(() => {
    const r = Math.max(50, Number(radiusM) || 500);
    if (markerRef.current) markerRef.current.setLatLng([lat, lng]);
    if (circleRef.current) {
      circleRef.current.setLatLng([lat, lng]);
      circleRef.current.setRadius(r);
    }
  }, [lat, lng, radiusM]);

  async function handlePlaceSearch() {
    const q = searchQuery.trim();
    if (q.length < 2) return;
    setSearching(true);
    setError(null);
    try {
      const hits = await forwardGeocode(q);
      setSearchResults(hits);
      if (hits.length === 0) {
        setError(`No map results found for "${q}". Try zooming and tapping directly on the map.`);
      }
    } catch {
      setError('Place search unavailable right now. Tap directly on the map to drop the pin.');
    } finally {
      setSearching(false);
    }
  }

  function pickSearchResult(item: GeocodeResult) {
    setLat(item.lat);
    setLng(item.lng);
    setAreaName(item.display_name);
    setSearchResults([]);
    setSearchQuery('');
    mapRef.current?.flyTo([item.lat, item.lng], 15, { duration: 0.6 });
  }

  async function useCurrentGps() {
    setGpsLoading(true);
    setError(null);
    try {
      const fix = await acquireDeviceGps();
      setLat(fix.lat);
      setLng(fix.lng);
      mapRef.current?.flyTo([fix.lat, fix.lng], 16, { duration: 0.6 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to lock GPS');
    } finally {
      setGpsLoading(false);
    }
  }

  function toggleSem(sem: number) {
    setSelectedSems((prev) =>
      prev.includes(sem) ? prev.filter((s) => s !== sem) : [...prev, sem].sort((a, b) => a - b)
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError('Enter a plantation drive title.');
      return;
    }
    if (organizationId && rosterCount === 0) {
      setError('Upload your volunteer/student CSV roster (with Gmail/Email column) in Admin Dashboard before creating a plantation drive.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const cleanSems = selectedSems.length > 0 ? selectedSems : null;
      const { data: created, error: insertErr } = await supabase
        .from('plantation_drives')
        .insert({
          title: trimmed,
          organizer_id: organizerId,
          organization_id: organizationId || null,
          target_semesters: cleanSems,
          site_address: areaName,
          location_geom: `SRID=4326;POINT(${lng} ${lat})`,
          geofence_radius_m: Math.max(50, Number(radiusM) || 500),
          drive_date: driveDate || today,
          target_count: Math.max(1, Number(targetCount) || 50),
          status,
        })
        .select('id')
        .single();

      if (insertErr) throw insertErr;
      const driveId = created.id as number;
      if (initialSeed?.reportId) {
        await supabase
          .from('cutting_reports')
          .update({ linked_drive_id: driveId, status: 'restored' })
          .eq('id', initialSeed.reportId);
      }
      localStorage.removeItem('greenwatch_drives_cache_v1');

      // Auto-notify ONLY this org's volunteers + unregistered students in selected semesters
      let summary = `Drive "${trimmed}" is live at ${areaName}.`;
      if (organizationId) {
        try {
          const [volRes, rosterRes] = await Promise.all([
            supabase
              .from('users')
              .select('id, name, email, org_or_usn, semester, branch')
              .eq('organization_id', organizationId)
              .eq('role', 'volunteer'),
            notifyUnregistered
              ? supabase
                  .from('org_student_roster')
                  .select('name, usn, branch, semester, email')
                  .eq('organization_id', organizationId)
              : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
          ]);

          const allOrgVols = (volRes.data || []) as Array<{
            id: string;
            name: string;
            email: string;
            org_or_usn: string | null;
            semester: number | null;
            branch: string | null;
          }>;

          const matchedVols = cleanSems
            ? allOrgVols.filter((v) => v.semester === null || cleanSems.includes(v.semester))
            : allOrgVols;

          const registeredEmails = new Set(allOrgVols.map((v) => (v.email || '').trim().toLowerCase()));
          const registeredUsns = new Set(allOrgVols.map((v) => (v.org_or_usn || '').trim().toUpperCase()));

          const allRoster = (rosterRes.data || []) as Array<{
            name: string;
            usn: string;
            branch: string;
            semester: number;
            email: string;
          }>;

          const unregisteredTargets = allRoster.filter((s) => {
            if (cleanSems && !cleanSems.includes(Number(s.semester))) return false;
            const em = (s.email || '').trim().toLowerCase();
            const usn = (s.usn || '').trim().toUpperCase();
            return !registeredEmails.has(em) && !registeredUsns.has(usn);
          });

          const dispatchRecipients = [
            ...matchedVols.map((v) => ({
              email: v.email,
              name: v.name,
              usn: v.org_or_usn || undefined,
              semester: v.semester ?? undefined,
              branch: v.branch ?? undefined,
              recipient_type: 'registered_volunteer',
            })),
            ...unregisteredTargets.map((s) => ({
              email: s.email,
              name: s.name,
              usn: s.usn,
              semester: s.semester,
              branch: s.branch,
              recipient_type: 'unregistered_student',
            })),
          ];

          let emailMap = new Map<string, string>();
          let emailsSent = 0;
          if (dispatchRecipients.length > 0) {
            const base = API_BASE_URL.replace(/\/+$/, '');
            const token = (await supabase.auth.getSession()).data.session?.access_token;
            const resp = await fetch(`${base}/org/dispatch-drive-notifications`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
              },
              body: JSON.stringify({
                drive_id: driveId,
                organization_id: organizationId,
                org_name: orgName || 'Your Organization',
                drive_title: trimmed,
                drive_date: driveDate || today,
                site_address: areaName,
                target_semesters: cleanSems,
                recipients: dispatchRecipients,
              }),
            }).catch(() => null);

            if (resp && resp.ok) {
              const json = (await resp.json()) as {
                emails_sent?: number;
                results?: Array<{ email: string; delivery_status: string }>;
              };
              emailsSent = json.emails_sent || 0;
              for (const r of json.results || []) {
                emailMap.set(r.email.toLowerCase(), r.delivery_status);
              }
            }
          }

          const semText = cleanSems ? ` (Sem ${cleanSems.join(', ')})` : '';
          const notifRows = [
            ...matchedVols.map((v) => ({
              drive_id: driveId,
              organization_id: organizationId,
              recipient_user_id: v.id,
              recipient_email: v.email,
              recipient_name: v.name,
              recipient_type: 'registered_volunteer',
              channel: 'both',
              delivery_status: emailMap.get(v.email.toLowerCase()) || 'in_app_only',
              message: `New ${orgName || 'Org'} drive${semText}: ${trimmed} on ${driveDate} at ${areaName}.`,
            })),
            ...unregisteredTargets.map((s) => ({
              drive_id: driveId,
              organization_id: organizationId,
              recipient_user_id: null,
              recipient_email: s.email,
              recipient_name: s.name,
              recipient_type: 'unregistered_student',
              channel: 'email',
              delivery_status: emailMap.get(s.email.toLowerCase()) || 'queued',
              message: `Reminder to register on GreenWatch for ${trimmed}${semText} on ${driveDate}.`,
            })),
          ];

          if (notifRows.length > 0) {
            await supabase.from('drive_notifications').insert(notifRows);
          }

          summary =
            `Drive "${trimmed}" created for ${orgName || 'your org'}${semText}. ` +
            `Notified ${matchedVols.length} registered volunteer(s)` +
            (unregisteredTargets.length > 0
              ? ` and ${unregisteredTargets.length} unregistered member(s)`
              : '') +
            ` (${emailsSent} email(s) sent live).`;
        } catch {
          // Non-blocking notification failure; drive itself is already created
        }
      }

      onCreated(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create drive.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', padding: '20px 16px' }}>
      <div style={{ maxWidth: 600, margin: '0 auto', display: 'grid', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <button type="button" className="gw-btn sm" onClick={onBack}>
            {'\u2190'} Back to Admin
          </button>
          <span className="gw-badge ok">{orgName || 'NGO / NSS Admin'}</span>
        </div>

        {initialSeed && (
          <div className="gw-alert info" style={{ margin: 0 }}>
            <strong>KPTA 1:10 Restoration Mode:</strong> Pre-pinned to Cutting Alert #{initialSeed.reportId}
            {initialSeed.violatorLabel ? ` (${initialSeed.violatorLabel})` : ''} with a statutory target of{' '}
            <strong>{initialSeed.targetCount} saplings</strong>. Creating this drive automatically links and marks the
            alert as <strong>restored</strong>.
          </div>
        )}

        <div className="gw-card" style={{ margin: 0 }}>
          <h2 className="gw-card-title" style={{ marginBottom: 4 }}>{t(lang, 'create_drive.title')}</h2>
          <p className="gw-card-sub" style={{ marginBottom: 16 }}>
            Only volunteers in <strong>{orgName || 'your organization'}</strong> will see this drive and receive alerts.
          </p>

          {organizationId && rosterCount === 0 && (
            <div className="gw-alert danger" style={{ marginBottom: 14 }}>
              <strong>CSV Roster Required:</strong> No volunteers/students uploaded yet. Go back to Admin Dashboard and
              upload a CSV file (with compulsory Gmail/Email column) before creating a plantation drive.
            </div>
          )}

          {error && <div className="gw-alert danger" style={{ marginBottom: 14 }}>{error}</div>}

          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
            <div className="gw-field">
              <label className="gw-label">{t(lang, 'create_drive.name_label')}</label>
              <input
                className="gw-input"
                type="text"
                required
                placeholder="e.g., Turahalli Forest Monsoon Drive 2026"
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

            {/* Cohort / Semester Targeting */}
            <div
              className="gw-field"
              style={{ padding: 12, borderRadius: 10, background: 'var(--gw-surface-subtle, rgba(27,67,50,0.04))', border: '1px solid var(--gw-border, transparent)', display: 'grid', gap: 8 }}
            >
              <label className="gw-label" style={{ margin: 0 }}>
                Target Semesters {orgType === 'nss' ? '(NSS Cohort Filter)' : '(Optional)'}
              </label>
              <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                Leave unselected to notify all members, or pick specific semesters (e.g., 3rd Sem only so 5th/7th Sem are not spammed).
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  className={`gw-btn sm ${selectedSems.length === 0 ? 'primary' : 'secondary'}`}
                  onClick={() => setSelectedSems([])}
                >
                  All Members
                </button>
                {ALL_SEMS.map((sem) => (
                  <button
                    key={sem}
                    type="button"
                    className={`gw-btn sm ${selectedSems.includes(sem) ? 'primary' : 'secondary'}`}
                    onClick={() => toggleSem(sem)}
                  >
                    Sem {sem}
                  </button>
                ))}
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, marginTop: 4, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={notifyUnregistered}
                  onChange={(e) => setNotifyUnregistered(e.target.checked)}
                />
                <span>Email unregistered students from uploaded roster who match this cohort</span>
              </label>
            </div>

            {/* Uber / Rapido-style Drive Site Pin Picker */}
            <div
              className="gw-field"
              style={{ padding: 12, borderRadius: 10, background: 'var(--gw-surface-subtle, rgba(27,67,50,0.05))', border: '1px solid var(--gw-border, transparent)', display: 'grid', gap: 10 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <label className="gw-label" style={{ margin: 0 }}>{t(lang, 'create_drive.site_label')}</label>
                <button type="button" className="gw-btn sm secondary" disabled={gpsLoading} onClick={useCurrentGps}>
                  {gpsLoading ? t(lang, 'create_drive.locating') : t(lang, 'create_drive.use_gps')}
                </button>
              </div>

              {/* Selected Address Display right below Drive Site Location */}
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--gw-surface-elevated, var(--surface))',
                  border: '1px solid var(--gw-border, rgba(27,67,50,0.18))',
                }}
              >
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--gw-ink, #1b4332)' }}>{areaName}</div>
                <div className="gw-mono" style={{ fontSize: 11, color: 'var(--gw-ink-muted, var(--ink-tertiary))', marginTop: 2 }}>
                  Pin: {lat.toFixed(5)}, {lng.toFixed(5)} {'\u00b7'} Drag pin or tap anywhere on map
                </div>
              </div>

              {/* Search place (e.g. Devanahalli, Turahalli Forest) */}
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="gw-input"
                  type="text"
                  placeholder="Search place (e.g., Devanahalli, Turahalli Forest)..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handlePlaceSearch();
                    }
                  }}
                />
                <button
                  type="button"
                  className="gw-btn sm primary"
                  disabled={searching}
                  onClick={() => void handlePlaceSearch()}
                >
                  {searching ? '...' : 'Search'}
                </button>
              </div>

              {searchResults.length > 0 && (
                <div
                  style={{
                    background: 'var(--gw-surface-elevated, var(--surface))',
                    borderRadius: 8,
                    border: '1px solid var(--gw-border, var(--border))',
                    overflow: 'hidden',
                  }}
                >
                  {searchResults.map((hit, idx) => (
                    <button
                      key={`${hit.lat}-${hit.lng}-${idx}`}
                      type="button"
                      onClick={() => pickSearchResult(hit)}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: '8px 10px',
                        border: 'none',
                        borderTop: idx > 0 ? '1px solid var(--gw-border, var(--border))' : 'none',
                        background: 'var(--gw-surface-elevated, var(--surface))',
                        color: 'var(--gw-ink, var(--ink))',
                        fontSize: 12.5,
                        cursor: 'pointer',
                      }}
                    >
                      {hit.display_name}
                    </button>
                  ))}
                </div>
              )}

              {/* Plain OpenStreetMap Pin Picker Map (No NDVI Overlay) */}
              <div
                ref={mapElRef}
                style={{
                  width: '100%',
                  height: 270,
                  borderRadius: 10,
                  border: '1px solid rgba(27,67,50,0.2)',
                  overflow: 'hidden',
                }}
              />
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