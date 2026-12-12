import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { jsPDF } from 'jspdf';

export interface CertificateData {
  volunteerName: string;
  orgOrUsn?: string | null;
  verifiedSaplings: number;
  totalPlanted: number;
  survivalRatePct: number;
  trustScore: number;
  issuedDate?: string;
  dateRange?: string | null;
}

function buildVerificationId(name: string, verifiedCount: number): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'VOL';
  const dateCode = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const hashSeed = `${name}|${verifiedCount}|${dateCode}`;
  let h = 0;
  for (let i = 0; i < hashSeed.length; i += 1) {
    h = (Math.imul(31, h) + hashSeed.charCodeAt(i)) >>> 0;
  }
  return `GW-${dateCode}-${clean}-${h.toString(16).toUpperCase().slice(0, 6)}`;
}

export function downloadImpactCertificate(data: CertificateData): string {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const w = doc.internal.pageSize.getWidth();
  const h = doc.internal.pageSize.getHeight();
  const verificationId = buildVerificationId(data.volunteerName, data.verifiedSaplings);
  const issuedOn = data.issuedDate || new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  doc.setFillColor(246, 250, 247);
  doc.rect(0, 0, w, h, 'F');

  doc.setDrawColor(27, 67, 50);
  doc.setLineWidth(2.2);
  doc.rect(10, 10, w - 20, h - 20);

  doc.setDrawColor(82, 183, 136);
  doc.setLineWidth(0.7);
  doc.rect(14, 14, w - 28, h - 28);

  doc.setTextColor(27, 67, 50);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('GREENWATCH URBAN FORESTRY INITIATIVE • BENGALURU', w / 2, 32, { align: 'center' });

  doc.setFontSize(30);
  doc.text('CERTIFICATE OF ENVIRONMENTAL IMPACT', w / 2, 48, { align: 'center' });

  doc.setDrawColor(82, 183, 136);
  doc.setLineWidth(0.8);
  doc.line(75, 55, w - 75, 55);

  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(13);
  doc.text('This certifies that', w / 2, 69, { align: 'center' });

  doc.setTextColor(17, 24, 39);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(26);
  doc.text(data.volunteerName || 'GreenWatch Volunteer', w / 2, 83, { align: 'center' });

  if (data.orgOrUsn) {
    doc.setTextColor(55, 65, 81);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(12);
    doc.text(`ID / Affiliation: ${data.orgOrUsn}`, w / 2, 92, { align: 'center' });
  }

  doc.setTextColor(55, 65, 81);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.text(
    'has contributed verified geo-tagged plantation and survival monitoring records through GreenWatch.',
    w / 2,
    103,
    { align: 'center' }
  );

  if (data.dateRange) {
    doc.setFontSize(10.5);
    doc.setTextColor(75, 85, 99);
    doc.text(`Activity Period: ${data.dateRange}`, w / 2, 111, { align: 'center' });
  }

  const metrics = [
    { label: 'VERIFIED SAPLINGS', value: String(data.verifiedSaplings) },
    { label: 'TOTAL LOGGED', value: String(data.totalPlanted) },
    { label: 'SURVIVAL RATE', value: `${data.survivalRatePct.toFixed(1)}%` },
    { label: 'TRUST SCORE', value: data.totalPlanted === 0 ? 'UNRATED' : `${data.trustScore} / 100` },
  ];

  const boxW = 54;
  const boxH = 26;
  const gap = 8;
  const startX = (w - (metrics.length * boxW + (metrics.length - 1) * gap)) / 2;
  const boxY = 118;

  metrics.forEach((m, idx) => {
    const x = startX + idx * (boxW + gap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(183, 228, 199);
    doc.setLineWidth(0.5);
    doc.roundedRect(x, boxY, boxW, boxH, 3, 3, 'FD');

    doc.setTextColor(27, 67, 50);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(m.value, x + boxW / 2, boxY + 12, { align: 'center' });

    doc.setTextColor(107, 114, 128);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text(m.label, x + boxW / 2, boxY + 20, { align: 'center' });
  });

  doc.setTextColor(75, 85, 99);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`Issued: ${issuedOn}`, 24, h - 28);
  doc.text(`Verification ID: ${verificationId}`, w / 2, h - 28, { align: 'center' });
  doc.text('GreenWatch Verification Portal', w - 24, h - 28, { align: 'right' });

  const safeSlug = (data.volunteerName || 'volunteer')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const filename = `greenwatch-certificate-${safeSlug || 'volunteer'}.pdf`;

  if (Capacitor.isNativePlatform()) {
    const base64Pdf = doc.output('datauristring').split(',')[1];
    void (async () => {
      try {
        await Filesystem.writeFile({
          path: filename,
          data: base64Pdf,
          directory: Directory.Cache,
        });
        const { uri } = await Filesystem.getUri({
          path: filename,
          directory: Directory.Cache,
        });
        await Share.share({
          title: 'GreenWatch Impact Certificate',
          url: uri,
          dialogTitle: 'Save or share Impact Certificate PDF',
        });
      } catch (err) {
        console.error('Native PDF share failed:', err);
      }
    })();
    return verificationId;
  }

  doc.save(filename);
  return verificationId;
}