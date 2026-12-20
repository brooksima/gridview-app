import { slotOf, SLOT_LABEL } from './angles';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, BUCKET } from './supabase';
import type { Company, Photo } from './types';
import type { Pole } from './poles';
import { POLE_RADIUS_M, isNadir } from './poles';

export type InvStatus = 'draft' | 'suggested' | 'confirmed';
export type InvKind = 'rus_unit' | 'wire' | 'splice' | 'defect';
export type DefectCondition = 'missing' | 'detached' | 'broken' | 'damaged';
export type DefectSeverity = 'none' | 'low' | 'medium' | 'high';
export type ItemStatus = 'suggested' | 'confirmed' | 'rejected';

export interface InvPole {
  id: string; company_id: string; lat: number; lng: number; label: string | null; circuit: string | null; territory: string | null;
  photo_ids: string[]; status: InvStatus; ai_provider: string | null; ai_model: string | null; ai_run_at: string | null; ai_notes: string | null;
  confirmed_by: string | null; confirmed_at: string | null; public_demo: boolean; created_at: string; updated_at: string;
}
export interface InvItem {
  id: string; pole_id: string; company_id: string; kind: InvKind; value: string; ai_value: string | null; ai_confidence: number | null;
  source: 'ai' | 'human'; status: ItemStatus; photo_id: string | null; lat: number | null; lng: number | null; note: string | null;
  defect_condition?: DefectCondition | null; defect_severity?: DefectSeverity | null;
  reviewed_by: string | null; reviewed_at: string | null; created_at: string;
}
/** Where an inventory item (RUS unit) sits on one 0°/180° photo: x,y are 0..1 of the image width/height from the top-left. */
export interface InvAnchor {
  id: string; item_id: string; photo_id: string; company_id: string; x: number; y: number;
  source: 'ai' | 'human'; status: ItemStatus; created_by: string | null; created_at: string; updated_at: string;
  /** plain name of the part the leader points to, e.g. "pin insulator" (null = the whole unit) */
  component: string | null;
  /** RUS drawing item letter, e.g. "a" */
  item_letter: string | null;
  /** Measured component temperature in °F (radiometric thermal callouts) */
  temp_f?: number | null;
}
export interface RusUnit { code: string; section: string; category: string; section_title: string; description: string; is_guide: boolean }

/** Conductor types judged by color. No wire size: photos can't measure diameter reliably. */
export const WIRE_TYPES: { v: string; label: string; hint: string }[] = [
  { v: 'ACSR', label: 'ACSR', hint: 'Aluminum, steel core' },
  { v: 'AAC', label: 'AAC', hint: 'All aluminum' },
  { v: 'AAAC', label: 'AAAC', hint: 'Aluminum alloy' },
  { v: 'Copper', label: 'Copper', hint: 'Brown / green' },
  { v: 'Covered', label: 'Covered', hint: 'Tree wire' },
  { v: 'Unknown', label: 'Not sure', hint: 'Can\'t tell' },
];
export const wireLabel = (v: string) => WIRE_TYPES.find((w) => w.v === v)?.label ?? v;

/** Units crews pick most often, shown first in the picker. */
export const COMMON_UNITS = ['A1.1', 'A5.1', 'A6.1', 'B1.11', 'B5.21', 'C1.11', 'C1.41', 'C2.21', 'C5.21', 'C6.21', 'N1.1',
  'E1.1', 'E1.1L', 'E1.4', 'F1.8', 'F2.8', 'G1.4', 'G1.7', 'P1.1', 'S1.1', 'H1.1', 'J1.1', 'K1.1'];

export const UNIT_GROUPS: { k: string; label: string; match: (u: RusUnit) => boolean }[] = [
  { k: 'common', label: 'Common', match: (u) => COMMON_UNITS.includes(u.code) },
  { k: 'A', label: '1-phase', match: (u) => u.section === 'A' },
  { k: 'B', label: '2-phase', match: (u) => u.section === 'B' },
  { k: 'C', label: '3-phase', match: (u) => u.section === 'C' },
  { k: 'D', label: 'Double circuit', match: (u) => u.section === 'D' },
  { k: 'N', label: 'Neutral', match: (u) => u.section === 'N' },
  { k: 'E', label: 'Guys', match: (u) => u.section === 'E' },
  { k: 'F', label: 'Anchors', match: (u) => u.section === 'F' },
  { k: 'G', label: 'Transformers', match: (u) => u.section === 'G' },
  { k: 'PS', label: 'Arresters & cutouts', match: (u) => u.section === 'P' || u.section === 'S' },
  { k: 'JK', label: 'Secondary & service', match: (u) => u.section === 'J' || u.section === 'K' },
  { k: 'other', label: 'Other', match: (u) => ['H', 'M', 'Q', 'R', 'W', 'Y', 'L'].includes(u.section) },
];

const cap = (s: string) => s.toLowerCase().replace(/(^|[\s(–-])([a-z])/g, (_m, a, b) => a + b.toUpperCase()).replace(/\bCsp\b/g, 'CSP');
export const unitDesc = (u?: RusUnit | null) => (u ? cap(u.description) : '');

let unitsCache: Promise<RusUnit[]> | null = null;
export function loadRusUnits(db: SupabaseClient = supabase) {
  return unitsCache ??= (async () => {
    const { data, error } = await db.from('rus_units').select('code,section,category,section_title,description,is_guide').order('section').order('code');
    if (error) { unitsCache = null; throw error; }
    return (data ?? []) as RusUnit[];
  })();
}

export async function loadInventory(db: SupabaseClient) {
  const poles: InvPole[] = []; const items: InvItem[] = [];
  for (let off = 0; off < 20000; off += 1000) {
    const { data, error } = await db.from('inventory_poles').select('*').order('created_at').range(off, off + 999);
    if (error) throw error; poles.push(...(data as InvPole[])); if (!data || data.length < 1000) break;
  }
  for (let off = 0; off < 100000; off += 1000) {
    const { data, error } = await db.from('inventory_items').select('*').order('created_at').range(off, off + 999);
    if (error) throw error; items.push(...(data as InvItem[])); if (!data || data.length < 1000) break;
  }
  const anchors: InvAnchor[] = [];
  for (let off = 0; off < 200000; off += 1000) {
    const { data, error } = await db.from('inventory_anchors').select('*').order('created_at').range(off, off + 999);
    if (error) break; // older backend without labels: just show none
    anchors.push(...(data as InvAnchor[])); if (!data || data.length < 1000) break;
  }
  return { poles, items, anchors };
}

/** Place a new label point (an item can have several on one photo, one per component), or move one (pass id). */
export async function saveAnchor(db: SupabaseClient, a: { id?: string; itemId: string; photoId: string; x: number; y: number; component?: string | null; letter?: string | null; tempF?: number | null }) {
  const c = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000;
  const upd: Record<string, unknown> = { x: c(a.x), y: c(a.y) };
  if (a.tempF !== undefined) upd.temp_f = a.tempF;
  if (a.component !== undefined && a.id) upd.component = a.component;
  const q = a.id
    ? db.from('inventory_anchors').update(upd).eq('id', a.id)
    : db.from('inventory_anchors').insert({ item_id: a.itemId, photo_id: a.photoId, x: c(a.x), y: c(a.y), component: a.component ?? null, item_letter: a.letter ?? null, temp_f: a.tempF ?? null });
  const { data, error } = await q.select().single();
  if (error) throw new Error(/row-level security|permission denied|42501|PGRST116/i.test(error.message + error.code)
    ? 'Only the owner or the pilot who uploaded this photo can place its labels.' : error.message);
  return data as InvAnchor;
}
export async function deleteAnchor(db: SupabaseClient, id: string) {
  const { error } = await db.from('inventory_anchors').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

const M_LAT = 111320;
export const distM = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((a.lat - b.lat) * M_LAT, (a.lng - b.lng) * M_LAT * Math.cos((a.lat * Math.PI) / 180));

/** The saved inventory record for a map pole (same company, within the pole grouping radius, or sharing a photo). */
export function matchInvPole(inv: InvPole[], pole: Pole): InvPole | null {
  const ids = new Set(pole.photos.map((p) => p.id));
  let best: InvPole | null = null; let bd = Infinity;
  for (const ip of inv) {
    if (ip.company_id !== pole.company_id) continue;
    const d = ip.photo_ids.some((x) => ids.has(x)) ? 0 : distM(ip, pole);
    if (d <= POLE_RADIUS_M && d < bd) { best = ip; bd = d; }
  }
  return best;
}

export async function ensureInvPole(pole: Pole): Promise<InvPole> {
  const { data, error } = await supabase.rpc('inventory_pole_for', {
    p_company: pole.company_id, p_lat: pole.lat, p_lng: pole.lng, p_photo_ids: pole.photos.map((p) => p.id),
    p_circuit: pole.photos.find((p) => p.circuit)?.circuit ?? null, p_territory: pole.photos.find((p) => p.territory)?.territory ?? null,
  });
  if (error) throw new Error(error.message);
  return data as InvPole;
}

export interface AiStatus {
  ok: boolean; can_run: boolean; enabled?: boolean; provider?: string; model?: string; enabled_company_ids?: string[]; demo_company_id?: string;
  settings?: AiSettings; month?: { photos: number; cost: number }; key_configured?: boolean; est_cost_per_photo?: number; price_per_mtok?: [number, number];
}
export interface AiSettings {
  id: number; enabled: boolean; provider: 'mock' | 'gemini'; model: string; monthly_photo_cap: number; monthly_budget_usd: number | string;
  max_photos_per_pole: number; enabled_company_ids: string[]; updated_at: string;
  /** company id -> '12.47/7.2 kV' | '24.9/14.4 kV' | '34.5/19.9 kV' (which RUS code list the AI uses); default 12.47/7.2 kV */
  company_voltage?: Record<string, string>;
}

async function callFn<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('inventory-ai', { body });
  if (error) {
    let msg = error.message;
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* keep generic */ }
    throw new Error(msg);
  }
  if (data && data.ok === false) throw new Error(data.error || 'Something went wrong');
  return data as T;
}
export const aiStatus = () => callFn<AiStatus>({ action: 'status' });
export const aiSuggest = (poleId: string) =>
  callFn<{ ok: boolean; provider: string; model: string; photos: number; cost_usd: number; added: number; points?: number; defects?: number; auto_flagged?: boolean; dropped: string[]; kept_sample?: boolean }>({ action: 'suggest', pole_id: poleId });

export const poleLabel = (p: Pick<InvPole, 'id' | 'label'>) => p.label || 'GV-' + p.id.replace(/-/g, '').slice(0, 6).toUpperCase();
export const confLabel = (c: number | null) => (c == null ? '' : c >= 0.8 ? 'High' : c >= 0.6 ? 'Medium' : 'Low');
export const confClass = (c: number | null) => (c == null ? '' : c >= 0.8 ? 'hi' : c >= 0.6 ? 'md' : 'lo');
export const STATUS_LABEL: Record<InvStatus, string> = { draft: 'Not started', suggested: 'Needs review', confirmed: 'Confirmed' };

// ───────────── Export (CSV / Excel) ─────────────
export interface ExportOpts { companyId: string | null; onlyConfirmed: boolean; circuit?: string }
const LINK_TTL = 7 * 24 * 3600; // signed photo links last 7 days

export async function buildExport(db: SupabaseClient, companies: Company[], opts: ExportOpts) {
  const { poles: allPoles, items } = await loadInventory(db);
  let poles = allPoles.filter((p) => (!opts.companyId || p.company_id === opts.companyId) && (!opts.circuit || p.circuit === opts.circuit));
  if (opts.onlyConfirmed) poles = poles.filter((p) => p.status === 'confirmed');
  poles.sort((a, b) => (a.circuit ?? '').localeCompare(b.circuit ?? '', undefined, { numeric: true }) || a.lat - b.lat);
  const byPole = new Map<string, InvItem[]>();
  for (const it of items) if (it.status !== 'rejected') (byPole.get(it.pole_id) ?? byPole.set(it.pole_id, []).get(it.pole_id)!).push(it);
  // photos (RLS limits these to what the signed-in user may see) + short-lived signed links
  const photoIds = [...new Set(poles.flatMap((p) => p.photo_ids))];
  const photos = new Map<string, Photo>();
  for (let i = 0; i < photoIds.length; i += 200) {
    const { data } = await db.from('photos').select('*').in('id', photoIds.slice(i, i + 200));
    for (const p of (data ?? []) as Photo[]) photos.set(p.id, p);
  }
  const paths = [...photos.values()].map((p) => p.storage_path);
  const links = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 200) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + 200), LINK_TTL);
    for (const d of data ?? []) if (d.path && d.signedUrl) links.set(d.path, d.signedUrl);
  }
  const people = new Set<string>(); poles.forEach((p) => p.confirmed_by && people.add(p.confirmed_by));
  let names: Record<string, string> = {};
  if (people.size) {
    const { data } = await db.rpc('pilot_names', { ids: [...people] });
    if (data) names = Object.fromEntries((data as { id: string; full_name: string }[]).map((r) => [r.id, r.full_name]));
  }
  const coName = (id: string) => companies.find((c) => c.id === id)?.name ?? '';
  const fmt = (s: string | null) => (s ? new Date(s).toLocaleString('en-US', { timeZone: 'America/Detroit', dateStyle: 'medium', timeStyle: 'short' }) : '');
  const pct = (c: number | null) => (c == null ? '' : Math.round(c * 100) + '%');

  const poleRows: (string | number)[][] = []; const unitRows: (string | number)[][] = []; const spliceRows: (string | number)[][] = []; const defectRows: (string | number)[][] = []; const photoRows: string[][] = [];
  for (const p of poles) {
    const its = byPole.get(p.id) ?? [];
    const keep = (i: InvItem) => !opts.onlyConfirmed || i.status === 'confirmed';
    const units = its.filter((i) => i.kind === 'rus_unit' && keep(i));
    const wire = its.find((i) => i.kind === 'wire' && keep(i));
    const splices = its.filter((i) => i.kind === 'splice' && keep(i));
    const defects = its.filter((i) => i.kind === 'defect' && keep(i));
    const phs = p.photo_ids.map((id) => photos.get(id)).filter((x): x is Photo => !!x);
    const id = poleLabel(p);
    const who = p.status !== 'confirmed' ? '' : p.confirmed_by ? names[p.confirmed_by] || 'GridView crew' : p.public_demo ? 'Sample data' : 'GridView crew';
    const plinks = phs.map((ph) => links.get(ph.storage_path)).filter(Boolean) as string[];
    poleRows.push([id, coName(p.company_id), p.circuit ?? '', p.territory ?? '', +p.lat.toFixed(6), +p.lng.toFixed(6),
      units.map((u) => u.value).join('; '), wire ? wireLabel(wire.value) : '', wire && wire.status !== 'confirmed' ? pct(wire.ai_confidence) : wire ? 'Confirmed' : '',
      splices.length, splices.map((s) => +(s.lat ?? p.lat).toFixed(6) + ', ' + +(s.lng ?? p.lng).toFixed(6)).join('; '),
      STATUS_LABEL[p.status], who, fmt(p.confirmed_at), phs.length, plinks.join(' ')]);
    for (const u of units) unitRows.push([id, u.value, u.status === 'confirmed' ? 'Confirmed' : 'AI suggestion', pct(u.ai_confidence), u.source === 'ai' ? (u.ai_value !== u.value ? 'AI, corrected' : 'AI') : 'Crew']);
    for (const s of splices) {
      const ph = s.photo_id ? photos.get(s.photo_id) : undefined;
      spliceRows.push([id, +(s.lat ?? p.lat).toFixed(6), +(s.lng ?? p.lng).toFixed(6), s.status === 'confirmed' ? 'Confirmed' : 'AI suggestion', pct(s.ai_confidence), s.note ?? '', ph ? (ph.is_thermal ? 'Thermal' : 'Visual') : '', ph ? links.get(ph.storage_path) ?? '' : '']);
    }
    for (const d of defects) {
      const ph = d.photo_id ? photos.get(d.photo_id) : undefined;
      defectRows.push([id, d.value, d.defect_condition ?? 'missing', (d.defect_severity ?? 'medium').toUpperCase(), d.status === 'confirmed' ? 'Confirmed' : 'AI suggestion', d.note ?? '', ph ? links.get(ph.storage_path) ?? '' : '']);
    }
    for (const ph of phs) photoRows.push([id, ph.original_name ?? '', viewName(ph), fmt(ph.taken_at), links.get(ph.storage_path) ?? '']);
  }
  const H = {
    poles: ['Pole ID', 'Utility', 'Circuit', 'Territory', 'Latitude', 'Longitude', 'RUS units', 'Wire type', 'Wire confidence', 'Splices', 'Splice locations', 'Status', 'Confirmed by', 'Confirmed at (Eastern)', 'Photos', 'Photo links (7 days)'],
    units: ['Pole ID', 'RUS unit', 'Status', 'AI confidence', 'Source'],
    splices: ['Pole ID', 'Latitude', 'Longitude', 'Status', 'AI confidence', 'Note', 'Photo type', 'Photo link (7 days)'],
    defects: ['Pole ID', 'Part', 'Condition', 'Severity', 'Status', 'Note', 'Photo link (7 days)'],
    photos: ['Pole ID', 'File', 'View', 'Taken (Eastern)', 'Link (7 days)'],
  };
  return { H, poleRows, unitRows, spliceRows, defectRows, photoRows, count: poles.length };
}

const csvCell = (v: string | number) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export function toCsv(head: string[], rows: (string | number)[][]) {
  return '\ufeff' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
/** Save a file: browser download on web; on the Android/iOS app, write it to the app cache and open the share sheet
 *  (WebViews ignore <a download>), so it can go to Files, Drive, email, etc. */
export async function download(blob: Blob, name: string) {
  const { Capacitor } = await import('@capacitor/core');
  if (Capacitor.isNativePlatform()) {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
    const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
    const { uri } = await Filesystem.writeFile({ path: name, data: b64, directory: Directory.Cache });
    await Share.share({ title: name, files: [uri], dialogTitle: 'Save or send the inventory' }).catch(() => {});
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
export async function toXlsx(x: Awaited<ReturnType<typeof buildExport>>) {
  const { default: writeXlsxFile } = await import('write-excel-file/universal-single-thread');
  const head = (h: string[]) => h.map((v) => ({ value: v, fontWeight: 'bold' as const, backgroundColor: '#EBB54A' }));
  const sheet = (name: string, h: string[], rows: (string | number)[][], widths: number[]) =>
    ({ sheet: name, data: [head(h), ...rows], columns: widths.map((width) => ({ width })), stickyRowsCount: 1 });
  return writeXlsxFile([
    sheet('Poles', x.H.poles, x.poleRows, [12, 22, 12, 14, 12, 12, 28, 10, 12, 8, 26, 13, 18, 20, 8, 60]),
    sheet('RUS units', x.H.units, x.unitRows, [12, 12, 14, 13, 14]),
    sheet('Missing & Damaged', x.H.defects, x.defectRows, [12, 22, 12, 10, 14, 50, 60]),
    sheet('Splices', x.H.splices, x.spliceRows, [12, 12, 12, 14, 13, 50, 10, 60]),
    sheet('Photos', x.H.photos, x.photoRows, [12, 34, 11, 20, 60]),
  ]).toBlob();
}

const viewName = (ph: Photo) => { const s = slotOf(ph); return s === 'nadir' ? 'Top-down' : s === 'thermal' ? 'Thermal' : s ? SLOT_LABEL[s] + ' side' : isNadir(ph) ? 'Top-down' : 'Side view'; };

/** One label on a photo: the unit's code plus the part this point is on (wire and splices included). */
export function toCallout(a: InvAnchor, it: InvItem) {
  const temp_f = a.temp_f != null ? Number(a.temp_f) : null;
  const kind = temp_f != null ? 'thermal' as const : it.kind === 'wire' ? 'wire' as const : it.kind === 'splice' ? 'splice' as const : it.kind === 'defect' ? 'defect' as const : 'rus_unit' as const;
  const code = kind === 'wire' ? 'Wire' : kind === 'splice' ? 'Splice' : kind === 'defect' ? 'Missing / Damaged' : it.value;
  const component = a.component ?? (kind === 'wire' ? wireLabel(it.value) : kind === 'splice' ? 'splice' : kind === 'defect' ? it.value : null);
  return { id: a.id, x: a.x, y: a.y, code, component, letter: a.item_letter, temp_f, kind, suggested: it.status !== 'confirmed' || a.status !== 'confirmed' };
}
