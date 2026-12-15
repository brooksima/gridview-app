import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { Company, Profile } from '../lib/types';
import { buildExport, toCsv, toXlsx, download } from '../lib/inventory';

export default function InventoryExport({ profile, companies, onClose }: { profile: Profile; companies: Company[]; onClose: () => void }) {
  const fixed = profile.role === 'customer' || (profile.role === 'pilot' && profile.company_id) ? profile.company_id : null;
  const [co, setCo] = useState<string>(fixed ?? '');
  const [onlyConfirmed, setOnly] = useState(profile.role === 'customer');
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [counts, setCounts] = useState<{ total: number; confirmed: number } | null>(null);

  useEffect(() => {
    let q = supabase.from('inventory_poles').select('status');
    if (co) q = q.eq('company_id', co);
    q.then(({ data }) => setCounts({ total: data?.length ?? 0, confirmed: (data ?? []).filter((d) => d.status === 'confirmed').length }));
  }, [co]);

  const name = () => {
    const c = companies.find((x) => x.id === co)?.name ?? 'All utilities';
    return 'GridView_Inventory_' + c.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_' + new Date().toLocaleDateString('en-CA', { timeZone: 'America/Detroit' });
  };
  const go = async (kind: 'csv' | 'xlsx') => {
    setBusy(kind); setErr(''); setMsg('');
    try {
      const x = await buildExport(supabase, companies, { companyId: co || null, onlyConfirmed });
      if (!x.count) { setErr(onlyConfirmed ? 'No confirmed poles yet. Turn off "Only confirmed poles" to include ones still being checked.' : 'No inventory poles yet.'); return; }
      if (kind === 'csv') await download(new Blob([toCsv(x.H.poles, x.poleRows)], { type: 'text/csv;charset=utf-8' }), name() + '.csv');
      else await download(await toXlsx(x), name() + '.xlsx');
      setMsg('Downloaded ' + x.count + ' pole' + (x.count === 1 ? '' : 's') + '. Photo links in the file work for 7 days.');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };

  return <div className="ovl" role="dialog" aria-label="Inventory export">
    <div className="mbar"><button className="back" onClick={onClose}>‹ Back</button><b className="mtitle">Inventory export</b></div>
    <div className="mwrap">
      <p className="sub">A spreadsheet of every pole: GPS, RUS units, wire type, splices, who confirmed it, and photo links.</p>
      {!fixed && <><div className="lbl">Utility</div>
        <select className="fsel ivsel" value={co} onChange={(e) => setCo(e.target.value)} aria-label="Utility">
          <option value="">All utilities</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></>}
      <button className="setrow" role="switch" aria-checked={onlyConfirmed} onClick={() => setOnly(!onlyConfirmed)}>
        <span><b>Only confirmed poles</b><small>Leave out poles the crew hasn't finished checking.</small></span><i className={'sw' + (onlyConfirmed ? ' on' : '')} /></button>
      {counts && <p className="sub" style={{ marginTop: 10 }}><b>{counts.total}</b> pole{counts.total === 1 ? '' : 's'} with inventory · <b>{counts.confirmed}</b> confirmed</p>}
      <div className="btns">
        <button className="btn p" disabled={!!busy} onClick={() => go('xlsx')}>{busy === 'xlsx' ? 'Building…' : '⬇ Excel (.xlsx)'}</button>
        <button className="btn s" disabled={!!busy} onClick={() => go('csv')}>{busy === 'csv' ? 'Building…' : '⬇ CSV'}</button>
      </div>
      {err && <div className="aerr" role="alert">{err}</div>}
      {msg && <div className="okmsg" role="status">{msg}</div>}
      <p className="sub" style={{ marginTop: 14 }}>Wire size is not included: it can't be measured reliably from photos.</p>
    </div>
  </div>;
}
