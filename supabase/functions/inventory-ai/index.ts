// Supabase Edge Function: inventory-ai
// AI-assisted system inventory for one pole: suggests RUS assembly units (the utility's RUS standard, see catalog.ts), conductor type by
// color, splice locations, and missing/detached/broken/damaged parts checked against each RUS unit's required hardware.
// A person confirms or fixes every suggestion in the app.
//
// Providers (pluggable): "mock" (free, deterministic demo suggestions) and "gemini" (Google Gemini API).
// Secret: GEMINI_API_KEY (Supabase → Edge Functions → Secrets). Without it only the mock provider runs.
// Cost controls live in public.ai_settings (owner-only): on/off, provider, model, monthly photo cap,
// monthly $ budget, max photos per pole, per-company enable. Every call is logged in public.ai_usage.
// The Demo company always uses the free mock provider unless the owner runs it with AI turned on for Demo.
// Photos tagged 0° and 180° are prioritized for RUS unit labeling, with nadir/other visual angles included up to max_photos_per_pole for missing/damaged part checks.
import postgres from 'npm:postgres@3.4.5';
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { encodeBase64 } from 'jsr:@std/encoding@1.0.10/base64';
import { catalogFor, normalizeCode } from './catalog.ts';
import { labelPole, prices as labelerPrices, type LDefect, type LPhoto } from './labeler.ts';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2 });
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const DEMO = '8b3990cb-168e-48af-b62e-2b481da4ad7f';
const TZ = 'America/Detroit';
const MAX_INLINE_BYTES = 14 * 1024 * 1024;
const RUNS_PER_HOUR = 120;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (msg: string, status = 400) => json({ ok: false, error: msg }, status);

const prices = labelerPrices;
// Rough pre-call estimate per photo for two-pass labeling (Pass 1 whole photos + Pass 2 per-unit crops).
const estPerPhoto = (model: string) => { const [i, o] = prices(model); return 4500 * i / 1e6 + 2500 * o / 1e6; };

type Photo = { id: string; storage_path: string; thumb_path: string | null; is_thermal: boolean; gimbal_pitch: number | null; lat: number | null; lng: number | null; original_name: string | null; angle_slot: string | null; severity: string; issue: string | null };
/** The primary photo angles used for callout anchors (keep in sync with INVENTORY_SLOTS in src/lib/angles.ts). */
const INVENTORY_SLOTS = ['0', '180'];
const DEFECT_CONDITIONS = new Set(['missing', 'detached', 'broken', 'damaged']);
const SEV_RANK: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3 };

type Suggestion = {
  units: { code: string; confidence: number; photo?: number; reason?: string; points?: Pt[] }[];
  wire: { type: string; confidence: number; reason?: string; points?: Pt[] } | null;
  splices: { photo?: number; confidence: number; note?: string; x?: number; y?: number }[];
  missing_or_damaged?: LDefect[];
  notes?: string;
};
type Usage = { input: number; output: number };
type Pt = { photo?: number; x?: number; y?: number; component?: string; letter?: string | null };
type Ctx = { pole: Record<string, unknown>; photos: Photo[]; images: { mime: string; b64: string; bytes: Uint8Array }[]; prompt: string; cat: Awaited<ReturnType<typeof catalogFor>>; hints: string[] };
type Provider = { name: string; model: string; run: (ctx: Ctx) => Promise<{ s: Suggestion; usage: Usage; cost?: number }> };

const WIRE_TYPES = ['ACSR', 'AAC', 'AAAC', 'Copper', 'Covered', 'Unknown'];

// ── Mock provider: free and deterministic, so the review screen and export can be demoed without any AI account.
function hash(s: string) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
const mock: Provider = {
  name: 'mock', model: 'demo-suggestions-v1',
  async run({ pole, photos }) {
    const h = hash(String(pole.id));
    const sets = [
      [['C1.11', .86], ['N1.1', .52]], [['A1.1', .83]], [['C5.21', .74], ['E1.1', .81], ['F2.8', .63]],
      [['A1.1', .78], ['G1.4', .88], ['P1.1', .71], ['S1.1', .69], ['H1.1', .55]],
      [['C2.21', .72], ['E1.1', .79], ['F1.8', .58], ['J1.1', .61]], [['A5.1', .76], ['E1.1', .8], ['F2.8', .6], ['K1.1', .57]],
      [['C1.11', .84], ['G1.4', .82], ['P1.1', .66], ['S1.1', .64]], [['C6.21', .7], ['E1.1', .77], ['E1.1L', .52], ['F2.10', .55]],
    ] as [string, number][][];
    const pick = sets[h % sets.length];
    const wires = [['ACSR', .82], ['ACSR', .76], ['AAC', .68], ['Copper', .61], ['ACSR', .88]] as [string, number][];
    const [wt, wc] = wires[(h >> 4) % wires.length];
    const th = photos.findIndex((p) => p.is_thermal);
    const splices = th >= 0 && (h >> 8) % 3 === 0 ? [{ photo: th + 1, confidence: .58, note: 'Possible compression splice on a span conductor near the pole (demo suggestion)' }]
      : (h >> 8) % 7 === 1 && photos.length ? [{ photo: 1, confidence: .47, note: 'Possible automatic splice on the neutral (demo suggestion)' }] : [];
    return {
      s: { units: pick.map(([code, c]) => ({ code, confidence: c, photo: 1, reason: 'Demo suggestion (no AI used)' })),
        wire: { type: wt, confidence: wc, reason: 'Demo suggestion (no AI used)' }, splices, missing_or_damaged: [],
        notes: 'Demo suggestions from the free mock provider. These are examples, not a real AI reading of the photos.' },
      usage: { input: 0, output: 0 },
    };
  },
};

// The Gemini key: the Edge Function secret if set, otherwise Supabase Vault (ai_provider_key, service role only).
let vaultKey: string | null | undefined;
async function geminiKey(): Promise<string | null> {
  const env = Deno.env.get('GEMINI_API_KEY');
  if (env) return env;
  if (vaultKey === undefined) {
    try { const [r] = await sql`select public.ai_provider_key() as k`; vaultKey = (r?.k as string | null) ?? null; }
    catch { vaultKey = null; }
  }
  return vaultKey;
}
function gemini(model: string): Provider {
  return {
    name: 'gemini', model,
    async run({ photos, images, cat, hints }) {
      const key = await geminiKey();
      if (!key) throw new Error('The AI service key (GEMINI_API_KEY) is not set up yet.');
      const lphotos: LPhoto[] = images.map((im, idx) => ({
        bytes: im.bytes,
        slot: String(photos[idx]?.angle_slot ?? '0'),
        thermal: Boolean(photos[idx]?.is_thermal),
        pitch: photos[idx]?.gimbal_pitch ?? null,
      }));
      const r = await labelPole(lphotos, {
        key,
        pass1Model: model,
        pass2Model: model,
        catalogText: cat.text,
        catalogLabel: cat.label,
        hints,
        normalize: (c) => normalizeCode(c, cat),
        wireTypes: WIRE_TYPES,
      });
      return {
        s: { units: r.units, wire: r.wire, splices: r.splices, missing_or_damaged: r.missing_or_damaged, notes: r.notes },
        usage: r.usage,
        cost: r.cost,
      };
    },
  };
}
const PROVIDERS: Record<string, (model: string) => Provider> = { mock: () => mock, gemini };

function buildPrompt(catalog: string, catLabel: string, photos: Photo[], hints: string[]) {
  const list = photos.map((p, i) => 'Photo ' + (i + 1) + ': ' + (p.is_thermal ? 'THERMAL (infrared)' : 'visual') + ', ' +
    (p.angle_slot === 'nadir' ? 'top-down (nadir) view' : 'side view from the pole\'s ' + (p.angle_slot ?? 'unknown') + '° side') +
    (p.angle_slot === '180' ? ' (the opposite side from the 0° view)' : '') + (p.gimbal_pitch != null ? ' (camera pitch ' + Math.round(p.gimbal_pitch) + '°)' : '')).join('\n');
  return [
    'You are helping a utility build a system inventory of one wood distribution pole from drone inspection photos.',
    'All photos below show the SAME pole. Identify:',
    '1) The RUS construction assembly units on the pole, using ONLY codes from the catalog below (' + catLabel + ').',
    '2) The primary conductor type judged by color/appearance: ACSR, AAC, AAAC, Copper, Covered, or Unknown. Do NOT estimate wire size.',
    '3) Splices on the conductors near this pole.',
    '4) Missing, detached, broken, or damaged parts: for every RUS assembly identified on the pole, check its required parts against all photos and report anything missing, detached, hanging loose, or broken in missing_or_damaged.',
    '', 'Photos:', list,
    hints.length ? '\nPast corrections by this utility\'s crew (learn from these):\n' + hints.join('\n') : '',
    '', 'RUS unit catalog:', catalog,
  ].join('\n');
}

function pickPhotos(all: Photo[], max: number) {
  // Prioritize one 0° visual and one 180° visual first, then nadir visual, then 90°/270° visual, then remaining angles up to cap.
  const firstVisual = (s: string) => all.find((p) => p.angle_slot === s && !p.is_thermal) ?? all.find((p) => p.angle_slot === s);
  const head = ['0', '180', 'nadir', '90', '270']
    .map(firstVisual)
    .filter((p, idx, arr): p is Photo => !!p && arr.indexOf(p) === idx);
  const rest = all.filter((p) => !head.includes(p) && !p.is_thermal);
  const thermals = all.filter((p) => !head.includes(p) && p.is_thermal);
  return [...head, ...rest, ...thermals].slice(0, Math.max(1, max));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return fail('POST only', 405);
  const auth = req.headers.get('Authorization') ?? '';
  const userDb = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: u, error: uErr } = await userDb.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
  if (uErr || !u?.user) return fail('Please sign in again.', 401);
  const uid = u.user.id;
  const [prof] = await sql<{ role: string; status: string; company_id: string | null }[]>`select role, status, company_id from public.profiles where id = ${uid}`;
  if (!prof || prof.status !== 'approved') return fail('Your account is not approved.', 403);
  const owner = prof.role === 'owner';
  const canEdit = (cid: string) => owner || (prof.role === 'pilot' && (prof.company_id == null || prof.company_id === cid));

  let body: { action?: string; pole_id?: string } = {};
  try { body = await req.json(); } catch { return fail('Bad request'); }
  const [cfg] = await sql`select * from public.ai_settings where id = 1`;
  // deno-lint-ignore no-explicit-any
  const monthUsage = async (db: any = sql) => (await db`
    select coalesce(sum(photos), 0)::int as photos, coalesce(sum(cost_usd), 0)::float8 as cost
      from public.ai_usage where provider <> 'mock' and status in ('pending', 'ok', 'error')
       and created_at >= (date_trunc('month', now() at time zone ${TZ}) at time zone ${TZ})`)[0] as { photos: number; cost: number };

  if (body.action === 'status') {
    if (prof.role === 'customer') return json({ ok: true, can_run: false });
    const base = { ok: true, can_run: true, enabled: cfg.enabled, provider: cfg.provider, model: cfg.model, enabled_company_ids: cfg.enabled_company_ids, demo_company_id: DEMO };
    if (!owner) return json(base);
    return json({ ...base, settings: cfg, month: await monthUsage(), key_configured: Boolean(await geminiKey()),
      est_cost_per_photo: estPerPhoto(cfg.model), price_per_mtok: prices(cfg.model) });
  }
  if (body.action !== 'suggest' || !body.pole_id || !/^[0-9a-f-]{36}$/i.test(body.pole_id)) return fail('Unknown action');

  const [pole] = await sql`select * from public.inventory_poles where id = ${body.pole_id}`;
  if (!pole || !canEdit(pole.company_id)) return fail('Pole not found or not allowed.', 404);
  const [{ n: recent }] = await sql`select count(*)::int as n from public.ai_usage where user_id = ${uid} and created_at > now() - interval '1 hour'`;
  if (recent >= RUNS_PER_HOUR) return fail('Too many AI runs in the last hour. Please wait a bit.', 429);

  // Which provider: Demo poles always get free mock suggestions unless the owner turned the real AI on for Demo.
  const isDemo = pole.company_id === DEMO;
  const companyOn = cfg.enabled && (cfg.enabled_company_ids as string[]).includes(pole.company_id);
  let provider: Provider;
  if (isDemo && !(owner && companyOn && cfg.provider !== 'mock')) provider = mock;
  else if (!cfg.enabled) return fail('AI suggestions are switched off. The owner can turn them on in AI inventory settings.', 403);
  else if (!companyOn) return fail('AI suggestions are not turned on for this utility yet.', 403);
  else provider = (PROVIDERS[cfg.provider] ?? PROVIDERS.mock)(cfg.model);

  // Hand-made sample labels on public demo poles stay put: the free demo mode must not replace them with mock examples.
  if (provider.name === 'mock' && pole.ai_provider === 'sample') {
    return json({ ok: true, provider: 'mock', model: mock.model, photos: 0, cost_usd: 0, added: 0, points: 0, defects: 0, auto_flagged: false, dropped: [], kept_sample: true });
  }

  // Fetch all photos on the pole (0°/180° required for RUS inventory; nadir & other visual angles also sent up to cap for defect checks).
  const photosAll = await sql<Photo[]>`select id, storage_path, thumb_path, is_thermal, gimbal_pitch, lat, lng, original_name, angle_slot, severity::text as severity, issue
    from public.photos where id = any(${pole.photo_ids}::uuid[]) and company_id = ${pole.company_id}
     order by (angle_slot = '0') desc, (angle_slot = '180') desc, (angle_slot = 'nadir') desc, is_thermal, taken_at nulls last, created_at`;
  const hasPrimaryAngle = photosAll.some((p) => INVENTORY_SLOTS.includes(String(p.angle_slot)));
  if (!hasPrimaryAngle) return fail('This pole has no photo tagged 0° or 180° yet. Set the angle on its side photos first.');
  const photos = pickPhotos(photosAll, cfg.max_photos_per_pole);

  // Budget check + reservation (serialized so two runs can't both squeeze under the cap).
  let usageId: number;
  const est = provider.name === 'mock' ? 0 : photos.length * estPerPhoto(provider.model);
  try {
    usageId = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('gridview_ai_budget'))`;
      if (provider.name !== 'mock') {
        const m = await monthUsage(tx);
        if (m.photos + photos.length > cfg.monthly_photo_cap) throw new Error('CAP:This month\'s AI photo limit (' + cfg.monthly_photo_cap + ' photos) has been reached.');
        if (m.cost + est > Number(cfg.monthly_budget_usd)) throw new Error('CAP:This month\'s AI budget ($' + Number(cfg.monthly_budget_usd).toFixed(2) + ') has been reached.');
      }
      const [row] = await tx`insert into public.ai_usage (company_id, pole_id, user_id, provider, model, photos, cost_usd, status)
        values (${pole.company_id}, ${pole.id}, ${uid}, ${provider.name}, ${provider.model}, ${provider.name === 'mock' ? 0 : photos.length}, ${est}, 'pending') returning id`;
      return row.id as number;
    });
  } catch (e) {
    const msg = String((e as Error).message);
    if (msg.startsWith('CAP:')) {
      await sql`insert into public.ai_usage (company_id, pole_id, user_id, provider, model, photos, status, error)
        values (${pole.company_id}, ${pole.id}, ${uid}, ${provider.name}, ${provider.model}, 0, 'blocked', ${msg.slice(4)})`;
      return fail(msg.slice(4) + ' The owner can raise it in AI inventory settings.', 402);
    }
    return fail('Something went wrong: ' + msg.slice(0, 200), 500);
  }

  try {
    // Download the photos with the caller's own rights (storage RLS applies).
    const images: { mime: string; b64: string; bytes: Uint8Array }[] = [];
    if (provider.name !== 'mock') {
      let total = 0;
      for (const p of photos) {
        let { data } = await userDb.storage.from('photos').download(p.storage_path);
        if (data && total + data.size > MAX_INLINE_BYTES && p.thumb_path) ({ data } = await userDb.storage.from('photos').download(p.thumb_path));
        if (!data) continue;
        total += data.size;
        const bytes = new Uint8Array(await data.arrayBuffer());
        images.push({ mime: data.type && data.type.startsWith('image/') ? data.type : 'image/jpeg', b64: encodeBase64(bytes), bytes });
      }
      if (!images.length) throw new Error('Could not open this pole\'s photos.');
    }
    const cat = await catalogFor(sql, (cfg.company_voltage ?? {})[pole.company_id]);
    const hintRows = await sql`select kind, action, ai_value, human_value from public.inventory_corrections
      where company_id = ${pole.company_id} and action in ('fix', 'reject', 'add') order by created_at desc limit 20`;
    const hints = hintRows.map((h) => h.action === 'fix' ? '- ' + h.kind + ': AI said ' + (h.ai_value ?? '?') + ', crew corrected to ' + h.human_value
      : h.action === 'reject' ? '- ' + h.kind + ': AI suggested ' + (h.ai_value ?? '?') + ' but it was wrong (rejected)'
      : '- ' + h.kind + ': crew added ' + h.human_value + ' that the AI missed');
    const { s, usage, cost: runCost } = await provider.run({ pole, photos, images, prompt: buildPrompt(cat.text, cat.label, photos, hints), cat, hints });

    const clamp = (x: unknown) => Math.max(0, Math.min(1, Number(x) || 0));
    const photoAt = (i?: number) => (i && i >= 1 && i <= photos.length ? photos[i - 1] : null);
    const dropped: string[] = [];
    const units = new Map<string, Suggestion['units'][number]>();
    for (const x of s.units ?? []) {
      const code = normalizeCode(x.code, cat); // only codes from this utility's RUS list (V/Z prefix fixed up)
      if (!code) { dropped.push(String(x.code)); continue; }
      const prev = units.get(code);
      const pts = [...(prev?.points ?? []), ...(Array.isArray(x.points) ? x.points : [])];
      if (!prev || prev.confidence < clamp(x.confidence)) units.set(code, { ...x, code, confidence: clamp(x.confidence), points: pts });
      else prev.points = pts;
    }
    const wire = s.wire && WIRE_TYPES.includes(s.wire.type) ? s.wire : null;
    const defects: LDefect[] = (s.missing_or_damaged ?? []).filter((d) =>
      d && typeof d.part === 'string' && d.part.trim() && DEFECT_CONDITIONS.has(d.condition) &&
      (d.severity === 'high' || d.severity === 'medium') && typeof d.summary === 'string' && d.summary.trim() &&
      clamp(d.confidence) >= 0.45
    );

    let added = 0, pointsAdded = 0, defectsAdded = 0, autoFlagged = false;
    await sql.begin(async (tx) => {
      await tx`delete from public.inventory_items where pole_id = ${pole.id} and source = 'ai' and status = 'suggested'`;
      const kept = await tx`select kind, value from public.inventory_items where pole_id = ${pole.id} and status <> 'rejected'`;
      const have = new Set(kept.map((k) => k.kind + ':' + k.value));
      const rows: {
        kind: string; value: string; conf: number; photo: string | null; note: string | null;
        lat: number | null; lng: number | null;
        defect_condition?: string | null; defect_severity?: string | null;
        splice?: { photo?: number; x?: number; y?: number };
        defect?: LDefect;
      }[] = [];
      for (const x of units.values()) if (!have.has('rus_unit:' + x.code)) rows.push({ kind: 'rus_unit', value: x.code, conf: x.confidence, photo: photoAt(x.photo)?.id ?? null, note: x.reason ?? null, lat: null, lng: null });
      if (wire && !kept.some((k) => k.kind === 'wire')) rows.push({ kind: 'wire', value: wire.type, conf: clamp(wire.confidence), photo: null, note: wire.reason ?? null, lat: null, lng: null });
      for (const x of s.splices ?? []) {
        const ph = photoAt(x.photo);
        rows.push({ kind: 'splice', value: 'Splice', conf: clamp(x.confidence), photo: ph?.id ?? null, note: x.note ?? null, lat: ph?.lat ?? pole.lat, lng: ph?.lng ?? pole.lng, splice: x });
      }
      for (const d of defects) {
        if (have.has('defect:' + d.part.trim())) continue;
        const ph = photoAt(d.photo);
        rows.push({
          kind: 'defect',
          value: d.part.trim().slice(0, 80),
          conf: clamp(d.confidence),
          photo: ph?.id ?? null,
          note: d.summary.trim().slice(0, 240),
          lat: ph?.lat ?? pole.lat,
          lng: ph?.lng ?? pole.lng,
          defect_condition: d.condition,
          defect_severity: d.severity,
          defect: d,
        });
      }
      for (const r of rows) {
        const [ins] = await tx`insert into public.inventory_items (pole_id, company_id, kind, value, ai_value, ai_confidence, source, status, photo_id, lat, lng, note, defect_condition, defect_severity)
          values (${pole.id}, ${pole.company_id}, ${r.kind}::public.inventory_kind, ${r.value}, ${r.value}, ${r.conf}, 'ai', 'suggested',
                  ${r.photo}, ${r.lat}, ${r.lng}, ${r.note}, ${r.defect_condition ?? null}, ${r.defect_severity ?? null}::public.severity) returning id`;
        if (r.kind === 'defect') defectsAdded++;
        // Label points (AI suggestions until a person confirms or moves them), one per visible component, 0°/180° photos only.
        const pts: Pt[] = r.kind === 'rus_unit' ? (units.get(r.value)?.points ?? [])
          : r.kind === 'wire' ? (Array.isArray(wire?.points) ? wire!.points : [])
          : r.kind === 'defect' ? (r.defect && Number.isFinite(Number(r.defect.x)) && Number.isFinite(Number(r.defect.y))
              ? [{ photo: r.defect.photo, x: r.defect.x, y: r.defect.y, component: r.value + ' (' + r.defect.condition + ')' }] : [])
          : (r.splice && Number.isFinite(Number(r.splice.x)) ? [{ photo: r.splice.photo, x: r.splice.x, y: r.splice.y, component: 'splice' }] : []);
        const seen = new Set<string>();
        for (const pt of pts.slice(0, 40)) {
          const ph = photoAt(Number(pt?.photo));
          const px = Number(pt?.x), py = Number(pt?.y);
          if (!ph || !INVENTORY_SLOTS.includes(String(ph.angle_slot)) || !Number.isFinite(px) || !Number.isFinite(py)) continue;
          if (px < 0 || px > 1 || py < 0 || py > 1) continue;
          const key = ph.id + ':' + Math.round(px * 100) + ':' + Math.round(py * 100);
          if (seen.has(key)) continue;
          seen.add(key);
          const comp = typeof pt.component === 'string' && pt.component.trim() ? pt.component.trim().slice(0, 80) : null;
          const letter = typeof pt.letter === 'string' && /^[a-z]{1,2}(-[a-z]{1,2}){0,2}$/.test(pt.letter.trim()) ? pt.letter.trim() : null;
          await tx`insert into public.inventory_anchors (item_id, photo_id, company_id, x, y, source, status, component, item_letter)
            values (${ins.id}, ${ph.id}, ${pole.company_id}, ${px}, ${py}, 'ai', 'suggested', ${comp}, ${letter})`;
          pointsAdded++;
        }
      }

      // Auto-flag the pole on the map when missing/detached/damaged parts are detected.
      // Only strictly upgrades severity (never downgrades high -> medium/none, never overwrites an existing high issue).
      if (defects.length > 0) {
        const sorted = [...defects].sort((a, b) => (a.severity === b.severity ? b.confidence - a.confidence : a.severity === 'high' ? -1 : 1));
        const top = sorted[0];
        const newSev = top.severity;
        const newRank = SEV_RANK[newSev] ?? 2;
        const issueSummary = sorted.slice(0, 2).map((d) => d.summary.trim()).join('; ').slice(0, 240);
        const targetPhoto = photoAt(top.photo)
          ?? photosAll.find((p) => p.angle_slot === 'nadir' && !p.is_thermal)
          ?? photosAll.find((p) => p.angle_slot === '0' && !p.is_thermal)
          ?? photos[0];
        if (targetPhoto) {
          const updated = await tx`
            update public.photos
            set
              severity = ${newSev}::public.severity,
              issue = case
                when severity = 'high'::public.severity and issue is not null and btrim(issue) <> '' then issue
                else ${issueSummary}
              end
            where id = ${targetPhoto.id}
              and company_id = ${pole.company_id}
              and (
                case severity
                  when 'none' then 0
                  when 'low' then 1
                  when 'medium' then 2
                  when 'high' then 3
                  else 0
                end
              ) < ${newRank}
            returning id`;
          if (updated.length > 0) autoFlagged = true;
        }
      }

      added = rows.length;
      const notes = [s.notes, dropped.length ? 'Ignored codes not in the RUS list: ' + dropped.join(', ') : ''].filter(Boolean).join(' ').slice(0, 1000) || null;
      await tx`update public.inventory_poles set ai_provider = ${provider.name}, ai_model = ${provider.model}, ai_run_at = now(), ai_notes = ${notes},
        status = case when status = 'confirmed' then status else 'suggested'::public.inventory_status end where id = ${pole.id}`;
    });
    const [pi, po] = prices(provider.model);
    const cost = provider.name === 'mock' ? 0 : (runCost ?? (usage.input * pi + usage.output * po) / 1e6);
    await sql`update public.ai_usage set status = 'ok', input_tokens = ${usage.input}, output_tokens = ${usage.output}, cost_usd = ${cost} where id = ${usageId}`;
    return json({ ok: true, provider: provider.name, model: provider.model, photos: photos.length, cost_usd: cost, added, points: pointsAdded, defects: defectsAdded, auto_flagged: autoFlagged, dropped });
  } catch (e) {
    const usage = (e as { usage?: Usage }).usage;
    const [pi, po] = prices(provider.model);
    const cost = usage && provider.name !== 'mock' ? (usage.input * pi + usage.output * po) / 1e6 : 0;
    await sql`update public.ai_usage set status = 'error', error = ${String((e as Error).message).slice(0, 500)}, cost_usd = ${cost},
      input_tokens = ${usage?.input ?? 0}, output_tokens = ${usage?.output ?? 0}, photos = ${cost > 0 ? photos.length : 0} where id = ${usageId}`;
    return fail(String((e as Error).message), 502);
  }
});
