import { type FormEvent, useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';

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

interface PublicOrg {
  id: string;
  name: string;
  org_type: string;
}

interface RpcOrgResult {
  organization_id: string;
  name: string;
  org_type: string;
  join_code?: string;
  role?: string;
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

  const [orgs, setOrgs] = useState<PublicOrg[]>([]);
  const [joinCode, setJoinCode] = useState('');

  const [adminPasskey, setAdminPasskey] = useState('');
  const [adminOrgAction, setAdminOrgAction] = useState<'create' | 'join'>('create');
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgType, setNewOrgType] = useState<'nss' | 'ngo' | 'municipal'>('nss');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase
      .from('public_organizations')
      .select('id, name, org_type')
      .order('name', { ascending: true })
      .then(({ data }) => {
        const list = (data || []) as PublicOrg[];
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
      if (joinCode.trim().length < 4) {
        setError('Enter the Organization Join Code provided by your NSS/NGO coordinator.');
        return;
      }
    } else {
      if (adminPasskey.trim().length < 6) {
        setError('Enter the Maintainer Passkey issued to your organization.');
        return;
      }
      if ((adminOrgAction === 'create' || orgs.length === 0) && newOrgName.trim().length < 3) {
        setError('Enter your Organization / NSS name (min 3 characters).');
        return;
      }
      if (adminOrgAction === 'join' && orgs.length > 0 && !selectedOrgId) {
        setError('Select an existing organization to link.');
        return;
      }
    }

    setSaving(true);
    try {
      let finalOrgId: string | null = null;
      let finalOrgName: string | null = null;
      let finalOrgType: string | null = null;
      let finalRole: 'volunteer' | 'ngo_admin' = 'volunteer';

      if (role === 'ngo_admin') {
        const picked = orgs.find((o) => o.id === selectedOrgId);
        const targetOrgName =
          adminOrgAction === 'create' || orgs.length === 0
            ? newOrgName.trim()
            : picked?.name || newOrgName.trim();
        const targetOrgType =
          adminOrgAction === 'create' || orgs.length === 0
            ? newOrgType
            : picked?.org_type || newOrgType;

        const { data: redeemed, error: pkErr } = await supabase.rpc('redeem_org_passkey', {
          p_passkey: adminPasskey.trim(),
          p_org_name: targetOrgName,
          p_org_type: targetOrgType,
        });
        if (pkErr) throw pkErr;

        const res = redeemed as RpcOrgResult;
        finalOrgId = res.organization_id;
        finalOrgName = res.name;
        finalOrgType = res.org_type;
        finalRole = 'ngo_admin';
      } else {
        const { data: joined, error: joinErr } = await supabase.rpc('join_org_by_code', {
          p_join_code: joinCode.trim(),
        });
        if (joinErr) throw joinErr;

        const res = joined as RpcOrgResult;
        finalOrgId = res.organization_id;
        finalOrgName = res.name;
        finalOrgType = res.org_type;
        finalRole = 'volunteer';
      }

      const finalOrgOrUsn = finalRole === 'volunteer' ? normalizedUsn : finalOrgName || newOrgName.trim();
      const finalBranch = finalRole === 'volunteer' ? branch : null;
      const finalSem = finalRole === 'volunteer' ? Number(semester) : null;

      // Update ONLY non-privileged profile fields (role & organization_id are locked by DB trigger)
      const { error: dbErr } = await supabase
        .from('users')
        .update({
          name: finalName,
          org_or_usn: finalOrgOrUsn,
          phone: cleanPhone,
          branch: finalBranch,
          semester: finalSem,
        })
        .eq('id', userId);
      if (dbErr) throw dbErr;

      onDone({
        name: finalName,
        role: finalRole,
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
          Verify your organization membership using your group's Join Code or Admin Passkey.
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
                setError(null);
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
                  Admin creation is passkey-gated to prevent unauthorized organization spoofing.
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
                    Link Existing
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

          <button className="gw-btn primary full" type="submit" disabled={saving}>
            {saving ? t(lang, 'profile.saving') : t(lang, 'profile.save_continue')}
          </button>
        </form>

        {error && <div className="gw-alert danger">{error}</div>}
      </div>
    </div>
  );
}