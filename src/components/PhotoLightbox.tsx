import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import NetaDeltaReadout from './NetaDeltaReadout';
import Callouts, { CalloutLegend, LabelsToggle, useLabelsPref, type Callout } from './Callouts';

/** Full-screen photo with its RUS labels: every labeled component gets a leader line, and the numbered parts list
 *  (like the material table on an RUS drawing) sits beside the photo on wide screens or under it on phones. */
export default function PhotoLightbox({ url, thumb, title, callouts, onClose, onMove, onPlace, active, hint, thermal }: {
  url: string | null; thumb?: string | null; title: string; callouts: Callout[]; onClose: () => void;
  onMove?: (id: string, x: number, y: number) => void; onPlace?: (x: number, y: number) => void; active?: string | string[] | null; hint?: string; thermal?: boolean;
}) {
  const [on, setOn] = useLabelsPref();
  const [pick, setPick] = useState<string[] | null>(null);
  const [list, setList] = useState(true);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  const show = on || !!onPlace;
  const legend = show && callouts.length > 0;
  const isThermal = !!thermal || (callouts.length > 0 && callouts.every((c) => c.temp_f != null));
  const hasTemps = callouts.some((c) => c.temp_f != null);
  const act = pick ?? active ?? null;
  return createPortal(<div className="plb" role="dialog" aria-label={title}>
    <div className="plb-bar">
      <b>{title}</b>
      {callouts.length > 0 && <LabelsToggle on={on} set={setOn} count={callouts.length} thermal={isThermal} />}
      {legend && <button type="button" className={'plb-list' + (list ? ' on' : '')} aria-pressed={list} onClick={() => setList(!list)}>{isThermal ? '🌡 Temps' : '☰ Parts'}</button>}
      {url && <a className="plb-orig" href={url} target="_blank" rel="noreferrer">Original</a>}
      <button className="plb-x" onClick={onClose} aria-label="Close">✕</button>
    </div>
    {hint && <div className="plb-hint">{hint}</div>}
    {isThermal && hasTemps && <NetaDeltaReadout tags={callouts} className="plb-dt" />}
    <div className={'plb-main' + (legend && list ? ' withlist' : '')}>
      <div className="plb-img">
        {thumb && <img src={thumb} alt="" aria-hidden />}
        {url ? <img src={url} alt={title} className="hi" /> : !thumb && <span className="spin">Loading photo…</span>}
        {show && <Callouts callouts={callouts} fit="contain" size="lg" onMove={onMove} onPlace={onPlace} active={act} />}
      </div>
      {legend && list && <CalloutLegend className="plb-legend" callouts={callouts} active={pick} onPick={setPick} />}
    </div>
  </div>, document.body);
}
