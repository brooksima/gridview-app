import type { SupabaseClient } from '@supabase/supabase-js';
import type { Company, Photo, Severity } from './types';
import { SEV_RANK } from './types';
import type { Pole } from './poles';
import { isNadir } from './poles';
import { slotOf, SLOT_LABEL, type Slot } from './angles';
import { NETA_SHORT, NETA_WORD, thermalDelta, classifyDeltaC, type SimilarGroup } from './neta';
import { matchInvPole, unitDesc, type InvAnchor, type InvItem, type InvPole, type RusUnit } from './inventory';
import { BUCKET } from './supabase';
import { LOGO } from './base';

/** Drop boilerplate demo sentences from stored notes. */
const cleanNote = (n: string | null | undefined) => (n ?? '').replace(/Sample label read from the photo by GridView for the demo\. Not field-verified\.?/gi, '').replace(/Demo suggestion \(no AI used\)\.?/gi, '').replace(/\s+/g, ' ').trim();

/** Flagship GridView Electrical Thermography Inspection Report (matches /thermography-sample-report design).
 *  Builds one self-contained HTML file (photos embedded) that prints / saves as a Letter-size PDF. */

export interface ReportInventory { poles: InvPole[]; items: InvItem[]; anchors: InvAnchor[] }

export interface FlagshipReportOpts {
  poles: Pole[];
  companies: Company[];
  inv: ReportInventory;
  db: SupabaseClient;
  demo?: boolean;
  /** customers only see confirmed inventory items, same as the pole detail panel */
  staff?: boolean;
  scopeLabel?: string;
  units?: RusUnit[];
  onProgress?: (msg: string) => void;
}

const P_NUM: Record<Severity, string> = { high: 'P1', medium: 'P2', low: 'P3', none: 'P4' };
const P_CLS: Record<Severity, string> = { high: 'p1', medium: 'p2', low: 'p3', none: 'p4' };
const ACTION: Record<Severity, string> = {
  high: 'Major deficiency: repair immediately',
  medium: 'Probable deficiency: repair as time permits',
  low: 'Possible deficiency: warrants investigation',
  none: 'No exception: routine monitoring',
};

export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const f1 = (n: number) => n.toFixed(1);
const fToC = (f: number) => (f - 32) / 1.8;
const isThermal = (p: Photo) => p.is_thermal || p.angle_slot === 'thermal';
const tMs = (p: Photo) => new Date(p.taken_at ?? p.created_at).getTime();
const badge = (s: Severity, text?: string) => '<span class="badge ' + P_CLS[s] + '">' + esc(text ?? NETA_SHORT[s]) + '</span>';

const TZ = 'America/Detroit';
const fmtDate = (iso: string | number | Date) => new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, month: 'long', day: 'numeric', year: 'numeric' });
const fmtDateShort = (iso: string | number | Date) => new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' });
const fmtClock = (iso: string | number | Date) => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) + ' ET';

/** Inventory items that only exist to hold thermal °F tags are not findings or inventory. */
export const isThermalPlaceholder = (it: Pick<InvItem, 'note'>) => /placeholder/i.test(it.note ?? '') && /thermal/i.test(it.note ?? '');

function viewLabel(p: Photo | null): string {
  if (!p) return '';
  const s = slotOf(p);
  if (s === 'nadir') return 'Top-down view (nadir)';
  if (s === 'thermal') return 'Thermal view';
  if (s) return (s === '0' ? 'Front view' : s === '180' ? 'Opposite-side view' : 'Side view') + ' (' + SLOT_LABEL[s] + ')';
  return isNadir(p) ? 'Top-down view (nadir)' : 'Side view';
}

const ANGLE_ORDER: Record<string, number> = { '0': 0, '90': 1, '180': 2, '270': 3, nadir: 4 };

interface Pair { rgb: Photo | null; thermal: Photo | null; slot: Slot | null }

/** Pair each thermal photo with the RGB photo shot from the same spot: same DJI file number (_0022_V / _0022_T),
 *  else same capture time, else same gimbal heading within 20 s. */
export function pairPhotos(photos: Photo[]): { pairs: Pair[]; extraRgb: Photo[] } {
  const th = photos.filter(isThermal).sort((a, b) => tMs(a) - tMs(b));
  const rgb = photos.filter((p) => !isThermal(p));
  const used = new Set<string>();
  const stem = (n: string | null) => (n ?? '').replace(/_[VT]\.(jpe?g|png)$/i, '').toLowerCase();
  const pairs: Pair[] = [];
  for (const t of th) {
    let best: Photo | null = null;
    const st = stem(t.original_name);
    if (st && /_[VT]\./i.test(t.original_name ?? '')) best = rgb.find((r) => !used.has(r.id) && stem(r.original_name) === st) ?? null;
    if (!best && t.taken_at) best = rgb.find((r) => !used.has(r.id) && r.taken_at && Math.abs(tMs(r) - tMs(t)) <= 2000) ?? null;
    if (!best && t.gimbal_yaw != null) {
      const c = rgb.filter((r) => !used.has(r.id) && r.gimbal_yaw != null && Math.abs(tMs(r) - tMs(t)) <= 20000
        && Math.abs(((r.gimbal_yaw! - t.gimbal_yaw! + 540) % 360) - 180) <= 8
        && (t.gimbal_pitch == null || r.gimbal_pitch == null || Math.abs(r.gimbal_pitch - t.gimbal_pitch) <= 8));
      best = c.sort((a, b) => Math.abs(tMs(a) - tMs(t)) - Math.abs(tMs(b) - tMs(t)))[0] ?? null;
    }
    if (best) used.add(best.id);
    pairs.push({ rgb: best, thermal: t, slot: best ? slotOf(best) : null });
  }
  const extraRgb = rgb.filter((r) => !used.has(r.id));
  if (!th.length) {
    // no thermal: a clean RGB grid, preferred angles first
    extraRgb.sort((a, b) => (ANGLE_ORDER[slotOf(a) ?? 'x'] ?? 5) - (ANGLE_ORDER[slotOf(b) ?? 'x'] ?? 5) || tMs(a) - tMs(b));
  }
  pairs.sort((a, b) => (ANGLE_ORDER[a.slot ?? 'x'] ?? 5) - (ANGLE_ORDER[b.slot ?? 'x'] ?? 5));
  return { pairs, extraRgb };
}

interface TempTag { n: number; component: string; tempF: number; x: number; y: number; status: string }

interface PoleData {
  pole: Pole;
  label: string;
  territory: string;
  circuit: string;
  invPole: InvPole | null;
  items: InvItem[];
  defects: InvItem[];
  units: InvItem[];
  wires: InvItem[];
  splices: InvItem[];
  pairs: Pair[];
  extraRgb: Photo[];
  tagsByPhoto: Map<string, TempTag[]>;
  worstDelta: { group: SimilarGroup; photo: Photo } | null;
  findings: { text: string; sev: Severity; status: 'confirmed' | 'suggested' | 'recorded'; source: string }[];
  thermalCount: number;
  pairCount: number;
  first: number;
  last: number;
}

function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
}

async function shrink(blob: Blob, maxPx: number, q: number): Promise<string> {
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return c.toDataURL('image/jpeg', q);
  } catch {
    return blobToDataUrl(blob);
  }
}

async function fetchImages(db: SupabaseClient, photos: Photo[], onProgress?: (m: string) => void): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const paths = [...new Set(photos.map((p) => p.storage_path))];
  const signed = new Map<string, string>();
  for (let i = 0; i < paths.length; i += 100) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + 100), 3600);
    for (const d of data ?? []) if (d.path && d.signedUrl) signed.set(d.path, d.signedUrl);
  }
  let done = 0;
  const queue = [...photos];
  const worker = async () => {
    for (;;) {
      const p = queue.shift();
      if (!p) return;
      const url = signed.get(p.storage_path);
      if (url) {
        try {
          const r = await fetch(url);
          if (r.ok) out.set(p.id, await shrink(await r.blob(), 720, 0.62));
        } catch { /* photo unavailable: the report shows a placeholder */ }
      }
      done++;
      onProgress?.('Loading photos… ' + done + ' of ' + photos.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

async function loadLogo(): Promise<string | null> {
  try { const r = await fetch(LOGO); return r.ok ? await blobToDataUrl(await r.blob()) : null; } catch { return null; }
}

function collectPole(pl: Pole, o: FlagshipReportOpts): PoleData {
  const invPole = matchInvPole(o.inv.poles, pl);
  const visibleItem = (it: InvItem) => it.status !== 'rejected' && !isThermalPlaceholder(it) && (!!o.staff || !!o.demo || it.status === 'confirmed');
  const items = invPole ? o.inv.items.filter((i) => i.pole_id === invPole.id && visibleItem(i)) : [];
  const itemById = new Map(o.inv.items.map((i) => [i.id, i]));
  const photoIds = new Set(pl.photos.map((p) => p.id));
  const tagsByPhoto = new Map<string, TempTag[]>();
  for (const a of o.inv.anchors) {
    if (!photoIds.has(a.photo_id) || a.temp_f == null || a.status === 'rejected') continue;
    const it = itemById.get(a.item_id);
    if (!it || it.status === 'rejected') continue;
    if (!o.staff && !o.demo && (it.status !== 'confirmed' || a.status !== 'confirmed')) continue;
    const list = tagsByPhoto.get(a.photo_id) ?? tagsByPhoto.set(a.photo_id, []).get(a.photo_id)!;
    list.push({ n: 0, component: a.component || (it.kind === 'rus_unit' ? it.value : it.value) || 'Component', tempF: Number(a.temp_f), x: a.x, y: a.y, status: a.status });
  }
  for (const list of tagsByPhoto.values()) {
    list.sort((a, b) => a.y - b.y || a.x - b.x);
    list.forEach((t, i) => { t.n = i + 1; });
  }
  const { pairs, extraRgb } = pairPhotos(pl.photos);
  let worstDelta: PoleData['worstDelta'] = null;
  for (const p of pl.photos.filter(isThermal)) {
    const tags = tagsByPhoto.get(p.id);
    if (!tags?.length) continue;
    const d = thermalDelta(tags.map((t) => ({ component: t.component, temp_f: t.tempF })));
    if (d.worst && (!worstDelta || d.worst.deltaF > worstDelta.group.deltaF)) worstDelta = { group: d.worst, photo: p };
  }
  const findings: PoleData['findings'] = [];
  for (const d of items.filter((i) => i.kind === 'defect')) {
    const note = cleanNote(d.note);
    const head = d.value + (d.defect_condition ? ' — ' + d.defect_condition : '');
    findings.push({
      text: note && !note.toLowerCase().startsWith(d.value.toLowerCase()) ? head + '. ' + note : (note || head),
      sev: (d.defect_severity && d.defect_severity !== 'none' ? d.defect_severity : pl.worst) as Severity,
      status: d.status === 'confirmed' ? 'confirmed' : 'suggested',
      source: d.source === 'human' ? 'GridView crew' : 'AI inventory check',
    });
  }
  const issues = new Map<string, Severity>();
  for (const p of pl.photos) if (p.issue && p.issue.trim()) {
    const k = p.issue.trim();
    if (!issues.has(k) || SEV_RANK[p.severity] > SEV_RANK[issues.get(k)!]) issues.set(k, p.severity);
  }
  for (const [text, sev] of issues) {
    const dup = findings.some((f) => sameFinding(f.text, text));
    if (!dup) findings.push({ text, sev, status: 'recorded', source: 'Photo finding' });
  }
  const times = pl.photos.map(tMs).filter((t) => Number.isFinite(t));
  const terr = pl.photos.find((p) => p.territory)?.territory ?? invPole?.territory ?? '';
  const circ = pl.photos.find((p) => p.circuit)?.circuit ?? invPole?.circuit ?? '';
  return {
    pole: pl,
    label: invPole?.label || pl.id.slice(0, 8),
    territory: terr, circuit: circ, invPole, items,
    defects: items.filter((i) => i.kind === 'defect'),
    units: items.filter((i) => i.kind === 'rus_unit'),
    wires: items.filter((i) => i.kind === 'wire'),
    splices: items.filter((i) => i.kind === 'splice'),
    pairs, extraRgb, tagsByPhoto, worstDelta, findings,
    thermalCount: pl.photos.filter(isThermal).length,
    pairCount: pairs.filter((p) => p.rgb && p.thermal).length,
    first: times.length ? Math.min(...times) : 0,
    last: times.length ? Math.max(...times) : 0,
  };
}

/** Loose duplicate check between an inventory defect and a photo issue describing the same problem. */
function sameFinding(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/^[^:]{1,24}:\s*/, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const stop = new Set(['the', 'and', 'with', 'from', 'pole', 'top', 'near', 'has', 'are', 'its', 'appears', 'visible', 'showing']);
  const wa = new Set(x.split(' ').filter((w) => w.length > 2 && !stop.has(w)));
  const wb = new Set(y.split(' ').filter((w) => w.length > 2 && !stop.has(w)));
  if (!wa.size || !wb.size) return false;
  let hit = 0; for (const w of wa) if (wb.has(w)) hit++;
  return hit / Math.min(wa.size, wb.size) >= 0.6;
}

const statusTag = (s: 'confirmed' | 'suggested' | 'recorded') =>
  s === 'confirmed' ? '<span class="st ok">CONFIRMED</span>' : s === 'suggested' ? '<span class="st ai">AI · UNCONFIRMED</span>' : '<span class="st ok">RECORDED</span>';

function markers(tags: TempTag[]): string {
  return tags.map((t) => {
    const x = Math.max(0, Math.min(100, t.x * 100)), y = Math.max(0, Math.min(100, t.y * 100));
    const dir = y < 14 ? 'dn' : 'up';
    const ly = dir === 'up' ? -11 : 11;
    return '<span class="mk ' + dir + '" style="left:' + x.toFixed(2) + '%;top:' + y.toFixed(2) + '%">'
      + '<svg width="1" height="1"><line x1="0" y1="' + (dir === 'up' ? -5 : 5) + '" x2="0" y2="' + ly + '"/></svg>'
      + '<b>' + t.n + '</b></span>';
  }).join('');
}

function imgBox(p: Photo | null, imgs: Map<string, string>, thermal: boolean, tags: TempTag[], label: string): string {
  const src = p ? imgs.get(p.id) : null;
  return '<div class="imgwrap">' + (src ? '<img src="' + src + '" alt="' + esc(label) + '">' : '<div class="noimg">' + (p ? 'Photo unavailable' : 'No matching RGB photo') + '</div>')
    + (thermal && tags.length ? markers(tags) : '')
    + '<span class="imglab' + (thermal ? ' th' : '') + '">' + esc(label) + '</span></div>';
}

function deltaReadout(tags: TempTag[]): string {
  if (!tags.length) return 'No component temperature tags saved on this thermal photo.';
  const d = thermalDelta(tags.map((t) => ({ component: t.component, temp_f: t.tempF })));
  if (d.worst) {
    const w = d.worst;
    return 'NETA Thermal ΔT: <b>' + f1(w.deltaF) + ' °F (' + f1(w.deltaC) + ' °C)</b> · ' + esc(w.label) + ' (' + w.count + ' tagged) → ' + badge(w.severity);
  }
  return (d.maxF != null ? 'Hottest tag ' + f1(d.maxF) + ' °F · ' : '') + 'No similar-component pair tagged for ΔT';
}

const CSS = "*{box-sizing:border-box}\nhtml,body{margin:0;padding:0;background:#e8ecf0;color:#1b2631;font-family:Inter,\"Source Sans 3\",Roboto,Arial,sans-serif;font-size:10pt;line-height:1.38}\n.page{background:#fff;width:8.5in;min-height:11in;margin:18px auto;padding:0.45in 0.5in 0.55in;position:relative;box-shadow:0 2px 14px rgba(0,0,0,.15)}\nh1,h2,h3{margin:0;color:#0d1b2a}\nh2{font-size:15pt;line-height:1.2}\nh3{font-size:10.5pt;margin-bottom:5px}\np{margin:4px 0 6px}\n.small{font-size:8pt;color:#52606d}\n.eyebrow{font-size:8pt;letter-spacing:.12em;text-transform:uppercase;color:#8a6a00;font-weight:700}\n.sub{font-size:9pt;color:#52606d;margin-top:2px}\n.toolbar{position:sticky;top:0;z-index:50;display:flex;gap:10px;align-items:center;justify-content:flex-end;flex-wrap:wrap;background:#0d1b2a;color:#fff;padding:10px 18px;box-shadow:0 2px 10px rgba(0,0,0,.25)}\n.toolbar .tb-title{margin-right:auto;font-weight:700;font-size:10pt;color:#ffc627;letter-spacing:.04em}\n.toolbar button{background:#ffc627;color:#0d1b2a;border:0;border-radius:6px;padding:9px 14px;font-size:10pt;font-weight:700;cursor:pointer}\n.toolbar button.alt{background:transparent;color:#fff;border:1px solid #5b6b7d}\n.toolbar .hint{font-size:8.5pt;color:#cfd8e3}\n.samplebar{background:#ffc627;color:#0d1b2a;font-weight:800;letter-spacing:.14em;text-align:center;font-size:9pt;padding:5px 8px;border-radius:4px}\n.cover{padding:0;overflow:hidden;display:flex;flex-direction:column}\n.cover .samplebar{border-radius:0}\n.hero{background:#0d1b2a;color:#fff;padding:0.42in 0.55in 0.4in;display:flex;gap:24px;align-items:center}\n.hero img.logo{width:2.25in;background:#fff;border-radius:8px;padding:8px}\n.hero h1{color:#fff;font-size:25pt;line-height:1.08;letter-spacing:.01em}\n.hero .hl{color:#ffc627;font-weight:700;font-size:11pt;margin-top:8px}\n.hero .hs{color:#cfd8e3;font-size:9.5pt;margin-top:4px}\n.coverbody{padding:0.3in 0.55in 0.5in;flex:1}\n.metagrid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 14px}\n.metagrid div{border:1px solid #d9dee4;border-left:4px solid #0d1b2a;border-radius:4px;padding:6px 9px}\n.metagrid b{display:block;font-size:7.6pt;text-transform:uppercase;letter-spacing:.08em;color:#52606d}\n.metagrid span{font-size:9.3pt;font-weight:600}\n.coverpair{display:grid;grid-template-columns:1fr 1fr;gap:10px}\n.coverpair img{width:100%;display:block;border-radius:4px;aspect-ratio:4/3;object-fit:cover}\n.coverpair figcaption{font-size:8pt;color:#52606d;margin-top:3px}\nfigure{margin:0}\n.notice{border:1px solid #e2c25a;background:#fff8e1;border-radius:5px;padding:8px 11px;font-size:8.6pt;margin-top:12px}\n.notice b{color:#6b5200}\n.coverfoot{background:#0d1b2a;color:#d6dee8;font-size:8.5pt;padding:9px 0.55in;display:flex;justify-content:space-between;gap:12px}\n.sec{margin-top:14px}\n.sec h2{border-bottom:3px solid #ffc627;padding-bottom:3px;margin-bottom:8px;display:inline-block}\n.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0 10px}\n.kpi{background:#0d1b2a;color:#fff;border-radius:6px;padding:8px 10px}\n.kpi b{display:block;font-size:7.5pt;letter-spacing:.08em;text-transform:uppercase;color:#ffc627}\n.kpi .v{font-size:15pt;font-weight:800;line-height:1.15;margin-top:2px}\n.kpi .s{font-size:7.8pt;color:#cfd8e3}\n.kpi.k1{border-top:4px solid #e08585}.kpi.k2{border-top:4px solid #f0a868}.kpi.k3{border-top:4px solid #e2c25a}.kpi.k4{border-top:4px solid #8fd3a6}\ntable{border-collapse:collapse;width:100%;font-size:8.6pt}\nth,td{border:1px solid #d9dee4;padding:4px 6px;vertical-align:top;text-align:left}\nthead{display:table-header-group}\nthead th{background:#0d1b2a;color:#fff;font-weight:600;border-color:#0d1b2a}\ntd.r,th.r{text-align:right;white-space:nowrap}\ntbody tr:nth-child(even) td{background:#f5f7f9}\n.badge{display:inline-block;border-radius:10px;padding:1px 8px;font-weight:800;font-size:8pt;white-space:nowrap;border:1px solid transparent}\n.p4{background:#dcf5e4;color:#0b5d2a;border-color:#8fd3a6}\n.p3{background:#fff3c4;color:#6b5200;border-color:#e2c25a}\n.p2{background:#ffe0c2;color:#8a3b00;border-color:#f0a868}\n.p1{background:#f9d2d2;color:#8c1414;border-color:#e08585}\n.st{display:inline-block;font-size:7pt;font-weight:800;letter-spacing:.06em;border-radius:3px;padding:1px 5px;vertical-align:middle;white-space:nowrap}\n.st.ok{background:#0b6b3a;color:#fff}\n.st.ai{background:#6b5200;color:#fff}\n.real{display:inline-block;background:#0b6b3a;color:#fff;font-size:7pt;font-weight:800;letter-spacing:.06em;border-radius:3px;padding:1px 5px;vertical-align:middle}\n.neta td.c{text-align:center}\n.legend{font-size:8.2pt;color:#3e4c59;margin-top:5px}\n.metapanel{display:grid;grid-template-columns:1fr 1fr;gap:12px}\n.metapanel table th{width:44%;background:#f0f3f6;color:#1b2631;font-weight:600;border-color:#d9dee4}\n.cardhead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:3px solid #ffc627;padding-bottom:6px;margin-bottom:10px}\n.cardbadge{text-align:right}\n.cardbadge .badge{font-size:10pt;padding:3px 12px}\n.pair{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px}\n.pair.single{grid-template-columns:1fr 1fr}\n.imgwrap{position:relative;border-radius:5px;overflow:hidden;border:1px solid #c9d1d9;background:#000}\n.imgwrap img{width:100%;display:block;aspect-ratio:5/4;object-fit:contain;background:#0d1b2a}\n.imglab{position:absolute;left:6px;top:6px;background:rgba(13,27,42,.82);color:#fff;font-size:7.6pt;font-weight:700;padding:2px 7px;border-radius:3px;letter-spacing:.04em}\n.imglab.th{background:rgba(0,0,0,.7);color:#ffc627}\n.pair figcaption{font-size:7.6pt;color:#52606d;margin-top:3px}\n.noimg{aspect-ratio:5/4;display:flex;align-items:center;justify-content:center;color:#cfd8e3;font-size:8.5pt;background:#0d1b2a}\n.mk{position:absolute;width:0;height:0}\n.mk i{position:absolute;left:0;top:0;width:9px;height:9px;border-radius:50%;border:1.5px solid #00e5ff;transform:translate(-50%,-50%);box-shadow:0 0 0 1px rgba(0,0,0,.55)}\n.mk b{position:absolute;background:#fff;color:#0d1b2a;border:1.5px solid #00e5ff;border-radius:9px;font-weight:800;font-size:7.5pt;line-height:1;padding:1px 4px;box-shadow:0 0 0 1px rgba(0,0,0,.5);white-space:nowrap}\n.mk.up b{transform:translate(-50%,calc(-100% - 11px))}\n.mk.dn b{transform:translate(-50%,11px)}\n.mk svg{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}\n.mk svg line{stroke:#00e5ff;stroke-width:1.2}\n.rgbgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:8px}\n.rgbgrid .imgwrap img{aspect-ratio:4/3}\n.rgbgrid figcaption{font-size:7.6pt;color:#52606d;margin-top:3px}\n.twocol{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:10px}\n.panel{border:1px solid #d9dee4;border-radius:6px;padding:8px 10px}\n.tags td.num{font-weight:800;text-align:center;width:22px}\n.kv th{background:#f0f3f6;color:#1b2631;font-weight:600;width:46%;border-color:#d9dee4}\n.callout{margin-top:10px;border-left:5px solid #22c55e;background:#f1faf4;border-radius:4px;padding:8px 11px;font-size:9pt}\n.callout.w3{border-left-color:#e2c25a;background:#fffbea}\n.callout.w2{border-left-color:#f0a868;background:#fff5ec}\n.callout.w1{border-left-color:#e08585;background:#fdf1f1}\n.pairblock{margin-top:6px}\n.readout{margin-top:5px;font-size:8.4pt;color:#1b2631;background:#f0f3f6;border-radius:4px;padding:4px 8px}\n.steps{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:6px}\n.step{border:1px solid #d9dee4;border-top:4px solid #0d1b2a;border-radius:5px;padding:7px 9px;font-size:8.5pt}\n.step b{display:block;color:#0d1b2a;margin-bottom:2px}\n.contact{display:grid;grid-template-columns:1fr;gap:16px;align-items:center;background:#0d1b2a;color:#fff;border-radius:6px;padding:12px 16px;margin-top:12px}\n.contact a{color:#ffc627}\n.pfoot{display:none;position:absolute;bottom:0.22in;left:0.5in;right:0.5in;justify-content:space-between;font-size:7.5pt;color:#7b8794;border-top:1px solid #e3e7eb;padding-top:3px}\n.rfoot{display:none}\n.rfoot{display:block;margin:10px auto 0;max-width:8.5in;text-align:center;font-size:7.5pt;color:#7b8794}\n.find td:first-child{width:52%}\nul{margin:4px 0 4px 18px;padding:0}\nli{margin:2px 0}\n@media print{\n  html,body{background:#fff}\n  .toolbar{display:none !important}\n  .page{margin:0;box-shadow:none;width:auto;min-height:auto;padding:0.05in 0.05in 0.1in}\n  .page{min-height:0 !important}\n  .cover{display:block;padding:0;min-height:0 !important;page-break-after:always;break-after:page}\n  .coverfoot{break-inside:avoid;white-space:nowrap;font-size:7.6pt;padding-top:7px;padding-bottom:7px}\n  .coverbody{padding-bottom:0.25in}\n  .coverpair img{aspect-ratio:16/9;max-height:2.35in}\n  .cover .hero{padding-top:0.3in;padding-bottom:0.3in}\n  .hero{margin:0 -0.05in}\n  .newpage{break-before:page;page-break-before:always}\n  .callout,.kpi,.contact,figure,.notice,.pairblock,.readout,tr,.step,.metagrid div,.panel,.twocol,.metapanel{break-inside:avoid;page-break-inside:avoid}\n  h2,h3,.cardhead{break-after:avoid;page-break-after:avoid}\n  .rfoot{display:block;position:fixed;bottom:0;left:0;right:0;font-size:7.5pt;color:#7b8794;border-top:1px solid #e3e7eb;padding-top:3px;background:#fff}\n  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}\n}\n@page{size:letter;margin:0.4in 0.45in 0.5in}\n@media screen and (max-width:820px){\n  .page{width:auto;margin:8px;padding:16px;min-height:0}\n  .hero{flex-direction:column;align-items:flex-start;padding:18px}\n  .metagrid,.kpis,.steps{grid-template-columns:1fr 1fr}\n  .pair,.twocol,.metapanel,.coverpair{grid-template-columns:1fr}\n  .rgbgrid{grid-template-columns:1fr 1fr}\n  .coverfoot{flex-direction:column;gap:3px}\n  .pfoot{display:none}\n  .toolbar .hint{display:none}\n}";

export async function buildFlagshipReport(o: FlagshipReportOpts): Promise<{ html: string; filename: string; poles: number }> {
  const data = o.poles.map((pl) => collectPole(pl, o))
    .sort((a, b) => SEV_RANK[b.pole.worst] - SEV_RANK[a.pole.worst] || a.territory.localeCompare(b.territory) || a.label.localeCompare(b.label, undefined, { numeric: true }));
  const need: Photo[] = [];
  for (const d of data) {
    for (const pr of d.pairs) { if (pr.rgb) need.push(pr.rgb); if (pr.thermal) need.push(pr.thermal); }
    need.push(...d.extraRgb.slice(0, 6));
  }
  const [imgs, logo] = await Promise.all([fetchImages(o.db, need, o.onProgress), loadLogo()]);
  o.onProgress?.('Building report…');

  const coName = (id: string) => (o.companies.find((c) => c.id === id)?.name ?? '').replace(/\s*\(demo data\)\s*$/i, '');
  const unitBy = new Map((o.units ?? []).map((u) => [u.code, u]));
  const demo = !!o.demo;
  const n = data.length;
  const single = n === 1;
  const count = (s: Severity) => data.filter((d) => d.pole.worst === s).length;
  const totalPhotos = data.reduce((s, d) => s + d.pole.photos.length, 0);
  const thermalPhotos = data.reduce((s, d) => s + d.thermalCount, 0);
  const pairTotal = data.reduce((s, d) => s + d.pairCount, 0);
  const territories = [...new Set(data.map((d) => d.territory).filter(Boolean))];
  const circuits = [...new Set(data.map((d) => d.circuit).filter(Boolean))];
  const companies = [...new Set(data.map((d) => coName(d.pole.company_id)).filter(Boolean))];
  const firsts = data.map((d) => d.first).filter(Boolean), lasts = data.map((d) => d.last).filter(Boolean);
  const firstT = firsts.length ? Math.min(...firsts) : 0, lastT = lasts.length ? Math.max(...lasts) : 0;
  const dateRange = !firstT ? 'Not recorded' : fmtDate(firstT) === fmtDate(lastT) ? fmtDate(firstT) : fmtDate(firstT) + ' – ' + fmtDate(lastT);
  let maxD: { d: PoleData; g: SimilarGroup } | null = null;
  for (const d of data) if (d.worstDelta && (!maxD || d.worstDelta.group.deltaF > maxD.g.deltaF)) maxD = { d, g: d.worstDelta.group };
  const scope = o.scopeLabel ?? (single ? 'Single pole · ' + data[0].label : 'All loaded poles');
  const title = 'Electrical Thermography Inspection Report';
  const barText = demo ? 'DEMO INSPECTION REPORT · PUBLIC DEMO POLES' : 'GRIDVIEW UAS SERVICES · ELECTRICAL INFRARED INSPECTION';
  const footText = 'GridView UAS Services LLC · ' + (demo ? 'Demo ' : '') + title;
  const genDate = fmtDate(new Date());

  const coverPair = (() => {
    for (const d of data) for (const pr of d.pairs) if (pr.rgb && pr.thermal && imgs.get(pr.rgb.id) && imgs.get(pr.thermal.id)) return { d, pr };
    const d = data.find((x) => x.pole.photos.some((p) => !isThermal(p) && imgs.get(p.id)));
    return d ? { d, pr: { rgb: d.pole.photos.find((p) => !isThermal(p) && imgs.get(p.id)) ?? null, thermal: null, slot: null } as Pair } : null;
  })();

  const parts: string[] = [];
  parts.push('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
    + '<title>' + esc((demo ? 'Demo ' : '') + title + (single ? ' · ' + data[0].label : '') + ' · GridView UAS Services LLC') + '</title><style>' + CSS + '</style></head><body>');
  parts.push('<div class="toolbar"><span class="tb-title">GridView UAS Services · ' + esc(title) + '</span><span class="hint">On iPhone: Share → Print, or Save to Files as PDF</span>'
    + '<button type="button" onclick="window.print()">Print / Save as PDF</button><button type="button" class="alt" onclick="gvDownload()">Download HTML</button></div>');

  // ── Cover ──
  parts.push('<section class="page cover"><div class="samplebar">' + esc(barText) + '</div><div class="hero">'
    + (logo ? '<img class="logo" src="' + logo + '" alt="GridView UAS Services LLC logo">' : '')
    + '<div><h1>' + (demo ? 'DEMO ' : '') + 'ELECTRICAL THERMOGRAPHY INSPECTION REPORT</h1>'
    + '<div class="hl">Overhead Distribution Infrared Survey · ANSI/NETA MTS Severity Framework</div>'
    + '<div class="hs">' + esc(single ? 'Single-pole report · ' + data[0].label : scope) + '</div></div></div><div class="coverbody"><div class="metagrid">'
    + '<div><b>Prepared by</b><span>GridView UAS Services LLC<br>7930 Todd Rd, Temperance, MI 48182</span></div>'
    + '<div><b>Inspection pilot</b><span>Matt Brooks<br>FAA Part 107 Remote Pilot #5102644</span></div>'
    + '<div><b>Contact</b><span>matt@gridviewuasservices.com<br>(734) 770-8830</span></div>'
    + '<div><b>Client / company</b><span>' + esc(companies.join(', ') || '—') + '</span></div>'
    + '<div><b>Territory / circuit</b><span>' + esc(territories.join(', ') || '—') + (circuits.length ? '<br>' + esc(circuits.join(', ')) : '') + '</span></div>'
    + '<div><b>Imagery captured</b><span>' + esc(dateRange) + '</span></div>'
    + '<div><b>Aircraft &amp; sensors</b><span>DJI Matrice 4T<br>Radiometric thermal + RGB cameras</span></div>'
    + '<div><b>Assets in this report</b><span>' + n + ' pole' + (n === 1 ? '' : 's') + '<br>' + totalPhotos + ' photos · ' + pairTotal + ' RGB + thermal pair' + (pairTotal === 1 ? '' : 's') + '</span></div>'
    + '<div><b>Report generated</b><span>' + esc(genDate) + '<br><span class="small">' + esc(scope) + '</span></span></div>'
    + '</div>');
  if (coverPair) {
    const { d, pr } = coverPair;
    parts.push('<div class="coverpair"><figure>' + (pr.rgb && imgs.get(pr.rgb.id) ? '<img src="' + imgs.get(pr.rgb.id) + '" alt="RGB photo of pole ' + esc(d.label) + '">' : '') + '<figcaption>RGB visual · Pole ' + esc(d.label) + (pr.rgb ? ' · ' + esc(viewLabel(pr.rgb)) : '') + '</figcaption></figure>'
      + (pr.thermal ? '<figure>' + (imgs.get(pr.thermal.id) ? '<img src="' + imgs.get(pr.thermal.id) + '" alt="Thermal photo of pole ' + esc(d.label) + '">' : '') + '<figcaption>Radiometric thermal · Pole ' + esc(d.label) + '</figcaption></figure>' : '')
      + '</div>');
  }
  parts.push('<div class="notice"><b>How to read this report:</b> Each pole sheet pairs the visual (RGB) photo with the radiometric thermal photo taken from the same spot where both exist. Component temperatures come from the temperature tags saved in the GridView app. NETA priorities P1–P4 follow ANSI/NETA MTS Table 100.18 for temperature differences and the priority recorded on each pole. Findings marked <span class="st ai">AI · UNCONFIRMED</span> were flagged by the inventory check and have not been confirmed by a GridView reviewer.'
    + (demo ? ' This demo report uses GridView\'s public demo poles.' : '') + '</div></div>'
    + '<div class="coverfoot"><span>7930 Todd Rd, Temperance, MI 48182 · gridviewuasservices.com · matt@gridviewuasservices.com · (734) 770-8830</span><span>FAA Part 107 Cert #5102644</span></div></section>');

  // ── Executive summary ──
  parts.push('<section class="page"><div class="samplebar">' + esc(barText) + '</div><div class="sec" style="margin-top:10px"><h2>1 · Executive Summary</h2></div>'
    + '<p>This report covers <b>' + n + ' pole' + (n === 1 ? '' : 's') + '</b> (' + esc(scope.toLowerCase()) + ') with ' + totalPhotos + ' photo' + (totalPhotos === 1 ? '' : 's') + ', including ' + thermalPhotos + ' thermal photo' + (thermalPhotos === 1 ? '' : 's') + ' and ' + pairTotal + ' matched RGB + thermal pair' + (pairTotal === 1 ? '' : 's') + '. '
    + 'Poles by recorded NETA priority: <b>P1 ' + count('high') + ' · P2 ' + count('medium') + ' · P3 ' + count('low') + ' · P4 ' + count('none') + '</b>.'
    + (maxD ? ' The largest similar-component temperature difference from saved thermal tags is <b>' + f1(maxD.g.deltaF) + ' °F (' + f1(maxD.g.deltaC) + ' °C)</b> on pole ' + esc(maxD.d.label) + ' (' + esc(maxD.g.label) + '), which rates ' + esc(NETA_SHORT[maxD.g.severity]) + ' on the similar-component scale.' : ' No similar-component temperature pairs are tagged in this selection.') + '</p>');
  parts.push('<div class="kpis">'
    + '<div class="kpi"><b>Total poles</b><div class="v">' + n + '</div><div class="s">' + totalPhotos + ' photos · ' + esc(territories.length + ' territor' + (territories.length === 1 ? 'y' : 'ies')) + '</div></div>'
    + '<div class="kpi"><b>Thermal pairs</b><div class="v">' + pairTotal + '</div><div class="s">' + thermalPhotos + ' thermal photos · matched RGB + thermal</div></div>'
    + '<div class="kpi k1"><b>P1 Major</b><div class="v">' + count('high') + '</div><div class="s">Repair immediately</div></div>'
    + '<div class="kpi k2"><b>P2 Probable</b><div class="v">' + count('medium') + '</div><div class="s">Repair as time permits</div></div>'
    + '<div class="kpi k3"><b>P3 Possible</b><div class="v">' + count('low') + '</div><div class="s">Warrants investigation</div></div>'
    + '<div class="kpi k4"><b>P4 Baseline</b><div class="v">' + count('none') + '</div><div class="s">Routine monitoring</div></div>'
    + '</div>');

  // Summary table
  parts.push('<h3 style="margin-top:12px">Summary of Inspected Poles</h3><table><thead><tr><th>Pole</th><th>Territory / Circuit</th><th>GPS</th><th>NETA priority</th><th>Key finding / ΔT</th><th class="r">Photos</th></tr></thead><tbody>');
  for (const d of data) {
    const kf: string[] = [];
    const top = [...d.findings].sort((a, b) => SEV_RANK[b.sev] - SEV_RANK[a.sev])[0];
    if (top) kf.push(esc(top.text) + ' ' + statusTag(top.status) + (d.findings.length > 1 ? ' <span class="small">(+' + (d.findings.length - 1) + ' more)</span>' : ''));
    if (d.worstDelta) kf.push('ΔT ' + f1(d.worstDelta.group.deltaF) + ' °F (' + f1(d.worstDelta.group.deltaC) + ' °C) · ' + esc(d.worstDelta.group.label));
    if (!kf.length) kf.push(d.pole.worst === 'none' ? 'No findings recorded' : 'Priority recorded on pole photos');
    parts.push('<tr><td><b>' + esc(d.label) + '</b>' + (d.label !== d.pole.id.slice(0, 8) ? '<br><span class="small tnum">ID ' + esc(d.pole.id.slice(0, 8)) + '</span>' : '') + '</td>'
      + '<td>' + esc(d.territory || '—') + (d.circuit ? '<br><span class="small">' + esc(d.circuit) + '</span>' : '') + '</td>'
      + '<td style="white-space:nowrap">' + d.pole.lat.toFixed(6) + ',<br>' + d.pole.lng.toFixed(6) + '</td>'
      + '<td>' + badge(d.pole.worst) + '</td><td>' + kf.join('<br>') + '</td><td class="r">' + d.pole.photos.length + (d.thermalCount ? '<br><span class="small">' + d.thermalCount + ' thermal</span>' : '') + '</td></tr>');
  }
  if (!data.length) parts.push('<tr><td colspan="6">No poles in this selection.</td></tr>');
  parts.push('</tbody></table><div class="legend">NETA priority = the highest priority recorded on the pole\'s photos in the GridView app. ΔT = largest temperature difference between similar tagged components on one thermal photo.</div>');

  // NETA table
  parts.push('<div class="sec"><h2>2 · ANSI/NETA MTS ΔT Severity Reference</h2></div><table class="neta"><thead><tr><th>Priority (this report)</th><th class="c">ΔT between similar components under similar load</th><th class="c">ΔT between component and ambient air</th><th>NETA suggested action</th></tr></thead><tbody>'
    + '<tr><td>' + badge('none', 'P4') + ' Normal / Baseline</td><td class="c">Under 1 °C (under 1.8 °F)</td><td class="c">Under 1 °C (under 1.8 °F)</td><td>No exception; routine monitoring</td></tr>'
    + '<tr><td>' + badge('low', 'P3') + ' Possible deficiency</td><td class="c">1 – 3 °C (1.8 – 5.4 °F)</td><td class="c">1 – 10 °C (1.8 – 18 °F)</td><td>Possible deficiency; warrants investigation</td></tr>'
    + '<tr><td>' + badge('medium', 'P2') + ' Probable deficiency</td><td class="c">4 – 15 °C (7.2 – 27 °F)</td><td class="c">11 – 20 °C (19.8 – 36 °F)</td><td>Indicates probable deficiency; repair as time permits</td></tr>'
    + '<tr><td>' + badge('medium', 'P2') + ' Elevated (ambient basis only)</td><td class="c">No equivalent range</td><td class="c">21 – 40 °C (37.8 – 72 °F)</td><td>Monitor until corrective measures can be accomplished</td></tr>'
    + '<tr><td>' + badge('high', 'P1') + ' Major deficiency</td><td class="c">Over 15 °C (over 27 °F)</td><td class="c">Over 40 °C (over 72 °F)</td><td>Major discrepancy; repair immediately</td></tr>'
    + '</tbody></table><div class="legend">Source: ANSI/NETA MTS, Table 100.18, <i>Thermographic Survey – Suggested Actions Based on Temperature Rise</i>. NETA gives the °C ranges and suggested actions; °F values are conversions of the temperature difference (× 1.8). The table does not number priorities; the P1–P4 labels are GridView\'s reporting labels. NETA notes these are guidelines where no consensus standard exists, and that heating rises roughly with the square of the load current, so light-load surveys can hide problems.</div>');

  // Metadata
  parts.push('<div class="sec"><h2>3 · Capture &amp; Location Metadata</h2></div><div class="metapanel"><div><h3>Camera &amp; Capture</h3><table class="kv">'
    + '<tr><th>Aircraft</th><td>DJI Matrice 4T (M4T)</td></tr>'
    + '<tr><th>Thermal sensor</th><td>Radiometric thermal camera</td></tr>'
    + '<tr><th>Capture dates</th><td>' + esc(dateRange) + (firstT ? '<br><span class="small">' + esc(fmtClock(firstT)) + (lastT !== firstT ? ' – ' + esc(fmtDateShort(lastT)) + ' ' + esc(fmtClock(lastT)) : '') + '</span>' : '') + '</td></tr>'
    + '<tr><th>Photos</th><td>' + totalPhotos + ' total · ' + (totalPhotos - thermalPhotos) + ' RGB · ' + thermalPhotos + ' thermal</td></tr>'
    + '<tr><th>Temperature tags</th><td>GridView component temperature tags saved in the app</td></tr>'
    + '</table></div><div><h3>Scope</h3><table class="kv">'
    + '<tr><th>Report scope</th><td>' + esc(scope) + '</td></tr>'
    + '<tr><th>Company</th><td>' + esc(companies.join(', ') || '—') + '</td></tr>'
    + '<tr><th>Territory</th><td>' + esc(territories.join(', ') || '—') + '</td></tr>'
    + '<tr><th>Circuit</th><td>' + esc(circuits.join(', ') || 'Not recorded') + '</td></tr>'
    + '<tr><th>Ambient / load conditions</th><td>Not recorded</td></tr>'
    + '</table></div></div><div class="pfoot"><span>' + esc(footText) + '</span><span></span></div></section>');

  // ── Pole sheets ──
  data.forEach((d, i) => {
    const pl = d.pole;
    const w = pl.worst;
    parts.push('<section class="page card newpage"><div class="samplebar" style="margin-bottom:10px">' + esc(barText) + '</div><div class="cardhead"><div>'
      + '<div class="eyebrow">Pole Inspection Sheet ' + (i + 1) + ' of ' + n + ' · GridView field imagery</div>'
      + '<h2>' + esc(d.label) + (d.territory || d.circuit ? ' · ' + esc([d.territory, d.circuit].filter(Boolean).join(' · ')) : '') + '</h2>'
      + '<div class="sub">GPS ' + pl.lat.toFixed(6) + ', ' + pl.lng.toFixed(6) + ' · ' + esc(coName(pl.company_id) || '—') + ' · ' + pl.photos.length + ' photos (' + d.thermalCount + ' thermal)'
      + (d.first ? ' · Captured ' + esc(fmtDate(d.first)) + (fmtDate(d.first) !== fmtDate(d.last) ? ' – ' + esc(fmtDate(d.last)) : '') : '')
      + (d.label !== pl.id.slice(0, 8) ? ' · ID ' + esc(pl.id.slice(0, 8)) : '') + '</div></div>'
      + '<div class="cardbadge">' + badge(w, P_NUM[w] + ' · ' + NETA_WORD[w]) + '<div class="small">' + esc(ACTION[w]) + '</div></div></div>');

    if (d.pairs.length) {
      d.pairs.forEach((pr, k) => {
        const tags = pr.thermal ? d.tagsByPhoto.get(pr.thermal.id) ?? [] : [];
        const vl = pr.rgb ? viewLabel(pr.rgb) : 'Thermal view';
        parts.push('<div class="pairblock">' + (d.pairs.length > 1 ? '<h3 style="margin-top:8px">View ' + (k + 1) + ' · ' + esc(vl) + '</h3>' : '<h3>' + esc(vl) + '</h3>')
          + '<div class="pair"><figure>' + imgBox(pr.rgb, imgs, false, [], 'RGB Visual') + '<figcaption>' + esc(pr.rgb?.original_name ?? (pr.rgb ? 'RGB photo' : '')) + (pr.rgb ? ' · visual reference for component identification' : '') + '</figcaption></figure>'
          + '<figure>' + imgBox(pr.thermal, imgs, true, tags, 'Radiometric Thermal') + '<figcaption>' + esc(pr.thermal?.original_name ?? 'Thermal photo') + (tags.length ? ' · numbers = GridView component temperature tags' : '') + '</figcaption></figure></div>');
        if (pr.thermal) {
          parts.push('<div class="readout">' + deltaReadout(tags) + '</div>');
          if (tags.length && k === 0) {
            // tag table for the first thermal view; later views list tags compactly
          }
          if (tags.length) {
            parts.push('<table class="tags" style="margin-top:5px"><thead><tr><th>#</th><th>Component</th><th class="r">Reading</th><th class="r"></th></tr></thead><tbody>'
              + tags.map((t) => '<tr><td class="num">' + t.n + '</td><td>' + esc(t.component) + '</td><td class="r">' + f1(t.tempF) + ' °F</td><td class="r">' + f1(fToC(t.tempF)) + ' °C</td></tr>').join('')
              + '</tbody></table>');
          }
        }
        parts.push('</div>');
      });
      const extra = d.extraRgb.slice(0, 6);
      if (extra.length) {
        parts.push('<div class="pairblock"><h3 style="margin-top:10px">Additional visual photos</h3><div class="rgbgrid">'
          + extra.map((p) => '<figure>' + imgBox(p, imgs, false, [], viewLabel(p)) + '<figcaption>' + esc(p.original_name ?? '') + '</figcaption></figure>').join('')
          + '</div>' + (d.extraRgb.length > extra.length ? '<div class="legend">' + (d.extraRgb.length - extra.length) + ' more photo(s) available in the GridView app.</div>' : '') + '</div>');
      }
    } else {
      const g = d.extraRgb.slice(0, 6);
      parts.push('<div class="pairblock"><h3>Visual (RGB) photos · no thermal photo at this pole</h3><div class="rgbgrid">'
        + g.map((p) => '<figure>' + imgBox(p, imgs, false, [], viewLabel(p)) + '<figcaption>' + esc(p.original_name ?? '') + '</figcaption></figure>').join('')
        + '</div>' + (d.extraRgb.length > g.length ? '<div class="legend">' + (d.extraRgb.length - g.length) + ' more photo(s) available in the GridView app.</div>' : '') + '</div>');
    }

    // findings + radiometric readout
    const wd = d.worstDelta;
    parts.push('<div class="twocol"><div class="panel"><h3>Findings</h3>');
    if (d.findings.length) {
      parts.push('<table class="find"><thead><tr><th>Finding</th><th>Priority</th><th>Status</th></tr></thead><tbody>'
        + d.findings.map((f) => '<tr><td>' + esc(f.text) + '<br><span class="small">' + esc(f.source) + '</span></td><td>' + badge(f.sev) + '</td><td>' + statusTag(f.status) + '</td></tr>').join('')
        + '</tbody></table>');
    } else parts.push('<p class="small">No findings recorded for this pole.</p>');
    parts.push('</div><div class="panel"><h3>Radiometric Readout</h3><table class="kv">');
    const allTags = [...d.tagsByPhoto.values()].flat();
    const hottest = allTags.length ? allTags.reduce((a, b) => (b.tempF > a.tempF ? b : a)) : null;
    parts.push('<tr><th>Warmest tagged component</th><td>' + (hottest ? f1(hottest.tempF) + ' °F (' + f1(fToC(hottest.tempF)) + ' °C) · ' + esc(hottest.component) : 'No temperature tags') + '</td></tr>');
    parts.push('<tr><th>Temperature tags</th><td>' + allTags.length + ' on ' + d.tagsByPhoto.size + ' thermal photo' + (d.tagsByPhoto.size === 1 ? '' : 's') + '</td></tr>'
      + '<tr><th>Reference (similar component)</th><td>' + (wd ? f1(wd.group.minF) + ' °F' : 'n/a') + '</td></tr>'
      + '<tr><th>ΔT (similar components)</th><td>' + (wd ? '<b>' + f1(wd.group.deltaF) + ' °F / ' + f1(wd.group.deltaC) + ' °C</b> · ' + esc(wd.group.label) : 'n/a') + '</td></tr>'
      + '<tr><th>Comparison basis</th><td>' + (wd ? 'Similar components on the same thermal photo' : 'No similar-component pair tagged') + '</td></tr>'
      + '<tr><th>ΔT rating (Table 100.18)</th><td>' + (wd ? badge(classifyDeltaC(wd.group.deltaC)) : '—') + '</td></tr>'
      + '<tr><th>Pole NETA priority</th><td>' + badge(w, P_NUM[w] + ' · ' + NETA_WORD[w]) + '</td></tr>'
      + '</table></div></div>');

    // RUS inventory
    if (d.units.length || d.wires.length || d.splices.length) {
      parts.push('<div class="panel" style="margin-top:10px"><h3>RUS Inventory</h3><table><thead><tr><th>Item</th><th>Description</th><th>Status</th></tr></thead><tbody>'
        + d.units.map((u) => '<tr><td><b>' + esc(u.value) + '</b></td><td>' + esc(unitDesc(unitBy.get(u.value)) || 'RUS assembly unit') + (cleanNote(u.note) ? '<br><span class="small">' + esc(cleanNote(u.note)) + '</span>' : '') + '</td><td>' + statusTag(u.status === 'confirmed' ? 'confirmed' : 'suggested') + '</td></tr>').join('')
        + d.wires.map((u) => '<tr><td><b>Wire</b></td><td>' + esc(u.value) + (cleanNote(u.note) ? '<br><span class="small">' + esc(cleanNote(u.note)) + '</span>' : '') + '</td><td>' + statusTag(u.status === 'confirmed' ? 'confirmed' : 'suggested') + '</td></tr>').join('')
        + d.splices.map((u) => '<tr><td><b>Splice</b></td><td>' + esc(u.value) + (cleanNote(u.note) ? '<br><span class="small">' + esc(cleanNote(u.note)) + '</span>' : '') + (u.lat != null && u.lng != null ? '<br><span class="small">GPS ' + u.lat.toFixed(6) + ', ' + u.lng.toFixed(6) + '</span>' : '') + '</td><td>' + statusTag(u.status === 'confirmed' ? 'confirmed' : 'suggested') + '</td></tr>').join('')
        + '</tbody></table></div>');
    }
    parts.push('<div class="pfoot"><span>' + esc(footText) + '</span><span>Pole ' + esc(d.label) + '</span></div></section>');
  });

  // ── Closing ──
  parts.push('<section class="page newpage"><div class="samplebar">' + esc(barText) + '</div><div class="sec" style="margin-top:10px"><h2>4 · Methodology &amp; Capabilities</h2></div><div class="steps">'
    + '<div class="step"><b>1 · Plan</b>Repeatable GPS waypoint routes around each pole or asset, flown at a safe standoff distance.</div>'
    + '<div class="step"><b>2 · Capture</b>Matched RGB and radiometric thermal photos from set angles. Non-contact, so no outage is required.</div>'
    + '<div class="step"><b>3 · Analyze</b>Components are tagged and temperatures compared with similar components, rated on the ANSI/NETA MTS ΔT scale.</div>'
    + '<div class="step"><b>4 · Deliver</b>Geo-referenced results in the GridView web portal plus a PDF report, ready to share by link or email.</div></div>'
    + '<ul style="font-size:9pt;margin-top:8px"><li>Overhead distribution poles, transformers, cutouts, arresters, insulators and splices; pad-mount and substation equipment using the same workflow.</li>'
    + '<li>Flown by an FAA Part 107 certificated remote pilot (Cert #5102644).</li><li>Prioritized repair list so crews can plan work by severity.</li></ul>'
    + '<div class="contact"><div><b style="font-size:12pt">GridView UAS Services LLC</b><br>Matt Brooks · 7930 Todd Rd, Temperance, MI 48182<br><a href="mailto:matt@gridviewuasservices.com">matt@gridviewuasservices.com</a> · (734) 770-8830<br><a href="https://gridviewuasservices.com/">gridviewuasservices.com</a> · FAA Part 107 Cert #5102644</div></div>'
    + '<div class="legend" style="margin-top:8px">Thermal readings are apparent surface temperatures and should be reviewed by a qualified person together with load and site conditions before maintenance decisions.</div>'
    + '<div class="pfoot"><span>' + esc(footText) + '</span><span></span></div></section>');

  const filename = 'GridView_' + (demo ? 'Demo_' : '') + 'Thermography_Report_' + (single ? data[0].label.replace(/[^A-Za-z0-9#-]+/g, '_') + '_' : '') + new Date().toISOString().slice(0, 10) + '.html';
  parts.push('<div class="rfoot">' + esc(footText) + '</div>');
  parts.push('<script>function gvDownload(){var c=document.documentElement.cloneNode(true);var h="<!doctype html>"+c.outerHTML;var b=new Blob([h],{type:"text/html"});var a=document.createElement("a");a.href=URL.createObjectURL(b);a.download=' + JSON.stringify(filename) + ';document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(a.href)},4000);}<\/script>');
  parts.push('</body></html>');
  return { html: parts.join(''), filename, poles: n };
}

/** Open the finished report in a new tab (falls back to downloading the HTML file when pop-ups are blocked). */
export function openReportHtml(html: string, filename: string, preOpened?: Window | null): 'opened' | 'downloaded' {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  let w: Window | null = preOpened ?? null;
  if (w && !w.closed) { try { w.location.href = url; } catch { w = null; } }
  else { w = window.open(url, '_blank'); }
  if (!w) {
    const a = document.createElement('a'); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return 'downloaded';
  }
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60000);
  return 'opened';
}
