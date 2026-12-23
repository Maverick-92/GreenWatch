import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../lib/supabaseClient';

interface GoogleOtpGateProps {
  userId: string;
  email: string;
  displayName?: string;
  onVerified: () => void;
  onSignOut: () => void;
}

export function GoogleOtpGate({
  userId,
  email,
  displayName,
  onVerified,
  onSignOut,
}: GoogleOtpGateProps) {
  const [code, setCode] = useState('');
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [msg, setMsg] = useState<{ type: 'info' | 'ok' | 'danger'; text: string } | null>(null);

  const sendOtp = useCallback(async () => {
    setSending(true);
    const base = API_BASE_URL.replace(/\/+$/, '');
    let lastError = 'Server is waking up. Tap Resend OTP in a few seconds.';

    for (let attempt = 1; attempt <= 3; attempt++) {
      setMsg({
        type: 'info',
        text:
          attempt === 1
            ? `Sending 6-digit registration code to ${email}...`
            : `Waking server (attempt ${attempt}/3) and sending code to ${email}...`,
      });

      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 25000);
      try {
        const res = await fetch(`${base}/org/send-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, name: displayName }),
          signal: controller.signal,
        });
        window.clearTimeout(timer);

        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; mode?: string; message?: string };
          if (data.ok && data.mode === 'smtp_sent') {
            setMsg({ type: 'ok', text: `6-digit code sent to ${email}. Check Inbox or Spam.` });
            setSending(false);
            return;
          }
          lastError = data.message || 'Email relay rejected the request.';
        } else {
          lastError = `Server returned HTTP ${res.status}.`;
        }
      } catch (err) {
        window.clearTimeout(timer);
        lastError = (err as Error).name === 'AbortError'
          ? 'Server cold-start timed out.'
          : (err as Error).message || 'Network error.';
      }

      if (attempt < 3) {
        await new Promise((r) => window.setTimeout(r, 2500));
      }
    }

    setMsg({ type: 'danger', text: `Could not send OTP (${lastError}). Tap Resend OTP.` });
    setSending(false);
  }, [email, displayName]);

  useEffect(() => {
    void sendOtp();
  }, [sendOtp]);

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    const clean = code.replace(/\D/g, '');
    if (clean.length !== 6) {
      setMsg({ type: 'danger', text: 'Enter the exact 6-digit code from your email.' });
      return;
    }

    setVerifying(true);
    setMsg(null);
    try {
      const base = API_BASE_URL.replace(/\/+$/, '');
      const res = await fetch(`${base}/org/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: clean }),
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(errJson.detail || 'Invalid 6-digit OTP.');
      }

      localStorage.setItem(`gw_google_otp_verified_${userId}`, '1');
      onVerified();
    } catch (err) {
      setMsg({ type: 'danger', text: (err as Error).message || 'Verification failed.' });
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="gw-auth-wrap">
      <div className="gw-auth-card">
        <div style={{ fontFamily: 'var(--display)', fontWeight: 800, fontSize: 18, marginBottom: 4 }}>
          Registration Email Verification
        </div>
        <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: 16, lineHeight: 1.5 }}>
          First-time registration check: enter the 6-digit code sent to <strong>{email}</strong>.
        </div>

        <form onSubmit={handleVerify} style={{ display: 'grid', gap: 12 }}>
          <div className="gw-field" style={{ marginBottom: 0 }}>
            <label className="gw-label">6-Digit OTP Code</label>
            <input
              className="gw-input gw-mono"
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              placeholder="000000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              style={{ fontSize: 20, letterSpacing: 6, textAlign: 'center', fontWeight: 700 }}
            />
          </div>

          <button type="submit" className="gw-btn primary full" disabled={verifying || sending}>
            {verifying ? 'Verifying...' : 'Verify & Continue'}
          </button>

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <button
              type="button"
              className="gw-btn sm secondary"
              disabled={sending}
              onClick={() => void sendOtp()}
            >
              {sending ? 'Sending...' : 'Resend OTP'}
            </button>
            <button type="button" className="gw-btn sm" onClick={onSignOut}>
              Sign Out
            </button>
          </div>
        </form>

        {msg && <div className={`gw-alert ${msg.type}`}>{msg.text}</div>}
      </div>
    </div>
  );
}