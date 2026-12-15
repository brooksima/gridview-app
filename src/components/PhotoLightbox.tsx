import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import Callouts, { LabelsToggle, useLabelsPref, type Callout } from './Callouts';

/** Full-screen photo with its RUS labels. Tags sit in the dark margins beside the photo when there is room. */
export default function PhotoLightbox({ url, thumb, title, callouts, onClose, onMove, onPlace, active, hint }: {
  url: string | null; thumb?: string | null; title: string; callouts: Callout[]; onClose: () => void;
  onMove?: (id: string, x: number, y: number) => void; onPlace?: (x: number, y: number) => void; active?: string | null; hint?: string;
}) {
  const [on, setOn] = useLabelsPref();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  const show = on || !!onPlace;
  return createPortal(<div className="plb" role="dialog" aria-label={title}>
    <div className="plb-bar">
      <b>{title}</b>
      {callouts.length > 0 && <LabelsToggle on={on} set={setOn} count={callouts.length} />}
      {url && <a className="plb-orig" href={url} target="_blank" rel="noreferrer">Original</a>}
      <button className="plb-x" onClick={onClose} aria-label="Close">✕</button>
    </div>
    {hint && <div className="plb-hint">{hint}</div>}
    <div className="plb-img">
      {thumb && <img src={thumb} alt="" aria-hidden />}
      {url ? <img src={url} alt={title} className="hi" /> : !thumb && <span className="spin">Loading photo…</span>}
      {show && <Callouts callouts={callouts} fit="contain" size="lg" onMove={onMove} onPlace={onPlace} active={active} />}
    </div>
  </div>, document.body);
}
