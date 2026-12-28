import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { API_BASE_URL, supabase } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';
import { CodeSlots, LatticeLoader, StatusMark } from '../components/motion';
import type { CodeSlotsStatus, StatusState } from '../components/motion';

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

  const [adminOrgAction, setAdminOrgAction] = useState<'create' | 'join'>('create');
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgType, setNewOrgType] = useState<'nss' | 'ngo' | 'municipal'>('nss');

  // Step 2: OTP-style 8-char mixed key window for NGO/Faculty Admin
  const [adminKeyStep, setAdminKeyStep] = useState(false);
  const [adminKeyCode, setAdminKeyCode] = useState('');
  const [adminKeySentTo, setAdminKeySentTo] = useState('');
  const [slotStatus, setSlotStatus] = useState<CodeSlotsStatus>('idle');
  const [sendingKey, setSendingKey] = useState(false);
  const [useManualKey, setUseManualKey] = useState(false);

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

  function getTargetAdminOrg() {
    const picked = orgs.find((o) => o.id === selectedOrgId);
    const targetOrgName =
      adminOrgAction === 'create' || orgs.length === 0
        ? newOrgName.trim()
        : picked?.name || newOrgName.trim();
    const targetOrgType =
      adminOrgAction === 'create' || orgs.length === 0
        ? newOrgType
        : picked?.org_type || newOrgType;
    return { targetOrgName, targetOrgType };
  }

  async function dispatchAdminKeyEmail() {
    setError(null);
    setSendingKey(true);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) throw new Error('Session expired. Please sign in again.');

      const { targetOrgName, targetOrgType } = getTargetAdminOrg();
      const base = API_BASE_URL.replace(/\/+$/, '');
      const res = await fetch(`${base}/org/request-admin-key`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ org_name: targetOrgName, org_type: targetOrgType }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sent_to?: string;
        detail?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || `Failed to send admin key (HTTP ${res.status}).`);
      }

      setAdminKeySentTo(data.sent_to || 'your Gmail');
      setAdminKeyCode('');
      setSlotStatus('idle');
      setAdminKeyStep(true);
      toast.success('Admin key emailed', {
        description: `Check ${data.sent_to || 'your Gmail'} for your 8-character key.`,
      });
    } catch (err) {
      const msg = (err as Error).message || 'Could not send admin key.';
      setError(msg);
      toast.error('Key delivery failed', { description: msg });
    } finally {
      setSendingKey(false);
    }
  }

  async function redeemAndFinishAdmin(rawKey: string) {
    if (saving || slotStatus === 'verified') return;
    const cleanKey = rawKey.trim();
    if (cleanKey.length < 6) {
      setSlotStatus('error');
      setError('Enter the complete admin key from your email.');
      return;
    }

    const finalName = name.trim();
    const cleanPhone = normalizeIndianPhone(phone);
    if (!cleanPhone) {
      setError('Enter a valid 10-digit Indian mobile number.');
      return;
    }

    setSaving(true);
    setSlotStatus('verifying');
    setError(null);
    try {
      const { targetOrgName, targetOrgType } = getTargetAdminOrg();
      const { data: redeemed, error: pkErr } = await supabase.rpc('redeem_org_passkey', {
        p_passkey: cleanKey,
        p_org_name: targetOrgName,
        p_org_type: targetOrgType,
      });
      if (pkErr) throw pkErr;

      const res = redeemed as RpcOrgResult;
      const finalOrgOrUsn = res.name || targetOrgName;

      const { error: dbErr } = await supabase
        .from('users')
        .update({
          name: finalName,
          org_or_usn: finalOrgOrUsn,
          phone: cleanPhone,
          branch: null,
          semester: null,
        })
        .eq('id', userId);
      if (dbErr) throw dbErr;

      setSlotStatus('verified');
      toast.success('Admin access unlocked', { description: finalOrgOrUsn });
      window.setTimeout(() => {
        onDone({
          name: finalName,
          role: 'ngo_admin',
          org_or_usn: finalOrgOrUsn,
          organization_id: res.organization_id,
          org_name: res.name,
          org_type: res.org_type,
          branch: null,
          semester: null,
        });
      }, 650);
    } catch (err) {
      const msg = (err as Error).message || 'Invalid or expired admin key.';
      setSlotStatus('error');
      setError(msg);
      toast.error('Key rejected', { description: msg });
    } finally {
      setSaving(false);
    }
  }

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

    if (role === 'ngo_admin') {
      if ((adminOrgAction === 'create' || orgs.length === 0) && newOrgName.trim().length < 3) {
        setError('Enter your Organization / NSS name (min 3 characters).');
        return;
      }
      if (adminOrgAction === 'join' && orgs.length > 0 && !selectedOrgId) {
        setError('Select an existing organization to link.');
        return;
      }
      await dispatchAdminKeyEmail();
      return;
    }

    // Volunteer flow
    if (!USN_REGEX.test(normalizedUsn)) {
      setError('USN must match format: 1RN25CS001 (or 1RN25CS001-T for transfer students).');
      return;
    }
    if (joinCode.trim().length < 4) {
      setError('Enter the Organization Join Code provided by your NSS/NGO coordinator.');
      return;
    }

    setSaving(true);
    try {
      const { data: joined, error: joinErr } = await supabase.rpc('join_org_by_code', {
        p_join_code: joinCode.trim(),
      });
      if (joinErr) throw joinErr;

      const res = joined as RpcOrgResult;
      const finalSem = Number(semester);

      const { error: dbErr } = await supabase
        .from('users')
        .update({
          name: finalName,
          org_or_usn: normalizedUsn,
          phone: cleanPhone,
          branch,
          semester: finalSem,
        })
        .eq('id', userId);
      if (dbErr) throw dbErr;

      onDone({
        name: finalName,
        role: 'volunteer',
        org_or_usn: normalizedUsn,
        organization_id: res.organization_id,
        org_name: res.name,
        org_type: res.org_type,
        branch,
        semester: finalSem,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  // STEP 2 WINDOW: OTP-style 8-character mixed Admin Key Verification
  if (role === 'ngo_admin' && adminKeyStep) {
    const markState: StatusState =
      slotStatus === 'verified'
        ? 'success'
        : slotStatus === 'error'
          ? 'error'
          : saving || sendingKey
            ? 'loading'
            : 'idle';

    return (
      <div className="gw-auth-wrap">
        <div className="gw-auth-card" style={{ maxWidth: 460 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10 }}>
            <div style={{ fontFamily: 'var(--display)', fontWeight: 800, fontSize: 18 }}>
              Enter Admin Access Key
            </div>
            <StatusMark
              status={markState}
              labels={{
                idle: 'Key sent',
                loading: saving ? 'Verifying...' : 'Sending...',
                success: 'Unlocked',
                error: 'Invalid key',
              }}
            />
          </div>

          <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: 18, lineHeight: 1.55 }}>
            We sent an 8-character key (letters, numbers & symbols) to <strong>{adminKeySentTo}</strong>. Paste or type it below to activate <strong>{getTargetAdminOrg().targetOrgName}</strong>.
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void redeemAndFinishAdmin(adminKeyCode);
            }}
            style={{ display: 'grid', gap: 16 }}
          >
            {!useManualKey ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                <label className="gw-label" style={{ alignSelf: 'flex-start', marginBottom: 0 }}>
                  8-Character Access Key (Case-Sensitive)
                </label>
                <CodeSlots
                  value={adminKeyCode}
                  onChange={(next) => {
                    setAdminKeyCode(next);
                    if (slotStatus === 'error') setSlotStatus('idle');
                  }}
                  length={8}
                  charset="key"
                  status={slotStatus}
                  verifiedLabel="Admin Verified"
                  onComplete={(full) => void redeemAndFinishAdmin(full)}
                />
              </div>
            ) : (
              <div className="gw-field" style={{ marginBottom: 0 }}>
                <label className="gw-label">Existing Maintainer Passkey</label>
                <input
                  className="gw-input gw-mono"
                  type="text"
                  required
                  placeholder="e.g., RNSIT-NSS-2026"
                  value={adminKeyCode}
                  onChange={(e) => {
                    setAdminKeyCode(e.target.value);
                    if (slotStatus === 'error') setSlotStatus('idle');
                  }}
                />
              </div>
            )}

            {(saving || sendingKey) && (
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <LatticeLoader label={saving ? 'Verifying admin key...' : 'Sending new key...'} />
              </div>
            )}

            <button
              type="submit"
              className="gw-btn primary full"
              disabled={saving || sendingKey || slotStatus === 'verified'}
            >
              {slotStatus === 'verified' ? 'Verified' : saving ? 'Verifying...' : 'Verify & Open Dashboard'}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="gw-btn sm secondary"
                disabled={sendingKey || saving}
                onClick={() => void dispatchAdminKeyEmail()}
              >
                Resend Key
              </button>
              <button
                type="button"
                className="gw-btn sm"
                disabled={saving}
                onClick={() => {
                  setUseManualKey((v) => !v);
                  setAdminKeyCode('');
                  setSlotStatus('idle');
                  setError(null);
                }}
              >
                {useManualKey ? 'Use 8-Slot Key' : 'Have a Passkey?'}
              </button>
              <button
                type="button"
                className="gw-btn sm"
                disabled={saving}
                onClick={() => {
                  setAdminKeyStep(false);
                  setError(null);
                }}
              >
                {'\u2190'} Edit Details
              </button>
            </div>
          </form>

          {error && <div className="gw-alert danger" style={{ marginTop: 14 }}>{error}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="gw-auth-wrap">
      <div className="gw-auth-card">
        <div style={{ fontFamily: 'var(--display)', fontWeight: 800, fontSize: 18, marginBottom: 4 }}>
          {t(lang, 'profile.title')}
        </div>
        <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: 18 }}>
          {role === 'ngo_admin'
            ? 'Enter your coordinator details. We will email an 8-character access key to verify your account.'
            : "Verify your organization membership using your group's Join Code."}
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
              style={{ padding: 12, borderRadius: 10, background: 'rgba(27,67,50,0.06)', display: 'grid', gap: 10 }}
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

              <div style={{ fontSize: 11.5, color: 'var(--ink-tertiary)', lineHeight: 1.45 }}>
                Next step: we will email a one-time 8-character key (letters, numbers & symbols) to your Gmail.
              </div>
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

          {sendingKey && (
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
              <LatticeLoader label="Sending 8-character admin key..." />
            </div>
          )}

          <button className="gw-btn primary full" type="submit" disabled={saving || sendingKey}>
            {role === 'ngo_admin'
              ? sendingKey
                ? 'Sending Admin Key...'
                : 'Send Admin Key to Gmail'
              : saving
                ? t(lang, 'profile.saving')
                : t(lang, 'profile.save_continue')}
          </button>
        </form>

        {error && <div className="gw-alert danger">{error}</div>}
      </div>
    </div>
  );
}