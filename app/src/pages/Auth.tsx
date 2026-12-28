import { LatticeLoader, StatusMark } from '../components/motion';
import { type FormEvent, useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { t, useLang } from '../lib/i18n';
const GOOGLE_OAUTH_ENABLED = import.meta.env.VITE_ENABLE_GOOGLE_OAUTH !== 'false';

interface PublicOrg {
  id: string;
  name: string;
  org_type: string;
}

interface AuthProps {
  initialMode?: 'login' | 'signup';
  initialRole?: 'volunteer' | 'ngo_admin';
  onAuthSuccess: () => void;
  onCancel?: () => void;
}

const USN_REGEX = /^\d[A-Z]{2}\d{2}[A-Z]{2}\d{3}(-T)?$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BRANCHES = ['CSE', 'CSE (AI & ML)', 'CSE (DS)', 'ISE', 'ECE', 'EEE', 'MECH', 'CIVIL', 'OTHER'];

function normalizeIndianPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91')
    ? digits.slice(2)
    : digits.length === 11 && digits.startsWith('0')
      ? digits.slice(1)
      : digits;
  if (!/^[6-9]\d{9}$/.test(ten)) return null;
  return `+91${ten}`;
}

export default function Auth({
  initialMode = 'login',
  initialRole = 'volunteer',
  onAuthSuccess,
  onCancel,
}: AuthProps) {
  const lang = useLang();
  const [mode, setMode] = useState<'login' | 'signup' | 'check_email'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'volunteer' | 'ngo_admin'>(initialRole);
  const [orgOrUsn, setOrgOrUsn] = useState('');
  const [phone, setPhone] = useState('');
  const [branch, setBranch] = useState('CSE (AI & ML)');
  const [semester, setSemester] = useState('3');

  // Dynamic organizations loaded from safe public_organizations view (no join_code exposed)
  const [orgs, setOrgs] = useState<PublicOrg[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [adminPasskey, setAdminPasskey] = useState('');
  const [adminOrgAction, setAdminOrgAction] = useState<'create' | 'join'>('create');
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgType, setNewOrgType] = useState<'nss' | 'ngo' | 'municipal'>('nss');

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'danger' | 'info'; text: string } | null>(null);

  useEffect(() => {
    supabase
      .from('public_organizations')
      .select('id, name, org_type')
      .order('name', { ascending: true })
      .then(({ data }) => {
        const list = (data || []) as PublicOrg[];
        setOrgs(list);
        if (list.length > 0) {
          setSelectedOrgId(list[0].id);
        }
      });
  }, []);

  const normalizedUsn = orgOrUsn.trim().toUpperCase();
  const isUsnValid = USN_REGEX.test(normalizedUsn);

  function getRedirectUrl() {
    return Capacitor.isNativePlatform()
      ? 'com.rnsit.greenwatch://login-callback'
      : window.location.origin;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(cleanEmail)) {
      setMessage({ type: 'danger', text: 'Enter a valid email address (e.g., name@rnsit.ac.in).' });
      return;
    }

    if (mode === 'signup') {
      const cleanName = name.trim();
      if (cleanName.length < 2 || !/^[A-Za-z.\s]+$/.test(cleanName)) {
        setMessage({ type: 'danger', text: 'Enter your real full name using letters only.' });
        return;
      }

      const cleanPhone = normalizeIndianPhone(phone);
      if (!cleanPhone) {
        setMessage({ type: 'danger', text: 'Enter a valid 10-digit Indian mobile number (starts with 6-9).' });
        return;
      }

      if (role === 'volunteer') {
        if (!USN_REGEX.test(normalizedUsn)) {
          setMessage({
            type: 'danger',
            text: 'USN must match format: 1RN25CS001 (or 1RN25CS001-T for transfer students).',
          });
          return;
        }
        if (joinCode.trim().length < 4) {
          setMessage({ type: 'danger', text: 'Enter the Organization Join Code provided by your NSS/NGO coordinator.' });
          return;
        }
      } else {
        if (adminPasskey.trim().length < 6) {
          setMessage({ type: 'danger', text: 'Enter the Maintainer Passkey issued to your organization.' });
          return;
        }
        if (adminOrgAction === 'create' || orgs.length === 0) {
          if (newOrgName.trim().length < 3) {
            setMessage({ type: 'danger', text: 'Enter your new Organization / NSS name (min 3 characters).' });
            return;
          }
        } else if (!selectedOrgId) {
          setMessage({ type: 'danger', text: 'Select an existing organization or switch to Create New.' });
          return;
        }
      }

      if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        setMessage({ type: 'danger', text: 'Password must be at least 8 characters and include both letters and numbers.' });
        return;
      }

      setLoading(true);
      try {
        const isCreatingNewOrg = role === 'ngo_admin' && (adminOrgAction === 'create' || orgs.length === 0);
        const chosenOrgObj = orgs.find((o) => o.id === selectedOrgId);
        const targetOrgName = isCreatingNewOrg ? newOrgName.trim() : chosenOrgObj?.name || newOrgName.trim();
        const targetOrgType = isCreatingNewOrg ? newOrgType : chosenOrgObj?.org_type || newOrgType;
        const finalOrgOrUsn = role === 'volunteer' ? normalizedUsn : targetOrgName;

        // Only send non-privileged profile metadata; DB trigger hardcodes role='volunteer' & org=NULL
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            emailRedirectTo: getRedirectUrl(),
            data: {
              name: cleanName,
              org_or_usn: finalOrgOrUsn,
              phone: cleanPhone,
              branch: role === 'volunteer' ? branch : '',
              semester: role === 'volunteer' ? semester : '',
            },
          },
        });
        if (error) throw error;

        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          setMessage({ type: 'danger', text: 'An account with this email already exists. Please sign in instead.' });
          setMode('login');
          return;
        }

        if (data.session) {
          if (role === 'ngo_admin') {
            const { error: pkErr } = await supabase.rpc('redeem_org_passkey', {
              p_passkey: adminPasskey.trim(),
              p_org_name: targetOrgName,
              p_org_type: targetOrgType,
            });
            if (pkErr) throw pkErr;
          } else {
            const { error: joinErr } = await supabase.rpc('join_org_by_code', {
              p_join_code: joinCode.trim(),
            });
            if (joinErr) throw joinErr;
          }
          onAuthSuccess();
        } else {
          setMode('check_email');
          setMessage({
            type: 'info',
            text: `Confirmation link sent to ${cleanEmail}. Confirm your email, then sign in to finish linking your organization via Join Code or Admin Passkey.`,
          });
        }
      } catch (err) {
        setMessage({ type: 'danger', text: (err as Error).message });
      } finally {
        setLoading(false);
      }
      return;
    }

    // Login flow
    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error) {
        if (/email not confirmed/i.test(error.message)) {
          setMode('check_email');
          setMessage({
            type: 'info',
            text: 'Your email is not confirmed yet. Tap the confirmation link in your inbox or resend it below.',
          });
          return;
        }
        throw error;
      }
      onAuthSuccess();
    } catch (err) {
      setMessage({ type: 'danger', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmedSignIn() {
    const cleanEmail = email.trim().toLowerCase();
    if (!password) {
      setMode('login');
      setMessage({ type: 'info', text: 'Enter your password to sign in.' });
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error) {
        if (/email not confirmed/i.test(error.message)) {
          setMessage({
            type: 'danger',
            text: 'Email not confirmed yet. Open the confirmation email, tap the link, and try again.',
          });
          return;
        }
        throw error;
      }
      onAuthSuccess();
    } catch (err) {
      setMessage({ type: 'danger', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function handleResendEmail() {
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(cleanEmail)) return;
    setLoading(true);
    setMessage(null);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: { emailRedirectTo: getRedirectUrl() },
      });
      if (error) throw error;
      setMessage({ type: 'ok', text: `New confirmation link sent to ${cleanEmail}.` });
    } catch (err) {
      setMessage({ type: 'danger', text: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    setLoading(true);
    setMessage(null);
    try {
      const isNative = Capacitor.isNativePlatform();
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: getRedirectUrl(),
          skipBrowserRedirect: isNative,
        },
      });
      if (error) throw error;

      if (isNative && data?.url) {
        await Browser.open({ url: data.url });
        setLoading(false);
      }
    } catch (err) {
      setMessage({ type: 'danger', text: (err as Error).message });
      setLoading(false);
    }
  }

  return (
    <div className="gw-auth-wrap">
      <div className="gw-auth-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="gw-logo-mark">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 22v-9" />
                <path d="M12 13C7 13 4 9.5 4 5c4.5 0 8 3 8 8Z" />
                <path d="M12 13c5 0 8-3.5 8-8-4.5 0-8 3-8 8Z" />
              </svg>
            </div>
            <div>
              <div style={{ fontFamily: 'var(--display)', fontWeight: 800, fontSize: 18 }}>GreenWatch</div>
              <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>{t(lang, 'auth.subtitle')}</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {loading && (
              <StatusMark
                status="loading"
                labels={{ loading: mode === 'signup' ? 'Creating...' : 'Signing in...' }}
              />
            )}
            {onCancel && (
              <button type="button" className="gw-btn sm secondary" onClick={onCancel}>
                {t(lang, 'auth.back')}
              </button>
            )}
          </div>
        </div>

        {mode === 'check_email' ? (
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 17 }}>Confirm Your Email</div>
            <div style={{ fontSize: 13, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
              We sent a verification link to <strong>{email.trim().toLowerCase()}</strong>.
              <br />
              1. Open your email (check Spam if needed).
              <br />
              2. Tap <strong>Confirm email address</strong>.
              <br />
              3. Return here and tap the button below.
            </div>

            <button
              type="button"
              className="gw-btn primary full"
              disabled={loading}
              onClick={() => void handleConfirmedSignIn()}
            >
              {loading ? 'Checking...' : "I've Confirmed \u2014 Sign In"}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                className="gw-btn sm secondary"
                disabled={loading}
                onClick={() => void handleResendEmail()}
              >
                Resend Email
              </button>
              <button
                type="button"
                className="gw-btn sm"
                disabled={loading}
                onClick={() => { setMode('signup'); setMessage(null); }}
              >
                Change Email
              </button>
            </div>
          </div>
        ) : (
          <>

{GOOGLE_OAUTH_ENABLED && (<>
            <button
              type="button"
              className="gw-btn secondary full"
              disabled={loading}
              onClick={handleGoogleLogin}
              style={{ marginBottom: 14 }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              {t(lang, 'auth.google')}
            </button>

            <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--ink-tertiary)', marginBottom: 14 }}>
              {t(lang, 'auth.or_email')}
            </div>
</>)}

            <div className="gw-segmented">
              <button
                type="button"
                className={`gw-seg-btn ${mode === 'login' ? 'active' : ''}`}
                onClick={() => { setMode('login'); setMessage(null); }}
              >
                {t(lang, 'auth.sign_in')}
              </button>
              <button
                type="button"
                className={`gw-seg-btn ${mode === 'signup' ? 'active' : ''}`}
                onClick={() => { setMode('signup'); setMessage(null); }}
              >
                {t(lang, 'auth.register')}
              </button>
            </div>

            {loading && (
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 14 }}>
                <LatticeLoader label={mode === 'signup' ? 'Setting up account...' : 'Authenticating...'} />
              </div>
            )}
            <form onSubmit={handleSubmit}>
              {mode === 'signup' && (
                <>
                  <div className="gw-field">
                    <label className="gw-label">{t(lang, 'auth.full_name')}</label>
                    <input
                      className="gw-input"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t(lang, 'auth.name_placeholder')}
                    />
                  </div>
                  <div className="gw-field">
                    <label className="gw-label">{t(lang, 'auth.phone', 'Phone Number')}</label>
                    <input
                      className="gw-input"
                      type="tel"
                      inputMode="numeric"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder={t(lang, 'auth.phone_placeholder', 'e.g., 9876543210')}
                    />
                  </div>
                  <div className="gw-field">
                    <label className="gw-label">{t(lang, 'auth.role')}</label>
                    <select
                      className="gw-select"
                      value={role}
                      onChange={(e) => {
                        setRole(e.target.value as 'volunteer' | 'ngo_admin');
                        setOrgOrUsn('');
                      }}
                    >
                      <option value="volunteer">{t(lang, 'auth.role_volunteer')}</option>
                      <option value="ngo_admin">{t(lang, 'auth.role_admin')}</option>
                    </select>
                  </div>

                  {role === 'ngo_admin' ? (
                    <div
                      className="gw-field"
                      style={{ padding: 10, borderRadius: 10, background: 'rgba(27,67,50,0.05)', display: 'grid', gap: 10 }}
                    >
                      <div>
                        <label className="gw-label">Maintainer Passkey (Required)</label>
                        <input
                          className="gw-input"
                          type="password"
                          required
                          placeholder="Issued by GreenWatch maintainer"
                          value={adminPasskey}
                          onChange={(e) => setAdminPasskey(e.target.value)}
                        />
                        <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--ink-tertiary)' }}>
                          Admin onboarding is passkey-gated to prevent unauthorized organization spoofing.
                        </div>
                      </div>

                      {orgs.length > 0 && (
                        <div className="gw-segmented" style={{ marginBottom: 0 }}>
                          <button
                            type="button"
                            className={`gw-seg-btn ${adminOrgAction === 'create' ? 'active' : ''}`}
                            onClick={() => setAdminOrgAction('create')}
                          >
                            Create New Org
                          </button>
                          <button
                            type="button"
                            className={`gw-seg-btn ${adminOrgAction === 'join' ? 'active' : ''}`}
                            onClick={() => setAdminOrgAction('join')}
                          >
                            Join Existing
                          </button>
                        </div>
                      )}

                      {adminOrgAction === 'create' || orgs.length === 0 ? (
                        <>
                          <div>
                            <label className="gw-label">New Organization / NSS Name</label>
                            <input
                              className="gw-input"
                              required
                              placeholder="e.g., RNSIT NSS Unit or Green Bengaluru NGO"
                              value={newOrgName}
                              onChange={(e) => setNewOrgName(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="gw-label">Organization Type</label>
                            <select
                              className="gw-select"
                              value={newOrgType}
                              onChange={(e) => setNewOrgType(e.target.value as 'nss' | 'ngo' | 'municipal')}
                            >
                              <option value="nss">College NSS / Student Unit</option>
                              <option value="ngo">NGO / Citizen Organization</option>
                              <option value="municipal">Municipal / Civic Body</option>
                            </select>
                          </div>
                        </>
                      ) : (
                        <div>
                          <label className="gw-label">Select Organization</label>
                          <select
                            className="gw-select"
                            value={selectedOrgId}
                            onChange={(e) => setSelectedOrgId(e.target.value)}
                          >
                            {orgs.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.name} ({o.org_type.toUpperCase()})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="gw-field">
                        <label className="gw-label">Organization Join Code (Required)</label>
                        <input
                          className="gw-input"
                          required
                          value={joinCode}
                          onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                          placeholder="e.g., RNSITNSS-8626"
                        />
                        <div style={{ fontSize: 11.5, marginTop: 4, color: 'var(--ink-tertiary)' }}>
                          Ask your NSS/NGO coordinator for your unit's Join Code.
                          {orgs.length > 0 && ` Active orgs: ${orgs.map((o) => o.name).join(', ')}.`}
                        </div>
                      </div>

                      <div className="gw-field">
                        <label className="gw-label">USN (Required)</label>
                        <input
                          className="gw-input"
                          required
                          maxLength={12}
                          value={orgOrUsn}
                          onChange={(e) => setOrgOrUsn(e.target.value.toUpperCase())}
                          placeholder="1RN25CS001 or 1RN25CS001-T"
                        />
                        <div
                          style={{
                            fontSize: 11.5,
                            marginTop: 4,
                            color: !orgOrUsn ? 'var(--ink-tertiary)' : isUsnValid ? '#1b4332' : '#b91c1c',
                          }}
                        >
                          {!orgOrUsn
                            ? 'Format: 1RN25CS001 (or 1RN25CS001-T)'
                            : isUsnValid
                              ? 'Valid USN format'
                              : 'Must match 1RN25CS001 or 1RN25CS001-T'}
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div className="gw-field">
                          <label className="gw-label">Branch / Dept</label>
                          <select className="gw-select" value={branch} onChange={(e) => setBranch(e.target.value)}>
                            {BRANCHES.map((b) => (
                              <option key={b} value={b}>{b}</option>
                            ))}
                          </select>
                        </div>
                        <div className="gw-field">
                          <label className="gw-label">Semester</label>
                          <select className="gw-select" value={semester} onChange={(e) => setSemester(e.target.value)}>
                            {[1, 2, 3, 4, 5, 6, 7, 8].map((s) => (
                              <option key={s} value={String(s)}>Sem {s}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              <div className="gw-field">
                <label className="gw-label">{t(lang, 'auth.email')}</label>
                <input
                  className="gw-input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@rnsit.ac.in"
                />
              </div>

              <div className="gw-field">
                <label className="gw-label">{t(lang, 'auth.password')}</label>
                <input
                  className="gw-input"
                  type="password"
                  required
                  minLength={mode === 'signup' ? 8 : 6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'Min 8 chars (letters + numbers)' : t(lang, 'auth.password_placeholder')}
                />
              </div>

              <button className="gw-btn primary full" type="submit" disabled={loading}>
                {loading ? t(lang, 'auth.authenticating') : mode === 'signup' ? t(lang, 'auth.create_account') : t(lang, 'auth.sign_in')}
              </button>
            </form>
          </>
        )}

        {message && <div className={`gw-alert ${message.type}`}>{message.text}</div>}
      </div>
    </div>
  );
}