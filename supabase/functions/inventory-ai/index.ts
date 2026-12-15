// Supabase Edge Function: inventory-ai
// AI-assisted system inventory for one pole: suggests RUS assembly units (the utility's RUS standard, see catalog.ts), conductor type by
// color, and splice locations from the pole's drone photos. A person confirms or fixes every suggestion in the app.
//
// Providers (pluggable): "mock" (free, deterministic demo suggestions) and "gemini" (Google Gemini API).
// Secret: GEMINI_API_KEY (Supabase → Edge Functions → Secrets). Without it only the mock provider runs.
// Cost controls live in public.ai_settings (owner-only): on/off, provider, model, monthly photo cap,
// monthly $ budget, max photos per pole, per-company enable. Every call is logged in public.ai_usage.
// The Demo company always uses the free mock provider unless the owner runs it with AI turned on for Demo.
// Only the pole's photos tagged 0° and 180° (photos.angle_slot, see src/lib/angles.ts) are sent to the model.
import postgres from 'npm:postgres@3.4.5';
import { createClient } from 'npm:@supabase/supabase-js@2.49.4';
import { encodeBase64 } from 'jsr:@std/encoding@1.0.10/base64';
import { catalogFor, normalizeCode } from './catalog.ts';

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

// USD per 1M tokens [input, output]. Source: https://ai.google.dev/gemini-api/docs/pricing (checked Dec 15, 2026).
function prices(model: string, at = new Date()): [number, number] {
  const y2027 = at >= new Date('2027-01-01T00:00:00Z');
  const t: Record<string, [number, number]> = {
    'gemini-2.5-flash-lite': [0.10, 0.40],
    'gemini-3.1-flash-lite': [0.25, 1.50],
    'gemini-3.5-flash-lite': [0.30, 2.50],
    'gemini-3.6-flash': y2027 ? [1.50, 7.50] : [0.75, 3.75],
    'gemini-3.8-flash': y2027 ? [1.50, 7.50] : [0.75, 3.75],
  };
  return t[model] ?? [1.50, 7.50]; // unknown model: assume a pricier tier so the budget errs safe
}
// Rough pre-call estimate per photo: ~1,300 image tokens + share of the prompt/catalog + output.
const estPerPhoto = (model: string) => { const [i, o] = prices(model); return (1300 + 1200) * i / 1e6 + 350 * o / 1e6; }; // output incl. label points

type Photo = { id: string; storage_path: string; thumb_path: string | null; is_thermal: boolean; gimbal_pitch: number | null; lat: number | null; lng: number | null; original_name: string | null; angle_slot: string | null };
/** The only photo angles the inventory uses (keep in sync with INVENTORY_SLOTS in src/lib/angles.ts). */
const INVENTORY_SLOTS = ['0', '180'];
type Suggestion = {
  units: { code: string; confidence: number; photo?: number; reason?: string; points?: { photo?: number; x?: number; y?: number }[] }[];
  wire: { type: string; confidence: number; reason?: string } | null;
  splices: { photo?: number; confidence: number; note?: string }[];
  notes?: string;
};
type Usage = { input: number; output: number };
type Ctx = { pole: Record<string, unknown>; photos: Photo[]; images: { mime: string; b64: string }[]; prompt: string };
type Provider = { name: string; model: string; run: (ctx: Ctx) => Promise<{ s: Suggestion; usage: Usage }> };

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
        wire: { type: wt, confidence: wc, reason: 'Demo suggestion (no AI used)' }, splices,
        notes: 'Demo suggestions from the free mock provider. These are examples, not a real AI reading of the photos.' },
      usage: { input: 0, output: 0 },
    };
  },
};

// ── Google Gemini provider
const SCHEMA = {
  type: 'OBJECT',
  properties: {
    units: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      code: { type: 'STRING' }, confidence: { type: 'NUMBER' }, photo: { type: 'INTEGER' }, reason: { type: 'STRING' },
      points: { type: 'ARRAY', items: { type: 'OBJECT', properties: { photo: { type: 'INTEGER' }, x: { type: 'NUMBER' }, y: { type: 'NUMBER' } }, required: ['photo', 'x', 'y'] } },
    }, required: ['code', 'confidence'] } },
    wire: { type: 'OBJECT', properties: { type: { type: 'STRING', enum: WIRE_TYPES }, confidence: { type: 'NUMBER' }, reason: { type: 'STRING' } }, required: ['type', 'confidence'] },
    splices: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      photo: { type: 'INTEGER' }, confidence: { type: 'NUMBER' }, note: { type: 'STRING' } }, required: ['confidence'] } },
    notes: { type: 'STRING' },
  },
  required: ['units', 'wire', 'splices'],
};
function gemini(model: string): Provider {
  return {
    name: 'gemini', model,
    async run({ images, prompt }) {
      const key = Deno.env.get('GEMINI_API_KEY');
      if (!key) throw new Error('The AI service key (GEMINI_API_KEY) is not set up yet.');
      const parts: unknown[] = [{ text: prompt }, ...images.map((im) => ({ inlineData: { mimeType: im.mime, data: im.b64 } }))];
      const thinking = model.startsWith('gemini-2.5') ? { thinkingBudget: 0 } : { thinkingLevel: 'low' };
      const call = async (full: boolean) => {
        const generationConfig: Record<string, unknown> = { temperature: 0.2, maxOutputTokens: 3072, responseMimeType: 'application/json' };
        if (full) { generationConfig.responseSchema = SCHEMA; generationConfig.thinkingConfig = thinking; }
        return await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
        });
      };
      let res = await call(true);
      if (res.status === 400) res = await call(false); // some models reject the schema/thinking options; retry plain JSON mode
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error('AI service error ' + res.status + ': ' + String(body?.error?.message ?? '').slice(0, 300));
      const text = (body?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
      const um = body?.usageMetadata ?? {};
      const usage = { input: um.promptTokenCount ?? 0, output: (um.candidatesTokenCount ?? 0) + (um.thoughtsTokenCount ?? 0) };
      let s: Suggestion;
      try { s = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); }
      catch { throw Object.assign(new Error('The AI answer could not be read.'), { usage }); }
      return { s, usage };
    },
  };
}
const PROVIDERS: Record<string, (model: string) => Provider> = { mock: () => mock, gemini };

function buildPrompt(catalog: string, catLabel: string, photos: Photo[], hints: string[]) {
  const list = photos.map((p, i) => 'Photo ' + (i + 1) + ': ' + (p.is_thermal ? 'THERMAL (infrared)' : 'visual') + ', side view from the pole\'s ' + p.angle_slot + '° side' +
    (p.angle_slot === '180' ? ' (the opposite side from the 0° view)' : '') + (p.gimbal_pitch != null ? ' (camera pitch ' + Math.round(p.gimbal_pitch) + '°)' : '')).join('\n');
  return [
    'You are helping a utility build a system inventory of one wood distribution pole from drone inspection photos.',
    'All photos below show the SAME pole, from two opposite sides (0° and 180°). Identify:',
    '1) The RUS construction assembly units on the pole, using ONLY codes from the catalog below (' + catLabel + '). Each catalog line is "codes: description"; pick the single code that matches, exactly as written. Include pole-top primary framing (single/double support, deadends, crossarm vs. narrow profile, pin vs. post insulators), neutral, guys, anchors (only if the anchor area is visible), transformers, arresters, cutouts, secondary/service, grounding (only if visible). Do not invent codes. Prefer the base code when a variant cannot be told apart.',
    '2) The primary conductor type judged by color/appearance: ACSR (aluminum strands, often darker/duller with a steel core look), AAC or AAAC (bright, uniform aluminum), Copper (brown/green patina), Covered (tree wire with a black/gray jacket), or Unknown. Do NOT estimate wire size or diameter.',
    '3) Splices on the conductors near this pole (compression or automatic splice sleeves on the span). If a photo is thermal, a splice that is warmer than the conductor next to it is notable; say so in the note.',
    'For each unit also give "points": where that unit\'s hardware is in each photo it is visible in, as {"photo": n, "x": 0..1, "y": 0..1} (x = fraction of the image width from the left edge, y = fraction of the height from the top). Put the point ON the hardware itself (e.g. the crossarm-to-pole bolt or middle insulator of a crossarm assembly, the center of a transformer tank, the body of a cutout, where a guy wire attaches to the pole). At most one point per unit per photo; leave a photo out if the unit is not visible in it. These are drawn as labels with a thin line, so be precise.',
    'Give each item a confidence from 0 to 1 and the photo number that shows it best. Be conservative: if unsure, give low confidence rather than guessing high. If nothing is visible for a category, return an empty list.',
    '', 'Photos:', list,
    hints.length ? '\nPast corrections by this utility\'s crew (learn from these):\n' + hints.join('\n') : '',
    '', 'RUS unit catalog:', catalog,
    '', 'Answer with JSON only: {"units":[{"code","confidence","photo","reason","points":[{"photo","x","y"}]}],"wire":{"type","confidence","reason"},"splices":[{"photo","confidence","note"}],"notes"}',
  ].join('\n');
}

function pickPhotos(all: Photo[], max: number) {
  // 0°/180° only (already filtered): one visual per side first, then any extra 0°/180° shots, up to the cap
  const firstOf = (s: string) => all.find((p) => p.angle_slot === s && !p.is_thermal) ?? all.find((p) => p.angle_slot === s);
  const head = INVENTORY_SLOTS.map(firstOf).filter((p): p is Photo => !!p);
  return [...head, ...all.filter((p) => !head.includes(p))].slice(0, Math.max(1, max));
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
    return json({ ...base, settings: cfg, month: await monthUsage(), key_configured: Boolean(Deno.env.get('GEMINI_API_KEY')),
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
    return json({ ok: true, provider: 'mock', model: mock.model, photos: 0, cost_usd: 0, added: 0, points: 0, dropped: [], kept_sample: true });
  }

  // Only the pole's 0° and 180° photos: those are the two views the inventory is built from.
  const photosAll = await sql<Photo[]>`select id, storage_path, thumb_path, is_thermal, gimbal_pitch, lat, lng, original_name, angle_slot
    from public.photos where id = any(${pole.photo_ids}::uuid[]) and company_id = ${pole.company_id}
     and angle_slot = any(${INVENTORY_SLOTS}::text[])
     order by (angle_slot = '0') desc, is_thermal, taken_at nulls last, created_at`;
  if (!photosAll.length) return fail('This pole has no photo tagged 0° or 180° yet. Set the angle on its side photos first.');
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
    const images: { mime: string; b64: string }[] = [];
    if (provider.name !== 'mock') {
      let total = 0;
      for (const p of photos) {
        let { data } = await userDb.storage.from('photos').download(p.storage_path);
        if (data && total + data.size > MAX_INLINE_BYTES && p.thumb_path) ({ data } = await userDb.storage.from('photos').download(p.thumb_path));
        if (!data) continue;
        total += data.size;
        images.push({ mime: data.type && data.type.startsWith('image/') ? data.type : 'image/jpeg', b64: encodeBase64(new Uint8Array(await data.arrayBuffer())) });
      }
      if (!images.length) throw new Error('Could not open this pole\'s photos.');
    }
    const cat = await catalogFor(sql, (cfg.company_voltage ?? {})[pole.company_id]);
    const hintRows = await sql`select kind, action, ai_value, human_value from public.inventory_corrections
      where company_id = ${pole.company_id} and action in ('fix', 'reject', 'add') order by created_at desc limit 20`;
    const hints = hintRows.map((h) => h.action === 'fix' ? '- ' + h.kind + ': AI said ' + (h.ai_value ?? '?') + ', crew corrected to ' + h.human_value
      : h.action === 'reject' ? '- ' + h.kind + ': AI suggested ' + (h.ai_value ?? '?') + ' but it was wrong (rejected)'
      : '- ' + h.kind + ': crew added ' + h.human_value + ' that the AI missed');
    const { s, usage } = await provider.run({ pole, photos, images, prompt: buildPrompt(cat.text, cat.label, photos, hints) });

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

    let added = 0, pointsAdded = 0;
    await sql.begin(async (tx) => {
      await tx`delete from public.inventory_items where pole_id = ${pole.id} and source = 'ai' and status = 'suggested'`;
      const kept = await tx`select kind, value from public.inventory_items where pole_id = ${pole.id} and status <> 'rejected'`;
      const have = new Set(kept.map((k) => k.kind + ':' + k.value));
      const rows: { kind: string; value: string; conf: number; photo: string | null; note: string | null; lat: number | null; lng: number | null }[] = [];
      for (const x of units.values()) if (!have.has('rus_unit:' + x.code)) rows.push({ kind: 'rus_unit', value: x.code, conf: x.confidence, photo: photoAt(x.photo)?.id ?? null, note: x.reason ?? null, lat: null, lng: null });
      if (wire && !kept.some((k) => k.kind === 'wire')) rows.push({ kind: 'wire', value: wire.type, conf: clamp(wire.confidence), photo: null, note: wire.reason ?? null, lat: null, lng: null });
      for (const x of s.splices ?? []) {
        const ph = photoAt(x.photo);
        rows.push({ kind: 'splice', value: 'Splice', conf: clamp(x.confidence), photo: ph?.id ?? null, note: x.note ?? null, lat: ph?.lat ?? pole.lat, lng: ph?.lng ?? pole.lng });
      }
      for (const r of rows) {
        const [ins] = await tx`insert into public.inventory_items (pole_id, company_id, kind, value, ai_value, ai_confidence, source, status, photo_id, lat, lng, note)
          values (${pole.id}, ${pole.company_id}, ${r.kind}::public.inventory_kind, ${r.value}, ${r.value}, ${r.conf}, 'ai', 'suggested',
                  ${r.photo}, ${r.lat}, ${r.lng}, ${r.note}) returning id`;
        // Label points (AI suggestions until a person confirms or moves them): only the 0°/180° photos sent to the model, one per photo.
        if (r.kind !== 'rus_unit') continue;
        const seen = new Set<string>();
        for (const pt of units.get(r.value)?.points ?? []) {
          const ph = photoAt(Number(pt?.photo));
          const px = Number(pt?.x), py = Number(pt?.y);
          if (!ph || seen.has(ph.id) || !INVENTORY_SLOTS.includes(String(ph.angle_slot)) || !Number.isFinite(px) || !Number.isFinite(py)) continue;
          if (px < 0 || px > 1 || py < 0 || py > 1) continue;
          seen.add(ph.id);
          await tx`insert into public.inventory_anchors (item_id, photo_id, company_id, x, y, source, status)
            values (${ins.id}, ${ph.id}, ${pole.company_id}, ${px}, ${py}, 'ai', 'suggested') on conflict (item_id, photo_id) do nothing`;
          pointsAdded++;
        }
      }
      added = rows.length;
      const notes = [s.notes, dropped.length ? 'Ignored codes not in the RUS list: ' + dropped.join(', ') : ''].filter(Boolean).join(' ').slice(0, 1000) || null;
      await tx`update public.inventory_poles set ai_provider = ${provider.name}, ai_model = ${provider.model}, ai_run_at = now(), ai_notes = ${notes},
        status = case when status = 'confirmed' then status else 'suggested'::public.inventory_status end where id = ${pole.id}`;
    });
    const [pi, po] = prices(provider.model);
    const cost = provider.name === 'mock' ? 0 : (usage.input * pi + usage.output * po) / 1e6;
    await sql`update public.ai_usage set status = 'ok', input_tokens = ${usage.input}, output_tokens = ${usage.output}, cost_usd = ${cost} where id = ${usageId}`;
    return json({ ok: true, provider: provider.name, model: provider.model, photos: photos.length, cost_usd: cost, added, points: pointsAdded, dropped });
  } catch (e) {
    const usage = (e as { usage?: Usage }).usage;
    const [pi, po] = prices(provider.model);
    const cost = usage && provider.name !== 'mock' ? (usage.input * pi + usage.output * po) / 1e6 : 0;
    await sql`update public.ai_usage set status = 'error', error = ${String((e as Error).message).slice(0, 500)}, cost_usd = ${cost},
      input_tokens = ${usage?.input ?? 0}, output_tokens = ${usage?.output ?? 0}, photos = ${cost > 0 ? photos.length : 0} where id = ${usageId}`;
    return fail(String((e as Error).message), 502);
  }
});
