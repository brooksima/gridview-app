import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { Company, Profile } from '../lib/types';
import { BASE, WEBSITE_URL } from '../lib/base';
import { getSun, setSun } from '../lib/prefs';
import { pushSupported, currentSubscription, enablePush, disablePush, needsHomeScreen } from '../lib/push';

const SUPPORT_EMAIL = 'matt@gridviewuasservices.com';

export default function AccountView({ profile, companies, onClose }: { profile: Profile; companies: Company[]; onClose: () => void }) {
  const [sun, setSunState] = useState(getSun());
  const [push, setPush] = useState<boolean | null>(null);
  const [pushMsg, setPushMsg] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const co = companies.find((c) => c.id === profile.company_id);
  const isOwner = profile.role === 'owner';

  useEffect(() => { currentSubscription().then((s) => setPush(Boolean(s))).catch(() => setPush(false)); }, []);

  const togglePush = async () => {
    setPushMsg(''); setBusy(true);
    try {
      if (push) { await disablePush(); setPush(false); }
      else { const e = await enablePush(); if (e) setPushMsg(e); else { setPush(true); setPushMsg('Notifications are on for this device.'); } }
    } finally { setBusy(false); }
  };

  const del = async () => {
    setErr(''); setBusy(true);
    const { error } = await supabase.rpc('delete_my_account');
    if (error) { setErr(error.message); setBusy(false); return; }
    await disablePush().catch(() => {});
    await supabase.auth.signOut({ scope: 'local' });
    localStorage.removeItem('gv_sun_mode');
    window.location.replace(BASE + '?deleted=1');
  };

  return <div className="ovl" role="dialog" aria-label="Account">
    <div className="mbar"><button className="back" onClick={onClose}>‹ Back</button><b className="mtitle">Account</b></div>
    <div className="mwrap">
      <div className="card acct">
        <div className="acav" aria-hidden>{(profile.full_name || profile.email).split(/\s+/).map((s) => s[0]).slice(0, 2).join('').toUpperCase()}</div>
        <div><b>{profile.full_name || 'No name'}</b><small>{profile.email}</small>
          <span className="role">{profile.role}{co ? ' · ' + co.name : ''}</span></div>
      </div>

      <div className="lbl">Display</div>
      <button className="setrow" role="switch" aria-checked={sun} onClick={() => { setSun(!sun); setSunState(!sun); }}>
        <span><b>☀️ Bright sun mode</b><small>Light, high-contrast screens that are easier to read outdoors.</small></span>
        <i className={'sw' + (sun ? ' on' : '')} /></button>

      <div className="lbl">Notifications</div>
      {pushSupported()
        ? <button className="setrow" role="switch" aria-checked={Boolean(push)} disabled={busy || push === null} onClick={togglePush}>
          <span><b>🔔 New inspection alerts</b><small>{profile.role === 'customer' ? 'Get notified when new inspection photos are posted for your company.' : 'Get notified when new photos are posted and when someone requests access.'}</small></span>
          <i className={'sw' + (push ? ' on' : '')} /></button>
        : <p className="sub">{needsHomeScreen() ? 'On iPhone, add GridView to your Home Screen to turn on notifications.' : 'Notifications are not available in this browser.'}</p>}
      {pushMsg && <p className="sub" role="status">{pushMsg}</p>}

      <div className="lbl">Help &amp; legal</div>
      <a className="setrow lnkrow" href={BASE + 'support/'}><span><b>Support</b><small>Help, contact and common questions</small></span><i className="chev">›</i></a>
      <a className="setrow lnkrow" href={BASE + 'privacy/'}><span><b>Privacy policy</b><small>What GridView collects and why</small></span><i className="chev">›</i></a>
      <a className="setrow lnkrow" href={BASE + 'terms/'}><span><b>Terms of use</b></span><i className="chev">›</i></a>
      <a className="setrow lnkrow" href={WEBSITE_URL}><span><b>GridView website</b></span><i className="chev">›</i></a>
      <a className="setrow lnkrow" href={'mailto:' + SUPPORT_EMAIL + '?subject=GridView%20app%20help'}><span><b>Email us</b><small>{SUPPORT_EMAIL}</small></span><i className="chev">›</i></a>

      <button className="ab line" style={{ marginTop: 18 }} onClick={() => supabase.auth.signOut()}>Sign out</button>

      <div className="lbl" style={{ marginTop: 26 }}>Delete account</div>
      {isOwner
        ? <p className="sub">This is the GridView business owner account, so it can't be deleted from the app.</p>
        : !confirmDel
          ? <><p className="sub">Permanently delete your GridView login and personal details. Inspection photos belong to your company and are not deleted.</p>
            <button className="ab danger" onClick={() => setConfirmDel(true)}>Delete my account</button></>
          : <div className="card delbox">
            <b>Delete your account for good?</b>
            <p>Your login, name, phone and email are removed right away and you'll be signed out. This can't be undone. To use GridView again you'd need to request access again.</p>
            <label htmlFor="delc">Type DELETE to confirm</label>
            <input id="delc" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" autoComplete="off" />
            {err && <div className="aerr">{err}</div>}
            <button className="ab danger" disabled={busy || typed.trim().toUpperCase() !== 'DELETE'} onClick={del}>{busy ? 'Deleting…' : 'Permanently delete'}</button>
            <button className="ab line" onClick={() => { setConfirmDel(false); setTyped(''); }}>Cancel</button>
          </div>}
      <p className="sub ver">GridView UAS Services L.L.C. · Temperance, MI</p>
    </div>
  </div>;
}
