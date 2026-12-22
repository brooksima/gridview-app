import { useId, useState } from 'react';
import { downloadFlightPlan, DEFAULT_POLE_HEIGHT_FT, DEFAULT_STANDOFF_FT, type FlightPole } from '../lib/djiKmz';
import { DownloadIcon, PlaneIcon } from './Icons';

/** Plain-language controls to download a DJI Pilot 2 flight plan (.kmz) for one pole. */
export default function FlightPlanExport({ poles, name }: { poles: FlightPole[]; name: string }) {
  const id = useId();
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

  return (
    <div className="djifp">
      <div className="djifp-body">
        <b className="djifp-title"><PlaneIcon size={16} /><span>DJI Pilot 2 Flight Plan (.kmz)</span></b>
        <p className="sub">Generates a Matrice 4T automated route: 5 photos per pole (0°, 90°, 180°, 270°, and nadir). Transit altitude clears wires at <span className="tnum">{Number(height) > 0 ? Number(height) + 25 : 70} ft</span>.</p>
        <div className="djifp-grid">
          <div className="fld"><label htmlFor={id + 'h'}>Pole height (ft)</label>
            <input id={id + 'h'} type="number" inputMode="decimal" min={15} max={200} value={height} onChange={(e) => setHeight(e.target.value)} /></div>
          <div className="fld"><label htmlFor={id + 's'}>Standoff distance (ft)</label>
            <input id={id + 's'} type="number" inputMode="decimal" min={10} max={150} value={standoff} onChange={(e) => setStandoff(e.target.value)} /></div>
        </div>
        <div className="btns">
          <button type="button" className="btn p" disabled={busy || !n} onClick={go}>
            <DownloadIcon size={16} />
            <span>{busy ? 'Generating flight plan…' : 'Download DJI Pilot 2 .kmz' + (n > 1 ? ' · ' + n + ' poles' : '')}</span>
          </button>
        </div>
        {err && <div className="aerr" role="alert">{err}</div>}
        {msg && <div className="okmsg" role="status">{msg}</div>}
        <p className="sub djifp-note">Heights are relative to takeoff point. Always verify clearances on the DJI controller before launching.</p>
      </div>
    </div>
  );
}
