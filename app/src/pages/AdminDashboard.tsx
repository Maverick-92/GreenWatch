import { toast } from 'sonner';
import { AnimatePresence, DeleteCollapseItem, OdometerNumber, SwipeActionRow } from '../components/motion';
import type { RestorationSeed } from './CreateDrive';
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '../lib/supabaseClient';
import { API_BASE_URL } from '../lib/supabaseClient';
import { downloadCsv } from '../lib/csvExport';
import { materializeFileInRam } from '../lib/fileMemory';
import { t, useLang } from '../lib/i18n';

interface QueueTreeRow {
  id: string | number;
  species: string | null;
  status: string | null;
  photo_url: string | null;
  admin_verified: boolean;
  duplicate_flag: boolean;
  out_of_drive_zone: boolean;
  blur_score: number | null;
  created_at: string;
}

interface DriveRow {
  id: number;
  title: string;
  drive_date: string;
  geofence_radius_m: number;
  target_count: number;
  status: string;
  site_address: string | null;
  target_semesters: number[] | null;
}

interface RosterStudent {
  id: number;
  name: string;
  usn: string;
  branch: string;
  semester: number;
  email: string;
  phone: string | null;
}

interface OrgVolunteer {
  id: string;
  name: string;
  email: string;
  org_or_usn: string | null;
  semester: number | null;
  branch: string | null;
}

interface NotifRow {
  id: number;
  recipient_name: string | null;
  recipient_email: string;
  recipient_type: string;
  delivery_status: string;
  message: string;
  created_at: string;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function AdminDashboard({
  supabase,
  userId,
  organizationId = null,
  orgName = null,
  orgType = null,
  onOpenCreateDrive,
}: {
  supabase: SupabaseClient;
  userId: string;
  organizationId?: string | null;
  orgName?: string | null;
  orgType?: string | null;
  onOpenCreateDrive: (seed?: RestorationSeed) => void;
}) {
  const lang = useLang();
  const [queue, setQueue] = useState<QueueTreeRow[]>([]);
  const [drives, setDrives] = useState<DriveRow[]>([]);
  const [roster, setRoster] = useState<RosterStudent[]>([]);
  const [volunteers, setVolunteers] = useState<OrgVolunteer[]>([]);
  const [notifs, setNotifs] = useState<NotifRow[]>([]);
  const [rosterSemFilter, setRosterSemFilter] = useState<string>('all');
  const [verifiedTotal, setVerifiedTotal] = useState(0);
  const [cuttingAlertsCount, setCuttingAlertsCount] = useState(0);
  const [cuttingReports, setCuttingReports] = useState<
    Array<{
      id: number;
      lat: number;
      lng: number;
      photo_url: string | null;
      description: string | null;
      status: string | null;
      created_at: string;
      violator_category?: string | null;
      permit_notice_posted?: boolean | null;
      tree_count_estimate?: number | null;
      authority_ref_no?: string | null;
      escalated_to?: string | null;
      linked_drive_id?: number | null;
    }>
  >([]);
  const [clearingZones, setClearingZones] = useState<
    Record<number, { nearby_alerts_14d: number; cluster_trees_affected: number; cluster_canopy_debt: number }>
  >({});
  const [authorityRefs, setAuthorityRefs] = useState<Record<number, string>>({});
  const [cuttingBusyId, setCuttingBusyId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<string | number | null>(null);
  const [uploadingCsv, setUploadingCsv] = useState(false);
  const [sendingNudges, setSendingNudges] = useState(false);
  const [zoomPhoto, setZoomPhoto] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const csvRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    const drivesQuery = supabase
      .from('plantation_drives')
      .select('id, title, drive_date, geofence_radius_m, target_count, status, site_address, target_semesters')
      .order('drive_date', { ascending: false })
      .limit(50);

    if (organizationId) {
      drivesQuery.eq('organization_id', organizationId);
    }

    const [drivesRes, cutRes, zonesRes, rosterRes, volRes, notifRes] = await Promise.all([
      drivesQuery,
      supabase
        .from('public_cutting_reports')
        .select(
          'id, lat, lng, photo_url, description, status, created_at, violator_category, permit_notice_posted, tree_count_estimate, authority_ref_no, escalated_to, linked_drive_id',
          { count: 'exact' }
        )
        .order('created_at', { ascending: false })
        .limit(30),
      supabase
        .from('active_clearing_zones')
        .select('report_id, nearby_alerts_14d, cluster_trees_affected, cluster_canopy_debt'),
      organizationId
        ? supabase
            .from('org_student_roster')
            .select('id, name, usn, branch, semester, email, phone')
            .eq('organization_id', organizationId)
            .order('semester', { ascending: true })
            .order('usn', { ascending: true })
            .limit(1000)
        : Promise.resolve({ data: [] as RosterStudent[] }),
      organizationId
        ? supabase
            .from('users')
            .select('id, name, email, org_or_usn, semester, branch')
            .eq('organization_id', organizationId)
            .eq('role', 'volunteer')
            .limit(1000)
        : Promise.resolve({ data: [] as OrgVolunteer[] }),
      organizationId
        ? supabase
            .from('drive_notifications')
            .select('id, recipient_name, recipient_email, recipient_type, delivery_status, message, created_at')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false })
            .limit(20)
        : Promise.resolve({ data: [] as NotifRow[] }),
    ]);

    const orgDrives = (drivesRes.data || []) as DriveRow[];
    setDrives(orgDrives);
    if (typeof cutRes.count === 'number') setCuttingAlertsCount(cutRes.count);
    if (cutRes.data) {
      const rows = cutRes.data as typeof cuttingReports;
      setCuttingReports(rows);
      setAuthorityRefs((prev) => {
        const next = { ...prev };
        for (const r of rows) {
          if (next[r.id] === undefined) next[r.id] = r.authority_ref_no || '';
        }
        return next;
      });
    }
    if (zonesRes && !zonesRes.error && zonesRes.data) {
      const zMap: Record<number, { nearby_alerts_14d: number; cluster_trees_affected: number; cluster_canopy_debt: number }> = {};
      for (const z of zonesRes.data as Array<{
        report_id: number;
        nearby_alerts_14d: number;
        cluster_trees_affected: number;
        cluster_canopy_debt: number;
      }>) {
        zMap[z.report_id] = {
          nearby_alerts_14d: z.nearby_alerts_14d,
          cluster_trees_affected: z.cluster_trees_affected,
          cluster_canopy_debt: z.cluster_canopy_debt,
        };
      }
      setClearingZones(zMap);
    }
    if (rosterRes.data) setRoster(rosterRes.data as RosterStudent[]);
    if (volRes.data) setVolunteers(volRes.data as OrgVolunteer[]);
    if (notifRes.data) setNotifs(notifRes.data as NotifRow[]);

    const driveIds = orgDrives.map((d) => d.id);
    if (organizationId && driveIds.length === 0) {
      setQueue([]);
      setVerifiedTotal(0);
      return;
    }

    const pendingQ = supabase
      .from('trees')
      .select('id, species, status, photo_url, admin_verified, duplicate_flag, out_of_drive_zone, blur_score, created_at')
      .eq('admin_verified', false)
      .order('created_at', { ascending: true })
      .limit(100);
    const verifiedQ = supabase
      .from('trees')
      .select('id', { count: 'exact', head: true })
      .eq('admin_verified', true);

    if (organizationId && driveIds.length > 0) {
      pendingQ.in('drive_id', driveIds);
      verifiedQ.in('drive_id', driveIds);
    }

    const [pendingRes, verifiedRes] = await Promise.all([pendingQ, verifiedQ]);
    if (pendingRes.data) setQueue(pendingRes.data as QueueTreeRow[]);
    if (typeof verifiedRes.count === 'number') setVerifiedTotal(verifiedRes.count);
  }, [supabase, organizationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const registeredEmailSet = useMemo(
    () => new Set(volunteers.map((v) => (v.email || '').trim().toLowerCase())),
    [volunteers]
  );
  const registeredUsnSet = useMemo(
    () => new Set(volunteers.map((v) => (v.org_or_usn || '').trim().toUpperCase())),
    [volunteers]
  );

  const filteredRoster = useMemo(() => {
    if (rosterSemFilter === 'all') return roster;
    const semNum = Number(rosterSemFilter);
    return roster.filter((r) => r.semester === semNum);
  }, [roster, rosterSemFilter]);

  const unregisteredInFilter = useMemo(
    () =>
      filteredRoster.filter(
        (s) =>
          !registeredEmailSet.has((s.email || '').trim().toLowerCase()) &&
          !registeredUsnSet.has((s.usn || '').trim().toUpperCase())
      ),
    [filteredRoster, registeredEmailSet, registeredUsnSet]
  );

  async function handleRosterUpload(e: ChangeEvent<HTMLInputElement>) {
    const rawFile = e.target.files?.[0];
    if (!rawFile || !organizationId) return;
    setUploadingCsv(true);
    setNotice(null);
    try {
      const memFile = await materializeFileInRam(rawFile);
      const text = await memFile.text();
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length < 2) {
        throw new Error('CSV needs a header row plus at least one student row.');
      }

      const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
      const colIdx = (keys: string[]) => headers.findIndex((h) => keys.includes(h));

      const iName = colIdx(['name', 'studentname', 'fullname']);
      const iUsn = colIdx(['usn', 'rollno', 'studentusn', 'id']);
      const iBranch = colIdx(['branch', 'department', 'dept']);
      const iSem = colIdx(['semester', 'sem']);
      const iEmail = colIdx(['gmail', 'email', 'mail', 'studentemail', 'gmailid', 'emailid']);
      const iPhone = colIdx(['phone', 'mobile', 'phonenumber']);

      if (iEmail < 0) {
        throw new Error('CSV must include a compulsory "gmail" or "email" column so volunteers can be mailed.');
      }
      if (iName < 0 || iUsn < 0 || iBranch < 0 || iSem < 0) {
        throw new Error('CSV must have columns: name, usn, branch, semester, gmail (or email)');
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
      const rowsToUpsert: Array<Record<string, unknown>> = [];
      const rowErrors: string[] = [];
      for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvLine(lines[i]);
        const name = (cols[iName] || '').trim();
        const usn = (cols[iUsn] || '').trim().toUpperCase();
        const branch = (cols[iBranch] || '').trim().toUpperCase();
        const semNum = parseInt((cols[iSem] || '').replace(/\D/g, ''), 10);
        const email = (cols[iEmail] || '').trim().toLowerCase();
        const phone = iPhone >= 0 ? (cols[iPhone] || '').trim() || null : null;

        if (!email || !emailRegex.test(email)) {
          rowErrors.push(`Row ${i + 1}: missing or invalid Gmail/Email`);
          continue;
        }
        if (!name || !usn || !Number.isFinite(semNum) || semNum < 1 || semNum > 8) {
          rowErrors.push(`Row ${i + 1}: invalid name, USN, or semester (1-8)`);
          continue;
        }
        rowsToUpsert.push({
          organization_id: organizationId,
          name,
          usn,
          branch: branch || 'GEN',
          semester: semNum,
          email,
          phone,
          uploaded_by: userId,
        });
      }

      if (rowErrors.length > 0) {
        const preview = rowErrors.slice(0, 3).join('; ');
        const extra = rowErrors.length > 3 ? ` (+${rowErrors.length - 3} more)` : '';
        throw new Error(`Fix CSV before uploading: ${preview}${extra}`);
      }

      if (rowsToUpsert.length === 0) {
        throw new Error('No valid student rows found. Check semester (1-8) and gmail/email columns.');
      }

      const { error } = await supabase
        .from('org_student_roster')
        .upsert(rowsToUpsert, { onConflict: 'organization_id,email' });
      if (error) throw error;

      // Auto-mail newly uploaded unregistered volunteers to create their GreenWatch account
      const unregisteredNew = rowsToUpsert.filter((r) => {
        const em = String(r.email || '').toLowerCase();
        const u = String(r.usn || '').toUpperCase();
        return !registeredEmailSet.has(em) && !registeredUsnSet.has(u);
      });

      let inviteSent = 0;
      if (unregisteredNew.length > 0) {
        try {
          const base = API_BASE_URL.replace(/\/+$/, '');
          const token = (await supabase.auth.getSession()).data.session?.access_token;
          const resp = await fetch(`${base}/org/dispatch-drive-notifications`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
              drive_id: 0,
              organization_id: organizationId,
              org_name: orgName || 'Your Organization',
              drive_title: `${orgName || 'Organization'} Volunteer Onboarding`,
              drive_date: new Date().toISOString().slice(0, 10),
              site_address: 'GreenWatch App',
              mode: 'roster_invite',
              recipients: unregisteredNew.map((r) => ({
                email: String(r.email),
                name: String(r.name),
                usn: String(r.usn),
                semester: Number(r.semester),
                branch: String(r.branch),
                recipient_type: 'unregistered_student',
              })),
            }),
          });
          if (resp.ok) {
            const json = (await resp.json()) as { emails_sent?: number };
            inviteSent = json.emails_sent || 0;
          }
        } catch {
          // Non-blocking invite dispatch
        }
      }

      setNotice(
        `Uploaded ${rowsToUpsert.length} record(s) into ${orgName || 'your organization'} roster.` +
          (unregisteredNew.length > 0
            ? ` Sent ${inviteSent}/${unregisteredNew.length} account-creation invite email(s) to unregistered members.`
            : ' All uploaded members already have accounts.')
      );
      await load();
    } catch (err) {
      setNotice(`Roster upload failed: ${(err as Error).message}`);
    } finally {
      setUploadingCsv(false);
      if (csvRef.current) csvRef.current.value = '';
    }
  }

  function handleOpenCreateDriveGuarded(seed?: RestorationSeed) {
    if (roster.length === 0) {
      const msg = 'Upload your volunteer/student CSV roster (with compulsory Gmail/Email) before creating a plantation drive.';
      setNotice(msg);
      toast.error('CSV Roster Required', { description: msg });
      document.getElementById('gw-roster-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    onOpenCreateDrive(seed);
  }

  function handleDownloadSampleCsv() {
    downloadCsv('nss-student-roster-template.csv', [
      { name: 'Aarav Rao', usn: '1RN25CI001', branch: 'AIML', semester: 3, email: 'aarav@rnsit.ac.in', phone: '9876543210' },
      { name: 'Diya Nair', usn: '1RN25CI002', branch: 'AIML', semester: 3, email: 'diya@rnsit.ac.in', phone: '9876543211' },
      { name: 'Rohan Kumar', usn: '1RN24CS045', branch: 'CSE', semester: 5, email: 'rohan@rnsit.ac.in', phone: '9876543212' },
    ]);
  }

  async function handleEmailUnregistered() {
    if (!organizationId || unregisteredInFilter.length === 0) return;
    setSendingNudges(true);
    setNotice(null);
    try {
      const latestDrive = drives[0];
      const targetSems = rosterSemFilter === 'all' ? null : [Number(rosterSemFilter)];
      const base = API_BASE_URL.replace(/\/+$/, '');
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      const resp = await fetch(`${base}/org/dispatch-drive-notifications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          drive_id: latestDrive?.id || 0,
          organization_id: organizationId,
          org_name: orgName || 'NSS Unit',
          drive_title: latestDrive?.title || `${orgName || 'NSS'} Plantation Drive`,
          drive_date: latestDrive?.drive_date || new Date().toISOString().slice(0, 10),
          site_address: latestDrive?.site_address || 'Check location inside GreenWatch',
          target_semesters: targetSems,
          recipients: unregisteredInFilter.map((s) => ({
            email: s.email,
            name: s.name,
            usn: s.usn,
            semester: s.semester,
            branch: s.branch,
            recipient_type: 'unregistered_student',
          })),
        }),
      });

      const json = (await resp.json().catch(() => ({}))) as {
        smtp_configured?: boolean;
        emails_sent?: number;
        emails_queued?: number;
        results?: Array<{ email: string; delivery_status: string }>;
      };

      const statusMap = new Map<string, string>();
      for (const r of json.results || []) statusMap.set(r.email.toLowerCase(), r.delivery_status);

      if (latestDrive?.id) {
        const logs = unregisteredInFilter.map((s) => ({
          drive_id: latestDrive.id,
          organization_id: organizationId,
          recipient_user_id: null,
          recipient_email: s.email,
          recipient_name: s.name,
          recipient_type: 'unregistered_student',
          channel: 'email',
          delivery_status: statusMap.get(s.email.toLowerCase()) || 'queued',
          message: `Registration reminder sent for ${latestDrive.title} (Sem ${s.semester}).`,
        }));
        await supabase.from('drive_notifications').insert(logs);
      }

      if (json.smtp_configured) {
        setNotice(`Sent ${json.emails_sent || 0} email reminder(s) to unregistered students.`);
      } else {
        setNotice(
          `Targeted ${unregisteredInFilter.length} unregistered student(s) and logged them. Add SMTP_USER & SMTP_APP_PASSWORD on Render to deliver live Gmail emails.`
        );
      }
      await load();
    } catch (err) {
      setNotice(`Reminder dispatch failed: ${(err as Error).message}`);
    } finally {
      setSendingNudges(false);
    }
  }

  async function handleApprove(row: QueueTreeRow) {
    setBusyId(row.id);
    setNotice(null);
    const { error } = await supabase.from('trees').update({ admin_verified: true }).eq('id', row.id);
    if (error) {
      setNotice(error.message);
    } else {
      setQueue((prev) => prev.filter((item) => item.id !== row.id));
      setVerifiedTotal((c) => c + 1);
      toast.success('Sapling approved', { description: row.species || ('Tree #' + row.id) });
    }
    setBusyId(null);
  }

  async function handleRevoke(row: QueueTreeRow) {
    setBusyId(row.id);
    setNotice(null);
    const { error } = await supabase.from('trees').delete().eq('id', row.id);
    if (error) {
      setNotice(`Delete failed: ${error.message}`);
      setBusyId(null);
      return;
    }
    setQueue((prev) => prev.filter((item) => item.id !== row.id));
    toast('Entry revoked & removed', { description: row.species || ('Tree #' + row.id) });
    setBusyId(null);
  }

  async function handleExport(table: 'trees' | 'survival_logs', filename: string) {
    const { data, error } = await supabase.from(table).select('*').limit(5000);
    if (error || !data?.length) {
      setNotice(error ? error.message : `No records in ${table}.`);
      return;
    }
    downloadCsv(filename, data as Record<string, unknown>[]);
    setNotice(`Exported ${data.length} rows to ${filename}`);
  }

  function reviewReason(row: QueueTreeRow): string {
    const flags: string[] = [];
    if (row.duplicate_flag) flags.push('Possible Duplicate');
    if (row.out_of_drive_zone) flags.push('Outside Drive Zone');
    if (flags.length === 0) flags.push('Low Confidence / Missing EXIF');
    return flags.join(' \u00b7 ');
  }

  const activeDrivesCount = drives.filter((d) => d.status !== 'completed').length;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {notice && <div className="gw-alert info" style={{ margin: 0 }}>{notice}</div>}

      {/* Org-Scoped Stats & Drive Management */}
      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="gw-card-title">{orgName || t(lang, 'admin.drives_control')}</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              Isolated organization workspace ({(orgType || 'ngo').toUpperCase()}) {'\u00b7'} {volunteers.length} registered volunteer(s)
            </p>
          </div>
          <button type="button" className="gw-btn primary sm" title={roster.length === 0 ? "Upload volunteer CSV roster first" : undefined} onClick={() => handleOpenCreateDriveGuarded()}>
            {t(lang, 'admin.create_drive_btn')}
          </button>
        </div>

        <div className="gw-stat-strip" style={{ margin: '0 0 12px 0' }}>
          <div className="gw-metric">
            <div className="gw-metric-k">{t(lang, 'admin.verified_reviewed')}</div>
            <div className="gw-metric-v" style={{ fontSize: 20 }}>{verifiedTotal}</div>
          </div>
          <div className="gw-metric">
            <div className="gw-metric-k">{t(lang, 'admin.active_drives')}</div>
            <div className="gw-metric-v" style={{ fontSize: 20 }}>{activeDrivesCount}</div>
          </div>
          <div className="gw-metric">
            <div className="gw-metric-k">{t(lang, 'admin.cutting_alerts')}</div>
            <div className="gw-metric-v" style={{ fontSize: 20 }}>{cuttingAlertsCount}</div>
          </div>
        </div>

        {drives.length === 0 ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>
            No plantation drives yet for {orgName || 'your org'}. Click “{t(lang, 'admin.create_drive_btn')}” to launch one.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {drives.map((d) => (
              <div
                key={d.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'rgba(0,0,0,0.03)',
                  fontSize: 13,
                }}
              >
                <div>
                  <strong>{d.title}</strong>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)' }}>
                    {d.drive_date} {'\u00b7'} Target {d.target_count} {'\u00b7'} {d.geofence_radius_m} m
                    {d.target_semesters && d.target_semesters.length > 0
                      ? ` \u00b7 Sem ${d.target_semesters.join(', ')}`
                      : ' \u00b7 All Members'}
                  </div>
                  {d.site_address && (
                    <div style={{ fontSize: 11.5, color: '#1b4332', marginTop: 2 }}>{d.site_address}</div>
                  )}
                </div>
                <span className={`gw-badge ${d.status === 'ongoing' ? 'ok' : 'neutral'}`}>{d.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* KPTA 1976 Tree-Cutting Triage, 1:10 Canopy Debt & Restoration Loop */}
      <div className="gw-card" style={{ margin: 0 }}>
        {(() => {
          const openReports = cuttingReports.filter((r) => (r.status || 'open') !== 'restored');
          const openDebt = openReports.reduce((acc, r) => acc + Math.max(1, r.tree_count_estimate ?? 1) * 10, 0);
          const hotspotCount = Object.keys(clearingZones).length;
          const violatorNames: Record<string, string> = {
            private_builder: 'Private Builder (OC Hold)',
            civic_contractor: 'Civic Contractor (Work Order Check)',
            civic_agency: 'Civic Agency (HC / TEC Notice)',
            root_concretization: 'Root Concretization',
            unknown: 'Unidentified Crew',
          };

          async function updateAlertStatus(reportId: number, nextStatus: 'verified' | 'escalated' | 'restored') {
            setCuttingBusyId(reportId);
            setNotice(null);
            try {
              const refVal = (authorityRefs[reportId] || '').trim() || null;
              const { error: updErr } = await supabase
                .from('cutting_reports')
                .update({ status: nextStatus, authority_ref_no: refVal })
                .eq('id', reportId);
              if (updErr) throw updErr;
              setNotice(`Cutting alert #${reportId} updated to "${nextStatus}".`);
              await load();
            } catch (err) {
              setNotice(`Failed to update alert #${reportId}: ${(err as Error).message}`);
            } finally {
              setCuttingBusyId(null);
            }
          }

          return (
            <>
              <div className="gw-card-head" style={{ marginBottom: 10 }}>
                <div>
                  <h3 className="gw-card-title">KPTA Tree-Cutting Triage & 1:10 Canopy Debt</h3>
                  <p className="gw-card-sub" style={{ marginTop: 2 }}>
                    Verify civic/builder alerts, log BBMP/Forest Cell Ref IDs, and convert felled sites into 1:10 restoration drives.
                  </p>
                </div>
                <span className="gw-badge" style={{ background: openDebt > 0 ? '#dc2626' : '#1b4332', color: '#fff' }}>
                  {openDebt} saplings owed
                </span>
              </div>

              {hotspotCount > 0 && (
                <div className="gw-alert danger" style={{ marginBottom: 10, fontSize: 12.5 }}>
                  <strong>PostGIS Active Clearing Zone Detected:</strong> {hotspotCount} alert(s) clustered within 200 m over the last 14 days — prioritize immediate escalation & restoration drive.
                </div>
              )}

              {cuttingReports.length === 0 ? (
                <p className="gw-card-sub" style={{ margin: 0 }}>
                  No tree-cutting alerts reported yet.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {cuttingReports.slice(0, 10).map((rep) => {
                    const st = rep.status || 'open';
                    const trees = Math.max(1, rep.tree_count_estimate ?? 1);
                    const debt = trees * 10;
                    const vKey = rep.violator_category || 'unknown';
                    const vLabel = violatorNames[vKey] || vKey;
                    const zone = clearingZones[rep.id];
                    const busyRep = cuttingBusyId === rep.id;

                    return (
                      <div
                        key={rep.id}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          border: zone ? '1.5px solid #dc2626' : '1px solid rgba(0,0,0,0.08)',
                          background: st === 'restored' ? 'rgba(27,67,50,0.05)' : 'rgba(220,38,38,0.03)',
                          display: 'grid',
                          gap: 8,
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                            {rep.photo_url && (
                              <img
                                src={rep.photo_url}
                                alt={`Alert ${rep.id}`}
                                onClick={() => setZoomPhoto(rep.photo_url)}
                                style={{
                                  width: 52,
                                  height: 52,
                                  borderRadius: 8,
                                  objectFit: 'cover',
                                  cursor: 'pointer',
                                  flexShrink: 0,
                                }}
                              />
                            )}
                            <div>
                              <div style={{ fontWeight: 700 }}>
                                #{rep.id} {'\u00b7'} {vLabel}
                              </div>
                              <div style={{ color: 'var(--ink-secondary)', marginTop: 2 }}>
                                {rep.description || 'Tree-cutting incident'}
                              </div>
                              <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)', marginTop: 3 }}>
                                {trees} tree(s) {'\u00b7'} <strong>1:10 debt: {debt} saplings</strong> {'\u00b7'}{' '}
                                <span style={{ color: rep.permit_notice_posted ? '#b45309' : '#dc2626', fontWeight: 600 }}>
                                  {rep.permit_notice_posted ? 'Permit Notice Claimed' : 'No Permit Notice'}
                                </span>
                                {zone && (
                                  <span style={{ marginLeft: 6, color: '#dc2626', fontWeight: 700 }}>
                                    {'\u00b7'} ACTIVE CLEARING ZONE ({zone.nearby_alerts_14d} alerts / 200 m)
                                  </span>
                                )}
                              </div>
                              {rep.escalated_to && (
                                <div style={{ fontSize: 11, color: '#78350f', marginTop: 2 }}>
                                  Route: {rep.escalated_to}
                                </div>
                              )}
                            </div>
                          </div>
                          <span className={`gw-badge ${st === 'restored' ? 'ok' : 'neutral'}`}>{st}</span>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                          <input
                            className="gw-input"
                            style={{ flex: '1 1 160px', padding: '5px 8px', fontSize: 12 }}
                            placeholder="BBMP / Forest Cell / HC Ref #"
                            value={authorityRefs[rep.id] ?? ''}
                            onChange={(e) =>
                              setAuthorityRefs((prev) => ({ ...prev, [rep.id]: e.target.value }))
                            }
                          />
                          {st !== 'verified' && st !== 'restored' && (
                            <button
                              type="button"
                              className="gw-btn sm"
                              disabled={busyRep}
                              onClick={() => updateAlertStatus(rep.id, 'verified')}
                            >
                              Verify
                            </button>
                          )}
                          {st !== 'escalated' && st !== 'restored' && (
                            <button
                              type="button"
                              className="gw-btn sm"
                              disabled={busyRep}
                              onClick={() => updateAlertStatus(rep.id, 'escalated')}
                            >
                              Mark Escalated
                            </button>
                          )}
                          {rep.linked_drive_id ? (
                            <span className="gw-badge ok">Linked Drive #{rep.linked_drive_id}</span>
                          ) : (
                            <button
                              type="button"
                              className="gw-btn primary sm"
                              disabled={busyRep}
                              onClick={() =>
                                handleOpenCreateDriveGuarded({
                                  reportId: rep.id,
                                  lat: rep.lat,
                                  lng: rep.lng,
                                  title: `KPTA Restoration Drive (Alert #${rep.id})`,
                                  targetCount: debt,
                                  violatorLabel: vLabel,
                                })
                              }
                            >
                              Convert to Restoration Drive ({debt})
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* Student / Member Database CSV Upload & Unregistered Cohort Email Nudges */}
      <div id="gw-roster-card" className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="gw-card-title">Student / Member Roster & Cohort Outreach</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              Required before creating a drive: upload CSV (name, usn, branch, semester, gmail/email ? compulsory) to auto-invite unregistered volunteers and notify registered ones on drive launch.
            </p>
          </div>
          <span className="gw-badge neutral">{roster.length} in roster</span>
        </div>

        <input
          ref={csvRef}
          type="file"
          accept=".csv,text/csv"
          style={{ display: 'none' }}
          onChange={handleRosterUpload}
        />

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <button
            type="button"
            className="gw-btn primary sm"
            disabled={uploadingCsv || !organizationId}
            onClick={() => csvRef.current?.click()}
          >
            {uploadingCsv ? 'Uploading CSV...' : 'Upload Student CSV'}
          </button>
          <button type="button" className="gw-btn sm secondary" onClick={handleDownloadSampleCsv}>
            Download Sample CSV
          </button>
        </div>

        {roster.length > 0 && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Filter Semester:</span>
                <select
                  className="gw-select"
                  style={{ width: 'auto', padding: '4px 10px', fontSize: 12.5 }}
                  value={rosterSemFilter}
                  onChange={(e) => setRosterSemFilter(e.target.value)}
                >
                  <option value="all">All Semesters ({roster.length})</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => {
                    const cnt = roster.filter((r) => r.semester === s).length;
                    return cnt > 0 ? (
                      <option key={s} value={String(s)}>
                        Sem {s} ({cnt})
                      </option>
                    ) : null;
                  })}
                </select>
              </div>

              <button
                type="button"
                className="gw-btn sm primary"
                disabled={sendingNudges || unregisteredInFilter.length === 0}
                onClick={() => void handleEmailUnregistered()}
              >
                {sendingNudges
                  ? 'Sending Emails...'
                  : `Email Unregistered (${unregisteredInFilter.length})`}
              </button>
            </div>

            <div style={{ display: 'flex', gap: 10, fontSize: 12.5, flexWrap: 'wrap' }}>
              <span className="gw-badge ok">
                Registered: {filteredRoster.length - unregisteredInFilter.length}
              </span>
              <span className="gw-badge warn">
                Not Registered Yet: {unregisteredInFilter.length}
              </span>
            </div>

            <div style={{ maxHeight: 220, overflowY: 'auto', display: 'grid', gap: 6 }}>
              {filteredRoster.slice(0, 40).map((st) => {
                const isReg =
                  registeredEmailSet.has(st.email.toLowerCase()) ||
                  registeredUsnSet.has(st.usn.toUpperCase());
                return (
                  <div
                    key={st.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: 'rgba(0,0,0,0.03)',
                      fontSize: 12.5,
                    }}
                  >
                    <div>
                      <strong>{st.name}</strong> ({st.usn})
                      <div style={{ fontSize: 11, color: 'var(--ink-tertiary)' }}>
                        {st.branch} {'\u00b7'} Sem {st.semester} {'\u00b7'} {st.email}
                      </div>
                    </div>
                    <span className={`gw-badge ${isReg ? 'ok' : 'warn'}`}>
                      {isReg ? 'Registered' : 'Not Registered'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Photo Review Queue */}
      <div className="gw-card" style={{ margin: 0 }}>
        <div className="gw-card-head" style={{ marginBottom: 12 }}>
          <div>
            <h3 className="gw-card-title">{t(lang, 'admin.review_queue')}</h3>
            <p className="gw-card-sub" style={{ marginTop: 2 }}>
              {queue.length} {t(lang, 'admin.in_queue')} {'\u00b7'} {verifiedTotal} verified {'\u00b7'} Swipe right to approve, left to revoke
            </p>
          </div>
          <span className={`gw-badge ${queue.length > 0 ? 'warn' : 'ok'}`}>
            <OdometerNumber value={queue.length} suffix={` ${t(lang, 'admin.pending_suffix')}`} />
          </span>
        </div>

        {queue.length === 0 ? (
          <p className="gw-card-sub" style={{ margin: 0 }}>
            {t(lang, 'admin.queue_clear')}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            <AnimatePresence initial={false}>
              {queue.map((row) => (
                <DeleteCollapseItem key={String(row.id)}>
                  <SwipeActionRow
                    leftLabel="Approve"
                    rightLabel="Revoke"
                    threshold={110}
                    onSwipeRight={() => {
                      if (busyId !== row.id) void handleApprove(row);
                    }}
                    onSwipeLeft={() => {
                      if (busyId !== row.id) void handleRevoke(row);
                    }}
                  >
                    <div
                      style={{
                        border: '1px solid var(--gw-border, var(--border))',
                        borderRadius: 14,
                        overflow: 'hidden',
                        background: 'var(--gw-surface-elevated)',
                      }}
                    >
                      {row.photo_url && (
                        <div
                          onClick={() => setZoomPhoto(row.photo_url)}
                          style={{ position: 'relative', cursor: 'zoom-in', background: '#0f1f18' }}
                        >
                          <img
                            src={row.photo_url}
                            alt={row.species || 'Flagged sapling'}
                            style={{ width: '100%', maxHeight: 240, objectFit: 'cover', display: 'block' }}
                          />
                          <span
                            style={{
                              position: 'absolute',
                              bottom: 8,
                              right: 8,
                              background: 'rgba(0,0,0,0.65)',
                              color: '#ffffff',
                              fontSize: 11,
                              padding: '3px 8px',
                              borderRadius: 999,
                            }}
                          >
                            {t(lang, 'admin.tap_inspect')}
                          </span>
                        </div>
                      )}

                      <div style={{ padding: 12, display: 'grid', gap: 10 }}>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 14.5 }}>
                            {row.species || 'Unidentified Sapling'}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--gw-ink-muted, var(--ink-tertiary))', marginTop: 2 }}>
                            {reviewReason(row)}
                            {row.blur_score !== null ? ` \u00b7 Sharpness ${row.blur_score}` : ''}
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          <button
                            type="button"
                            disabled={busyId === row.id}
                            className="gw-btn primary sm"
                            onClick={() => void handleApprove(row)}
                          >
                            {busyId === row.id ? '...' : t(lang, 'admin.approve')}
                          </button>
                          <button
                            type="button"
                            disabled={busyId === row.id}
                            className="gw-btn sm"
                            style={{ borderColor: '#fca5a5', color: '#b91c1c' }}
                            onClick={() => void handleRevoke(row)}
                          >
                            {busyId === row.id ? '...' : t(lang, 'admin.revoke')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </SwipeActionRow>
                </DeleteCollapseItem>
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>

      {/* Recent Dispatched Notifications Log */}
      {notifs.length > 0 && (
        <div className="gw-card" style={{ margin: 0 }}>
          <h3 className="gw-card-title" style={{ marginBottom: 8 }}>Recent Cohort Notifications</h3>
          <div style={{ display: 'grid', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
            {notifs.map((n) => (
              <div
                key={n.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 10px',
                  borderRadius: 8,
                  background: 'rgba(0,0,0,0.03)',
                  fontSize: 12,
                }}
              >
                <div>
                  <strong>{n.recipient_name || n.recipient_email}</strong> ({n.recipient_type === 'unregistered_student' ? 'Unregistered' : 'Volunteer'})
                  <div style={{ fontSize: 11, color: 'var(--ink-tertiary)' }}>{n.recipient_email}</div>
                </div>
                <span className={`gw-badge ${n.delivery_status === 'sent' ? 'ok' : 'neutral'}`}>
                  {n.delivery_status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Exports */}
      <div className="gw-card" style={{ margin: 0 }}>
        <h3 className="gw-card-title" style={{ marginBottom: 10 }}>{t(lang, 'admin.exports')}</h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="gw-btn primary sm" onClick={() => void handleExport('trees', 'greenwatch-plantations.csv')}>
            {t(lang, 'cta.export_trees')}
          </button>
          <button type="button" className="gw-btn sm" onClick={() => void handleExport('survival_logs', 'greenwatch-survival.csv')}>
            {t(lang, 'cta.export_survival')}
          </button>
        </div>
      </div>

      {zoomPhoto && (
        <div
          onClick={() => setZoomPhoto(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0,0,0,0.9)',
            display: 'grid',
            placeItems: 'center',
            padding: 16,
          }}
        >
          <img
            src={zoomPhoto}
            alt="Full sapling preview"
            style={{ maxWidth: '100%', maxHeight: '88vh', borderRadius: 10, objectFit: 'contain' }}
          />
        </div>
      )}
    </div>
  );
}