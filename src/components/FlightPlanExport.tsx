import { useId, useState } from 'react';
import { downloadFlightPlan, DEFAULT_POLE_HEIGHT_FT, DEFAULT_STANDOFF_FT, type FlightPole } from '../lib/djiKmz';

/** Plain-language controls to download a DJI Pilot 2 flight plan (.kmz) for one pole or the poles on the map. */
export default function FlightPlanExport({ poles, name, compact = false }: { poles: FlightPole[]; name: string; compact?: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(!compact);
  const [height, setHeight] = useState(String(DEFAULT_POLE_HEIGHT_FT));
  const [standoff, setStandoff] = useState(String(DEFAULT_STANDOFF_FT));
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const n = poles.length;

  const go = async () => {
    setErr(''); setMsg('');
    const h = Number(height), s = Number(standoff);
    if (!(h >= 15 && h <= 200)) { setErr('Enter a pole height between 15 and 200 ft.'); return; }
    if (!(s >= 10 && s <= 150)) { setErr('Enter a standoff distance between 10 and 150 ft.'); return; }
    if (!n) { setErr('No poles with GPS to plan.'); return; }
    setBusy(true);
    try {
      const r = await downloadFlightPlan(poles, { poleHeightFt: h, standoffFt: s, name });
      setMsg('Saved ' + r.name + ': ' + r.poles + ' pole' + (r.poles === 1 ? '' : 's') + ', ' + r.photos + ' photos. Open it in DJI Pilot 2 under Flight Route.');
    } catch (e) { setErr((e as Error).message || 'Could not make the flight plan.'); } finally { setBusy(false); }
  };

  return <div className="djifp">
    {compact && <button className="btn s djifp-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      🛩 DJI Pilot 2 flight plan (.kmz) <small>{open ? 'Hide' : 'Show'}</small></button>}
    {open && <div className="djifp-body">
      {!compact && <b className="djifp-title">🛩 DJI Pilot 2 flight plan</b>}
      <p className="sub">Makes a flight route for the Matrice 4T: 5 photos per pole (north, east, south, west and top-down sides). Between poles the drone flies {Number(height) > 0 ? Number(height) + 25 : 70} ft high to clear the wires.</p>
      <div className="djifp-grid">
        <div className="fld"><label htmlFor={id + 'h'}>Pole height (ft)</label>
          <input id={id + 'h'} type="number" inputMode="decimal" min={15} max={200} value={height} onChange={(e) => setHeight(e.target.value)} /></div>
        <div className="fld"><label htmlFor={id + 's'}>Standoff distance (ft)</label>
          <input id={id + 's'} type="number" inputMode="decimal" min={10} max={150} value={standoff} onChange={(e) => setStandoff(e.target.value)} /></div>
      </div>
      <div className="btns">
        <button className="btn p" disabled={busy || !n} onClick={go}>{busy ? 'Making flight plan…' : '⬇ Download DJI Pilot 2 .kmz' + (n > 1 ? ' · ' + n + ' poles' : '')}</button>
      </div>
      {err && <div className="aerr" role="alert">{err}</div>}
      {msg && <div className="okmsg" role="status">{msg}</div>}
      <p className="sub djifp-note">Heights are measured from where the drone takes off. Always check the route on the controller before flying.</p>
    </div>}
  </div>;
}
