import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MATERIAL } from '../lib/rusComponents';

/** One label: a leader line from a tag at the side of the photo to a dot on one component, the way RUS
 *  construction drawings label every part ("a" pin insulator, "g" crossarm, "cu" brace …). */
export interface Callout {
  id: string; x: number; y: number;
  /** RUS unit code, or "Wire" / "Splice" */
  code: string;
  /** plain component name, e.g. "pin insulator" */
  component?: string | null;
  /** RUS drawing item letter, e.g. "a" */
  letter?: string | null;
  /** Measured temperature in °F (thermal photo callouts) */
  temp_f?: number | null;
  kind?: 'rus_unit' | 'wire' | 'splice' | 'thermal' | 'defect';
  suggested?: boolean;
}
export type CalloutLevel = 'full' | 'short' | 'num';

/** Which side of the photo each label's tag goes on: by where the part is, keeping the two sides balanced. */
function splitSides<T extends { x: number }>(cs: T[]): [T[], T[]] {
  const sorted = [...cs].sort((a, b) => a.x - b.x);
  const left: T[] = [], right: T[] = [];
  sorted.forEach((p) => (p.x < 0.5 ? left : right).push(p));
  while (left.length > right.length + 1) right.unshift(left.pop()!);
  while (right.length > left.length + 1) left.push(right.shift()!);
  return [left, right];
}
/** Numbers shared by the photo tags and the parts list, in reading order: left column top to bottom, then right. */
export function numberCallouts<T extends Callout>(cs: T[]): (T & { n: number })[] {
  const [l, r] = splitSides(cs);
  return [...l.sort((a, b) => a.y - b.y), ...r.sort((a, b) => a.y - b.y)].map((c, i) => ({ ...c, n: i + 1 }));
}
/** The part's name: the material name from the unit's RUS drawing table when it has an item letter. */
export const fmtTemp = (t: number) => t.toFixed(1) + '°F';
export const partName = (c: Callout) => c.temp_f != null ? (c.component || 'Component') : (c.letter && MATERIAL[c.letter]) || c.component || (c.kind === 'wire' ? 'Wire' : c.kind === 'splice' ? 'Splice' : 'Whole unit');
export const fullText = (c: Callout) => c.temp_f != null ? partName(c) + ' · ' + fmtTemp(c.temp_f) : (c.kind === 'rus_unit' || !c.kind ? c.code + ' · ' : '') + (c.letter ? c.letter + ' · ' : '') + partName(c);
/** Tag text. The unit code appears once per assembly (on its first tag); other tags show just the item letter and part. Thermal tags show part + °F. */
const tagText = (c: Callout, lv: CalloutLevel, first: boolean) => {
  if (c.temp_f != null) {
    const nm = partName(c);
    if (lv === 'full') return nm + ' · ' + fmtTemp(c.temp_f);
    if (lv === 'short') return nm.split(/[\s(,-]/)[0] + ' ' + fmtTemp(c.temp_f);
    return fmtTemp(c.temp_f);
  }
  const unit = c.kind === 'wire' || c.kind === 'splice' ? '' : c.code;
  const head = first && unit ? unit + '  ' : '';
  if (c.kind === 'wire' || c.kind === 'splice') return lv === 'full' ? c.code + ' · ' + (c.component ?? '') : c.code;
  if (!c.component && !c.letter) return unit;
  const nm = partName(c);
  if (lv === 'full') return head + (c.letter ? c.letter + ' · ' : '') + nm;
  const brief = c.letter ?? nm.split(/[\s(,-]/)[0];
  return head + brief;
};

type Props = {
  callouts: Callout[];
  /** how the photo is fitted in its box (matches the img's object-fit) */
  fit: 'cover' | 'contain';
  /** larger text for the full-screen view */
  size?: 'sm' | 'md' | 'lg';
  /** editors: drag a dot to move it */
  onMove?: (id: string, x: number, y: number) => void;
  /** editors: tap the photo to place the point being placed */
  onPlace?: (x: number, y: number) => void;
  /** highlight these labels (the item being edited, or the row tapped in the list) */
  active?: string | string[] | null;
  /** keep tags this far from the left/right edges (room for photo arrows) */
  inset?: number;
  /** most detailed tag text allowed; drops to shorter text / numbers when the labels don't fit */
  level?: CalloutLevel;
  /** small previews: when there are more labels than this, only each unit's first tag is drawn; the other parts show as dots (tap for the full view) */
  maxTags?: number;
  /** tells the parent which tag text was used (so it can show the numbered list) */
  onLevel?: (l: CalloutLevel) => void;
};

const LABEL_FONT = { sm: 12, md: 14, lg: 16 };
const ORDER: CalloutLevel[] = ['full', 'short', 'num'];

/** Draws callouts over the img that is its sibling inside a positioned box. Nothing is drawn on top of the parts
 *  themselves: tags sit at the left/right edges of the photo (or in the dark margins around it when there are
 *  margins), stacked so they never overlap, and only a 1–2 px line and a small dot reach the hardware. */
export default function Callouts({ callouts, fit, size = 'md', onMove, onPlace, active, inset = 6, level = 'full', onLevel, maxTags }: Props) {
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
  const marginL = Math.max(0, ox), marginR = Math.max(0, W - (ox + dw));
  const fs0 = W < 420 ? Math.min(LABEL_FONT[size], 12) : LABEL_FONT[size];
  const edit = !!onMove || !!onPlace;
  const act = new Set(active == null ? [] : Array.isArray(active) ? active : [active]);

  const numbered = numberCallouts(callouts);
  const firstOf = new Set<string>(); { const seen = new Set<string>(); numbered.forEach((c) => { if (!seen.has(c.code)) { seen.add(c.code); firstOf.add(c.id); } }); }
  const compact = maxTags != null && numbered.length > maxTags;
  const dotsOnly = compact ? numbered.filter((c) => !firstOf.has(c.id)).map((c) => ({ id: c.id, ax: ox + c.x * dw, ay: oy + c.y * dh, kind: c.kind })) : [];
  const base = (W && H ? (compact ? numbered.filter((c) => firstOf.has(c.id)) : numbered) : []).map((c) => {
    const cx = drag?.id === c.id ? drag.x : c.x, cy = drag?.id === c.id ? drag.y : c.y;
    return { ...c, ax: ox + cx * dw, ay: oy + cy * dh };
  }).filter((p) => p.ax >= -2 && p.ax <= W + 2 && p.ay >= -2 && p.ay <= H + 2);

  // same left/right split as the numbering, so the numbers run down each side in order
  const [left, right] = splitSides(base.map((p) => ({ ...p, x: W ? p.ax / W : p.x })));

  // pick the most detailed tag text that fits: every tag stacked on its side within the height, and narrow
  // enough to stay in the margin or the outer third of the photo
  const geo = (lv: CalloutLevel) => {
    const fs = lv === 'num' ? Math.max(11, fs0 - 1) : fs0;
    const th = Math.round(fs * (lv === 'num' ? 1.6 : 1.7));
    const gap = lv === 'num' ? 3 : 4;
    const text = (c: Callout & { n: number }) => tagText(c, lv, firstOf.has(c.id));
    const tw = (c: Callout & { n: number }) => Math.max(th, Math.round(text(c).length * fs * 0.6 + fs * 1.1));
    return { fs, th, gap, text, tw };
  };
  const fits = (lv: CalloutLevel) => {
    const g = geo(lv), pad = 6;
    const tall = (n: number) => n * g.th + Math.max(0, n - 1) * g.gap + pad * 2 <= H;
    const room = (m: number) => Math.max(m - 14, W * (lv === 'full' ? 0.3 : 0.24));
    return tall(left.length) && tall(right.length) && left.every((c) => g.tw(c) <= room(marginL)) && right.every((c) => g.tw(c) <= room(marginR));
  };
  const start = ORDER.indexOf(level);
  const lv: CalloutLevel = ORDER.slice(start).find((l) => l === 'num' || fits(l)) ?? 'num';
  const lastLv = useRef<CalloutLevel | null>(null);
  useEffect(() => { if (W && H && lastLv.current !== lv) { lastLv.current = lv; onLevel?.(lv); } });
  const { fs, th, gap, text, tw } = geo(lv);
  const pad = 6;

  type P = (typeof base)[number];
  type Placed = P & { tx: number; ty: number; tw: number; side: 'l' | 'r' };
  const placed: Placed[] = [];
  const stack = (arr: P[], side: 'l' | 'r') => {
    const a = [...arr].sort((p, q) => p.ay - q.ay);
    const g = a.length > 1 && a.length * (th + gap) > H - pad * 2 ? Math.max(1, (H - pad * 2 - a.length * th) / (a.length - 1)) : gap;
    const ys: number[] = [];
    a.forEach((p, i) => { const want = p.ay - th / 2; ys.push(Math.max(want, i ? ys[i - 1] + th + g : pad)); });
    for (let i = a.length - 1; i >= 0; i--) { const lim = (i === a.length - 1 ? H - pad : ys[i + 1] - g) - th; ys[i] = Math.max(pad, Math.min(ys[i], lim)); }
    a.forEach((p, i) => {
      const w = tw(p);
      // only keep clear of the edge where the photo's ‹ › arrows sit (vertical middle)
      const inn = Math.abs(ys[i] + th / 2 - H / 2) < th / 2 + 28 ? Math.max(pad, inset) : pad;
      const tx = side === 'l'
        ? (marginL >= w + 14 ? marginL - w - 10 : inn)
        : (marginR >= w + 14 ? ox + dw + 10 : W - w - inn);
      placed.push({ ...p, tx, ty: ys[i], tw: w, side });
    });
  };
  stack(left, 'l'); stack(right, 'r');

  const toNorm = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (e.clientX - r.left - ox) / dw)), y: Math.max(0, Math.min(1, (e.clientY - r.top - oy) / dh)) };
  };

  return <svg ref={ref} className={'callouts lv-' + lv + (edit ? ' edit' : '') + (onPlace ? ' placing' : '')} width="100%" height="100%"
    onClick={onPlace ? (e) => { e.stopPropagation(); const n = toNorm(e); onPlace(n.x, n.y); } : undefined}
    role={onPlace ? 'button' : 'img'} aria-label={onPlace ? 'Tap the part on the photo' : 'RUS labels: ' + numbered.map(fullText).join(', ')}>
    {dotsOnly.map((d) => <circle key={d.id} className={'co-dot co-mini k-' + (d.kind ?? 'rus_unit')} cx={d.ax} cy={d.ay} r={2.8} />)}
    {placed.map((p) => {
      const lx = p.side === 'l' ? p.tx + p.tw : p.tx, ly = p.ty + th / 2;
      const on = act.has(p.id) || drag?.id === p.id;
      return <g key={p.id} className={'co k-' + (p.kind ?? 'rus_unit') + (p.suggested ? ' sug' : '') + (on ? ' on' : '')}>
        <title>{fullText(p)}</title>
        <line className="co-halo" x1={lx} y1={ly} x2={p.ax} y2={p.ay} />
        <line className="co-line" x1={lx} y1={ly} x2={p.ax} y2={p.ay} />
        <rect className="co-tag" x={p.tx} y={p.ty} width={p.tw} height={th} rx={th / 2.6} />
        <text className="co-txt" x={p.tx + p.tw / 2} y={ly} fontSize={fs} textAnchor="middle" dominantBaseline="central">{text(p)}</text>
        <circle className="co-dot" cx={p.ax} cy={p.ay} r={edit ? 6 : 3.4} />
        {onMove && <circle className="co-grab" cx={p.ax} cy={p.ay} r={24}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); (e.target as Element).setPointerCapture(e.pointerId); setDrag({ id: p.id, ...toNorm(e) }); }}
          onPointerMove={(e) => { if (drag?.id === p.id) setDrag({ id: p.id, ...toNorm(e) }); }}
          onPointerUp={(e) => { if (drag?.id !== p.id) return; const n = toNorm(e); setDrag(null); onMove(p.id, n.x, n.y); }}
          onPointerCancel={() => setDrag(null)} />}
      </g>;
    })}
  </svg>;
}

/** The parts list that goes with the photo, laid out like the material table on an RUS drawing:
 *  one block per unit, one row per item letter (with how many are labeled on this photo). */
export function CalloutLegend({ callouts, active, onPick, className = '' }: { callouts: Callout[]; active?: string[] | null; onPick?: (ids: string[] | null) => void; className?: string }) {
  const rows = numberCallouts(callouts);
  if (!rows.length) return null;
  const isThermal = rows.every((r) => r.temp_f != null);
  if (isThermal) {
    const on = new Set(active ?? []);
    return <div className={'colegend thermal ' + className} aria-label="Measured temperatures">
      <div className="clg">
        <b className="clg-h">Thermal temperatures</b>
        {rows.map((r) => { const sel = on.has(r.id);
          return <button type="button" key={r.id} className={'clr' + (sel ? ' on' : '') + (r.suggested ? ' sug' : '')}
            onClick={(e) => { e.stopPropagation(); onPick?.(sel ? null : [r.id]); }}>
            <i>{r.n}</i><span>{partName(r)}</span><em className="temp">{fmtTemp(r.temp_f!)}</em>
          </button>; })}
      </div>
      <p className="clg-note">Component temperatures measured from radiometric DJI thermal imagery (°F).</p>
    </div>;
  }
  const groups: { code: string; items: { key: string; letter: string | null; name: string; ids: string[]; sug: boolean }[] }[] = [];
  rows.forEach((r) => {
    let g = groups.find((x) => x.code === r.code); if (!g) groups.push(g = { code: r.code, items: [] });
    const name = partName(r), key = (r.letter ?? '') + '|' + name;
    const it = g.items.find((x) => x.key === key);
    if (it) { it.ids.push(r.id); it.sug ||= !!r.suggested; } else g.items.push({ key, letter: r.letter ?? null, name, ids: [r.id], sug: !!r.suggested });
  });
  const ord = (l: string | null) => (l ? LETTER_ORDER.indexOf(l.split('-')[0]) : 999);
  groups.forEach((g) => g.items.sort((a, b) => ord(a.letter) - ord(b.letter)));
  const on = new Set(active ?? []);
  return <div className={'colegend ' + className} aria-label="Labeled parts">
    {groups.map((g) => <div className="clg" key={g.code}>
      <b className="clg-h">{g.code === 'Wire' || g.code === 'Splice' ? g.code : 'Unit ' + g.code}</b>
      {g.items.map((it) => { const sel = it.ids.some((i) => on.has(i));
        return <button type="button" key={it.key} className={'clr' + (sel ? ' on' : '') + (it.sug ? ' sug' : '')}
          onClick={(e) => { e.stopPropagation(); onPick?.(sel ? null : it.ids); }}>
          <i>{it.letter ?? '•'}</i><span>{it.name}</span>{it.ids.length > 1 && <em>×{it.ids.length}</em>}
        </button>; })}
    </div>)}
    <p className="clg-note">Letters are the item letters from each unit's RUS construction drawing (RUS 1728F-804 material tables).</p>
  </div>;
}
const LETTER_ORDER = ['a', 'ea', 'eb', 'b', 'c', 'd', 'f', 'g', 'i', 'j', 'k', 'n', 'aa', 'bs', 'cm', 'cu', 'da', 'ec', 'ek'];

const KEY = 'gv.labels';
export const labelsOn = () => localStorage.getItem(KEY) !== '0';
export function useLabelsPref(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(labelsOn);
  return [on, (v: boolean) => { localStorage.setItem(KEY, v ? '1' : '0'); setOn(v); }];
}

/** The small "Labels" on/off switch shown on photos that have labels. */
export function LabelsToggle({ on, set, count, thermal = false }: { on: boolean; set: (v: boolean) => void; count: number; thermal?: boolean }) {
  return <button type="button" className={'lbltog' + (on ? ' on' : '')} aria-pressed={on} onClick={(e) => { e.stopPropagation(); e.preventDefault(); set(!on); }}
    title={on ? (thermal ? 'Hide temperatures' : 'Hide RUS labels') : (thermal ? 'Show temperatures' : 'Show RUS labels')}>{thermal ? '🌡 Temps' : '🏷 Labels'}{count ? ' · ' + count : ''}<i>{on ? 'On' : 'Off'}</i></button>;
}
