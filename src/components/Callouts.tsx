import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** One label: an RUS code drawn as a small tag off to the side with a thin leader line to a dot on the part. */
export interface Callout { id: string; x: number; y: number; code: string; suggested?: boolean }

type Props = {
  callouts: Callout[];
  /** how the photo is fitted in its box (matches the img's object-fit) */
  fit: 'cover' | 'contain';
  /** larger text for the full-screen view */
  size?: 'sm' | 'md' | 'lg';
  /** editors: drag a dot to move it */
  onMove?: (id: string, x: number, y: number) => void;
  /** editors: tap the photo to place the point for the item being placed */
  onPlace?: (x: number, y: number) => void;
  /** highlight one label (the item being edited) */
  active?: string | null;
  /** keep tags this far from the left/right edges (room for photo arrows) */
  inset?: number;
};

const LABEL_FONT = { sm: 12, md: 14, lg: 16 };

/** Draws callouts over the img that is its sibling inside a positioned box. Nothing is drawn on top of the parts
 *  themselves: tags sit at the left/right edges of the photo (or in the dark margins around it when there are
 *  margins) and only a 1–2 px line and a small dot reach the hardware. */
export default function Callouts({ callouts, fit, size = 'md', onMove, onPlace, active, inset = 6 }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [nat, setNat] = useState({ w: 4, h: 3 });
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  // natural size of the photo next to us (thumbnail and full image have the same shape)
  useEffect(() => {
    const host = ref.current?.parentElement; if (!host) return;
    const upd = () => { const im = host.querySelector('img'); if (im && im.naturalWidth) setNat({ w: im.naturalWidth, h: im.naturalHeight }); };
    upd();
    host.addEventListener('load', upd, true);
    return () => host.removeEventListener('load', upd, true);
  }, []);

  const { w: W, h: H } = box;
  const sc = fit === 'cover' ? Math.max(W / nat.w, H / nat.h) : Math.min(W / nat.w, H / nat.h);
  const dw = nat.w * sc, dh = nat.h * sc, ox = (W - dw) / 2, oy = (H - dh) / 2;
  const fs = W < 420 ? Math.min(LABEL_FONT[size], 12) : LABEL_FONT[size];
  const th = Math.round(fs * 1.75), gap = 4, pad = 6;
  const edit = !!onMove || !!onPlace;

  const pts = (W && H ? callouts : []).map((c) => {
    const cx = drag?.id === c.id ? drag.x : c.x, cy = drag?.id === c.id ? drag.y : c.y;
    return { ...c, ax: ox + cx * dw, ay: oy + cy * dh, tw: Math.round(c.code.length * fs * 0.64 + fs * 1.1) };
  }).filter((p) => p.ax >= -2 && p.ax <= W + 2 && p.ay >= -2 && p.ay <= H + 2);

  // split left/right by where the part is; keep the two sides roughly balanced
  const sorted = [...pts].sort((a, b) => a.ax - b.ax);
  const left: typeof pts = [], right: typeof pts = [];
  sorted.forEach((p) => (p.ax < W / 2 ? left : right).push(p));
  while (left.length > right.length + 2) right.unshift(left.pop()!);
  while (right.length > left.length + 2) left.push(right.shift()!);

  type Placed = (typeof pts)[number] & { tx: number; ty: number; side: 'l' | 'r' };
  const placed: Placed[] = [];
  const stack = (arr: typeof pts, side: 'l' | 'r') => {
    const a = [...arr].sort((p, q) => p.ay - q.ay);
    const ys: number[] = [];
    a.forEach((p, i) => { const want = p.ay - th / 2; ys.push(Math.max(want, i ? ys[i - 1] + th + gap : pad)); });
    for (let i = a.length - 1; i >= 0; i--) { const lim = (i === a.length - 1 ? H - pad : ys[i + 1] - gap) - th; ys[i] = Math.max(pad, Math.min(ys[i], lim)); }
    a.forEach((p, i) => {
      const marginL = ox, marginR = W - (ox + dw);
      // only keep clear of the edge where the photo's ‹ › arrows sit (vertical middle)
      const inn = Math.abs(ys[i] + th / 2 - H / 2) < th / 2 + 28 ? Math.max(pad, inset) : pad;
      const tx = side === 'l'
        ? (marginL >= p.tw + 14 ? marginL - p.tw - 10 : inn)
        : (marginR >= p.tw + 14 ? ox + dw + 10 : W - p.tw - inn);
      placed.push({ ...p, tx, ty: ys[i], side });
    });
  };
  stack(left, 'l'); stack(right, 'r');

  const toNorm = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left - ox) / dw)), y: Math.max(0, Math.min(1, (e.clientY - r.top - oy) / dh)) };
  };

  return <svg ref={ref} className={'callouts' + (edit ? ' edit' : '') + (onPlace ? ' placing' : '')} width="100%" height="100%"
    onClick={onPlace ? (e) => { e.stopPropagation(); const n = toNorm(e); onPlace(n.x, n.y); } : undefined}
    role={onPlace ? 'button' : 'img'} aria-label={onPlace ? 'Tap the part on the photo' : 'RUS unit labels: ' + callouts.map((c) => c.code).join(', ')}>
    {placed.map((p) => {
      const lx = p.side === 'l' ? p.tx + p.tw : p.tx, ly = p.ty + th / 2;
      const on = active === p.id || drag?.id === p.id;
      return <g key={p.id} className={'co' + (p.suggested ? ' sug' : '') + (on ? ' on' : '')}>
        <line className="co-halo" x1={lx} y1={ly} x2={p.ax} y2={p.ay} />
        <line className="co-line" x1={lx} y1={ly} x2={p.ax} y2={p.ay} />
        <rect className="co-tag" x={p.tx} y={p.ty} width={p.tw} height={th} rx={th / 2.6} />
        <text className="co-txt" x={p.tx + p.tw / 2} y={ly} fontSize={fs} textAnchor="middle" dominantBaseline="central">{p.code}</text>
        <circle className="co-dot" cx={p.ax} cy={p.ay} r={edit ? 6 : 3.6} />
        {onMove && <circle className="co-grab" cx={p.ax} cy={p.ay} r={28}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); (e.target as Element).setPointerCapture(e.pointerId); setDrag({ id: p.id, ...toNorm(e) }); }}
          onPointerMove={(e) => { if (drag?.id === p.id) setDrag({ id: p.id, ...toNorm(e) }); }}
          onPointerUp={(e) => { if (drag?.id !== p.id) return; const n = toNorm(e); setDrag(null); onMove(p.id, n.x, n.y); }}
          onPointerCancel={() => setDrag(null)} />}
      </g>;
    })}
  </svg>;
}

const KEY = 'gv.labels';
export const labelsOn = () => localStorage.getItem(KEY) !== '0';
export function useLabelsPref(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(labelsOn);
  return [on, (v: boolean) => { localStorage.setItem(KEY, v ? '1' : '0'); setOn(v); }];
}

/** The small "Labels" on/off switch shown on photos that have labels. */
export function LabelsToggle({ on, set, count }: { on: boolean; set: (v: boolean) => void; count: number }) {
  return <button type="button" className={'lbltog' + (on ? ' on' : '')} aria-pressed={on} onClick={(e) => { e.stopPropagation(); e.preventDefault(); set(!on); }}
    title={on ? 'Hide RUS labels' : 'Show RUS labels'}>🏷 Labels{count ? ' · ' + count : ''}<i>{on ? 'On' : 'Off'}</i></button>;
}
