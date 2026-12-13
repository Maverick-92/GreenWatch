import { type FormEvent, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { Capacitor } from '@capacitor/core';
import { Browser } from '@capacitor/browser';
import { t, useLang } from '../lib/i18n';

interface AuthProps {
  initialMode?: 'login' | 'signup';
  initialRole?: 'volunteer' | 'ngo_admin';
  onAuthSuccess: () => void;
  onCancel?: () => void;
}

export default function Auth({
  initialMode = 'login',
  initialRole = 'volunteer',
  onAuthSuccess,
  onCancel,
}: AuthProps) {
  const lang = useLang();
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'volunteer' | 'ngo_admin'>(initialRole);
  const [orgOrUsn, setOrgOrUsn] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'danger' | 'info'; text: string } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);

    try {
      if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              name: name.trim() || email.split('@')[0],
              role,
              org_or_usn: orgOrUsn.trim() || null,
              phone: phone.trim() || null,
            },
          },
        });
        if (error) throw error;

        if (data.session) {
          if (data.user && phone.trim()) {
            await supabase.from('users').update({ phone: phone.trim() }).eq('id', data.user.id);
          }
          onAuthSuccess();
        } else {
          setMessage({
            type: 'ok',
            text: t(lang, 'auth.account_created'),
          });
          setMode('login');
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) throw error;
        onAuthSuccess();
      }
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
      const redirectTo = isNative
        ? 'com.rnsit.greenwatch://login-callback'
        : window.location.origin;

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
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

          {onCancel && (
            <button type="button" className="gw-btn sm secondary" onClick={onCancel}>
              {t(lang, 'auth.back')}
            </button>
          )}
        </div>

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

        <div className="gw-segmented">
          <button
            type="button"
            className={`gw-seg-btn ${mode === 'login' ? 'active' : ''}`}
            onClick={() => setMode('login')}
          >
            {t(lang, 'auth.sign_in')}
          </button>
          <button
            type="button"
            className={`gw-seg-btn ${mode === 'signup' ? 'active' : ''}`}
            onClick={() => setMode('signup')}
          >
            {t(lang, 'auth.register')}
          </button>
        </div>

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
                <label className="gw-label">{t(lang, 'auth.phone')}</label>
                <input
                  className="gw-input"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder={t(lang, 'auth.phone_placeholder')}
                />
              </div>
              <div className="gw-field">
                <label className="gw-label">{t(lang, 'auth.role')}</label>
                <select
                  className="gw-select"
                  value={role}
                  onChange={(e) => setRole(e.target.value as 'volunteer' | 'ngo_admin')}
                >
                  <option value="volunteer">{t(lang, 'auth.role_volunteer')}</option>
                  <option value="ngo_admin">{t(lang, 'auth.role_admin')}</option>
                </select>
              </div>
              <div className="gw-field">
                <label className="gw-label">{t(lang, 'auth.org_optional')}</label>
                <input
                  className="gw-input"
                  value={orgOrUsn}
                  onChange={(e) => setOrgOrUsn(e.target.value)}
                  placeholder={t(lang, 'auth.org_placeholder')}
                />
              </div>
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
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t(lang, 'auth.password_placeholder')}
            />
          </div>

          <button className="gw-btn primary full" type="submit" disabled={loading}>
            {loading ? t(lang, 'auth.authenticating') : mode === 'signup' ? t(lang, 'auth.create_account') : t(lang, 'auth.sign_in')}
          </button>
        </form>

        {message && <div className={`gw-alert ${message.type}`}>{message.text}</div>}
      </div>
    </div>
  );
}