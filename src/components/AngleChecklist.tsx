import { SLOTS, SLOT_LABEL, missingText, type Checklist } from '../lib/angles';
import type { BatchResult } from '../lib/batchCheck';

/** ✓ / missing chip for each required shot: 0°, 90°, 180°, 270°, Nadir, Thermal. */
export default function AngleChecklist({ check }: { check: Checklist }) {
  return <div className="angchk" role="list" aria-label="Required photo angles">
    {SLOTS.map((s) => {
      const ok = check.have[s] > 0;
      return <span key={s} role="listitem" className={'ac ' + (ok ? 'ok' : 'miss')} data-slot={s}
        aria-label={SLOT_LABEL[s] + (ok ? ' done' : ' missing')}>
        <i aria-hidden>{ok ? '✓' : '✕'}</i><b>{SLOT_LABEL[s]}</b><small>{ok ? (check.have[s] > 1 ? check.have[s] + ' photos' : 'done') : 'missing'}</small>
      </span>;
    })}
  </div>;
}

/** Per-pole angle check for an upload batch (before upload, and kept on screen after it). */
export function BatchAngles({ r, after = false }: { r: BatchResult; after?: boolean }) {
  if (!r.poles.length) return null;
  const bad = r.poles.map((p, i) => ({ p, i })).filter(({ p }) => !p.check.complete);
  const good = r.poles.length - bad.length;
  return <div className={'card angcard' + (bad.length ? ' w' : ' good')} role="status" aria-live="polite">
    <div className="anghead">{bad.length
      ? <><span aria-hidden>⚠️</span> <b>{bad.length} of {r.poles.length} pole{r.poles.length > 1 ? 's' : ''} {bad.length > 1 ? 'are' : 'is'} missing angles</b></>
      : <><span aria-hidden>✅</span> <b>{r.poles.length > 1 ? 'All ' + r.poles.length + ' poles have' : 'This pole has'} every angle</b></>}</div>
    {!bad.length && <p className="angsub">0°, 90°, 180°, 270°, Nadir and Thermal are all covered{r.poles.some((p) => p.existing) ? ' (counting ' + r.poles.reduce((s, p) => s + p.existing, 0) + ' photos already uploaded here)' : ''}.</p>}
    {bad.length > 0 && <p className="angsub">{after ? 'If you are still at the site, reshoot the missing angles before you leave.' : 'Reshoot the missing angles before you leave the site. You can still upload now.'}</p>}
    {!r.checkedExisting && <p className="angsub">No signal, so this only counts the photos on this device, not ones already uploaded at these poles.</p>}
    {bad.map(({ p, i }) => <div key={i} className="angpole">
      <div className="angpt"><b>Pole {i + 1}</b> · {p.n} new photo{p.n > 1 ? 's' : ''}{p.existing ? ' + ' + p.existing + ' already uploaded' : ''} · missing <b className="warnc">{missingText(p.check)}</b></div>
      <AngleChecklist check={p.check} />
      {p.unknownNew > 0 && <small className="angunk">{p.unknownNew} photo{p.unknownNew > 1 ? 's have' : ' has'} no direction data. You can set the angle on the map after upload.</small>}
    </div>)}
    {bad.length > 0 && good > 0 && <p className="angsub okc">✓ {good} other pole{good > 1 ? 's have' : ' has'} every angle.</p>}
  </div>;
}
