import { type FormEvent, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';

interface ProfileSetupProps {
  userId: string;
  defaultName: string;
  onDone: (profile: { name: string; role: string; org_or_usn: string }) => void;
}

const USN_REGEX = /^\d[A-Z]{2}\d{2}[A-Z]{2}\d{3}(-T)?$/;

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

export default function ProfileSetup({ userId, defaultName, onDone }: ProfileSetupProps) {
  const lang = useLang();
  const [name, setName] = useState(defaultName);
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'volunteer' | 'ngo_admin'>('volunteer');
  const [orgOrUsn, setOrgOrUsn] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedUsn = orgOrUsn.trim().toUpperCase();
  const isUsnValid = USN_REGEX.test(normalizedUsn);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const finalName = name.trim();
    if (finalName.length < 2 || !/^[A-Za-z.\s]+$/.test(finalName)) {
      setError('Enter your real full name using letters only.');
      return;
    }

    const cleanPhone = normalizeIndianPhone(phone);
    if (!cleanPhone) {
      setError('Enter a valid 10-digit Indian mobile number (starts with 6-9).');
      return;
    }

    if (role === 'volunteer') {
      if (!USN_REGEX.test(normalizedUsn)) {
        setError('USN must match format: 1RN25CS001 (or 1RN25CS001-T for transfer students).');
        return;
      }
    } else if (orgOrUsn.trim().length < 3) {
      setError('Enter your NGO or college department name (min 3 characters).');
      return;
    }

    setSaving(true);
    try {
      const finalOrg = role === 'volunteer' ? normalizedUsn : orgOrUsn.trim();
      const { error: dbErr } = await supabase
        .from('users')
        .update({ name: finalName, role, org_or_usn: finalOrg, phone: cleanPhone })
        .eq('id', userId);
      if (dbErr) throw dbErr;
      onDone({ name: finalName, role, org_or_usn: finalOrg });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="gw-auth-wrap">
      <div className="gw-auth-card">
        <div style={{ fontFamily: 'var(--display)', fontWeight: 800, fontSize: 18, marginBottom: 4 }}>
          {t(lang, 'profile.title')}
        </div>
        <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: 18 }}>
          {t(lang, 'profile.sub')}
        </div>

        <form onSubmit={handleSave}>
          <div className="gw-field">
            <label className="gw-label">{t(lang, 'auth.full_name')}</label>
            <input className="gw-input" required value={name} onChange={(e) => setName(e.target.value)} />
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

          <div className="gw-field">
            <label className="gw-label">
              {role === 'volunteer' ? 'USN (Required)' : 'Organization / Department (Required)'}
            </label>
            <input
              className="gw-input"
              required
              maxLength={role === 'volunteer' ? 12 : 80}
              value={orgOrUsn}
              onChange={(e) =>
                setOrgOrUsn(role === 'volunteer' ? e.target.value.toUpperCase() : e.target.value)
              }
              placeholder={role === 'volunteer' ? '1RN25CS001 or 1RN25CS001-T' : 'e.g., RNSIT NSS / Green NGO'}
            />
            {role === 'volunteer' && (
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
            )}
          </div>

          <button className="gw-btn primary full" type="submit" disabled={saving}>
            {saving ? t(lang, 'profile.saving') : t(lang, 'profile.save_continue')}
          </button>
        </form>

        {error && <div className="gw-alert danger">{error}</div>}
      </div>
    </div>
  );
}