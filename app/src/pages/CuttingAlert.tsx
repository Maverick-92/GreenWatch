import { LatticeLoader, StatusMark } from '../components/motion';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '../lib/supabaseClient';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { jsPDF } from 'jspdf';
import { t, useLang } from '../lib/i18n';
import { reverseGeocode } from '../lib/geocoding';
import { acquireDeviceGps } from '../lib/location';
import { materializeFileInRam } from '../lib/fileMemory';
import { stripExifToJpeg } from '../lib/imageCompress';

type ViolatorCategory =
  | 'private_builder'
  | 'civic_contractor'
  | 'civic_agency'
  | 'root_concretization'
  | 'unknown';

interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number | null;
  placeName: string;
}

interface KptaMeta {
  label: string;
  liableParty: string;
  escalateTo: string;
  legalLever: string;
}

interface AuthorityContact {
  id: string;
  label: string;
  role: string;
  email: string;
}

interface SubmittedPacket {
  clientId: string;
  timestampIso: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  placeName: string;
  description: string;
  violatorCategory: ViolatorCategory;
  permitNoticePosted: boolean;
  treeCount: number;
  sha256: string | null;
  photoDataUrl: string | null;
  photoUrl: string | null;
}

const AUTHORITY_CONTACTS: AuthorityContact[] = [
  {
    id: 'bbmp_dcf',
    label: 'BBMP Forest Cell (DCF / Tree Officer)',
    role: 'Municipal tree-felling enforcement',
    email: 'oreshinra22@gmail.com',
  },
  {
    id: 'bbmp_comm',
    label: 'BBMP Commissioner Office',
    role: 'Civic escalation & OC / plan hold',
    email: 'oreshinra22@gmail.com',
  },
  {
    id: 'kfd_pccf',
    label: 'Karnataka Forest Dept (PCCF)',
    role: 'State KPTA / Forest Wing escalation',
    email: 'oreshinra22@gmail.com',
  },
];

const DEFAULT_AUTHORITIES_BY_CATEGORY: Record<ViolatorCategory, string[]> = {
  private_builder: ['oreshinra22@gmail.com', 'oreshinra22@gmail.com'],
  civic_contractor: ['oreshinra22@gmail.com', 'oreshinra22@gmail.com'],
  civic_agency: ['oreshinra22@gmail.com', 'oreshinra22@gmail.com', 'oreshinra22@gmail.com'],
  root_concretization: ['oreshinra22@gmail.com', 'oreshinra22@gmail.com'],
  unknown: ['oreshinra22@gmail.com', 'oreshinra22@gmail.com'],
};

const KPTA_MATRIX: Record<ViolatorCategory, KptaMeta> = {
  private_builder: {
    label: 'Private Builder / Landowner',
    liableParty: 'Builder, landowner, and cutting crew',
    escalateTo: 'BBMP Forest Cell (Tree Officer) + BBMP Town Planning (OC / Plan Hold)',
    legalLever:
      'KPTA 1976 Sec. 8 & 22: Request site inspection, timber/machinery seizure, FIR, 1:10 compensatory replanting order, and BBMP Town Planning alert to withhold Occupancy Certificate (OC) / plan sanctions.',
  },
  civic_contractor: {
    label: 'Civic Contractor (Unverified Work)',
    liableParty: 'Executing contractor directly (unless valid work order + Tree Officer permit shown)',
    escalateTo: 'BBMP Forest Cell + Departmental Vigilance / Chief Engineer',
    legalLever:
      'KPTA 1976: Demand production of official work order and written Tree Officer clearance; request forest offence booking, log/equipment seizure, and departmental inquiry against sponsoring civic wing.',
  },
  civic_agency: {
    label: 'Civic Agency (Road-Widening / White-Topping / Infra)',
    liableParty: 'Executing Engineer & Project Agency (BBMP / BDA / KRDCL / BMRCL)',
    escalateTo: 'Tree Expert Committee (TEC) + Local RWA / Legal Aid / Karnataka HC WP 17841/2018 Monitor',
    legalLever:
      'Karnataka High Court Directives (WP 17841/2018) & KPTA 1976: Public road/infra felling requires prior public notice, Tree Expert Committee appraisal, and documented road-design alternatives. Non-compliance supports HC stay order / contempt notice.',
  },
  root_concretization: {
    label: 'Root Concretization / Slow Choking',
    liableParty: 'Road contractor or adjacent property owner',
    escalateTo: 'BBMP Forest Cell (Range Forest Officer) + Ward Engineer',
    legalLever:
      'KPTA 1976 & NGT / HC Urban Tree Protection Orders: Concrete collar sealing around tree trunks violates 1m x 1m de-concretization norms; request immediate de-choking notice and site inspection.',
  },
  unknown: {
    label: 'Unknown / Unidentified Cutting Crew',
    liableParty: 'To be identified via site panchanama',
    escalateTo: 'BBMP Forest Cell Helpline (1533) + Jurisdictional Range Forest Officer',
    legalLever:
      'KPTA 1976 Sec. 8: Request immediate Range Forest Officer inspection, mahazar/panchanama of stumps, and verification against issued Tree Officer felling permits.',
  },
};

async function sha256Hex(blob: Blob): Promise<string | null> {
  if (!window.crypto?.subtle) return null;
  const buf = await blob.arrayBuffer();
  const digest = await window.crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not encode image for PDF'));
    reader.readAsDataURL(blob);
  });
}

async function copyTextBestEffort(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below if Clipboard API is restricted
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function buildForensicPdf(packet: SubmittedPacket): {
  doc: jsPDF;
  filename: string;
  refCode: string;
  debtSaplings: number;
  istTime: string;
} {
  const meta = KPTA_MATRIX[packet.violatorCategory];
  const refCode = `GW-KPTA-${packet.clientId.slice(0, 8).toUpperCase()}`;
  const debtSaplings = packet.treeCount * 10;
  const istTime = new Date(packet.timestampIso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  });

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 42;
  const contentW = pageW - margin * 2;
  let y = 46;

  // Header banner
  doc.setFillColor(27, 67, 50);
  doc.rect(0, 0, pageW, 74, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('GREENWATCH - KPTA 1976 FORENSIC EVIDENCE PACKET', margin, 34);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Ref: ${refCode}  |  Captured: ${istTime} IST  |  Whistleblower-Safe (Zero Reporter PII)`,
    margin,
    54
  );

  y = 98;
  doc.setTextColor(15, 23, 42);

  const addSection = (heading: string, lines: string[]) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(27, 67, 50);
    doc.text(heading, margin, y);
    y += 6;
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y, pageW - margin, y);
    y += 14;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(30, 41, 59);
    for (const raw of lines) {
      const wrapped = doc.splitTextToSize(raw, contentW);
      doc.text(wrapped, margin, y);
      y += wrapped.length * 13 + 4;
    }
    y += 6;
  };

  addSection('1. INCIDENT & GEOSPATIAL RECORD', [
    `Location: ${packet.placeName}`,
    `GPS Coordinates (WGS84): ${packet.lat.toFixed(6)}, ${packet.lng.toFixed(6)}${packet.accuracy != null ? ` (Accuracy: +/- ${Math.round(packet.accuracy)} m)` : ''}`,
    `Google Maps Pin: https://maps.google.com/?q=${packet.lat.toFixed(6)},${packet.lng.toFixed(6)}`,
    `UTC Timestamp: ${packet.timestampIso}`,
    `Observed Incident Details: ${packet.description}`,
  ]);

  addSection('2. KPTA 1976 CLASSIFICATION & CANOPY DEBT', [
    `Violator Category: ${meta.label}`,
    `Public Permit / Tree Officer Notice Posted On-Site: ${packet.permitNoticePosted ? 'YES (verify authenticity against Forest Wing records)' : 'NO (prima facie violation of KPTA 1976 Sec. 8 / HC notice mandate)'}`,
    `Estimated Trees Felled / Damaged: ${packet.treeCount} tree(s)`,
    `Statutory 1:10 Compensatory Replanting Debt: ${debtSaplings} native saplings`,
  ]);

  addSection('3. RECOMMENDED LEGAL ESCALATION & ENFORCEMENT LEVER', [
    `Liable Party: ${meta.liableParty}`,
    `Target Escalation Authorities: ${meta.escalateTo}`,
    `Actionable Legal Lever: ${meta.legalLever}`,
  ]);

  addSection('4. CRYPTOGRAPHIC EVIDENCE INTEGRITY', [
    `Evidence Client UUID: ${packet.clientId}`,
    `EXIF-Stripped JPEG SHA-256: ${packet.sha256 || 'Not attached (text/GPS report only)'}`,
    `Storage Evidence URL: ${packet.photoUrl || 'No photo attached'}`,
    'Privacy Guarantee: Device EXIF metadata (camera model, serial, user identifiers) was stripped in RAM prior to hashing and upload. Reporter identity is excluded from this packet.',
  ]);

  if (packet.photoDataUrl) {
    if (y > 570) {
      doc.addPage();
      y = 48;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(27, 67, 50);
    doc.text('5. ATTACHED FIELD PHOTOGRAPH (EXIF-STRIPPED)', margin, y);
    y += 12;
    try {
      doc.addImage(packet.photoDataUrl, 'JPEG', margin, y, 240, 170);
    } catch {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.text('Photo preview omitted; verify original via Storage URL and SHA-256 hash above.', margin, y + 12);
    }
  }

  return { doc, filename: `${refCode}.pdf`, refCode, debtSaplings, istTime };
}

function buildComplaintDraft(packet: SubmittedPacket, recipientEmails: string[]) {
  const meta = KPTA_MATRIX[packet.violatorCategory];
  const refCode = `GW-KPTA-${packet.clientId.slice(0, 8).toUpperCase()}`;
  const debtSaplings = packet.treeCount * 10;
  const istTime = new Date(packet.timestampIso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  const mapsUrl = `https://maps.google.com/?q=${packet.lat.toFixed(6)},${packet.lng.toFixed(6)}`;

  const subject = `KPTA 1976 Tree-Cutting Complaint [${refCode}] - ${packet.placeName} (${packet.treeCount} tree(s))`;
  const bodyLines = [
    'Respected Tree Officer / Concerned Authority,',
    '',
    'Please find attached the GreenWatch KPTA 1976 Forensic Evidence Dossier for a suspected illegal tree-felling / tree-damage incident:',
    '',
    `Reference ID: ${refCode}`,
    `Timestamp: ${istTime} IST`,
    `Location: ${packet.placeName}`,
    `GPS (WGS84): ${packet.lat.toFixed(6)}, ${packet.lng.toFixed(6)}`,
    `Map Pin: ${mapsUrl}`,
    `Violator Category: ${meta.label}`,
    `Permit Notice Posted On-Site: ${packet.permitNoticePosted ? 'YES (verify validity)' : 'NO'}`,
    `Estimated Trees Affected: ${packet.treeCount} (1:10 Statutory Debt: ${debtSaplings} saplings)`,
    `Observed Details: ${packet.description}`,
    `Recommended Action: ${meta.legalLever}`,
    ...(packet.sha256 ? [`Photo SHA-256 (EXIF-stripped): ${packet.sha256}`] : []),
    ...(packet.photoUrl ? [`Evidence Photo URL: ${packet.photoUrl}`] : []),
    '',
    `Attached Dossier: ${refCode}.pdf (Zero Reporter PII).`,
    'Kindly initiate site inspection and share the official docket/acknowledgement number.',
  ];

  const body = bodyLines.join('\n');
  const to = recipientEmails.join(',');
  const mailtoUrl = `mailto:${encodeURIComponent(to).replace(/%2C/gi, ',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return { refCode, subject, body, to, mailtoUrl };
}

async function exportForensicPdf(packet: SubmittedPacket): Promise<void> {
  const { doc, filename, refCode, debtSaplings } = buildForensicPdf(packet);
  if (Capacitor.isNativePlatform()) {
    const base64 = doc.output('datauristring').split(',')[1] || '';
    const saved = await Filesystem.writeFile({
      path: filename,
      data: base64,
      directory: Directory.Cache,
    });
    await Share.share({
      title: `GreenWatch KPTA Evidence (${refCode})`,
      text: `KPTA 1976 Tree-Cutting Evidence Packet \u2014 ${packet.placeName} (${packet.treeCount} tree(s), 1:10 debt: ${debtSaplings} saplings).`,
      url: saved.uri,
      dialogTitle: 'Share or Save Forensic Evidence PDF',
    });
  } else {
    doc.save(filename);
  }
}

export function CuttingAlert({ supabase }: { supabase: SupabaseClient }) {
  const lang = useLang();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [violatorCategory, setViolatorCategory] = useState<ViolatorCategory>('private_builder');
  const [permitNoticePosted, setPermitNoticePosted] = useState(false);
  const [treeCount, setTreeCount] = useState(1);
  const [coords, setCoords] = useState<GpsFix | null>(null);
  const [busy, setBusy] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [lastPacket, setLastPacket] = useState<SubmittedPacket | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  // Authority Forwarding Prompt State
  const [showForwardModal, setShowForwardModal] = useState(false);
  const [selectedEmails, setSelectedEmails] = useState<string[]>(DEFAULT_AUTHORITIES_BY_CATEGORY.private_builder);
  const [customEmail, setCustomEmail] = useState('');
  const [sendingAuthority, setSendingAuthority] = useState(false);
  const [forwardNotice, setForwardNotice] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function clearPhoto() {
    setFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function openForwardPrompt(packet: SubmittedPacket) {
    setSelectedEmails([...DEFAULT_AUTHORITIES_BY_CATEGORY[packet.violatorCategory]]);
    setCustomEmail('');
    setForwardNotice(null);
    setShowForwardModal(true);
  }

  function toggleRecipient(email: string) {
    setSelectedEmails((prev) =>
      prev.includes(email) ? prev.filter((item) => item !== email) : [...prev, email]
    );
  }

  function getActiveRecipients(): string[] {
    const extra = customEmail
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
    return Array.from(new Set([...selectedEmails, ...extra]));
  }

  async function grabGps() {
    setMsg({ type: 'info', text: t(lang, 'cutting.gps_fetching') });
    try {
      const fix = await acquireDeviceGps(() => {
        setMsg({ type: 'info', text: t(lang, 'capture.gps_prompt_opened') });
      });
      setCoords({ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, placeName: 'Resolving area name...' });
      setMsg(null);
      const placeName = await reverseGeocode(fix.lat, fix.lng);
      setCoords((prev) => (prev ? { ...prev, placeName } : null));
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to lock location' });
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!coords) {
      setMsg({ type: 'err', text: t(lang, 'cutting.gps_required') });
      return;
    }

    const safeTreeCount = Math.min(500, Math.max(1, Math.round(treeCount || 1)));
    const cleanDesc = description.trim() || 'Illegal tree cutting reported';
    const meta = KPTA_MATRIX[violatorCategory];
    const clientId =
      crypto.randomUUID?.() ??
      'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

    setBusy(true);
    setMsg(null);
    try {
      let photoUrl: string | null = null;
      let sha256: string | null = null;
      let photoDataUrl: string | null = null;

      if (file) {
        const cleanBlob = await stripExifToJpeg(file);
        sha256 = await sha256Hex(cleanBlob);
        photoDataUrl = await blobToDataUrl(cleanBlob);

        const path = `cutting-alerts/${clientId}.jpg`;
        const up = await supabase.storage.from('sapling-photos').upload(path, cleanBlob, {
          contentType: 'image/jpeg',
          upsert: false,
        });
        if (!up.error) {
          photoUrl = supabase.storage.from('sapling-photos').getPublicUrl(path).data.publicUrl;
        }
      }

      const { error } = await supabase.from('cutting_reports').insert({
        client_id: clientId,
        description: cleanDesc,
        note: cleanDesc,
        photo_url: photoUrl,
        location_geom: `SRID=4326;POINT(${coords.lng} ${coords.lat})`,
        violator_category: violatorCategory,
        permit_notice_posted: permitNoticePosted,
        tree_count_estimate: safeTreeCount,
        escalated_to: meta.escalateTo,
        evidence_sha256: sha256,
      });
      if (error) throw error;

      const submitted: SubmittedPacket = {
        clientId,
        timestampIso: new Date().toISOString(),
        lat: coords.lat,
        lng: coords.lng,
        accuracy: coords.accuracy,
        placeName: coords.placeName,
        description: cleanDesc,
        violatorCategory,
        permitNoticePosted,
        treeCount: safeTreeCount,
        sha256,
        photoDataUrl,
        photoUrl,
      };
      setLastPacket(submitted);

      clearPhoto();
      setDescription('');
      setTreeCount(1);
      setPermitNoticePosted(false);
      setMsg({ type: 'ok', text: `${t(lang, 'cutting.success')} Forensic Evidence Packet is ready to forward.` });
      openForwardPrompt(submitted);
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to submit alert.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleExportPdf() {
    if (!lastPacket) return;
    setExportingPdf(true);
    try {
      await exportForensicPdf(lastPacket);
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to generate Forensic Evidence PDF.',
      });
    } finally {
      setExportingPdf(false);
    }
  }

  async function handleSendToAuthorities() {
    if (!lastPacket) return;
    const recipients = getActiveRecipients();
    if (recipients.length === 0) {
      setForwardNotice({ type: 'err', text: 'Select at least one authority or enter a valid email address.' });
      return;
    }

    setSendingAuthority(true);
    setForwardNotice(null);
    try {
      const { doc, filename } = buildForensicPdf(lastPacket);
      const draft = buildComplaintDraft(lastPacket, recipients);
      const copied = await copyTextBestEffort(recipients.join(', '));

      if (Capacitor.isNativePlatform()) {
        const base64 = doc.output('datauristring').split(',')[1] || '';
        const saved = await Filesystem.writeFile({
          path: filename,
          data: base64,
          directory: Directory.Cache,
        });
        setForwardNotice({
          type: 'ok',
          text: copied
            ? `Recipient emails copied (${recipients.join(', ')}). Pick Gmail/Email in the share sheet, paste in "To", and send with ${filename} attached.`
            : `Opening share sheet with ${filename} attached. Send to: ${recipients.join(', ')}`,
        });
        await Share.share({
          title: draft.subject,
          text: `To: ${recipients.join(', ')}\n\n${draft.body}`,
          url: saved.uri,
          dialogTitle: 'Forward KPTA Evidence Dossier',
        });
      } else {
        doc.save(filename);
        window.location.href = draft.mailtoUrl;
        setForwardNotice({
          type: 'ok',
          text: `Downloaded ${filename} and opened your email draft addressed to ${recipients.join(', ')}. Attach the PDF and click Send.`,
        });
      }
    } catch (err) {
      setForwardNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not launch authority dispatch.',
      });
    } finally {
      setSendingAuthority(false);
    }
  }

  function handleOpenMailtoFallback() {
    if (!lastPacket) return;
    const recipients = getActiveRecipients();
    if (recipients.length === 0) {
      setForwardNotice({ type: 'err', text: 'Select at least one authority email first.' });
      return;
    }
    const draft = buildComplaintDraft(lastPacket, recipients);
    window.location.href = draft.mailtoUrl;
    setForwardNotice({
      type: 'info',
      text: `Opened email draft to ${recipients.join(', ')}. Remember to attach ${draft.refCode}.pdf.`,
    });
  }

  async function handleOpenPortal(portalUrl: string, portalName: string) {
    if (!lastPacket) return;
    const draft = buildComplaintDraft(lastPacket, getActiveRecipients());
    const copied = await copyTextBestEffort(`${draft.subject}\n\n${draft.body}`);
    setForwardNotice({
      type: 'info',
      text: copied
        ? `Complaint summary copied to clipboard. Opening ${portalName} — paste details and upload ${draft.refCode}.pdf.`
        : `Opening ${portalName}...`,
    });
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url: portalUrl });
    } else {
      window.open(portalUrl, '_blank', 'noopener,noreferrer');
    }
  }

  const activeMeta = KPTA_MATRIX[violatorCategory];
  const accuracyColor =
    coords?.accuracy == null
      ? '#475569'
      : coords.accuracy <= 25
        ? '#1b4332'
        : coords.accuracy <= 75
          ? '#b45309'
          : '#dc2626';

  const modalRecipients = getActiveRecipients();

  return (
    <div className="gw-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 className="gw-card-title">{t(lang, 'cutting.heading')}</h2>
          <p className="gw-card-sub" style={{ marginTop: 4, marginBottom: 16 }}>
            {t(lang, 'cutting.sub')}
          </p>
        </div>
        {(busy || lastPacket || msg?.type === 'err') && (
          <StatusMark
            status={busy ? 'loading' : msg?.type === 'err' ? 'error' : 'success'}
            labels={{ loading: 'Uploading...', success: 'Report Logged', error: 'Upload Failed' }}
          />
        )}
      </div>
      {busy && (
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 14 }}>
          <LatticeLoader label="Securing photo & logging alert..." />
        </div>
      )}

      {msg && (
        <div
          className={`gw-alert ${msg.type === 'ok' ? 'ok' : msg.type === 'err' ? 'danger' : 'info'}`}
          style={{ marginBottom: 14 }}
        >
          {msg.text}
        </div>
      )}

      {lastPacket && (
        <div
          style={{
            marginBottom: 16,
            padding: 12,
            borderRadius: 12,
            background: 'rgba(27, 67, 50, 0.07)',
            border: '1px solid rgba(27, 67, 50, 0.25)',
            display: 'grid',
            gap: 8,
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 13.5, color: '#1b4332' }}>
            KPTA Forensic Packet Ready {'\u2014'} Ref: GW-KPTA-{lastPacket.clientId.slice(0, 8).toUpperCase()}
          </div>
          <div style={{ fontSize: 12, color: 'var(--ink-secondary)', lineHeight: 1.45 }}>
            <strong>Escalation Route:</strong> {KPTA_MATRIX[lastPacket.violatorCategory].escalateTo}
            <br />
            <strong>1:10 Canopy Debt:</strong> {lastPacket.treeCount * 10} compensatory saplings
            {lastPacket.sha256 && (
              <>
                <br />
                <strong>EXIF-Stripped SHA-256:</strong>{' '}
                <span style={{ fontFamily: 'monospace', fontSize: 11 }}>
                  {lastPacket.sha256.slice(0, 24)}...
                </span>
              </>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="gw-btn primary sm"
              onClick={() => openForwardPrompt(lastPacket)}
            >
              Forward to Concerned Authorities
            </button>
            <button
              type="button"
              className="gw-btn sm"
              disabled={exportingPdf}
              onClick={handleExportPdf}
            >
              {exportingPdf ? 'Generating PDF...' : 'Download / Share PDF Only'}
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 14 }}>
        <div className="gw-field">
          <label className="gw-label">Who Is Cutting / Ordering the Felling? (KPTA 1976 Routing)</label>
          <select
            className="gw-select"
            value={violatorCategory}
            onChange={(e) => setViolatorCategory(e.target.value as ViolatorCategory)}
          >
            <option value="private_builder">Private Builder / Landowner</option>
            <option value="civic_contractor">Civic Contractor (No Permit Shown)</option>
            <option value="civic_agency">Civic Agency (Road-Widening / White-Topping / Infra)</option>
            <option value="root_concretization">Root Concretization / Choking</option>
            <option value="unknown">Unknown / Unidentified Crew</option>
          </select>
          <div
            style={{
              marginTop: 6,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(180, 83, 9, 0.08)',
              fontSize: 11.5,
              lineHeight: 1.45,
              color: '#78350f',
            }}
          >
            <strong>Escalates To:</strong> {activeMeta.escalateTo}
            <br />
            <strong>Legal Lever:</strong> {activeMeta.legalLever}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="gw-field">
            <label className="gw-label">Trees Affected (Est.)</label>
            <input
              className="gw-input"
              type="number"
              min={1}
              max={500}
              value={treeCount}
              onChange={(e) => setTreeCount(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
            />
            <div style={{ fontSize: 11, marginTop: 3, color: '#1b4332', fontWeight: 600 }}>
              1:10 Legal Debt: {Math.max(1, treeCount) * 10} saplings
            </div>
          </div>

          <div className="gw-field">
            <label className="gw-label">Tree Officer Permit Notice Posted?</label>
            <div className="gw-segmented" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={`gw-seg-btn ${!permitNoticePosted ? 'active' : ''}`}
                onClick={() => setPermitNoticePosted(false)}
              >
                No Notice
              </button>
              <button
                type="button"
                className={`gw-seg-btn ${permitNoticePosted ? 'active' : ''}`}
                onClick={() => setPermitNoticePosted(true)}
              >
                Yes
              </button>
            </div>
          </div>
        </div>

        <div className="gw-field">
          <label className="gw-label">{t(lang, 'cutting.photo')}</label>
          <input
            ref={fileInputRef}
            className="gw-input"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={async (e) => {
              const raw = e.target.files?.[0];
              if (!raw) {
                setFile(null);
                return;
              }
              try {
                setFile(await materializeFileInRam(raw));
              } catch {
                setMsg({ type: 'err', text: 'Could not read photo. Please select it again.' });
              }
            }}
          />
          <div style={{ fontSize: 11, marginTop: 4, color: 'var(--ink-tertiary)' }}>
            Device EXIF metadata is stripped in RAM and SHA-256 hashed before upload.
          </div>
          {previewUrl && (
            <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
              <img
                src={previewUrl}
                alt="Selected evidence preview"
                style={{
                  width: '100%',
                  maxHeight: 240,
                  objectFit: 'cover',
                  borderRadius: 10,
                  border: '1px solid rgba(0,0,0,0.12)',
                }}
              />
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  color: 'var(--ink-secondary)',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {file?.name || 'Evidence photo'}
                </span>
                <button type="button" className="gw-btn sm" onClick={clearPhoto}>
                  {t(lang, 'cutting.remove_photo')}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="gw-field">
          <label className="gw-label">{t(lang, 'cutting.desc')}</label>
          <textarea
            className="gw-input"
            rows={3}
            required
            placeholder={t(lang, 'cutting.desc_placeholder')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            padding: 10,
            borderRadius: 10,
            background: 'rgba(0,0,0,0.03)',
          }}
        >
          <button type="button" className="gw-btn sm" onClick={grabGps}>
            {t(lang, 'cutting.gps')}
          </button>
          {coords && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
              <span style={{ fontWeight: 600, color: '#1b4332' }}>{coords.placeName}</span>
              {coords.accuracy !== null && (
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'rgba(255,255,255,0.85)',
                    border: `1px solid ${accuracyColor}`,
                    color: accuracyColor,
                    fontWeight: 600,
                    fontSize: 11.5,
                  }}
                >
                  {t(lang, 'cutting.gps_accuracy')}: {'\u00B1'}{coords.accuracy} m
                </span>
              )}
            </div>
          )}
        </div>

        <button type="submit" className="gw-btn primary" disabled={busy || !coords} style={{ width: '100%' }}>
          {busy ? t(lang, 'cutting.submitting') : t(lang, 'cutting.submit')}
        </button>
      </form>

      {showForwardModal && lastPacket && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gw-forward-authority-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(15, 23, 42, 0.62)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setShowForwardModal(false)}
        >
          <div
            className="gw-card"
            style={{
              width: '100%',
              maxWidth: 460,
              maxHeight: '90vh',
              overflowY: 'auto',
              margin: 0,
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.35)',
              display: 'grid',
              gap: 12,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
              <div>
                <h3 id="gw-forward-authority-title" style={{ margin: 0, fontSize: 16, color: '#1b4332' }}>
                  Forward this to concerned authorities?
                </h3>
                <div style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 3 }}>
                  Ref: <strong>GW-KPTA-{lastPacket.clientId.slice(0, 8).toUpperCase()}</strong> {'\u2022'}{' '}
                  {lastPacket.treeCount} tree(s) ({lastPacket.treeCount * 10} sapling debt)
                </div>
              </div>
              <button
                type="button"
                className="gw-btn sm"
                onClick={() => setShowForwardModal(false)}
                aria-label="Close authority prompt"
              >
                Close
              </button>
            </div>

            <div
              style={{
                padding: '9px 11px',
                borderRadius: 10,
                background: 'rgba(27, 67, 50, 0.06)',
                border: '1px solid rgba(27, 67, 50, 0.2)',
                fontSize: 12,
                lineHeight: 1.45,
                color: 'var(--ink-secondary)',
              }}
            >
              <strong>Location:</strong> {lastPacket.placeName}
              <br />
              <strong>Recommended Route:</strong> {KPTA_MATRIX[lastPacket.violatorCategory].escalateTo}
              <br />
              <strong>Privacy:</strong> Reporter PII & camera EXIF are stripped from the PDF.
            </div>

            <div style={{ display: 'grid', gap: 7 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-primary)' }}>
                Select Concerned Authorities (Email Recipients)
              </div>
              {AUTHORITY_CONTACTS.map((auth) => {
                const checked = selectedEmails.includes(auth.email);
                return (
                  <label
                    key={auth.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 9,
                      padding: '8px 10px',
                      borderRadius: 9,
                      cursor: 'pointer',
                      border: checked ? '1.5px solid #1b4332' : '1px solid rgba(15, 23, 42, 0.14)',
                      background: checked ? 'rgba(27, 67, 50, 0.07)' : 'transparent',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRecipient(auth.email)}
                      style={{ marginTop: 2 }}
                    />
                    <div style={{ fontSize: 12, lineHeight: 1.35 }}>
                      <div style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>{auth.label}</div>
                      <div style={{ color: 'var(--ink-tertiary)', fontSize: 11 }}>
                        {auth.email} {'\u2022'} {auth.role}
                      </div>
                    </div>
                  </label>
                );
              })}

              <input
                className="gw-input"
                type="text"
                placeholder="Optional: add local Ward / NGO email (comma-separated)"
                value={customEmail}
                onChange={(e) => setCustomEmail(e.target.value)}
                style={{ fontSize: 12 }}
              />
            </div>

            {forwardNotice && (
              <div
                className={`gw-alert ${forwardNotice.type === 'ok' ? 'ok' : forwardNotice.type === 'err' ? 'danger' : 'info'}`}
                style={{ margin: 0, fontSize: 12 }}
              >
                {forwardNotice.text}
              </div>
            )}

            <div style={{ display: 'grid', gap: 8 }}>
              <button
                type="button"
                className="gw-btn primary"
                disabled={sendingAuthority || modalRecipients.length === 0}
                onClick={handleSendToAuthorities}
                style={{ width: '100%' }}
              >
                {sendingAuthority
                  ? 'Preparing Evidence PDF...'
                  : `Send (${modalRecipients.length} ${modalRecipients.length === 1 ? 'Authority' : 'Authorities'})`}
              </button>

              {Capacitor.isNativePlatform() && (
                <button
                  type="button"
                  className="gw-btn sm"
                  disabled={modalRecipients.length === 0}
                  onClick={handleOpenMailtoFallback}
                  style={{ width: '100%' }}
                >
                  Open Pre-Filled Email Draft (mailto)
                </button>
              )}
            </div>

            <div style={{ borderTop: '1px solid rgba(15, 23, 42, 0.1)', paddingTop: 10, display: 'grid', gap: 7 }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink-secondary)' }}>
                Official Portals & Urgent Helplines (Copies Summary Automatically)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <button
                  type="button"
                  className="gw-btn sm"
                  onClick={() => handleOpenPortal('https://ipgrs.karnataka.gov.in/', 'e-Janaspandana')}
                >
                  e-Janaspandana Portal
                </button>
                <button
                  type="button"
                  className="gw-btn sm"
                  onClick={() => handleOpenPortal('https://kfd1926helpline.in/', 'KFD 1926 Helpline')}
                >
                  KFD 1926 Portal
                </button>
                <a className="gw-btn sm" href="tel:1533" style={{ textAlign: 'center', textDecoration: 'none' }}>
                  Call 1533 (Civic)
                </a>
                <a className="gw-btn sm" href="tel:1926" style={{ textAlign: 'center', textDecoration: 'none' }}>
                  Call 1926 (Forest)
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}