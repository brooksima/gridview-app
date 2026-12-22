import { SEV_COLOR } from '../lib/types';
import { NETA_DESC, thermalDelta, thermalDeltaText, type TempTag } from '../lib/neta';

/** Live, read-only NETA ΔT readout for one thermal photo's saved °F tags. Sits outside the photo, so it never
 *  covers the image or the °F pins. It does not change the photo's saved rating. */
export default function NetaDeltaReadout({ tags, className = '' }: { tags: TempTag[]; className?: string }) {
  const d = thermalDelta(tags);
  if (!d.tagged) return null;
  const w = d.worst;
  const others = d.groups.slice(1);
  const title = w ? NETA_DESC[w.severity] + ' · Compared: ' + w.count + ' ' + w.label.toLowerCase() + ', ' + w.minF.toFixed(1) + '–' + w.maxF.toFixed(1) + ' °F'
    : 'Tag two or more of the same kind of part (for example two insulators) to compare them.';
  return <div className={'netadt ' + className} role="status" title={title}>
    {w && <i className="dot" style={{ background: SEV_COLOR[w.severity], margin: 0 }} />}
    <span>{thermalDeltaText(d)}{others.length > 0 && <small> · also {others.map((g) => g.label + ' ' + g.deltaF.toFixed(1) + ' °F').join(', ')}</small>}</span>
  </div>;
}
