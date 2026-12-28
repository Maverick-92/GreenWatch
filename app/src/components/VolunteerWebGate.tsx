import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { CheckmarkDraw, TextDecode } from './motion';

const RELEASES_APK_URL =
  'https://github.com/Maverick-92/GreenWatch/releases/latest/download/GreenWatch-v1.2.0.apk';
const RELEASES_PAGE_URL = 'https://github.com/Maverick-92/GreenWatch/releases';

interface VolunteerWebGateProps {
  userName?: string | null;
  onOpenDownloadModal: () => void;
  onRedeemAdminPasskey?: () => void;
  onSignOut: () => void;
}

export default function VolunteerWebGate({
  userName,
  onOpenDownloadModal,
  onRedeemAdminPasskey,
  onSignOut,
}: VolunteerWebGateProps) {
  const [isMobileBrowser, setIsMobileBrowser] = useState(false);
  const [apkUrl, setApkUrl] = useState(RELEASES_APK_URL);

  useEffect(() => {
    const ua = navigator.userAgent.toLowerCase();
    const mobile = /android|iphone|ipad|ipod/.test(ua);
    setIsMobileBrowser(mobile);

    // Resolve newest pre-release or release APK automatically
    fetch('https://api.github.com/repos/Maverick-92/GreenWatch/releases?per_page=5', {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((list: Array<Record<string, any>> | null) => {
        if (!Array.isArray(list)) return;
        for (const rel of list) {
          const asset = Array.isArray(rel.assets)
            ? rel.assets.find((a: Record<string, any>) => String(a.name || '').endsWith('.apk'))
            : null;
          if (asset?.browser_download_url) {
            setApkUrl(String(asset.browser_download_url));
            break;
          }
        }
      })
      .catch(() => {});

    // On Android mobile browser, try opening the installed app via intent fallback
    if (/android/.test(ua)) {
      const intentUrl =
        'intent://open#Intent;scheme=com.rnsit.greenwatch;package=com.rnsit.greenwatch;end';
      const timer = window.setTimeout(() => {
        window.location.href = intentUrl;
      }, 450);
      return () => window.clearTimeout(timer);
    }
  }, []);

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'var(--gw-surface)',
        color: 'var(--gw-ink)',
        display: 'grid',
        placeItems: 'center',
        padding: '28px 20px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 480,
          background: 'var(--gw-surface-elevated)',
          border: '1px solid var(--gw-border)',
          borderRadius: 22,
          padding: '30px 26px',
          textAlign: 'center',
          boxShadow: '0 20px 50px rgba(10, 24, 17, 0.12)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 14 }}>
          <CheckmarkDraw size={46} />
        </div>

        <TextDecode
          text="VOLUNTEER ACCOUNT · MOBILE APP REQUIRED"
          className=""
        />

        <h1
          style={{
            margin: '10px 0 8px',
            fontFamily: "'Plus Jakarta Sans', 'Inter', sans-serif",
            fontSize: 23,
            fontWeight: 800,
            letterSpacing: '-0.02em',
          }}
        >
          {userName ? `Hi ${userName}, switch to the Android app` : 'Continue in the GreenWatch Android App'}
        </h1>

        <p style={{ margin: '0 auto 20px', maxWidth: 380, fontSize: 14, lineHeight: 1.55, color: 'var(--gw-ink-muted)' }}>
          Field plantation captures and survival checks need your phone's hardware GPS and camera. The web portal is reserved for public viewing and Organization Admins.
        </p>

        {!isMobileBrowser && (
          <div
            style={{
              display: 'inline-flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              padding: 16,
              background: '#ffffff',
              borderRadius: 16,
              border: '1px solid #e4e1d6',
              marginBottom: 18,
            }}
          >
            <QRCodeSVG value={apkUrl} size={156} bgColor="#ffffff" fgColor="#143627" level="M" />
            <span style={{ fontSize: 12, color: '#4d5d53', fontWeight: 600 }}>
              Scan with your phone to download APK
            </span>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <a
            href={apkUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'block',
              padding: '13px 18px',
              borderRadius: 12,
              background: '#143627',
              color: '#ffffff',
              textDecoration: 'none',
              fontWeight: 600,
              fontSize: 14.5,
            }}
          >
            Download Android App (APK)
          </a>

          <button
            type="button"
            onClick={onOpenDownloadModal}
            style={{
              padding: '11px 16px',
              borderRadius: 12,
              border: '1px solid var(--gw-border)',
              background: 'transparent',
              color: 'var(--gw-ink)',
              fontWeight: 600,
              fontSize: 13.5,
              cursor: 'pointer',
            }}
          >
            Install Instructions & Release Notes
          </button>

          {onRedeemAdminPasskey && (
            <button
              type="button"
              onClick={onRedeemAdminPasskey}
              style={{
                padding: '10px 14px',
                borderRadius: 12,
                border: 'none',
                background: 'var(--gw-accent-soft)',
                color: 'var(--gw-accent)',
                fontWeight: 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Are you an Organization Admin? Redeem Passkey
            </button>
          )}
        </div>

        <div
          style={{
            marginTop: 18,
            paddingTop: 14,
            borderTop: '1px solid var(--gw-border)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 12.5,
          }}
        >
          <a href={RELEASES_PAGE_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--gw-ink-muted)' }}>
            All GitHub Releases ↗
          </a>
          <button
            type="button"
            onClick={onSignOut}
            style={{
              border: 'none',
              background: 'transparent',
              color: '#b42318',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}