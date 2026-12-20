// Two-pass Gemini labeler for one pole's drone photos (0°/180° + nadir/other angles when available).
// Pass 1 (whole photos): which RUS units are on the pole and where (a box per photo), wire, splices,
// and missing/detached/broken/damaged parts checked against each RUS unit's required parts.
// Pass 2 (zoomed full-resolution crops): for each crop, the units in it with their RUS drawing material table;
// the model points at every visible part with the table's item letter AND flags any missing/detached/broken parts.
import { Image } from 'https://deno.land/x/imagescript@1.3.0/mod.ts';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { partsFor, fitLetter, tableText } from './parts.ts';

export type LPhoto = { bytes: Uint8Array; slot: string; thermal: boolean; pitch: number | null };
export type LPoint = { photo: number; x: number; y: number; component: string; letter: string | null; confidence?: number };
export type LUnit = { code: string; confidence: number; photo?: number; reason?: string; points: LPoint[] };
export type DefectCondition = 'missing' | 'detached' | 'broken' | 'damaged';
export type DefectSeverity = 'high' | 'medium';
export type LDefect = {
  part: string;
  condition: DefectCondition;
  severity: DefectSeverity;
  summary: string;
  confidence: number;
  photo?: number;
  x?: number;
  y?: number;
};
export type LResult = {
  units: LUnit[];
  wire: { type: string; confidence: number; reason?: string; points: LPoint[] } | null;
  splices: { photo?: number; confidence: number; note?: string; x?: number; y?: number }[];
  missing_or_damaged: LDefect[];
  notes?: string;
  usage: { input: number; output: number };
  cost: number;
  calls: number;
  dropped: { codes: string[]; letters: number };
};
export type LOpts = {
  key: string; pass1Model: string; pass2Model: string; catalogText: string; catalogLabel: string; hints?: string[];
  normalize: (code: unknown) => string | null; wireTypes: string[];
};

const CONDITIONS: DefectCondition[] = ['missing', 'detached', 'broken', 'damaged'];
const DEFECT_SEVS: DefectSeverity[] = ['high', 'medium'];

// USD per 1M tokens [input, output] (https://ai.google.dev/gemini-api/docs/pricing, checked Dec 15, 2026). Unknown: pricey tier.
export function prices(model: string, at = new Date()): [number, number] {
  const y27 = at >= new Date('2027-01-01T00:00:00Z');
  const t: Record<string, [number, number]> = {
    'gemini-2.5-flash-lite': [0.10, 0.40], 'gemini-3.1-flash-lite': [0.25, 1.50], 'gemini-3.5-flash-lite': [0.30, 2.50],
    'gemini-3.6-flash': y27 ? [1.50, 7.50] : [0.75, 3.75], 'gemini-3.8-flash': y27 ? [1.50, 7.50] : [0.75, 3.75],
    'gemini-3.1-pro-preview': [2.00, 12.00], 'gemini-robotics-er-2-preview': y27 ? [2.00, 10.00] : [1.00, 5.00],
  };
  return t[model] ?? [1.50, 7.50];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function gemini(key: string, model: string, parts: unknown[], schema: unknown, high = false) {
  const gc: Record<string, unknown> = { temperature: 0.2, maxOutputTokens: 8192, responseMimeType: 'application/json', responseSchema: schema };
  if (!model.startsWith('gemini-2.5')) gc.thinkingConfig = { thinkingLevel: 'low' };
  if (high) gc.mediaResolution = 'MEDIA_RESOLUTION_HIGH';
  let last = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: gc }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 400 && gc.mediaResolution) { delete gc.mediaResolution; continue; }
    if (res.status === 429 || res.status >= 500) { // busy: back off and retry
      last = 'AI service error ' + res.status + ': ' + String(body?.error?.message ?? '').slice(0, 200);
      await sleep(Math.min(20000, 1500 * 2 ** attempt) + Math.random() * 700); continue;
    }
    if (!res.ok) throw new Error('AI service error ' + res.status + ': ' + String(body?.error?.message ?? '').slice(0, 300));
    const um = body?.usageMetadata ?? {};
    const usage = { input: um.promptTokenCount ?? 0, output: (um.candidatesTokenCount ?? 0) + (um.thoughtsTokenCount ?? 0) };
    const text = (body?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
    let data: any = null;
    try { data = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { data = null; }
    const [pi, po] = prices(model);
    return { data, usage, cost: (usage.input * pi + usage.output * po) / 1e6 };
  }
  throw new Error(last || 'AI service busy');
}

const PT = { type: 'ARRAY', items: { type: 'INTEGER' } };
const DEFECT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    part: { type: 'STRING' },
    condition: { type: 'STRING', enum: CONDITIONS },
    severity: { type: 'STRING', enum: DEFECT_SEVS },
    summary: { type: 'STRING' },
    confidence: { type: 'NUMBER' },
    photo: { type: 'INTEGER' },
    point: PT,
  },
  required: ['part', 'condition', 'severity', 'summary', 'confidence'],
};
const S1 = { type: 'OBJECT', properties: {
  units: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    code: { type: 'STRING' }, confidence: { type: 'NUMBER' }, reason: { type: 'STRING' },
    regions: { type: 'ARRAY', items: { type: 'OBJECT', properties: { photo: { type: 'INTEGER' }, box_2d: PT }, required: ['photo', 'box_2d'] } } },
    required: ['code', 'confidence', 'regions'] } },
  wire: { type: 'OBJECT', properties: { type: { type: 'STRING' }, confidence: { type: 'NUMBER' }, reason: { type: 'STRING' },
    points: { type: 'ARRAY', items: { type: 'OBJECT', properties: { photo: { type: 'INTEGER' }, point: PT, component: { type: 'STRING' } }, required: ['photo', 'point', 'component'] } } },
    required: ['type', 'confidence', 'points'] },
  splices: { type: 'ARRAY', items: { type: 'OBJECT', properties: { photo: { type: 'INTEGER' }, confidence: { type: 'NUMBER' }, note: { type: 'STRING' }, point: PT }, required: ['confidence'] } },
  missing_or_damaged: { type: 'ARRAY', items: DEFECT_SCHEMA },
  notes: { type: 'STRING' } }, required: ['units', 'wire', 'splices', 'missing_or_damaged'] };
const S2 = { type: 'OBJECT', properties: {
  parts: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    unit: { type: 'STRING' }, letter: { type: 'STRING' }, label: { type: 'STRING' }, point: PT, confidence: { type: 'NUMBER' } },
    required: ['unit', 'label', 'point'] } },
  defects: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    part: { type: 'STRING' },
    condition: { type: 'STRING', enum: CONDITIONS },
    severity: { type: 'STRING', enum: DEFECT_SEVS },
    summary: { type: 'STRING' },
    confidence: { type: 'NUMBER' },
    point: PT,
  }, required: ['part', 'condition', 'severity', 'summary', 'confidence'] } },
}, required: ['parts'] };

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
type Box = { x0: number; y0: number; x1: number; y1: number };

function viewDesc(p: LPhoto, i: number) {
  const kind = p.thermal ? 'THERMAL' : 'visual';
  if (p.slot === 'nadir') return 'Photo ' + (i + 1) + ': ' + kind + ', top-down (nadir) view of the pole and surrounding ground';
  return 'Photo ' + (i + 1) + ': ' + kind + ', oblique drone view from the pole\'s ' + p.slot + '° side' + (p.slot === '180' ? ' (opposite side)' : '');
}

function normDefect(raw: any, maxPhoto: number, fallbackPhoto?: number, crop?: Box): LDefect | null {
  const part = typeof raw?.part === 'string' ? raw.part.trim().slice(0, 80) : '';
  const condition = CONDITIONS.includes(raw?.condition) ? raw.condition as DefectCondition : null;
  const severity = DEFECT_SEVS.includes(raw?.severity) ? raw.severity as DefectSeverity : null;
  const summary = typeof raw?.summary === 'string' ? raw.summary.trim().slice(0, 240) : '';
  const confidence = clamp01(Number(raw?.confidence ?? 0));
  if (!part || !condition || !severity || !summary || confidence < 0.45) return null;
  const rawPh = Number(raw?.photo ?? fallbackPhoto ?? 0);
  const photo = rawPh >= 1 && rawPh <= maxPhoto ? rawPh : undefined;
  let x: number | undefined, y: number | undefined;
  if (Array.isArray(raw?.point) && raw.point.length === 2) {
    const py = clamp01(Number(raw.point[0]) / 1000);
    const px = clamp01(Number(raw.point[1]) / 1000);
    if (crop) {
      x = crop.x0 + px * (crop.x1 - crop.x0);
      y = crop.y0 + py * (crop.y1 - crop.y0);
    } else {
      x = px; y = py;
    }
  }
  return { part, condition, severity, summary, confidence, photo, x, y };
}

export async function labelPole(photos: LPhoto[], o: LOpts): Promise<LResult> {
  let input = 0, output = 0, cost = 0, calls = 0;
  const add = (r: { usage: { input: number; output: number }; cost: number }) => { input += r.usage.input; output += r.usage.output; cost += r.cost; calls++; };
  const desc = photos.map(viewDesc).join('\n');

  // ── Pass 1: units + where they are + required-parts missing/detached/damaged check
  const p1 = [
    'Drone inspection photos of ONE wood distribution pole.',
    '1) List the RUS construction units on the pole using ONLY codes from the catalog (' + o.catalogLabel + '), exactly as written: pole-top primary framing (single/double crossarm, tangent vs deadend, pin vs post insulators: post-insulator units end in P), neutral, guys, transformers, cutouts, arresters, secondary racks, services. Prefer the base code when variants cannot be told apart. Do not invent codes.',
    '   For each unit give "regions": for every 0° or 180° photo where it is visible, box_2d = [ymin, xmin, ymax, xmax] in 0-1000 of that photo, tightly around ALL of that unit\'s hardware (crossarm with its insulators and braces, the whole transformer with cutouts, etc.).',
    '2) Primary conductor type by appearance: ACSR, AAC, AAAC, Copper, Covered or Unknown (never size). Give points [y, x] (0-1000) on a clear span for each visible conductor kind (component like "primary conductor", "neutral conductor", "secondary triplex", "guy wire").',
    '3) Splice sleeves on the spans (only if clearly visible) with point [y, x].',
    '4) MISSING, DETACHED, BROKEN, OR DAMAGED PARTS (CRITICAL — finding missing or detached hardware is the main point of the RUS inventory):',
    '   For every RUS assembly you identified on this pole, run a required-parts checklist against ALL photos below (check crossarm pins, pin/post/suspension insulators on every phase, conductor ties, crossarm braces & lag/carriage bolts, neutral spool & bracket, transformer bushings/cutouts/arresters/leads, guy wire/guard, ground wire).',
    '   Look closely at the crossarms, pole top, pole shaft, spans, and ground/lower area for anything missing, detached, hanging loose, cracked/broken, or visibly damaged — for example, an insulator detached from the crossarm or hanging down, a loose conductor, a missing crossarm brace, a hanging/blown cutout, or a broken insulator.',
    '   NEVER flag empty or unused crossarm pin holes, unoccupied phase positions, or a single-phase/two-phase crossarm with fewer than 3 insulators as a missing insulator. Only flag an insulator as missing or detached when there is unmistakable physical failure—such as an insulator visibly detached and hanging loose, a conductor lying loose/off the insulator, a shattered/broken insulator, or a dangling pin.',
    '   Report each visible defect in "missing_or_damaged":',
    '   - part: plain-English part name (e.g., "Pin insulator", "Crossarm brace", "Conductor tie", "Fused cutout", "Neutral spool")',
    '   - condition: "missing" | "detached" | "broken" | "damaged"',
    '   - severity: "high" for critical/safety/primary-hardware defects (detached or hanging insulator, loose/untied primary conductor, broken crossarm, damaged transformer/cutout/arrester, cracked primary insulator); "medium" for non-critical missing/damaged secondary or minor hardware (missing guy guard, damaged secondary spool, minor missing bolt/washer)',
    '   - summary: short plain-English crew-ready note (e.g., "Insulator detached from crossarm, hanging near ground")',
    '   - confidence: 0-1 (only report real defects with clear visual evidence; return [] if all required parts are intact)',
    '   - photo: photo number where it is clearest, and optional point [y, x] (0-1000) on the defect or empty mounting spot.',
    'Confidence 0-1, conservative.', '', 'Photos:', desc,
    o.hints?.length ? '\nPast crew corrections:\n' + o.hints.join('\n') : '', '', 'RUS unit catalog:', o.catalogText,
  ].join('\n');
  const imgParts = photos.map((p) => ({ inlineData: { mimeType: 'image/jpeg', data: encodeBase64(p.bytes) } }));
  const r1 = await gemini(o.key, o.pass1Model, [{ text: p1 }, ...imgParts], S1);
  add(r1);
  const s1 = r1.data ?? { units: [], wire: null, splices: [], missing_or_damaged: [] };
  const droppedCodes: string[] = [];
  const units = new Map<string, LUnit & { regions: { photo: number; box: Box }[] }>();
  for (const u of s1.units ?? []) {
    const code = o.normalize(u.code);
    if (!code) { droppedCodes.push(String(u.code)); continue; }
    const regions = (u.regions ?? []).flatMap((r: any) => {
      const b = r?.box_2d; const ph = Number(r?.photo);
      if (!Array.isArray(b) || b.length !== 4 || !(ph >= 1 && ph <= photos.length)) return [];
      const [y0, x0, y1, x1] = b.map((v: number) => clamp01(Number(v) / 1000));
      return x1 > x0 && y1 > y0 ? [{ photo: ph, box: { x0, y0, x1, y1 } }] : [];
    });
    const prev = units.get(code);
    if (prev) { prev.regions.push(...regions); prev.confidence = Math.max(prev.confidence, clamp01(Number(u.confidence))); }
    else units.set(code, { code, confidence: clamp01(Number(u.confidence)), reason: u.reason, photo: regions[0]?.photo, points: [], regions });
  }

  // ── Pass 2: zoomed crops per photo (0°/180°), covering the units' boxes (split tall/wide areas into overlapping tiles)
  let droppedLetters = 0;
  const jobs: { photo: number; crop: Box; codes: string[] }[] = [];
  for (const u of units.values()) {
    for (let pi = 1; pi <= photos.length; pi++) {
      if (photos[pi - 1]?.slot !== '0' && photos[pi - 1]?.slot !== '180') continue;
      const bs = u.regions.filter((r) => r.photo === pi).map((r) => r.box);
      if (!bs.length) continue;
      let u0: Box = { x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) };
      const padX = (u0.x1 - u0.x0) * 0.15 + 0.03, padY = (u0.y1 - u0.y0) * 0.15 + 0.03;
      u0 = { x0: clamp01(u0.x0 - padX), y0: clamp01(u0.y0 - padY), x1: clamp01(u0.x1 + padX), y1: clamp01(u0.y1 + padY) };
      const w = u0.x1 - u0.x0, h = u0.y1 - u0.y0;
      if (w * h <= 0.3) jobs.push({ photo: pi, crop: u0, codes: [u.code] });
      else if (h >= w) { const m = u0.y0 + h / 2, ov = h * 0.12; jobs.push({ photo: pi, crop: { ...u0, y1: m + ov }, codes: [u.code] }, { photo: pi, crop: { ...u0, y0: m - ov }, codes: [u.code] }); }
      else { const m = u0.x0 + w / 2, ov = w * 0.12; jobs.push({ photo: pi, crop: { ...u0, x1: m + ov }, codes: [u.code] }, { photo: pi, crop: { ...u0, x0: m - ov }, codes: [u.code] }); }
    }
  }
  const decoded = new Map<number, Image>();
  const getImg = async (pi: number) => { let im = decoded.get(pi); if (!im) { im = await Image.decode(photos[pi - 1].bytes) as Image; decoded.set(pi, im); } return im; };
  const results: { photo: number; crop: Box; parts: any[]; defects: any[] }[] = [];
  const runJob = async (j: (typeof jobs)[number]) => {
    const im = await getImg(j.photo);
    const X = Math.round(j.crop.x0 * im.width), Y = Math.round(j.crop.y0 * im.height);
    const W = Math.max(16, Math.round((j.crop.x1 - j.crop.x0) * im.width)), H = Math.max(16, Math.round((j.crop.y1 - j.crop.y0) * im.height));
    const c = im.clone().crop(X, Y, W, H);
    if (Math.max(W, H) > 1600) c.resize(W >= H ? 1600 : Image.RESIZE_AUTO, W >= H ? Image.RESIZE_AUTO : 1600);
    const jpg = await c.encodeJPEG(85);
    const text = [
      'Zoomed, full-resolution crop of an oblique drone photo of a wood distribution pole.',
      'Label EVERY individual visible part of this ONE RUS unit the way RUS construction drawings do (each part its own leader and item letter):',
      ...j.codes.map((code) => '- Unit ' + code + ': ' + tableText(code)),
      'Other equipment may show in the crop (other crossarms, transformer, cutouts, arresters, racks, guys): do NOT label it here, it is labeled separately. Only parts that belong to the unit above.',
      'Rules: one entry per physical part (two pin insulators = two entries; each brace, each visible bolt head separately). point = [y, x] in 0-1000 of THIS crop, ON the part.',
      'Use only the letters listed for that unit (copy the letter exactly; empty letter for "(no letter)" parts, with label = the listed name). Skip parts you cannot actually see. Typical bolt places: the bolt through the crossarm into the pole (c-d-ek), where each brace bolts to the arm (i-ek), where the braces meet the pole (j), double arming bolts through paired arms (n-d-ek), eye nuts where deadend strings attach (aa-ek).',
      'Also check this unit\'s required parts list above: if ANY required part is visibly missing, detached, hanging loose, cracked/broken, or damaged in this crop (e.g. an insulator detached from the crossarm, a missing brace, a broken tie), report it in "defects" with point [y, x] in 0-1000 of THIS crop. NEVER flag empty or unused crossarm pin holes, unoccupied phase positions, or a single-phase/two-phase crossarm with fewer than 3 insulators as a missing insulator. Only flag an insulator as missing or detached when there is unmistakable physical failure—such as an insulator visibly detached and hanging loose, a conductor lying loose/off the insulator, a shattered/broken insulator, or a dangling pin. Leave "defects" empty if all parts are intact.',
    ].join('\n');
    const r = await gemini(o.key, o.pass2Model, [{ text }, { inlineData: { mimeType: 'image/jpeg', data: encodeBase64(jpg) } }], S2, true);
    add(r);
    results.push({ photo: j.photo, crop: j.crop, parts: r.data?.parts ?? [], defects: r.data?.defects ?? [] });
  };
  for (let i = 0; i < jobs.length; i += 3) await Promise.all(jobs.slice(i, i + 3).map(runJob));

  const defectsMap = new Map<string, LDefect>();
  const addDefect = (d: LDefect | null) => {
    if (!d) return;
    const key = d.part.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + '|' + d.condition;
    const prev = defectsMap.get(key);
    if (!prev) { defectsMap.set(key, d); return; }
    const sev: DefectSeverity = prev.severity === 'high' || d.severity === 'high' ? 'high' : 'medium';
    const better = d.confidence > prev.confidence ? d : prev;
    defectsMap.set(key, {
      ...better,
      severity: sev,
      photo: better.photo ?? prev.photo ?? d.photo,
      x: better.x ?? prev.x ?? d.x,
      y: better.y ?? prev.y ?? d.y,
    });
  };
  for (const raw of s1.missing_or_damaged ?? []) addDefect(normDefect(raw, photos.length));

  for (const res of results) {
    for (const raw of res.defects ?? []) addDefect(normDefect(raw, photos.length, res.photo, res.crop));
    for (const p of res.parts) {
      const code = o.normalize(p?.unit); const u = code ? units.get(code) : undefined;
      const pt = p?.point;
      if (!u || !Array.isArray(pt) || pt.length !== 2) { droppedLetters++; continue; }
      const fit = fitLetter(u.code, p.letter);
      if (!fit.ok) { droppedLetters++; continue; } // e.g. a transformer given a pin-insulator letter
      const allowed = partsFor(u.code);
      const label = fit.name ?? (allowed.find((a) => !a.letter && String(p.label ?? '').toLowerCase().includes(a.name.split(' ')[0].toLowerCase()))?.name ?? String(p.label ?? '').slice(0, 80));
      if (!label) { droppedLetters++; continue; }
      const x = res.crop.x0 + clamp01(Number(pt[1]) / 1000) * (res.crop.x1 - res.crop.x0);
      const y = res.crop.y0 + clamp01(Number(pt[0]) / 1000) * (res.crop.y1 - res.crop.y0);
      const conf = clamp01(Number(p.confidence ?? 0.5));
      // tiles overlap: merge the same part found twice
      const dup = u.points.find((q) => q.photo === res.photo && q.letter === fit.letter && q.component === label && Math.hypot(q.x - x, q.y - y) < 0.02);
      if (dup) { if ((dup.confidence ?? 0) < conf) Object.assign(dup, { x, y, confidence: conf }); continue; }
      u.points.push({ photo: res.photo, x, y, component: label, letter: fit.letter, confidence: conf });
    }
  }

  const wire = s1.wire && o.wireTypes.includes(s1.wire.type) ? {
    type: s1.wire.type, confidence: clamp01(Number(s1.wire.confidence)), reason: s1.wire.reason,
    points: (s1.wire.points ?? []).flatMap((p: any) => Array.isArray(p?.point) && p.photo >= 1 && p.photo <= photos.length
      ? [{ photo: Number(p.photo), x: clamp01(p.point[1] / 1000), y: clamp01(p.point[0] / 1000), component: String(p.component ?? 'conductor').slice(0, 80), letter: null }] : []),
  } : null;
  const splices = (s1.splices ?? []).map((sp: any) => ({ photo: sp.photo, confidence: clamp01(Number(sp.confidence)), note: sp.note,
    x: Array.isArray(sp.point) ? clamp01(sp.point[1] / 1000) : undefined, y: Array.isArray(sp.point) ? clamp01(sp.point[0] / 1000) : undefined }));
  const missing_or_damaged = [...defectsMap.values()].sort((a, b) => (a.severity === b.severity ? b.confidence - a.confidence : a.severity === 'high' ? -1 : 1));
  return { units: [...units.values()].map(({ regions: _r, ...u }) => u), wire, splices, missing_or_damaged, notes: s1.notes,
    usage: { input, output }, cost, calls, dropped: { codes: droppedCodes, letters: droppedLetters } };
}
