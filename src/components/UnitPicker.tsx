import { useEffect, useMemo, useRef, useState } from 'react';
import { BULLETINS, bulletinShort, byCategory, commonFor, descOf, searchUnits, type CatUnit } from '../lib/rusCatalog';

type Props = { units: CatUnit[]; current?: string; busy: boolean; defaultBulletin: string; onPick: (code: string) => void; onClose: () => void };

const KEY = 'gv.unitPicker.bulletin';
function useWide() {
  const q = '(min-width: 880px) and (orientation: landscape), (min-width: 1100px)';
  const [w, setW] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const f = () => setW(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return w;
}

/** Full-screen RUS unit picker: search by code (old REA numbers too) or words, filter by standard, browse by category.
 *  Big targets for gloves; two panes on wide/landscape screens (DJI RC, iPad, desktop), accordion on phones. */
const SFX: [string, string][] = [['L', 'Large wire'], ['P', 'Post insulators'], ['N', 'Narrow profile']];
function sfx(code: string): string[] { const m = /\d([LPN]+)$/.exec(code); return m ? SFX.filter(([k]) => m[1].includes(k)).map(([, t]) => t) : []; }

export default function UnitPicker({ units, current, busy, defaultBulletin, onPick, onClose }: Props) {
  const [q, setQ] = useState('');
  const [b, setB] = useState(() => { try { return localStorage.getItem(KEY) || defaultBulletin; } catch { return defaultBulletin; } });
  const [guides, setGuides] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const wide = useWide();
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => { if (window.matchMedia('(pointer: fine)').matches) inp.current?.focus(); }, []);
  const pickB = (k: string) => { setB(k); setOpen(null); try { localStorage.setItem(KEY, k); } catch { /* private mode */ } };

  const scope = useMemo(() => units.filter((u) => (b === 'all' || u.bulletin === b) && (guides || !u.is_guide)), [units, b, guides]);
  const results = useMemo(() => (q.trim() ? searchUnits(scope, q) : null), [scope, q]);
  const common = useMemo(() => (guides ? [] : commonFor(units, b)), [units, b, guides]);
  const cats = useMemo(() => { const c = byCategory(scope); return common.length ? [{ cat: 'Common', list: common }, ...c] : c; }, [scope, common]);
  const sel = open ?? (wide ? cats[0]?.cat ?? null : null);
  const total = units.filter((u) => b === 'all' || u.bulletin === b).length;

  const row = (u: CatUnit) => <button key={u.bulletin + u.code} type="button" disabled={busy} className={'upk-row' + (u.code === current ? ' on' : '')} onClick={() => onPick(u.code)}>
    <b>{u.code}</b>
    <span>{descOf(u)}
      <small>{u.is_guide && <i className="g">Guide drawing</i>}{u.is_family && <i>Fill in size/type</i>}{u.system !== 'transmission' && sfx(u.code).map((t) => <i key={t}>{t}</i>)}{u.old_code && <i>old {u.old_code}</i>}
        {b === 'all' && <i>{bulletinShort(u.bulletin)}</i>}{results && <i className="c">{u.category}</i>}</small></span>
  </button>;

  return <div className="ovl ivpick upk" role="dialog" aria-label="Pick a RUS unit">
    <div className="mbar"><button className="back" onClick={onClose}>‹ Back</button><b className="mtitle">{current ? 'Change ' + current : 'Add a RUS unit'}</b></div>
    <div className="upk-top">
      <div className="upk-search">
        <input ref={inp} type="search" inputMode="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
          value={q} onChange={(e) => setQ(e.target.value)} placeholder="Code or words: C1.11, VA5.2, guy, cutout" aria-label="Search RUS units"
          onKeyDown={(e) => { if (e.key === 'Enter' && results?.[0]) onPick(results[0].code); }} />
        {q && <button type="button" className="upk-clear" aria-label="Clear search" onClick={() => { setQ(''); inp.current?.focus(); }}>✕</button>}
      </div>
      <div className="upk-chips" role="tablist" aria-label="Construction standard">
        {BULLETINS.map((x) => <button key={x.k} type="button" role="tab" aria-selected={b === x.k} title={x.label} className={'fsel' + (b === x.k ? ' act' : '')} onClick={() => pickB(x.k)}>{x.short}</button>)}
        <button type="button" role="tab" aria-selected={b === 'all'} className={'fsel' + (b === 'all' ? ' act' : '')} onClick={() => pickB('all')}>All</button>
        <button type="button" role="switch" aria-checked={guides} className={'fsel upk-g' + (guides ? ' act' : '')} onClick={() => setGuides(!guides)}>{guides ? '✓ ' : ''}Guide drawings</button>
      </div>
    </div>
    <div className="mwrap upk-wrap">
      {results ? <div className="upk-res">
        <p className="sub">{results.length === 0 ? 'No match in ' + (b === 'all' ? 'any standard' : bulletinShort(b)) + '. Try other words' + (b === 'all' ? '.' : ', or tap All.') : results.length + (results.length === 200 ? '+' : '') + ' match' + (results.length === 1 ? '' : 'es')}</p>
        <div className="upk-list">{results.map(row)}</div>
      </div> : wide ? <div className="upk-panes">
        <nav className="upk-cats" aria-label="Categories">{cats.map((c) => <button key={c.cat} type="button" className={sel === c.cat ? 'act' : ''} onClick={() => setOpen(c.cat)}>
          <span>{c.cat}</span><i>{c.list.length}</i></button>)}</nav>
        <div className="upk-list">{(cats.find((c) => c.cat === sel)?.list ?? []).map(row)}</div>
      </div> : <div className="upk-acc">{cats.map((c) => <section key={c.cat}>
        <button type="button" className={'upk-cat' + (sel === c.cat ? ' act' : '')} aria-expanded={sel === c.cat} onClick={() => setOpen(sel === c.cat ? null : c.cat)}>
          <span>{c.cat}</span><i>{c.list.length}</i><em>{sel === c.cat ? '▾' : '▸'}</em></button>
        {sel === c.cat && <div className="upk-list">{c.list.map(row)}</div>}
      </section>)}</div>}
      <p className="sub upk-foot">{total} units in {b === 'all' ? 'all standards' : BULLETINS.find((x) => x.k === b)?.label}. Every unit from USDA RUS Bulletins 1728F-803, -804, -806, -810, -811 and REA 50-4. Old REA numbers work in search too.</p>
    </div>
  </div>;
}
