import { type FormEvent, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { t, useLang } from '../lib/i18n';

interface ProfileSetupProps {
    userId: string;
    defaultName: string;
    onDone: (profile: { name: string; role: string; org_or_usn: string }) => void;
}

export default function ProfileSetup({ userId, defaultName, onDone }: ProfileSetupProps) {
    const lang = useLang();
    const [name, setName] = useState(defaultName);
    const [role, setRole] = useState<'volunteer' | 'ngo_admin'>('volunteer');
    const [orgOrUsn, setOrgOrUsn] = useState('');
    const [phone, setPhone] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function handleSave(e: FormEvent) {
        e.preventDefault();
        setSaving(true);
        setError(null);
        try {
            const finalName = name.trim() || defaultName;
            const finalOrg = orgOrUsn.trim() || 'Independent';
            const { error: dbErr } = await supabase
                .from('users')
                .update({ name: finalName, role, org_or_usn: finalOrg, phone: phone.trim() || null })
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
                        <select className="gw-select" value={role} onChange={(e) => setRole(e.target.value as 'volunteer' | 'ngo_admin')}>
                            <option value="volunteer">{t(lang, 'auth.role_volunteer')}</option>
                            <option value="ngo_admin">{t(lang, 'auth.role_admin')}</option>
                        </select>
                    </div>

                    <div className="gw-field">
                        <label className="gw-label">{t(lang, 'auth.org_label')}</label>
                        <input
                            className="gw-input"
                            value={orgOrUsn}
                            onChange={(e) => setOrgOrUsn(e.target.value)}
                            placeholder={t(lang, 'auth.org_placeholder')}
                        />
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