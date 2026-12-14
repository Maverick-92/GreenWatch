import { type FormEvent, useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';
import type { Organization } from '../lib/orgs';

export interface CompletedProfile {
  name: string;
  role: string;
  org_or_usn: string;
  organization_id: string | null;
  org_name: string | null;
  org_type: string | null;
  branch: string | null;
  semester: number | null;
}

interface ProfileSetupProps {
  userId: string;
  defaultName: string;
  defaultRole?: string;
  defaultOrgOrUsn?: string | null;
  onDone: (profile: CompletedProfile) => void;
}

const USN_REGEX = /^\d[A-Z]{2}\d{2}[A-Z]{2}\d{3}(-T)?$/;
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

export default function ProfileSetup({
  userId,
  defaultName,
  defaultRole,
  defaultOrgOrUsn,
  onDone,
}: ProfileSetupProps) {
  const lang = useLang();
  const [name, setName] = useState(defaultName);
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'volunteer' | 'ngo_admin'>(
    defaultRole === 'ngo_admin' ? 'ngo_admin' : 'volunteer'
  );
  const [orgOrUsn, setOrgOrUsn] = useState(defaultOrgOrUsn || '');
  const [branch, setBranch] = useState('CSE (AI & ML)');
  const [semester, setSemester] = useState('3');

  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [adminOrgAction, setAdminOrgAction] = useState<'create' | 'join'>('create');
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgType, setNewOrgType] = useState<'nss' | 'ngo' | 'municipal'>('nss');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase
      .from('organizations')
      .select('id, name, org_type, join_code')
      .order('name', { ascending: true })
      .then(({ data }) => {
        const list = (data || []) as Organization[];
        setOrgs(list);
        if (list.length > 0) setSelectedOrgId(list[0].id);
      });
  }, []);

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
      if (orgs.length === 0) {
        setError('No organizations exist yet. Have an NGO/NSS Admin sign up and create the organization first.');
        return;
      }
      if (!selectedOrgId) {
        setError('Select your organization.');
        return;
      }
    } else if (adminOrgAction === 'create' || orgs.length === 0) {
      if (newOrgName.trim().length < 3) {
        setError('Enter your new Organization / NSS name (min 3 characters).');
        return;
      }
    } else if (!selectedOrgId) {
      setError('Select an organization or create a new one.');
      return;
    }

    setSaving(true);
    try {
      let finalOrgId: string | null = selectedOrgId || null;
      let finalOrgName: string | null = null;
      let finalOrgType: string | null = null;

      if (role === 'ngo_admin' && (adminOrgAction === 'create' || orgs.length === 0)) {
        const cleanOrg = newOrgName.trim();
        const joinCode = `${cleanOrg.replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
        const { data: createdOrg, error: orgErr } = await supabase
          .from('organizations')
          .insert({
            name: cleanOrg,
            org_type: newOrgType,
            join_code: joinCode,
            created_by: userId,
          })
          .select('id, name, org_type')
          .single();
        if (orgErr) throw orgErr;
        finalOrgId = createdOrg.id as string;
        finalOrgName = createdOrg.name as string;
        finalOrgType = createdOrg.org_type as string;
      } else {
        const picked = orgs.find((o) => o.id === selectedOrgId);
        finalOrgId = picked?.id || null;
        finalOrgName = picked?.name || null;
        finalOrgType = picked?.org_type || null;
      }

      const finalOrgOrUsn = role === 'volunteer' ? normalizedUsn : finalOrgName || newOrgName.trim();
      const finalBranch = role === 'volunteer' ? branch : null;
      const finalSem = role === 'volunteer' ? Number(semester) : null;

      const { error: dbErr } = await supabase
        .from('users')
        .update({
          name: finalName,
          role,
          org_or_usn: finalOrgOrUsn,
          phone: cleanPhone,
          organization_id: finalOrgId,
          branch: finalBranch,
          semester: finalSem,
        })
        .eq('id', userId);
      if (dbErr) throw dbErr;

      onDone({
        name: finalName,
        role,
        org_or_usn: finalOrgOrUsn,
        organization_id: finalOrgId,
        org_name: finalOrgName,
        org_type: finalOrgType,
        branch: finalBranch,
        semester: finalSem,
      });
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
          Link your account to your organization so drives and notifications stay isolated to your group.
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

          {role === 'ngo_admin' ? (
            <div
              className="gw-field"
              style={{ padding: 10, borderRadius: 10, background: 'rgba(27,67,50,0.05)', display: 'grid', gap: 10 }}
            >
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
                      placeholder="e.g., RNSIT NSS Unit or NGO Alpha"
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
                <label className="gw-label">Select Organization / NGO / NSS Unit</label>
                {orgs.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: '#b91c1c', padding: '6px 0' }}>
                    No organizations registered yet. An Admin must create the organization first so it appears here.
                  </div>
                ) : (
                  <select
                    className="gw-select"
                    required
                    value={selectedOrgId}
                    onChange={(e) => setSelectedOrgId(e.target.value)}
                  >
                    {orgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} ({o.org_type.toUpperCase()})
                      </option>
                    ))}
                  </select>
                )}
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

          <button className="gw-btn primary full" type="submit" disabled={saving}>
            {saving ? t(lang, 'profile.saving') : t(lang, 'profile.save_continue')}
          </button>
        </form>

        {error && <div className="gw-alert danger">{error}</div>}
      </div>
    </div>
  );
}