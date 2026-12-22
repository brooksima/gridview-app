import { useEffect, useMemo, useRef, useState } from 'react';
import type { Company, Profile, Severity } from '../lib/types';
import { ISSUE_PRESETS, SEV_COLOR } from '../lib/types';
import { NETA_DESC, NETA_PICK } from '../lib/neta';
import { makeThumb, readMeta, fmtTime } from '../lib/media';
import { useTagValues } from '../lib/tags';
import { currentPosition } from '../lib/geo';
import { enqueue, subscribe, remove, clearDone, run, type QueueState } from '../lib/queue';
import { analyzeBatch, type BatchResult } from '../lib/batchCheck';
import { BatchAngles } from './AngleChecklist';

interface Item {
  key: string; file: File; thumb: Blob | null; thumbUrl: string | null;
  lat: number | null; lng: number | null; takenAt: Date | null; pitch: number | null; thermal: boolean;
  yaw: number | null; flightYaw: number | null;
  fromPhone: boolean; gpsSource: 'photo' | 'phone' | 'none';
}

const fmtMB = (b: number) => (b / 1048576).toFixed(b > 104857600 ? 0 : 1) + ' MB';

export default function UploadView({ profile, companies, onUploaded, onFixBatch }: { profile: Profile; companies: Company[]; onUploaded: () => void; onFixBatch: (ids: string[]) => void }) {
  // a pilot tied to one company (e.g. the App Review demo login) can only upload to that company
  const allowed = profile.role === 'pilot' && profile.company_id ? companies.filter((c) => c.id === profile.company_id) : companies;
  const [company, setCompany] = useState(allowed.length === 1 ? allowed[0].id : '');
  const [territory, setTerritory] = useState(''); const [circuit, setCircuit] = useState('');
  const [issue, setIssue] = useState(''); const [severity, setSeverity] = useState<Severity>('none');
  const [items, setItems] = useState<Item[]>([]);
  const [reading, setReading] = useState(0);
  const [coErr, setCoErr] = useState(false);
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState<QueueState | null>(null);
  const tagVals = useTagValues(company);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items); itemsRef.current = items;
  const lastDone = useRef(0);
  // angle check (0/90/180/270/nadir/thermal per pole) for the photos about to be uploaded, and for the last uploaded batch
  const [check, setCheck] = useState<BatchResult | null>(null);
  const [lastCheck, setLastCheck] = useState<BatchResult | null>(null);
  const checkSeq = useRef(0);
  useEffect(() => {
    if (!items.length || reading > 0) { if (!items.length) setCheck(null); return; }
    const seq = ++checkSeq.current;
    analyzeBatch(company || null, items).then((r) => { if (seq === checkSeq.current) setCheck(r); }).catch(() => {});
  }, [items, company, reading]);

  useEffect(() => { if (!company && allowed.length === 1) setCompany(allowed[0].id); }, [allowed, company]);
  useEffect(() => subscribe(setQ), []);
  useEffect(() => () => itemsRef.current.forEach((i) => i.thumbUrl && URL.revokeObjectURL(i.thumbUrl)), []);
  // refresh the map when uploads finish
  useEffect(() => {
    if (!q) return;
    if (q.doneIds.length > lastDone.current && !q.running) { lastDone.current = q.doneIds.length; onUploaded(); }
  }, [q, onUploaded]);

  const addFiles = async (files: FileList | null, fromPhone = false) => {
    if (!files?.length) return;
    const list = Array.from(files);
    setReading((r) => r + list.length); setMsg(''); setLastCheck(null);
    // photos taken with the phone camera: tag them with where the phone is right now
    const here = fromPhone ? await currentPosition() : null;
    for (const file of list) {
      const [meta, thumb] = await Promise.all([readMeta(file), makeThumb(file)]);
      let lat = meta.lat, lng = meta.lng, gpsSource: Item['gpsSource'] = lat != null ? 'photo' : 'none';
      if (lat == null && here) { lat = here.lat; lng = here.lng; gpsSource = 'phone'; }
      const it: Item = { key: crypto.randomUUID(), file, thumb, thumbUrl: thumb ? URL.createObjectURL(thumb) : null,
        lat, lng, takenAt: meta.takenAt ?? (fromPhone ? new Date() : null), pitch: meta.pitch, thermal: meta.thermal, yaw: meta.yaw, flightYaw: meta.flightYaw, fromPhone, gpsSource };
      setItems((prev) => [...prev, it]); setReading((r) => r - 1);
    }
  };

  const start = async () => {
    if (!company) { setCoErr(true); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (!items.length) return;
    clearDone(); lastDone.current = 0;
    const ac = await analyzeBatch(company, items).catch(() => null);
    const slotFor = (k: string) => ac?.slots[k] ?? null;
    await enqueue(items.map((it) => ({
      id: crypto.randomUUID(), file: it.file, name: it.file.name || 'photo.jpg', type: it.file.type || 'image/jpeg', thumb: it.thumb,
      row: { company_id: company, territory: territory.trim() || null, circuit: circuit.trim() || null, issue: issue.trim() || null,
        severity, lat: it.lat, lng: it.lng, taken_at: it.takenAt?.toISOString() ?? null, gimbal_pitch: it.pitch, is_thermal: it.thermal, pilot_id: profile.id,
        gimbal_yaw: it.yaw, flight_yaw: it.flightYaw, angle_slot: slotFor(it.key), angle_source: slotFor(it.key) ? 'auto' : null },
      addedAt: Date.now(), attempts: 0,
    })));
    items.forEach((i) => i.thumbUrl && URL.revokeObjectURL(i.thumbUrl));
    setItems([]); setCheck(null); setLastCheck(ac);
    setMsg(navigator.onLine ? '' : 'No signal right now. Your photos are saved on this device and will upload automatically when you are back online.');
  };

  const stats = useMemo(() => ({
    total: items.length,
    noGps: items.filter((i) => i.lat == null).length,
    phoneGps: items.filter((i) => i.gpsSource === 'phone').length,
  }), [items]);

  const queue = q?.items ?? [];
  const qBytes = queue.reduce((s, i) => s + i.size, 0);
  const qSent = queue.reduce((s, i) => s + i.size * i.progress, 0);
  const qPct = qBytes ? Math.round((qSent / qBytes) * 100) : 0;
  const done = q?.doneIds ?? [];

  const clear = () => { items.forEach((i) => i.thumbUrl && URL.revokeObjectURL(i.thumbUrl)); setItems([]); setMsg(''); };

  return <div className="page on"><div className="inner">
    <div className="capbar">
      <button className="capbtn" onClick={() => camRef.current?.click()} aria-label="Take a photo with the camera">
        <span className="ci" aria-hidden>📷</span><b>Take photo</b><small>Tags it with your location</small></button>
      <button className="capbtn alt" onClick={() => fileRef.current?.click()} aria-label="Add drone photos from this device">
        <span className="ci" aria-hidden>🖼️</span><b>Add photos</b><small>Drone photos or gallery</small></button>
    </div>
    <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addFiles(e.target.files, true); e.target.value = ''; }} />
    <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />

    {queue.length > 0 && <div className={'card qcard' + (q?.online ? '' : ' off')} role="status">
      <div className="pct"><b>{q?.online ? (q.running ? 'Uploading ' + qPct + '%' : 'Waiting to upload') : 'Waiting for signal'}</b>
        <span>{queue.length} photo{queue.length > 1 ? 's' : ''} · {fmtMB(qBytes)}</span></div>
      <div className="bar"><i style={{ width: qPct + '%' }} /></div>
      <div className="row"><span>{q?.online
        ? 'Saved on this phone until each photo is safely uploaded. You can keep working.'
        : 'No signal. Photos are saved on this phone and will send automatically when you are back in range.'}</span></div>
      {q?.online && !q.running && <button className="ab line" onClick={() => run()}>Retry now</button>}
      <details className="qlist"><summary>Show queue</summary>
        {queue.map((i) => <div key={i.id} className="qrow"><span className="qn">{i.name}</span>
          <span className="qs">{i.uploading ? Math.round(i.progress * 100) + '%' : i.error ? i.error : 'waiting'}</span>
          {!i.uploading && <button className="qx" onClick={() => { if (confirm('Remove this photo from the upload queue? It has not been uploaded.')) remove(i.id); }} aria-label={'Remove ' + i.name}>✕</button>}</div>)}
      </details>
    </div>}
    {queue.length === 0 && done.length > 0 && <div className="okmsg">{done.length} photo{done.length > 1 ? 's' : ''} uploaded.
      <button className="ab line" onClick={() => onFixBatch(done)}>Fix tags for this batch ({done.length})</button></div>}
    {items.length === 0 && lastCheck && <BatchAngles r={lastCheck} after />}

    <div className="lbl">Tag these photos</div>
    <div className={'fld' + (coErr && !company ? ' err' : '')}>
      <label htmlFor="uCo">Power company <i>*</i></label>
      <select id="uCo" required value={company} onChange={(e) => { setCompany(e.target.value); setCoErr(false); }} disabled={allowed.length === 1}>
        {allowed.length !== 1 && <option value="" disabled>Select power company</option>}
        {allowed.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <div className="emsg">Choose the power company before uploading.</div>
    </div>
    <div className="two">
      <div className="fld"><label htmlFor="uTerr">Territory <small>(optional)</small></label>
        <input id="uTerr" list="terrList" value={territory} onChange={(e) => setTerritory(e.target.value)} placeholder="e.g. Bedford Twp" autoComplete="off" />
        <datalist id="terrList">{tagVals.territory.map((v) => <option key={v} value={v} />)}</datalist></div>
      <div className="fld"><label htmlFor="uCir">Circuit <small>(optional)</small></label>
        <input id="uCir" list="cirList" value={circuit} onChange={(e) => setCircuit(e.target.value)} placeholder="e.g. Cir. 12" autoComplete="off" />
        <datalist id="cirList">{tagVals.circuit.map((v) => <option key={v} value={v} />)}</datalist></div>
    </div>
    <div className="lbl">Issue tag (optional, applies to this batch)</div>
    <div className="tags">
      <button className={'tg' + (!issue ? ' on' : '')} onClick={() => { setIssue(''); setSeverity('none'); }}>None</button>
      {ISSUE_PRESETS.map((p) => <button key={p.issue} className={'tg' + (issue === p.issue ? ' on' : '')}
        onClick={() => { setIssue(p.issue); setSeverity(p.severity); }}>{p.issue}</button>)}
    </div>
    <div className="two">
      <div className="fld"><label htmlFor="uIss">Issue <small>(free text)</small></label><input id="uIss" value={issue} onChange={(e) => setIssue(e.target.value)} placeholder="Describe issue" /></div>
      <div className="fld"><label htmlFor="uSev">NETA priority</label>
        <select id="uSev" value={severity} onChange={(e) => setSeverity(e.target.value as Severity)} style={{ color: severity === 'none' ? undefined : SEV_COLOR[severity] }}>
          {(['none', 'low', 'medium', 'high'] as Severity[]).map((k) => <option key={k} value={k}>{NETA_PICK[k]}</option>)}
        </select></div>
    </div>
    <p className="sub netadesc">{NETA_DESC[severity]}</p>

    <div className="lbl">Photos to upload {items.length > 0 && <a role="button" tabIndex={0} onClick={clear}>Clear</a>}</div>
    {items.length === 0 && reading === 0 && <p className="sub">Take a photo or add drone photos above. Each one is placed on the map using its GPS.</p>}
    {reading > 0 && <p className="sub" style={{ marginTop: 8 }}>Reading GPS from {reading} photo(s)…</p>}
    {items.length > 0 && <>
      <div className="cnt"><span>{stats.total}</span> photo{stats.total > 1 ? 's' : ''} ready</div>
      {stats.phoneGps > 0 && <div className="card note" style={{ marginBottom: 8 }}><span className="i">📍</span>
        <div><b>{stats.phoneGps} photo(s) tagged with your phone's location</b> because the picture itself had no GPS.</div></div>}
      {stats.noGps > 0 && <div className="card note w" style={{ marginBottom: 8 }}><span className="i">⚠️</span>
        <div><b>{stats.noGps} photo(s) have no GPS</b>. They'll upload but won't appear on the map. Turn on location for the drone or allow location for GridView.</div></div>}
      <div className="grid">
        {items.map((i) => <div key={i.key} title={i.file.name + '\n' + (i.takenAt ? fmtTime(i.takenAt.toISOString()) : 'No timestamp')}
          className={'th' + (i.lat == null ? ' ng' : '')}
          style={{ backgroundImage: i.thumbUrl ? 'url(' + i.thumbUrl + ')' : undefined }} />)}
      </div>
      {check && reading === 0 && <BatchAngles r={check} />}
    </>}
    {msg && !(msg.startsWith('No signal') && (q?.online || !queue.length)) && <div className="okmsg">{msg}</div>}
    <div style={{ height: 110 }} />
    {items.length > 0 && <button className="big" onClick={start}>{'Upload ' + items.length + ' photo' + (items.length > 1 ? 's' : '')}</button>}
  </div></div>;
}
