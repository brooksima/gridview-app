// Complete RUS construction unit catalog (public.rus_units): every unit from USDA RUS Bulletins
// 1728F-803 (24.9/14.4 kV), 1728F-804 (12.47/7.2 kV), 1728F-806 (underground), 1728F-810/811 (transmission)
// and REA Bulletin 50-4 (34.5/19.9 kV). Search, grouping and lookup helpers for the unit picker.
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from './supabase';

export interface CatUnit {
  code: string; bulletin: string; voltage_class: string; system: 'overhead' | 'underground' | 'transmission';
  section: string; category: string; section_title: string; subgroup: string | null; description: string;
  old_code: string | null; is_guide: boolean; is_family: boolean; ai_candidate: boolean; aliases: string[]; sort_key: number;
}

export const BULLETINS: { k: string; short: string; label: string }[] = [
  { k: '1728F-804', short: '12.47 kV', label: '12.47/7.2 kV overhead · RUS 1728F-804' },
  { k: '1728F-803', short: '24.9 kV', label: '24.9/14.4 kV overhead · RUS 1728F-803' },
  { k: 'REA 50-4', short: '34.5 kV', label: '34.5/19.9 kV overhead · REA 50-4' },
  { k: '1728F-806', short: 'Underground', label: 'Underground distribution · RUS 1728F-806' },
  { k: '1728F-810', short: 'Trans. 34.5–69 kV', label: '34.5–69 kV transmission · RUS 1728F-810' },
  { k: '1728F-811', short: 'Trans. 115–230 kV', label: '115–230 kV transmission · RUS 1728F-811' },
];
export const bulletinShort = (k: string) => BULLETINS.find((b) => b.k === k)?.short ?? k;

const COLS = 'code,bulletin,voltage_class,system,section,category,section_title,subgroup,description,old_code,is_guide,is_family,ai_candidate,aliases,sort_key';
let cache: Promise<CatUnit[]> | null = null;
/** All units, in bulletin/index order (paged: the table is larger than one API page). */
export function loadCatalog(db: SupabaseClient = supabase) {
  return cache ??= (async () => {
    const out: CatUnit[] = [];
    for (let off = 0; off < 10000; off += 1000) {
      const { data, error } = await db.from('rus_units').select(COLS).order('sort_key').range(off, off + 999);
      if (error) { cache = null; throw error; }
      out.push(...((data ?? []) as CatUnit[]));
      if (!data || data.length < 1000) break;
    }
    return out;
  })();
}

const cap = (s: string) => s.toLowerCase().replace(/(^|[\s(–\-/])([a-z])/g, (_m, a, b) => a + b.toUpperCase())
  .replace(/\b(Csp|Ohgw|Oghw|Urd|Acsr|Kv|Kva|Kvar|Row)\b/gi, (w) => (w.toLowerCase() === 'kv' ? 'kV' : w.toLowerCase() === 'kva' ? 'kVA' : w.toLowerCase() === 'kvar' ? 'kVAR' : w.toUpperCase()))
  .replace(/\b(And|Or|Of|On|With|To|For|The|In|At)\b/g, (w) => w.toLowerCase()).replace(/^./, (c) => c.toUpperCase());
export const descOf = (u?: CatUnit | null) => (u ? cap(u.description) : '');

const PREF = ['1728F-804', '1728F-803', 'REA 50-4', '1728F-806', '1728F-810', '1728F-811'];
/** code -> unit, preferring the given bulletin, then 12.47 kV, 24.9 kV, 34.5 kV, underground, transmission. */
export function unitLookup(units: CatUnit[], prefer?: string) {
  const order = prefer ? [prefer, ...PREF.filter((b) => b !== prefer)] : PREF;
  const rank = (b: string) => { const i = order.indexOf(b); return i < 0 ? 99 : i; };
  const m = new Map<string, CatUnit>();
  for (const u of units) { const p = m.get(u.code); if (!p || rank(u.bulletin) < rank(p.bulletin)) m.set(u.code, u); }
  return m;
}

/** Which bulletin a pole most likely uses, from the codes already on it (V… = 24.9 kV, Z… = 34.5 kV, U… = underground). */
export function guessBulletin(codes: string[], fallback = '1728F-804') {
  if (codes.some((c) => /^V[A-Z]/.test(c))) return '1728F-803';
  if (codes.some((c) => /^Z[A-Z]/.test(c))) return 'REA 50-4';
  return fallback;
}

/** Codes most crews use; mapped to the 24.9 kV "V" code when that bulletin is selected. */
export const COMMON_804 = ['A1.1', 'A5.1', 'A6.1', 'B1.11', 'B5.21', 'C1.11', 'C1.41', 'C2.21', 'C5.21', 'C6.21', 'E1.1', 'E1.2', 'F1.8', 'F2.8',
  'G1.1', 'G3.1', 'H1.1', 'J1.1', 'K1.1', 'N1.1', 'P1.1', 'S1.1', 'S1.3'];
export function commonFor(units: CatUnit[], bulletin: string) {
  if (bulletin !== '1728F-804' && bulletin !== '1728F-803') return [];
  const inB = new Map(units.filter((u) => u.bulletin === bulletin).map((u) => [u.code, u]));
  return COMMON_804.map((c) => inB.get(c) ?? inB.get('V' + c)).filter((u): u is CatUnit => !!u);
}

const nc = (s: string) => s.toUpperCase().replace(/\s+/g, '');
/** Ranked search by code (also old REA numbers and spellings), then by words in the description/category. */
export function searchUnits(units: CatUnit[], q: string, limit = 200) {
  const Q = nc(q); const words = q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!Q) return [];
  const out: { u: CatUnit; s: number }[] = [];
  for (const u of units) {
    const c = u.code; let s = 0;
    if (c === Q) s = 100;
    else if (/^[VZ]/.test(c) && c.slice(1) === Q) s = 95;
    else if (c.startsWith(Q)) s = 85 - Math.min(20, c.length - Q.length);
    else if (/^[VZ]/.test(c) && c.slice(1).startsWith(Q)) s = 78 - Math.min(20, c.length - Q.length);
    else if ([u.old_code ?? '', ...u.aliases].some((o) => o.split(/,\s*/).some((x) => nc(x) === Q))) s = 70;
    else if (Q.length >= 2 && c.includes(Q)) s = 55;
    else {
      const hay = (u.description + ' ' + u.category + ' ' + (u.subgroup ?? '') + ' ' + u.section_title).toLowerCase();
      if (words.length && words.every((w) => hay.includes(w))) s = 30 + words.filter((w) => new RegExp('\\b' + w.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')).test(hay)).length;
    }
    if (s) out.push({ u, s });
  }
  out.sort((a, b) => b.s - a.s || a.u.sort_key - b.u.sort_key);
  return out.slice(0, limit).map((x) => x.u);
}

/** Units grouped by category, keeping bulletin/index order. */
export function byCategory(units: CatUnit[]) {
  const m = new Map<string, CatUnit[]>();
  for (const u of units) (m.get(u.category) ?? m.set(u.category, []).get(u.category)!).push(u);
  return [...m.entries()].map(([cat, list]) => ({ cat, list }));
}
