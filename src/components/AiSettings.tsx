import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { Company } from '../lib/types';
import { DEMO_COMPANY_ID } from '../lib/types';
import { aiStatus, type AiSettings, type AiStatus } from '../lib/inventory';

const MODELS = [
  { v: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (recommended, low cost)' },
  { v: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite (cheapest)' },
  { v: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (smarter, ~3× cost)' },
];
const VOLTAGES = [
  { v: '12.47/7.2 kV', label: '12.47/7.2 kV (RUS 1728F-804 codes)' },
  { v: '24.9/14.4 kV', label: '24.9/14.4 kV (RUS 1728F-803 "V" codes)' },
  { v: '34.5/19.9 kV', label: '34.5/19.9 kV (REA 50-4 "Z" codes)' },
];
const usd = (n: number, d = 2) => '$' + n.toFixed(d);

export default function AiSettingsView({ companies, onClose }: { companies: Company[]; onClose: () => void }) {
  const [st, setSt] = useState<AiStatus | null>(null);
  const [s, setS] = useState<AiSettings | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const load = () => aiStatus().then((r) => { setSt(r); setS(r.settings ?? null); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const save = async (patch: Partial<AiSettings>) => {
    if (!s) return;
    const next = { ...s, ...patch }; setS(next); setBusy(true); setErr(''); setMsg('');
    const { error } = await supabase.from('ai_settings').update({
      enabled: next.enabled, provider: next.provider, model: next.model, monthly_photo_cap: next.monthly_photo_cap,
      monthly_budget_usd: next.monthly_budget_usd, max_photos_per_pole: next.max_photos_per_pole, enabled_company_ids: next.enabled_company_ids, company_voltage: next.company_voltage ?? {},
    }).eq('id', 1);
    setBusy(false);
    if (error) setErr(error.message); else { setMsg('Saved.'); load(); }
  };
  const toggleCo = (id: string) => s && save({ enabled_company_ids: s.enabled_company_ids.includes(id) ? s.enabled_company_ids.filter((x) => x !== id) : [...s.enabled_company_ids, id] });
  const per = st?.est_cost_per_photo ?? 0;

  return <div className="ovl" role="dialog" aria-label="AI inventory settings">
    <div className="mbar"><button className="back" onClick={onClose}>‹ Back</button><b className="mtitle">AI inventory settings</b></div>
    <div className="mwrap">
      {!s ? <p className="sub">{err || 'Loading…'}</p> : <>
        <button className="setrow" role="switch" aria-checked={s.enabled} disabled={busy} onClick={() => save({ enabled: !s.enabled })}>
          <span><b>🤖 AI suggestions</b><small>{s.enabled ? 'On. Crews can ask the AI to suggest units, wire type and splices.' : 'Off. Nothing is sent to the AI and nothing is charged.'}</small></span>
          <i className={'sw' + (s.enabled ? ' on' : '')} /></button>

        <div className="lbl">This month</div>
        <div className="card ivusage">
          <div><b>{st?.month?.photos ?? 0}</b><small>of {s.monthly_photo_cap} photos</small></div>
          <div><b>{usd(st?.month?.cost ?? 0)}</b><small>of {usd(Number(s.monthly_budget_usd))} budget</small></div>
          <div><b>{per ? usd(per, 4) : '—'}</b><small>est. per photo</small></div>
        </div>

        <div className="lbl">AI service</div>
        <select className="fsel ivsel" value={s.provider} disabled={busy} onChange={(e) => save({ provider: e.target.value as AiSettings['provider'] })} aria-label="AI service">
          <option value="mock">Demo mode (free sample suggestions, no AI)</option>
          <option value="gemini">Google Gemini</option>
        </select>
        {s.provider === 'gemini' && <>
          <select className="fsel ivsel" value={s.model} disabled={busy} onChange={(e) => save({ model: e.target.value })} aria-label="AI model">
            {MODELS.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}</select>
          <p className={'sub ' + (st?.key_configured ? 'okc' : 'warnc')}>{st?.key_configured ? '✓ Google AI key is set up.' : '⚠ Google AI key not set up yet, so AI runs will fail until it is added.'}</p>
        </>}

        <div className="lbl">Limits</div>
        <label className="fld ivnum"><span>Monthly photo limit</span>
          <input type="number" min={0} step={100} defaultValue={s.monthly_photo_cap} onBlur={(e) => save({ monthly_photo_cap: Math.max(0, Math.round(+e.target.value || 0)) })} /></label>
        <label className="fld ivnum"><span>Monthly budget (US dollars)</span>
          <input type="number" min={0} step={1} defaultValue={Number(s.monthly_budget_usd)} onBlur={(e) => save({ monthly_budget_usd: Math.max(0, +e.target.value || 0) })} /></label>
        <label className="fld ivnum"><span>Photos sent per pole (1–12)</span>
          <input type="number" min={1} max={12} defaultValue={s.max_photos_per_pole} onBlur={(e) => save({ max_photos_per_pole: Math.min(12, Math.max(1, Math.round(+e.target.value || 6))) })} /></label>
        <p className="sub">When a limit is reached, AI runs stop until next month or until you raise it.</p>

        <div className="lbl">Turned on for</div>
        {companies.filter((c) => c.id !== DEMO_COMPANY_ID).map((c) => <button key={c.id} className="setrow" role="switch" aria-checked={s.enabled_company_ids.includes(c.id)} disabled={busy} onClick={() => toggleCo(c.id)}>
          <span><b>{c.name}</b></span><i className={'sw' + (s.enabled_company_ids.includes(c.id) ? ' on' : '')} /></button>)}
        <div className="lbl">Line voltage by utility</div>
        {companies.filter((c) => c.id !== DEMO_COMPANY_ID).map((c) => <label key={c.id} className="fld ivnum"><span>{c.name}</span>
          <select className="fsel ivsel" value={s.company_voltage?.[c.id] ?? '12.47/7.2 kV'} disabled={busy} aria-label={'Line voltage for ' + c.name}
            onChange={(e) => save({ company_voltage: { ...(s.company_voltage ?? {}), [c.id]: e.target.value } })}>
            {VOLTAGES.map((v) => <option key={v.v} value={v.v}>{v.label}</option>)}</select></label>)}
        <p className="sub">Picks which RUS code list the AI chooses from for that utility's poles (underground riser and padmount units are always included).</p>
        <p className="sub">Demo poles always use free sample suggestions, so the App Store reviewer and demo users never cost anything.</p>
        {err && <div className="aerr" role="alert">{err}</div>}
        {msg && <div className="okmsg" role="status">{msg}</div>}
      </>}
    </div>
  </div>;
}
