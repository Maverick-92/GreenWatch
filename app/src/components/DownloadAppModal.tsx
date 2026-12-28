import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { hasInstallPrompt, onInstallPromptChange, triggerPwaInstall } from '../lib/pwa';
import './DownloadAppModal.css';

const REPO_SLUG = 'Maverick-92/GreenWatch';
const FALLBACK_TAG = 'v1.2.0';
const FALLBACK_RELEASE_URL = `https://github.com/${REPO_SLUG}/releases/tag/${FALLBACK_TAG}`;
const FALLBACK_APK_URL = `https://github.com/${REPO_SLUG}/releases/download/${FALLBACK_TAG}/GreenWatch-${FALLBACK_TAG}.apk`;

interface ReleaseMeta {
  tag: string;
  htmlUrl: string;
  apkUrl: string;
  sizeLabel: string;
}

interface DownloadAppModalProps {
  open: boolean;
  onClose: () => void;
}

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Android';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DownloadAppModal({ open, onClose }: DownloadAppModalProps) {
  const [canInstallWeb, setCanInstallWeb] = useState<boolean>(hasInstallPrompt);
  const [release, setRelease] = useState<ReleaseMeta>({
    tag: FALLBACK_TAG,
    htmlUrl: FALLBACK_RELEASE_URL,
    apkUrl: FALLBACK_APK_URL,
    sizeLabel: 'Android',
  });

  useEffect(() => onInstallPromptChange(setCanInstallWeb), []);

  useEffect(() => {
    if (!open) return;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);

    fetch(`https://api.github.com/repos/${REPO_SLUG}/releases?per_page=5`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((list: Array<Record<string, any>> | null) => {
        if (!Array.isArray(list) || list.length === 0) return;
        const chosen =
          list.find(
            (rel) =>
              Array.isArray(rel.assets) &&
              rel.assets.some((a: Record<string, any>) => String(a.name || '').endsWith('.apk'))
          ) || list[0];

        const apkAsset = Array.isArray(chosen.assets)
          ? chosen.assets.find((a: Record<string, any>) => String(a.name || '').endsWith('.apk'))
          : null;

        setRelease({
          tag: String(chosen.tag_name || FALLBACK_TAG),
          htmlUrl: String(chosen.html_url || FALLBACK_RELEASE_URL),
          apkUrl: String(apkAsset?.browser_download_url || chosen.html_url || FALLBACK_APK_URL),
          sizeLabel: apkAsset?.size ? formatMb(Number(apkAsset.size)) : 'Android',
        });
      })
      .catch(() => {});

    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="gw-sheet-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Download GreenWatch for Android"
    >
      <div className="gw-sheet" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="gw-sheet-close" onClick={onClose} aria-label="Close">
          ×
        </button>

        <div className="gw-sheet-left">
          <div className="gw-sheet-qr">
            <QRCodeSVG value={release.apkUrl} size={146} bgColor="#ffffff" fgColor="#0f3222" level="M" />
          </div>
          <span className="gw-sheet-ver">{release.tag}</span>
          <div className="gw-sheet-qr-caption">
            Point your Android camera here to grab the app directly on your phone.
          </div>
        </div>

        <div className="gw-sheet-right">
          <div>
            <div className="gw-sheet-kicker">GreenWatch Field App</div>
            <h2 className="gw-sheet-title">Carry it on plantation day.</h2>
            <p className="gw-sheet-copy">
              Built for volunteers out in the sun—capture saplings even without signal, revisit them months later, and log illegal felling on the spot.
            </p>
          </div>

          <ul className="gw-sheet-points">
            <li>
              <span className="gw-sheet-dot" />
              <span>Works offline during drives and syncs automatically once you have network.</span>
            </li>
            <li>
              <span className="gw-sheet-dot" />
              <span>Uses your phone camera and location so every tree on the map is genuine.</span>
            </li>
            <li>
              <span className="gw-sheet-dot" />
              <span>Allow “Install unknown apps” once when Android opens the installer.</span>
            </li>
          </ul>

          <a
            className="gw-sheet-cta"
            href={release.apkUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>Download for Android ({release.tag})</span>
            <span className="gw-sheet-size">{release.sizeLabel}</span>
          </a>

          <div className="gw-sheet-foot">
            <a className="gw-sheet-link" href={release.htmlUrl} target="_blank" rel="noopener noreferrer">
              What's new in {release.tag} ↗
            </a>
            {canInstallWeb && (
              <button
                type="button"
                className="gw-sheet-link"
                onClick={() => void triggerPwaInstall()}
              >
                Add web shortcut
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}