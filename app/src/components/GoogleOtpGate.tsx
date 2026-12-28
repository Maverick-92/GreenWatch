import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { API_BASE_URL } from '../lib/supabaseClient';
import { CodeSlots, StatusMark } from './motion';
import type { CodeSlotsStatus, StatusState } from './motion';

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
  const [slotStatus, setSlotStatus] = useState<CodeSlotsStatus>('idle');
  const [msg, setMsg] = useState<{ type: 'info' | 'ok' | 'danger'; text: string } | null>(null);
  const verifyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (verifyTimer.current !== null) window.clearTimeout(verifyTimer.current);
    };
  }, []);

  const sendOtp = useCallback(async () => {
    setSending(true);
    setSlotStatus('idle');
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
          if (data.ok) {
            setMsg({ type: 'ok', text: `6-digit code sent to ${email}. Check Inbox or Spam.` });
            toast.success('Verification code sent', { description: `Check ${email}` });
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
    toast.error('Could not send OTP', { description: lastError });
    setSending(false);
  }, [email, displayName]);

  useEffect(() => {
    void sendOtp();
  }, [sendOtp]);

  const verifyCode = useCallback(async (rawCode: string) => {
    if (verifying || slotStatus === 'verified') return;
    const clean = rawCode.replace(/\D/g, '');
    if (clean.length !== 6) {
      setSlotStatus('error');
      setMsg({ type: 'danger', text: 'Enter the exact 6-digit code from your email.' });
      return;
    }

    setVerifying(true);
    setSlotStatus('verifying');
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

      setSlotStatus('verified');
      localStorage.setItem(`gw_google_otp_verified_${userId}`, '1');
      toast.success('Email verified');
      verifyTimer.current = window.setTimeout(() => {
        onVerified();
      }, 720);
    } catch (err) {
      const text = (err as Error).message || 'Verification failed.';
      setSlotStatus('error');
      setMsg({ type: 'danger', text });
      toast.error('Verification failed', { description: text });
    } finally {
      setVerifying(false);
    }
  }, [email, onVerified, slotStatus, userId, verifying]);

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    await verifyCode(code);
  }

  const markState: StatusState =
    slotStatus === 'verified'
      ? 'success'
      : slotStatus === 'error'
        ? 'error'
        : sending || verifying
          ? 'loading'
          : 'idle';

  return (
    <div className="gw-auth-wrap">
      <div className="gw-auth-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <div style={{ fontFamily: 'var(--display)', fontWeight: 800, fontSize: 18 }}>
            Registration Verification
          </div>
          <StatusMark
            status={markState}
            labels={{
              idle: 'Code ready',
              loading: verifying ? 'Checking...' : 'Sending...',
              success: 'Verified',
              error: 'Try again',
            }}
          />
        </div>

        <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: 18, lineHeight: 1.5 }}>
          First-time registration check: enter the 6-digit code sent to <strong>{email}</strong>.
        </div>

        <form onSubmit={handleVerify} style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <label className="gw-label" style={{ alignSelf: 'flex-start', marginBottom: 0 }}>
              6-Digit OTP Code
            </label>
            <CodeSlots
              value={code}
              onChange={(next) => {
                setCode(next);
                if (slotStatus === 'error') setSlotStatus('idle');
              }}
              length={6}
              status={slotStatus}
              verifiedLabel="Email Verified"
              onComplete={(clean) => void verifyCode(clean)}
            />
          </div>

          <button
            type="submit"
            className="gw-btn primary full"
            disabled={verifying || sending || slotStatus === 'verified'}
          >
            {slotStatus === 'verified'
              ? 'Verified'
              : verifying
                ? 'Verifying...'
                : 'Verify & Continue'}
          </button>

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <button
              type="button"
              className="gw-btn sm secondary"
              disabled={sending || slotStatus === 'verified'}
              onClick={() => {
                setCode('');
                void sendOtp();
              }}
            >
              {sending ? 'Sending...' : 'Resend OTP'}
            </button>
            <button type="button" className="gw-btn sm" onClick={onSignOut}>
              Sign Out
            </button>
          </div>
        </form>

        {msg && <div className={`gw-alert ${msg.type}`} style={{ marginTop: 14 }}>{msg.text}</div>}
      </div>
    </div>
  );
}