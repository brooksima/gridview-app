// Inventory tenant-isolation tests (run: node tests/inventory-rls.test.mjs). Uses the RLS test accounts + App Review login.
import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
const env = Object.fromEntries(fs.readFileSync(new URL('../.env', import.meta.url),'utf8').split('\n').filter(l=>l.includes('=')).map(l=>[l.slice(0,l.indexOf('=')), l.slice(l.indexOf('=')+1).trim()]));
const revPw = fs.readFileSync('/workspace/gridview-app-private/app-review-login.txt','utf8').match(/Password: (\S+)/)[1];
const DEMO='8b3990cb-168e-48af-b62e-2b481da4ad7f', DTE='9ec651a7-e4a7-460a-8905-2eee5bbe7d57';
let pass=0, fail=0;
const ok=(n,c,x='')=>{ c?pass++:fail++; console.log((c?'PASS ':'FAIL ')+n+(x?' — '+x:'')); };
const client = async (email, pw) => { const c = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession:false, autoRefreshToken:false } });
  if (email) { const { error } = await c.auth.signInWithPassword({ email, password: pw }); if (error) throw new Error(email+': '+error.message); } return c; };
const cnt = async (c, t, f) => { let q = c.from(t).select('*'); if (f) q = f(q); const { data } = await q; return data ?? []; };

const anon = await client();
{ const p = await cnt(anon,'inventory_poles'); ok('anon sees only public demo inventory poles', p.length>0 && p.every(x=>x.company_id===DEMO && x.public_demo), p.length+' poles'); }
{ const i = await cnt(anon,'inventory_items'); ok('anon sees only demo items', i.every(x=>x.company_id===DEMO), i.length+' items'); }
for (const t of ['ai_settings','ai_usage','inventory_corrections']) { const { data, error } = await anon.from(t).select('*'); ok('anon cannot read '+t, !!error || (data??[]).length===0); }
{ const { error } = await anon.from('inventory_poles').insert({ company_id: DEMO, lat: 41, lng: -83 }); ok('anon cannot add poles', !!error); }
{ const { data } = await anon.from('rus_units').select('code').limit(5); ok('anon can read RUS unit list', (data??[]).length===5); }
{ const a = await cnt(anon,'inventory_anchors'); ok('anon sees only demo label points', a.length>0 && a.every(x=>x.company_id===DEMO), a.length+' points'); }
{ const a = (await cnt(anon,'inventory_anchors'))[0]; const { error } = await anon.from('inventory_anchors').update({ x: 0.01 }).eq('id', a.id).select();
  const b = (await cnt(anon,'inventory_anchors', q=>q.eq('id', a.id)))[0]; ok('anon cannot move label points', b.x===a.x, error?.message); }

// Customer / full-pilot / pending roles are covered by tests/inventory-rls-sim.sql (temp users, rolled back).

const rv = await client('appreview@gridviewuasservices.com', revPw);
{ const { error } = await rv.rpc('inventory_pole_for', { p_company: DTE, p_lat: 42.3, p_lng: -83.1, p_photo_ids: [] }); ok('Reviewer cannot create DTE poles', !!error, error?.message); }
{ const p = await cnt(rv,'inventory_poles'); ok('Reviewer sees only Demo inventory', p.every(x=>x.company_id===DEMO)); }
{ const { data } = await rv.from('ai_settings').update({ enabled: true, monthly_budget_usd: 9999 }).eq('id',1).select(); ok('Reviewer cannot change AI settings', (data??[]).length===0); }
const { data: ph } = await rv.from('photos').select('id,lat,lng').eq('company_id', DEMO).not('lat','is',null).limit(1);
const { data: pole, error: pe } = await rv.rpc('inventory_pole_for', { p_company: DEMO, p_lat: ph[0].lat, p_lng: ph[0].lng, p_photo_ids: [ph[0].id] });
ok('Reviewer can open a Demo pole', !pe && pole?.company_id===DEMO, pe?.message);
{ const { data } = await rv.from('inventory_poles').update({ public_demo: !pole.public_demo }).eq('id', pole.id).select(); ok('Reviewer cannot change public demo flag', (data??[]).length===0 || data[0].public_demo===pole.public_demo); }
{ const r = await rv.functions.invoke('inventory-ai', { body: { action: 'suggest', pole_id: pole.id } }); ok('Reviewer gets free demo suggestions on Demo pole', r.data?.ok && r.data.provider==='mock' && r.data.cost_usd===0, JSON.stringify(r.data ?? r.error?.message)); }
{ const { data: ins } = await rv.from('inventory_items').insert({ pole_id: pole.id, company_id: DTE, kind:'rus_unit', value:'C1.11', ai_value:'X', source:'ai' }).select().single();
  ok('Item company is forced to the pole company / AI fields not spoofable', ins?.company_id===DEMO && ins.source==='human' && ins.ai_value===null, JSON.stringify(ins)); 
  const { data: corr } = await rv.from('inventory_corrections').select('*').eq('item_id', ins.id); ok('Crew edit is logged as a correction', (corr??[]).length===1 && corr[0].action==='add');
  await rv.from('inventory_items').delete().eq('id', ins.id); }

// label points: the reviewer is a Demo pilot but did not upload the Darby Rd photos, so can't move or add points there
{ const a = (await cnt(rv,'inventory_anchors', q=>q.limit(1)))[0];
  const { data } = await rv.from('inventory_anchors').update({ x: 0.02 }).eq('id', a.id).select(); ok('Reviewer cannot move points on photos they did not upload', (data??[]).length===0);
  const { error } = await rv.from('inventory_anchors').insert({ item_id: a.item_id, photo_id: a.photo_id, x: .5, y: .5 }); ok('Reviewer cannot add points on photos they did not upload', !!error, error?.message); }
{ const { data: sp } = await rv.from('inventory_poles').select('id').eq('ai_provider','sample').eq('public_demo', true).limit(1);
  const before = (await cnt(rv,'inventory_items', q=>q.eq('pole_id', sp[0].id))).length;
  const r = await rv.functions.invoke('inventory-ai', { body: { action: 'suggest', pole_id: sp[0].id } });
  const after = (await cnt(rv,'inventory_items', q=>q.eq('pole_id', sp[0].id))).length;
  ok('Demo sample labels survive "Ask AI again"', r.data?.ok && before===after && before>0, before+' -> '+after); }

console.log('\n'+pass+' passed, '+fail+' failed'); process.exit(fail?1:0);
