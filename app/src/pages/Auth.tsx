import { useState } from 'react';
import { supabase } from '../lib/supabaseClient';

interface AuthProps {
  onAuthSuccess: () => void;
}

export default function Auth({ onAuthSuccess }: AuthProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'volunteer' | 'ngo_admin'>('volunteer');
  const [orgOrUsn, setOrgOrUsn] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'danger' | 'info'; text: string } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);

    try {
      if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
        if (error) throw error;

        if (data.user) {
          const { error: profileErr } = await supabase.from('users').upsert({
            id: data.user.id,
            name: name.trim() || email.split('@')[0],
            email: email.trim(),
            role,
            org_or_usn: orgOrUsn.trim() || null,
          });
          if (profileErr) throw profileErr;
        }

        if (data.session) {
          onAuthSuccess();
        } else {
          setMessage({
            type: 'info',
            text: 'Account created. Turn OFF "Confirm email" in Supabase Auth -> Email (or verify inbox), then sign in.',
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
    <div className="gw-shell" style={{ justifyContent: 'center', padding: 16 }}>
      <div className="gw-card" style={{ maxWidth: 420, width: '100%', margin: '0 auto' }}>
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#14532d' }}>GreenWatch</div>
          <div style={{ fontSize: 13, color: '#526559' }}>
            Verified Sapling Tracking & Urban Green Cover Monitor
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            className={`gw-btn small ${mode === 'login' ? '' : 'secondary'}`}
            style={{ flex: 1 }}
            onClick={() => setMode('login')}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`gw-btn small ${mode === 'signup' ? '' : 'secondary'}`}
            style={{ flex: 1 }}
            onClick={() => setMode('signup')}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {mode === 'signup' && (
            <>
              <div className="gw-field">
                <label>Full Name</label>
                <input
                  className="gw-input"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Thirukumaran T"
                />
              </div>
              <div className="gw-field">
                <label>Role</label>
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
                <label>USN or Organization</label>
                <input
                  className="gw-input"
                  value={orgOrUsn}
                  onChange={(e) => setOrgOrUsn(e.target.value)}
                  placeholder="e.g. 1RN24AI001 or RNSIT NSS"
                />
              </div>
            </>
          )}

          <div className="gw-field">
            <label>Email</label>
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
            <label>Password</label>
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

          <button className="gw-btn" style={{ width: '100%' }} type="submit" disabled={loading}>
            {loading ? 'Please wait...' : mode === 'signup' ? 'Create Account' : 'Sign In'}
          </button>
        </form>

        {message && <div className={`gw-alert ${message.type}`}>{message.text}</div>}
      </div>
    </div>
  );
}