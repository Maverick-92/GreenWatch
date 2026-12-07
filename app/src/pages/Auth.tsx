import { type FormEvent, useState } from 'react';
import { supabase } from '../lib/supabaseClient';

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
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'volunteer' | 'ngo_admin'>(initialRole);
  const [orgOrUsn, setOrgOrUsn] = useState('');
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
            },
          },
        });
        if (error) throw error;

        if (data.session) {
          onAuthSuccess();
        } else {
          setMessage({
            type: 'ok',
            text: 'Account created. Click the confirmation link in your email, then sign in.',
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
              <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>Volunteer & Coordinator Access</div>
            </div>
          </div>

          {onCancel && (
            <button type="button" className="gw-btn sm secondary" onClick={onCancel}>
              Back
            </button>
          )}
        </div>

        <div className="gw-segmented">
          <button
            type="button"
            className={`gw-seg-btn ${mode === 'login' ? 'active' : ''}`}
            onClick={() => setMode('login')}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`gw-seg-btn ${mode === 'signup' ? 'active' : ''}`}
            onClick={() => setMode('signup')}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {mode === 'signup' && (
            <>
              <div className="gw-field">
                <label className="gw-label">Full Name</label>
                <input
                  className="gw-input"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Enter your name"
                />
              </div>
              <div className="gw-field">
                <label className="gw-label">Role</label>
                <select
                  className="gw-select"
                  value={role}
                  onChange={(e) => setRole(e.target.value as 'volunteer' | 'ngo_admin')}
                >
                  <option value="volunteer">Volunteer / Student (NSS / AICTE)</option>
                  <option value="ngo_admin">NGO / Faculty Admin</option>
                </select>
              </div>
              <div className="gw-field">
                <label className="gw-label">USN or Organization (optional)</label>
                <input
                  className="gw-input"
                  value={orgOrUsn}
                  onChange={(e) => setOrgOrUsn(e.target.value)}
                  placeholder="e.g. 1RN25CI136 or RNSIT NSS"
                />
              </div>
            </>
          )}

          <div className="gw-field">
            <label className="gw-label">Email</label>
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
            <label className="gw-label">Password</label>
            <input
              className="gw-input"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
            />
          </div>

          <button className="gw-btn primary full" type="submit" disabled={loading}>
            {loading ? 'Authenticating...' : mode === 'signup' ? 'Create Account' : 'Sign In'}
          </button>
        </form>

        {message && <div className={`gw-alert ${message.type}`}>{message.text}</div>}
      </div>
    </div>
  );
}