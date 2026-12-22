import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, BUCKET } from '../lib/supabase';
import type { Photo, Profile } from '../lib/types';
import { DEMO_COMPANY_ID } from '../lib/types';
import type { Pole } from '../lib/poles';
import { isNadir } from '../lib/poles';
import { slotOf, INVENTORY_SLOTS, SLOT_LABEL } from '../lib/angles';
import {
  type InvItem, type InvPole, type InvAnchor, WIRE_TYPES, STATUS_LABEL,
  ensureInvPole, aiSuggest, poleLabel, confLabel, confClass, wireLabel, saveAnchor, deleteAnchor, toCallout,
} from '../lib/inventory';
import { partsFor, MATERIAL, type Part } from '../lib/rusComponents';
import Callouts, { CalloutLegend, LabelsToggle, useLabelsPref, type Callout } from './Callouts';
import PhotoLightbox from './PhotoLightbox';
import NetaDeltaReadout from './NetaDeltaReadout';
import { loadCatalog, unitLookup, guessBulletin, descOf, type CatUnit } from '../lib/rusCatalog';
import UnitPicker from './UnitPicker';

type Props = {
  db: SupabaseClient; profile: Profile; pole: Pole; company: string; inv: InvPole | null; items: InvItem[]; anchors?: InvAnchor[];
  canEdit: boolean; demo?: boolean; onClose: () => void; onChanged: (pole: InvPole | null, items: InvItem[], anchors?: InvAnchor[], refreshPhotos?: boolean) => void;
};

type Placing = { itemId: string; anchorId?: string; part?: Part; tempF?: number | null };
const THERMAL_PARTS: Part[] = [{ name: 'Insulator', letter: null }, { name: 'Arrester', letter: null }, { name: 'Transformer tank', letter: null }, { name: 'Cutout', letter: null }];

export default function InventoryReview({ db, profile, pole, company, inv: inv0, items: items0, anchors: anchors0 = [], canEdit, demo = false, onClose, onChanged }: Props) {
  const [inv, setInv] = useState<InvPole | null>(inv0);
  const [items, setItems] = useState<InvItem[]>(items0);
  const [anchors, setAnchors] = useState<InvAnchor[]>(anchors0);
  const [place, setPlace] = useState<Placing | null>(null); // label point being placed or moved
  const [lgPick, setLgPick] = useState<string[] | null>(null);
  const [partsOf, setPartsOf] = useState<string | null>(null); // item whose part chooser is open
  const [labels, setLabels] = useLabelsPref();
  const [units, setUnits] = useState<CatUnit[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const [picker, setPicker] = useState<{ itemId?: string } | null>(null);
  const [splicePick, setSplicePick] = useState(false);
  const [big, setBig] = useState<Photo | null>(null);
  // 0° and 180° photos carry RUS inventory; thermal photos carry °F temperature tags.
  const invPhotos = useMemo(() => pole.photos.filter((p) => { const s = slotOf(p); return !!s && INVENTORY_SLOTS.has(s); })
    .sort((a, b) => (slotOf(a) === '0' ? 0 : 1) - (slotOf(b) === '0' ? 0 : 1)), [pole]);
  const reviewPhotos = useMemo(() => {
    const th = pole.photos.filter((p) => p.is_thermal || slotOf(p) === 'thermal');
    return [...invPhotos, ...th];
  }, [pole, invPhotos]);
  const [cur, setCur] = useState<Photo>(invPhotos[0] ?? reviewPhotos[0] ?? pole.main);

  useEffect(() => { loadCatalog(db).then(setUnits).catch(() => {}); }, [db]);
  const poleBulletin = useMemo(() => guessBulletin(items.filter((i) => i.kind === 'rus_unit').map((i) => i.value)), [items]);
  const unitBy = useMemo(() => unitLookup(units, poleBulletin), [units, poleBulletin]);
  useEffect(() => {
    const paths = pole.photos.map((p) => p.thumb_path ?? p.storage_path);
    db.storage.from(BUCKET).createSignedUrls(paths, 3600).then(({ data }) => {
      if (data) setUrls(Object.fromEntries(data.filter((d) => d.path && d.signedUrl).map((d) => [d.path!, d.signedUrl as string])));
    });
  }, [db, pole]);
  const photoById = useMemo(() => new Map(pole.photos.map((p) => [p.id, p])), [pole]);
  const thumb = (p?: Photo | null) => (p ? urls[p.thumb_path ?? p.storage_path] : undefined);

  const publish = (np: InvPole | null, ni: InvItem[], na: InvAnchor[], refreshPhotos = false) => { setInv(np); setItems(ni); setAnchors(na); onChanged(np, ni, na, refreshPhotos); };
  const reload = async (pid: string, refreshPhotos = false) => {
    const [{ data: p }, { data: its }] = await Promise.all([
      db.from('inventory_poles').select('*').eq('id', pid).maybeSingle(),
      db.from('inventory_items').select('*').eq('pole_id', pid).order('created_at'),
    ]);
    const ni = (its ?? []) as InvItem[];
    const { data: an } = ni.length ? await db.from('inventory_anchors').select('*').in('item_id', ni.map((i) => i.id)) : { data: [] };
    publish((p as InvPole) ?? null, ni, (an ?? []) as InvAnchor[], refreshPhotos);
  };
  // Label points: the owner, or the pilot who uploaded that photo, may place or move them.
  const canPoint = (ph: Photo) => canEdit && (profile.role === 'owner' || ph.pilot_id === profile.id);
  const putPoint = (pl: Placing, ph: Photo, x: number, y: number) => run('pt', async () => {
    const a = await saveAnchor(db, { id: pl.anchorId, itemId: pl.itemId, photoId: ph.id, x, y, component: pl.part?.name ?? null, letter: pl.part?.letter ?? null, tempF: pl.tempF });
    const na = [...anchors.filter((z) => z.id !== a.id), a];
    setPlace(null); setMsg('Label point saved.'); setAnchors(na); onChanged(inv, items, na);
  });
  const dropPoint = (a: InvAnchor) => run('pt', async () => {
    await deleteAnchor(db, a.id);
    const na = anchors.filter((z) => z.id !== a.id); setAnchors(na); onChanged(inv, items, na);
  });
  const calloutsFor = (ph: Photo): Callout[] => {
    const byId = new Map(items.map((i) => [i.id, i]));
    return anchors.filter((a) => a.photo_id === ph.id).flatMap((a) => {
      const it = byId.get(a.item_id);
      if (!it || it.status === 'rejected' || !(canEdit || demo || it.status === 'confirmed')) return [];
      return [toCallout(a, it)];
    });
  };
  const moveOn = (ph: Photo) => (canPoint(ph) ? (id: string, x: number, y: number) => { const a = anchors.find((z) => z.id === id); if (a) putPoint({ itemId: a.item_id, anchorId: a.id, tempF: a.temp_f ?? undefined }, ph, x, y); } : undefined);
  const editTemp = (a: InvAnchor) => {
    const raw = window.prompt('Measured temperature (°F) for ' + (a.component || 'component'), a.temp_f != null ? String(a.temp_f) : '');
    if (raw == null) return;
    const num = Number(raw.trim());
    if (!Number.isFinite(num) || num < -60 || num > 1000) { setErr('Enter a valid temperature in °F (-60 to 1000).'); return; }
    void run('pt', async () => {
      const saved = await saveAnchor(db, { id: a.id, itemId: a.item_id, photoId: a.photo_id, x: a.x, y: a.y, tempF: Math.round(num * 10) / 10 });
      const na = [...anchors.filter((z) => z.id !== saved.id), saved];
      setMsg('Temperature updated.'); setAnchors(na); onChanged(inv, items, na);
    });
  };
  const placeOn = (ph: Photo) => (place && canPoint(ph) ? (x: number, y: number) => putPoint(place, ph, x, y) : undefined);
  const activeOn = (ph: Photo) => (place ? (place.anchorId ? [place.anchorId] : anchors.filter((a) => a.item_id === place.itemId && a.photo_id === ph.id).map((a) => a.id)) : null);
  const placeName = (pl: Placing | null) => { if (!pl) return ''; const it = items.find((i) => i.id === pl.itemId); const a = pl.anchorId ? anchors.find((z) => z.id === pl.anchorId) : null;
    const nm = pl.part?.name ?? a?.component ?? null; return (it ? (it.kind === 'rus_unit' ? it.value : it.kind === 'wire' ? 'wire' : it.kind === 'defect' ? it.value : 'splice') : '') + (nm ? ' · ' + nm : ''); };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setErr(''); setMsg('');
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const ensure = async () => inv ?? (await ensureInvPole(pole));

  const getAi = () => run('ai', async () => {
    const p = await ensureInvPole(pole); // refreshes the pole's photo list, so newly tagged 0°/180° photos are included
    const r = await aiSuggest(p.id);
    await reload(p.id, Boolean(r.auto_flagged));
    const defMsg = r.defects ? ' Flagged ' + r.defects + ' missing/damaged part' + (r.defects === 1 ? '' : 's') + (r.auto_flagged ? ' and updated the pole on the map.' : '.') : '';
    setMsg(r.kept_sample ? 'This demo pole keeps its sample labels (free demo mode, no AI used).' : r.provider === 'mock' ? 'Demo suggestions added (free demo mode, no AI used).'
      : 'AI looked at ' + r.photos + ' photo' + (r.photos === 1 ? '' : 's') + ' (about $' + r.cost_usd.toFixed(4) + ').' + (r.points ? ' It also pointed to ' + r.points + ' part' + (r.points === 1 ? '' : 's') + ' on the photos.' : '') + defMsg + ' Check each item below.');
  });
  const setStatus = (it: InvItem, status: InvItem['status']) => run('i' + it.id, async () => {
    const { error } = await supabase.from('inventory_items').update({ status }).eq('id', it.id);
    if (error) throw new Error(error.message);
    if (status === 'confirmed') await db.from('inventory_anchors').update({ status: 'confirmed' }).eq('item_id', it.id).eq('status', 'suggested');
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
    const ids = items.filter((x) => x.kind === 'rus_unit' && x.status !== 'rejected').map((x) => x.id);
    if (ids.length) await db.from('inventory_anchors').update({ status: 'confirmed' }).in('item_id', ids).eq('status', 'suggested');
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
  const defects = items.filter((i) => i.kind === 'defect' && visible(i)).sort((a, b) => ((a.defect_severity === 'high' ? 0 : 1) - (b.defect_severity === 'high' ? 0 : 1)));
  const waiting = items.filter((i) => i.status === 'suggested').length;
  const st = inv?.status ?? 'draft';
  const isDemoCo = pole.company_id === DEMO_COMPANY_ID;

  const ItemCard = ({ it, title, desc }: { it: InvItem; title: string; desc: string }) => {
    const ph = it.photo_id ? photoById.get(it.photo_id) : undefined;
    const b = busy === 'i' + it.id;
    const isDef = it.kind === 'defect';
    const defSev = isDef ? (it.defect_severity === 'high' ? 'high' : 'medium') : '';
    const condLabel = it.defect_condition ? it.defect_condition.charAt(0).toUpperCase() + it.defect_condition.slice(1) : 'Missing';
    return <div className={'ivi ' + it.status + (isDef ? ' defect sev-' + defSev : '')}>
      <div className="ivh">
        {ph && thumb(ph) ? <button className="ivt" onClick={() => setBig(ph)} aria-label="See photo"><img src={thumb(ph)} alt="" /></button> : null}
        <div className="ivm"><b>{title}</b>{desc && <small>{desc}</small>}
          <span className="ivtags">
            {isDef && <i className={'tg sev-' + defSev}>{defSev === 'high' ? 'HIGH' : 'MEDIUM'}</i>}
            {isDef && <i className="tg cond">{condLabel}</i>}
            {it.status === 'confirmed' ? <i className="tg ok">✓ Confirmed</i> : <i className="tg sug">AI suggestion</i>}
            {it.ai_confidence != null && it.status !== 'confirmed' && <i className={'tg ' + confClass(it.ai_confidence)}>{confLabel(it.ai_confidence)} · {Math.round(it.ai_confidence * 100)}%</i>}
            {it.source === 'ai' && it.ai_value && it.ai_value !== it.value && <i className="tg">AI said {it.ai_value}</i>}
            {it.source === 'human' && <i className="tg">Added by crew</i>}
          </span>
          {it.note && (it.kind === 'splice' || it.kind === 'defect') && <small className="ivnote">{it.note}</small>}
        </div>
      </div>
      {canPoint(cur) && it.status !== 'rejected' && (() => {
        const mine = anchors.filter((z) => z.item_id === it.id && z.photo_id === cur.id);
        const pb = busy === 'pt';
        const parts = cur.is_thermal ? THERMAL_PARTS : it.kind === 'defect' ? [] : partsFor(it.value, it.kind);
        const isMine = place?.itemId === it.id;
        return <div className="ivb sm ivpt">
          {mine.length > 0 && <div className="ivpts">{mine.map((a) => <div className="ivptrow" key={a.id}>
            <span className="ivptname">{a.temp_f != null ? '🌡' : '📍'} {(a.item_letter && MATERIAL[a.item_letter]) || a.component || 'Whole unit'}{a.temp_f != null && <em>{Number(a.temp_f).toFixed(1)}°F</em>}{a.item_letter && <em>{a.item_letter}</em>}{a.source === 'ai' && a.status === 'suggested' && <i className="tg sug">AI point</i>}</span>
            {place?.anchorId === a.id
              ? <><span className="ivpthint">Tap the new spot</span><button className="chg" onClick={() => setPlace(null)}>Cancel</button></>
              : <>{cur.is_thermal && <button className="chg" disabled={pb} onClick={() => editTemp(a)}>°F</button>}
                <button className="chg" disabled={pb} onClick={() => { setPlace({ itemId: it.id, anchorId: a.id, tempF: a.temp_f ?? undefined }); setLabels(true); }}>Move</button>
                <button className="chg" disabled={pb} onClick={() => dropPoint(a)}>Remove</button></>}
          </div>)}</div>}
          {isMine && !place?.anchorId
            ? <><span className="ivpthint">Tap the {place?.part?.name ?? 'part'} on the {viewLabel(cur)} photo</span><button className="chg" onClick={() => setPlace(null)}>Cancel</button></>
            : partsOf === it.id
              ? <div className="ivcomp" role="group" aria-label="Which part?">
                {parts.map((pt) => <button key={pt.name} className="chg" onClick={() => {
                  let tf: number | undefined;
                  if (cur.is_thermal) {
                    const raw = window.prompt('Measured temperature (°F) for ' + pt.name, '');
                    if (raw == null) return;
                    const num = Number(raw.trim());
                    if (!Number.isFinite(num) || num < -60 || num > 1000) { setErr('Enter a valid temperature in °F (-60 to 1000).'); return; }
                    tf = Math.round(num * 10) / 10;
                  }
                  setPlace({ itemId: it.id, part: pt, tempF: tf }); setPartsOf(null); setLabels(true);
                }}>{pt.name}{pt.letter ? ' (' + pt.letter + ')' : ''}</button>)}
                {it.kind === 'rus_unit' && <button className="chg" onClick={() => { setPlace({ itemId: it.id }); setPartsOf(null); setLabels(true); }}>Whole unit</button>}
                <button className="chg" onClick={() => setPartsOf(null)}>Cancel</button></div>
              : <button className="chg" disabled={pb} onClick={() => (parts.length ? setPartsOf(it.id) : (setPlace({ itemId: it.id }), setLabels(true)))}>📍 {mine.length ? 'Add another point' : 'Point to it on photo'}</button>}
        </div>;
      })()}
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
      <div className={'ivprev' + (place ? ' placing' : '')} role="button" tabIndex={0}
        onClick={() => (splicePick ? addSplice(cur) : place ? undefined : canPoint(cur) ? undefined : setBig(cur))}
        aria-label={splicePick ? 'Mark splice on this photo' : place ? 'Tap the part' : 'Photo'}>
        <div className="ivprev-in">
          <Preview db={db} p={cur} thumb={thumb(cur)} />
          {(labels || place) && <Callouts key={cur.id} callouts={calloutsFor(cur)} fit="contain" size="md" onMove={moveOn(cur)} onPlace={placeOn(cur)} active={place ? activeOn(cur) : lgPick} />}
        </div>
        <span className="ptag">{viewLabel(cur)}</span>
        {calloutsFor(cur).length > 0 && <LabelsToggle on={labels} set={setLabels} count={calloutsFor(cur).length} thermal={cur.is_thermal} />}
        <button className="ivzoom" onClick={(e) => { e.stopPropagation(); setBig(cur); }} aria-label="Open photo full screen">⤢</button></div>
      {cur.is_thermal && calloutsFor(cur).some((c) => c.temp_f != null) && <NetaDeltaReadout tags={calloutsFor(cur)} />}
      {labels && !place && calloutsFor(cur).length > 0 && <CalloutLegend className="ivlegend" callouts={calloutsFor(cur)} active={lgPick} onPick={setLgPick} />}
      {place && <p className="ivpickmsg">📍 Tap the <b>{placeName(place)}</b> on the photo. Use ⤢ for a bigger photo. <button className="lnkbtn" onClick={() => setPlace(null)}>Cancel</button></p>}
      <div className="strip ivstrip" aria-label="The pole's 0°, 180°, and thermal photos">
        {reviewPhotos.map((p) => <button key={p.id} aria-pressed={p.id === cur.id} className={'th' + (p.id === cur.id ? ' on' : '') + (splicePick ? ' pick' : '')} onClick={() => (splicePick ? addSplice(p) : setCur(p))}
          title={viewLabel(p)}>
          {thumb(p) ? <img src={thumb(p)} alt="" loading="lazy" /> : null}<em>{p.is_thermal || slotOf(p) === 'thermal' ? 'IR' : SLOT_LABEL[slotOf(p)!]}</em></button>)}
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

      {defects.length > 0 && <div className="ivdef-box" role="region" aria-label="Missing or detached parts">
        <div className="lbl ivdef-lbl">⚠ Missing / Detached Parts <span>{defects.length} flagged</span></div>
        {defects.map((it) => <ItemCard key={it.id} it={it} title={it.value} desc="" />)}
      </div>}

      <div className="lbl">RUS units</div>
      {unitItems.length === 0 && <p className="sub">{canEdit ? 'No units yet. Get AI suggestions or add one.' : 'No units recorded yet.'}</p>}
      {unitItems.map((it) => <ItemCard key={it.id} it={it} title={it.value} desc={descOf(unitBy.get(it.value))} />)}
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

    {picker && <UnitPicker units={units} defaultBulletin={poleBulletin} busy={busy === 'pick'} onPick={pickUnit} onClose={() => setPicker(null)}
      current={picker.itemId ? items.find((i) => i.id === picker.itemId)?.value : undefined} />}
    {big && <BigPhoto db={db} p={big} thumb={thumb(big)} callouts={calloutsFor(big)} onClose={() => setBig(null)}
      onMove={moveOn(big)} onPlace={placeOn(big)} active={activeOn(big)}
      hint={place && canPoint(big) ? 'Tap the ' + placeName(place) : canPoint(big) && calloutsFor(big).length ? 'Drag a dot to move a label point' : undefined} />}
  </div>;
}

function Preview({ db, p, thumb }: { db: SupabaseClient; p: Photo; thumb?: string }) {
  const [u, setU] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => { let off = false; db.storage.from(BUCKET).createSignedUrl(p.storage_path, 3600).then(({ data }) => { if (!off && data) setU({ id: p.id, url: data.signedUrl }); }); return () => { off = true; }; }, [db, p]);
  const full = u?.id === p.id ? u.url : '';
  return <>{thumb && <img src={thumb} alt="" />}{full && <img src={full} alt="Inspection photo" className="hi" />}{!thumb && !full && <span className="spin">Loading photo…</span>}</>;
}

function BigPhoto({ db, p, thumb, callouts, onClose, onMove, onPlace, active, hint }: { db: SupabaseClient; p: Photo; thumb?: string; callouts: Callout[]; onClose: () => void;
  onMove?: (id: string, x: number, y: number) => void; onPlace?: (x: number, y: number) => void; active?: string | string[] | null; hint?: string }) {
  const [u, setU] = useState('');
  useEffect(() => { db.storage.from(BUCKET).createSignedUrl(p.storage_path, 3600).then(({ data }) => setU(data?.signedUrl ?? '')); }, [db, p]);
  return <PhotoLightbox url={u || null} thumb={thumb} title={viewLabel(p)} callouts={callouts} thermal={p.is_thermal} onClose={onClose} onMove={onMove} onPlace={onPlace} active={active} hint={hint} />;
}

function viewLabel(p: Photo) {
  const s = slotOf(p);
  return s === 'nadir' ? 'Top-down' : s === 'thermal' ? 'Thermal' : s ? SLOT_LABEL[s] + ' side' : p.is_thermal ? 'Thermal' : isNadir(p) ? 'Top-down' : 'Side view';
}
