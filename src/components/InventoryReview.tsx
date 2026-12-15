import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, BUCKET } from '../lib/supabase';
import type { Photo, Profile } from '../lib/types';
import { DEMO_COMPANY_ID } from '../lib/types';
import type { Pole } from '../lib/poles';
import { isNadir } from '../lib/poles';
import { slotOf, INVENTORY_SLOTS, SLOT_LABEL } from '../lib/angles';
import {
  type InvItem, type InvPole, type RusUnit, WIRE_TYPES, UNIT_GROUPS, STATUS_LABEL,
  loadRusUnits, ensureInvPole, aiSuggest, poleLabel, confLabel, confClass, unitDesc, wireLabel,
} from '../lib/inventory';

type Props = {
  db: SupabaseClient; profile: Profile; pole: Pole; company: string; inv: InvPole | null; items: InvItem[];
  canEdit: boolean; demo?: boolean; onClose: () => void; onChanged: (pole: InvPole | null, items: InvItem[]) => void;
};

export default function InventoryReview({ db, pole, company, inv: inv0, items: items0, canEdit, demo = false, onClose, onChanged }: Props) {
  const [inv, setInv] = useState<InvPole | null>(inv0);
  const [items, setItems] = useState<InvItem[]>(items0);
  const [units, setUnits] = useState<RusUnit[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [picker, setPicker] = useState<{ itemId?: string } | null>(null);
  const [splicePick, setSplicePick] = useState(false);
  const [big, setBig] = useState<Photo | null>(null);
  // Only the pole's 0° and 180° photos carry the inventory (the AI looks at just these two views).
  const invPhotos = useMemo(() => pole.photos.filter((p) => { const s = slotOf(p); return !!s && INVENTORY_SLOTS.has(s); })
    .sort((a, b) => (slotOf(a) === '0' ? 0 : 1) - (slotOf(b) === '0' ? 0 : 1)), [pole]);
  const [cur, setCur] = useState<Photo>(invPhotos[0] ?? pole.main);

  useEffect(() => { loadRusUnits(db).then(setUnits).catch(() => {}); }, [db]);
  const unitBy = useMemo(() => new Map(units.map((u) => [u.code, u])), [units]);
  useEffect(() => {
    const paths = pole.photos.map((p) => p.thumb_path ?? p.storage_path);
    db.storage.from(BUCKET).createSignedUrls(paths, 3600).then(({ data }) => {
      if (data) setUrls(Object.fromEntries(data.filter((d) => d.path && d.signedUrl).map((d) => [d.path!, d.signedUrl as string])));
    });
  }, [db, pole]);
  const photoById = useMemo(() => new Map(pole.photos.map((p) => [p.id, p])), [pole]);
  const thumb = (p?: Photo | null) => (p ? urls[p.thumb_path ?? p.storage_path] : undefined);

  const publish = (np: InvPole | null, ni: InvItem[]) => { setInv(np); setItems(ni); onChanged(np, ni); };
  const reload = async (pid: string) => {
    const [{ data: p }, { data: its }] = await Promise.all([
      db.from('inventory_poles').select('*').eq('id', pid).maybeSingle(),
      db.from('inventory_items').select('*').eq('pole_id', pid).order('created_at'),
    ]);
    publish((p as InvPole) ?? null, (its ?? []) as InvItem[]);
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setErr(''); setMsg('');
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const ensure = async () => inv ?? (await ensureInvPole(pole));

  const getAi = () => run('ai', async () => {
    const p = await ensureInvPole(pole); // refreshes the pole's photo list, so newly tagged 0°/180° photos are included
    const r = await aiSuggest(p.id);
    await reload(p.id);
    setMsg(r.provider === 'mock' ? 'Demo suggestions added (free demo mode, no AI used).'
      : 'AI looked at ' + r.photos + ' photo' + (r.photos === 1 ? '' : 's') + ' (about $' + r.cost_usd.toFixed(4) + '). Check each item below.');
  });
  const setStatus = (it: InvItem, status: InvItem['status']) => run('i' + it.id, async () => {
    const { error } = await supabase.from('inventory_items').update({ status }).eq('id', it.id);
    if (error) throw new Error(error.message);
    await reload(it.pole_id);
  });
  const undo = (it: InvItem) => run('i' + it.id, async () => {
    const q = it.source === 'human' ? supabase.from('inventory_items').delete().eq('id', it.id)
      : supabase.from('inventory_items').update({ status: 'suggested', value: it.ai_value ?? it.value }).eq('id', it.id);
    const { error } = await q; if (error) throw new Error(error.message);
    await reload(it.pole_id);
  });
  const pickUnit = (code: string) => run('pick', async () => {
    const p = await ensure();
    const it = picker?.itemId ? items.find((x) => x.id === picker.itemId) : null;
    const { error } = it ? await supabase.from('inventory_items').update({ value: code, status: 'confirmed' }).eq('id', it.id)
      : await supabase.from('inventory_items').insert({ pole_id: p.id, company_id: p.company_id, kind: 'rus_unit', value: code });
    if (error) throw new Error(error.message);
    setPicker(null); await reload(p.id);
  });
  const setWire = (v: string) => run('wire', async () => {
    const p = await ensure();
    const w = items.find((x) => x.kind === 'wire' && x.status !== 'rejected');
    const { error } = w ? await supabase.from('inventory_items').update({ value: v, status: 'confirmed' }).eq('id', w.id)
      : await supabase.from('inventory_items').insert({ pole_id: p.id, company_id: p.company_id, kind: 'wire', value: v });
    if (error) throw new Error(error.message);
    await reload(p.id);
  });
  const addSplice = (ph: Photo) => run('splice', async () => {
    const p = await ensure();
    const { error } = await supabase.from('inventory_items').insert({ pole_id: p.id, company_id: p.company_id, kind: 'splice', value: 'Splice',
      photo_id: ph.id, lat: ph.lat ?? p.lat, lng: ph.lng ?? p.lng, note: ph.is_thermal ? 'Marked on thermal photo' : 'Marked on photo' });
    if (error) throw new Error(error.message);
    setSplicePick(false); await reload(p.id);
  });
  const confirmAll = () => run('all', async () => {
    const p = await ensure();
    const sug = items.filter((x) => x.status === 'suggested').map((x) => x.id);
    if (sug.length) { const { error } = await supabase.from('inventory_items').update({ status: 'confirmed' }).in('id', sug); if (error) throw new Error(error.message); }
    const { error } = await supabase.from('inventory_poles').update({ status: 'confirmed' }).eq('id', p.id);
    if (error) throw new Error(error.message);
    await reload(p.id); setMsg('Saved. This pole\'s inventory is confirmed.');
  });
  const reopen = () => run('all', async () => {
    if (!inv) return;
    const { error } = await supabase.from('inventory_poles').update({ status: 'suggested' }).eq('id', inv.id);
    if (error) throw new Error(error.message); await reload(inv.id);
  });

  const visible = (it: InvItem) => it.status !== 'rejected' && (canEdit || it.status === 'confirmed' || demo);
  const unitItems = items.filter((i) => i.kind === 'rus_unit' && visible(i));
  const rejectedUnits = items.filter((i) => i.kind === 'rus_unit' && i.status === 'rejected');
  const wire = items.find((i) => i.kind === 'wire' && i.status !== 'rejected');
  const splices = items.filter((i) => i.kind === 'splice' && visible(i));
  const waiting = items.filter((i) => i.status === 'suggested').length;
  const st = inv?.status ?? 'draft';
  const isDemoCo = pole.company_id === DEMO_COMPANY_ID;

  const ItemCard = ({ it, title, desc }: { it: InvItem; title: string; desc: string }) => {
    const ph = it.photo_id ? photoById.get(it.photo_id) : undefined;
    const b = busy === 'i' + it.id;
    return <div className={'ivi ' + it.status}>
      <div className="ivh">
        {ph && thumb(ph) ? <button className="ivt" onClick={() => setBig(ph)} aria-label="See photo"><img src={thumb(ph)} alt="" /></button> : null}
        <div className="ivm"><b>{title}</b>{desc && <small>{desc}</small>}
          <span className="ivtags">
            {it.status === 'confirmed' ? <i className="tg ok">✓ Confirmed</i> : <i className="tg sug">AI suggestion</i>}
            {it.ai_confidence != null && it.status !== 'confirmed' && <i className={'tg ' + confClass(it.ai_confidence)}>{confLabel(it.ai_confidence)} · {Math.round(it.ai_confidence * 100)}%</i>}
            {it.source === 'ai' && it.ai_value && it.ai_value !== it.value && <i className="tg">AI said {it.ai_value}</i>}
            {it.source === 'human' && <i className="tg">Added by crew</i>}
          </span>
          {it.note && it.kind === 'splice' && <small className="ivnote">{it.note}</small>}
        </div>
      </div>
      {canEdit && (it.status === 'suggested'
        ? <div className="ivb">
          <button className="yes" disabled={b} onClick={() => setStatus(it, 'confirmed')}>✓ Yes</button>
          {it.kind === 'rus_unit' && <button className="chg" disabled={b} onClick={() => setPicker({ itemId: it.id })}>✎ Change</button>}
          <button className="no" disabled={b} onClick={() => setStatus(it, 'rejected')}>✕ No</button>
        </div>
        : <div className="ivb sm">
          {it.kind === 'rus_unit' && <button className="chg" disabled={b} onClick={() => setPicker({ itemId: it.id })}>✎ Change</button>}
          <button className="chg" disabled={b} onClick={() => (it.source === 'human' ? undo(it) : setStatus(it, 'rejected'))}>{it.source === 'human' ? 'Remove' : '✕ Not there'}</button>
          {it.source === 'ai' && <button className="chg" disabled={b} onClick={() => undo(it)}>↺ Undo</button>}
        </div>)}
    </div>;
  };

  return <div className="ovl inv" role="dialog" aria-label="Pole inventory">
    <div className="mbar"><button className="back" onClick={onClose}>‹ Back</button><b className="mtitle">Pole inventory</b></div>
    <div className="mwrap ivwrap"><div className="ivgrid"><div className="ivleft">
      <div className="card ivhead">
        <div><b>{inv ? poleLabel(inv) : 'New pole'}</b><small>{company}{pole.photos[0]?.circuit ? ' · ' + pole.photos[0].circuit : ''}</small>
          <small>{pole.lat.toFixed(5)}, {pole.lng.toFixed(5)} · {pole.photos.length} photo{pole.photos.length === 1 ? '' : 's'}</small></div>
        <span className={'ivst ' + st}>{st === 'confirmed' ? '✓ ' : ''}{STATUS_LABEL[st]}</span>
      </div>
      <button className="ivprev" onClick={() => (splicePick ? addSplice(cur) : setBig(cur))} aria-label={splicePick ? 'Mark splice on this photo' : 'Open photo full screen'}>
        <Preview db={db} p={cur} thumb={thumb(cur)} />
        <span className="ptag">{viewLabel(cur)}</span><span className="ivzoom">⤢</span></button>
      <div className="strip ivstrip" aria-label="The pole's 0° and 180° photos">
        {invPhotos.map((p) => <button key={p.id} aria-pressed={p.id === cur.id} className={'th' + (p.id === cur.id ? ' on' : '') + (splicePick ? ' pick' : '')} onClick={() => (splicePick ? addSplice(p) : setCur(p))}
          title={viewLabel(p)}>
          {thumb(p) ? <img src={thumb(p)} alt="" loading="lazy" /> : null}<em>{SLOT_LABEL[slotOf(p)!]}</em></button>)}
      </div>
      {!invPhotos.length && <p className="ivpickmsg">No photo at this pole is tagged 0° or 180° yet. Close this, open the pole's side photos and use “Set angle”.</p>}
      {splicePick && <p className="ivpickmsg">Tap the photo that shows the splice. <button className="lnkbtn" onClick={() => setSplicePick(false)}>Cancel</button></p>}
      </div><div className="ivright">

      {canEdit && <>
        <button className="btn p ivai" disabled={!!busy || !invPhotos.length} onClick={getAi}>{busy === 'ai' ? 'Looking at the photos…' : items.some((i) => i.source === 'ai') ? '✨ Ask AI again' : '✨ Get AI suggestions'}</button>
        <p className="sub ivhelp">{isDemoCo ? 'Demo poles use free sample suggestions, no AI account needed.' : 'The AI suggests, you decide. Tap ✓ Yes, ✎ Change or ✕ No on each item.'}</p>
      </>}
      {demo && <p className="sub ivhelp">Sample inventory for the demo. On real jobs the AI suggests and the crew confirms each item.</p>}
      {err && <div className="aerr" role="alert">{err}</div>}
      {msg && <div className="okmsg" role="status">{msg}</div>}
      {!canEdit && !demo && waiting > 0 && <p className="sub">{waiting} item{waiting === 1 ? ' is' : 's are'} waiting for the crew to check.</p>}

      <div className="lbl">RUS units</div>
      {unitItems.length === 0 && <p className="sub">{canEdit ? 'No units yet. Get AI suggestions or add one.' : 'No units recorded yet.'}</p>}
      {unitItems.map((it) => <ItemCard key={it.id} it={it} title={it.value} desc={unitDesc(unitBy.get(it.value))} />)}
      {canEdit && <button className="ivadd" disabled={!!busy} onClick={() => setPicker({})}>＋ Add a unit</button>}
      {canEdit && rejectedUnits.length > 0 && <p className="sub ivrej">Removed: {rejectedUnits.map((r) => r.ai_value ?? r.value).join(', ')}</p>}

      <div className="lbl">Wire type <span>by color · no wire size</span></div>
      {canEdit ? <div className="ivwire">
        {WIRE_TYPES.map((w) => {
          const isVal = wire?.value === w.v, isAi = wire?.ai_value === w.v && wire?.source === 'ai';
          return <button key={w.v} disabled={!!busy} aria-pressed={isVal}
            className={(isVal ? (wire?.status === 'confirmed' ? 'on' : 'sug') : '')} onClick={() => setWire(w.v)}>
            <b>{w.label}</b><small>{w.hint}</small>
            {isAi && wire?.ai_confidence != null && <i className={'tg ' + confClass(wire.ai_confidence)}>AI {Math.round(wire.ai_confidence * 100)}%</i>}
            {isVal && wire?.status === 'confirmed' && <i className="tg ok">✓</i>}
          </button>;
        })}
      </div> : wire && visible(wire) ? <div className="ivi confirmed"><div className="ivh"><div className="ivm"><b>{wireLabel(wire.value)}</b>
        <span className="ivtags">{wire.status === 'confirmed' ? <i className="tg ok">✓ Confirmed</i> : <i className="tg sug">AI suggestion</i>}</span></div></div></div>
        : <p className="sub">Not recorded yet.</p>}
      {canEdit && wire && wire.status === 'suggested' && <p className="sub">AI thinks <b>{wireLabel(wire.value)}</b>. Tap it to confirm or pick another.</p>}

      <div className="lbl">Splices</div>
      {splices.length === 0 && <p className="sub">No splices recorded.</p>}
      {splices.map((it) => <ItemCard key={it.id} it={it} title={'Splice'} desc={(it.lat ?? pole.lat).toFixed(5) + ', ' + (it.lng ?? pole.lng).toFixed(5)} />)}
      {canEdit && <button className="ivadd" disabled={!!busy} onClick={() => setSplicePick(true)}>＋ Mark a splice</button>}

      {inv?.ai_notes && <p className="sub ivnotes">AI notes: {inv.ai_notes}</p>}
      {canEdit && <div className="ivfoot">
        {st !== 'confirmed'
          ? <button className="btn p" disabled={!!busy || !inv && items.length === 0} onClick={confirmAll}>{busy === 'all' ? 'Saving…' : waiting ? '✓ Confirm all ' + waiting + ' & save' : '✓ Save as confirmed'}</button>
          : <button className="btn s" disabled={!!busy} onClick={reopen}>Reopen for changes</button>}
      </div>}
    </div></div></div>

    {picker && <UnitPicker units={units} busy={busy === 'pick'} onPick={pickUnit} onClose={() => setPicker(null)}
      current={picker.itemId ? items.find((i) => i.id === picker.itemId)?.value : undefined} />}
    {big && <div className="ivbig" role="dialog" aria-label="Photo" onClick={() => setBig(null)}>
      <BigPhoto db={db} p={big} /><button className="x" aria-label="Close">✕</button></div>}
  </div>;
}

function Preview({ db, p, thumb }: { db: SupabaseClient; p: Photo; thumb?: string }) {
  const [u, setU] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => { let off = false; db.storage.from(BUCKET).createSignedUrl(p.storage_path, 3600).then(({ data }) => { if (!off && data) setU({ id: p.id, url: data.signedUrl }); }); return () => { off = true; }; }, [db, p]);
  const full = u?.id === p.id ? u.url : '';
  return <>{thumb && <img src={thumb} alt="" />}{full && <img src={full} alt="Inspection photo" className="hi" />}{!thumb && !full && <span className="spin">Loading photo…</span>}</>;
}

function BigPhoto({ db, p }: { db: SupabaseClient; p: Photo }) {
  const [u, setU] = useState('');
  useEffect(() => { db.storage.from(BUCKET).createSignedUrl(p.storage_path, 3600).then(({ data }) => setU(data?.signedUrl ?? '')); }, [db, p]);
  return u ? <img src={u} alt="Inspection photo" /> : <div className="spin">Loading photo…</div>;
}

function UnitPicker({ units, current, busy, onPick, onClose }: { units: RusUnit[]; current?: string; busy: boolean; onPick: (c: string) => void; onClose: () => void }) {
  const [q, setQ] = useState(''); const [g, setG] = useState('common');
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    const base = units.filter((u) => !u.is_guide);
    if (n) return base.filter((u) => u.code.toLowerCase().includes(n) || u.description.toLowerCase().includes(n)).slice(0, 80);
    const grp = UNIT_GROUPS.find((x) => x.k === g)!;
    return base.filter(grp.match);
  }, [units, q, g]);
  return <div className="ovl ivpick" role="dialog" aria-label="Pick a RUS unit">
    <div className="mbar"><button className="back" onClick={onClose}>‹ Back</button><b className="mtitle">{current ? 'Change ' + current : 'Add a RUS unit'}</b></div>
    <div className="mwrap">
      <div className="fld"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search code or words, e.g. C1.11 or guy" aria-label="Search units" /></div>
      {!q && <div className="chips ivchips">{UNIT_GROUPS.map((x) => <button key={x.k} className={'fsel' + (g === x.k ? ' act' : '')} onClick={() => setG(x.k)}>{x.label}</button>)}</div>}
      <div className="ivlist">
        {list.map((u) => <button key={u.code} disabled={busy} className={u.code === current ? 'on' : ''} onClick={() => onPick(u.code)}>
          <b>{u.code}</b><span>{unitDesc(u)}</span></button>)}
        {list.length === 0 && <p className="sub">No match. Try another word.</p>}
      </div>
      <p className="sub">Codes from USDA RUS Bulletin 1728F-804 (12.47/7.2 kV). For 24.9 kV lines (1728F-803) the same units carry a "V" in front, e.g. VC1.11.</p>
    </div>
  </div>;
}

function viewLabel(p: Photo) {
  const s = slotOf(p);
  return s === 'nadir' ? 'Top-down' : s === 'thermal' ? 'Thermal' : s ? SLOT_LABEL[s] + ' side' : p.is_thermal ? 'Thermal' : isNadir(p) ? 'Top-down' : 'Side view';
}
