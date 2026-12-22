import { LOGO } from './lib/base';
import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, configured } from './lib/supabase';
import type { Company, Profile } from './lib/types';
import { getSun, setSun } from './lib/prefs';
import AuthScreens, { SENT_KEY } from './components/AuthScreens';
import MapView from './components/MapView';
import UploadView from './components/UploadView';
import AccessRequests from './components/AccessRequests';
import MyUploads from './components/MyUploads';
import AccountView from './components/AccountView';
import InventoryExport from './components/InventoryExport';
import AiSettingsView from './components/AiSettings';
import NavDrawer, { TopHeader, type WorkspaceSection } from './components/NavDrawer';
import { startQueue } from './lib/queue';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileErr, setProfileErr] = useState('');
  const [companies, setCompanies] = useState<Company[]>([]);
  const [recovery, setRecovery] = useState(false);
  const [acct, setAcct] = useState(false);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((ev, s) => {
      if (ev === 'PASSWORD_RECOVERY') setRecovery(true);
      setSession(s);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const loadCompanies = useCallback(async () => {
    const { data } = await supabase.from('companies').select('id,name').order('name');
    setCompanies(data ?? []);
  }, []);

  const loadProfile = useCallback(async () => {
    if (!session) { setProfile(null); return; }
    const { data, error } = await supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (error) setProfileErr(error.message);
    setProfile(data as Profile | null);
  }, [session]);

  useEffect(() => { loadProfile(); loadCompanies(); }, [loadProfile, loadCompanies]);

  if (!configured) {
    return <div className="app"><div className="auth on"><div className="ascr on"><div className="wlogo"><img src={LOGO} alt="GridView" /></div>
      <div className="aerr">App not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env (see README).</div></div></div></div>;
  }
  if (!ready) return <div className="app"><div className="spin">Loading GridView…</div></div>;

  if (recovery && session) return <div className="app"><NewPassword onDone={() => setRecovery(false)} /></div>;

  if (!session || sessionStorage.getItem(SENT_KEY)) return <div className="app"><AuthScreens /></div>;

  if (!profile) {
    return <div className="app"><div className="auth on"><div className="ascr on">
      <div className="wlogo"><img src={LOGO} alt="GridView" /></div>
      <p className="pendT">{profileErr || 'Loading your account…'}</p>
      <button className="ab line" onClick={() => supabase.auth.signOut()}>Sign out</button></div></div></div>;
  }
  if (profile.status !== 'approved') {
    const denied = profile.status === 'denied';
    if (acct) return <div className="app"><AccountView profile={profile} companies={companies} onClose={() => setAcct(false)} /></div>;
    return <div className="app"><div className="auth on"><div className="ascr on">
      <div className="wlogo" style={{ marginTop: 12 }}><img src={LOGO} alt="GridView" /></div>
      <h2 style={{ textAlign: 'center', fontSize: 22, marginTop: 8 }}>{denied ? 'Access not approved' : 'Awaiting approval'}</h2>
      <p className="pendT">{denied
        ? <>Your request for GridView access was not approved. If you think this is a mistake, contact <a className="lnk" href="mailto:matt@gridviewuasservices.com">matt@gridviewuasservices.com</a>.</>
        : <>Thanks, {profile.full_name || profile.email}. GridView will review your request and email you once you're approved.</>}</p>
      {!denied && <button className="ab line" onClick={loadProfile}>Check again</button>}
      <button className="ab line" onClick={() => supabase.auth.signOut()}>Sign out</button>
      <button className="lnkbtn" onClick={() => setAcct(true)}>Account, privacy &amp; delete account</button>
    </div></div></div>;
  }
  const myCompanies = profile.role === 'pilot' && profile.company_id ? companies.filter((c) => c.id === profile.company_id) : companies;
  return <Main profile={profile} companies={myCompanies} reloadCompanies={loadCompanies} />;
}

function NewPassword({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  return <div className="auth on"><form className="ascr on" onSubmit={async (e) => {
    e.preventDefault(); setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false); if (error) setErr(error.message); else onDone();
  }}>
    <div className="ahl"><img src={LOGO} alt="" /><div><h2>Set new password</h2></div></div>
    <div className="fld"><label>New password</label><input type="password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></div>
    {err && <div className="aerr">{err}</div>}
    <button className="ab gold" disabled={busy}>Save password</button>
  </form></div>;
}

function Main({ profile, companies, reloadCompanies }: { profile: Profile; companies: Company[]; reloadCompanies: () => void }) {
  const staff = profile.role !== 'customer';
  const [section, setSection] = useState<WorkspaceSection>('map');
  const [menuOpen, setMenuOpen] = useState(false);
  const [sun, setSunS] = useState(getSun());
  const [requests, setRequests] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [mapKey, setMapKey] = useState(0);
  const [uploads, setUploads] = useState<string[] | null>(null);
  const [acct, setAcct] = useState(false);
  const [invExport, setInvExport] = useState(false);
  const [aiSet, setAiSet] = useState(false);

  useEffect(() => { if (staff) startQueue(); }, [staff]);
  const myCo = companies.find((c) => c.id === profile.company_id);

  useEffect(() => {
    if (profile.role !== 'owner') return;
    supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('status', 'pending')
      .then(({ count }) => setPendingCount(count ?? 0));
  }, [profile.role, requests]);

  const toggleSun = () => { const next = !sun; setSun(next); setSunS(next); };
  const handleSelectSection = (s: WorkspaceSection) => {
    if (s === 'upload' && !staff) { setSection('map'); return; }
    setSection(s);
  };

  return (
    <div className="app">
      <TopHeader
        section={section}
        onSelectSection={handleSelectSection}
        onOpenMenu={() => setMenuOpen(true)}
        sun={sun}
        onToggleSun={toggleSun}
        profile={profile}
        companyName={myCo?.name}
        pendingCount={pendingCount}
        onOpenAccount={() => setAcct(true)}
      />
      <NavDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        section={section}
        onSelectSection={handleSelectSection}
        profile={profile}
        companyName={myCo?.name}
        pendingCount={pendingCount}
        onOpenRequests={() => setRequests(true)}
        onOpenBulkUploads={() => setUploads([])}
        onOpenInvExport={() => setInvExport(true)}
        onOpenAiSettings={() => setAiSet(true)}
        onOpenAccount={() => setAcct(true)}
        onSignOut={() => supabase.auth.signOut()}
      />
      <div className="view on">
        {section === 'upload' && staff ? (
          <UploadView
            profile={profile}
            companies={companies}
            onUploaded={() => setMapKey((k) => k + 1)}
            onFixBatch={(ids) => setUploads(ids)}
          />
        ) : (
          <MapView
            key={mapKey}
            profile={profile}
            companies={companies}
            section={section}
            onSelectSection={handleSelectSection}
            onOpenInvExport={() => setInvExport(true)}
          />
        )}
      </div>
      {uploads && <MyUploads profile={profile} companies={companies} preselect={uploads} onClose={() => setUploads(null)} onChanged={() => setMapKey((k) => k + 1)} />}
      {acct && <AccountView profile={profile} companies={companies} onClose={() => setAcct(false)} />}
      {invExport && <InventoryExport profile={profile} companies={companies} onClose={() => setInvExport(false)} />}
      {aiSet && <AiSettingsView companies={companies} onClose={() => setAiSet(false)} />}
      {requests && <AccessRequests companies={companies} reloadCompanies={reloadCompanies} onClose={() => setRequests(false)} />}
    </div>
  );
}
