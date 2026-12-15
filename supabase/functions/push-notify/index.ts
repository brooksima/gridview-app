// Supabase Edge Function: push-notify
// Called by the database (pg_net) when photos are added or someone requests access.
// Sends free Web Push notifications (VAPID) to subscribed devices:
//   kind "photos" → approved customers of each company that got new photos (at most once per 20 min per company)
//   kind "signup" → the owner
// Config (VAPID keys, shared secret) is read from private.push_config via SUPABASE_DB_URL.
import postgres from 'npm:postgres@3.4.5';
import webpush from 'npm:web-push@3.6.7';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 1 });
const APP = 'https://app.gridviewuasservices.com/';

type Sub = { id: number; endpoint: string; p256dh: string; auth: string };

async function send(subs: Sub[], payload: Record<string, unknown>) {
  let sent = 0, gone = 0, failed = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 60 * 60 * 12 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { gone++; await sql`delete from public.push_subscriptions where id = ${s.id}`; }
      else failed++;
    }
  }));
  return { sent, gone, failed };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const [cfg] = await sql`select vapid_public, vapid_private, vapid_subject, webhook_secret from private.push_config where id = 1`;
  if (!cfg || req.headers.get('x-webhook-secret') !== cfg.webhook_secret) return new Response('Unauthorized', { status: 401 });
  webpush.setVapidDetails(cfg.vapid_subject, cfg.vapid_public, cfg.vapid_private);
  let body: { kind?: string; company_ids?: string[] } = {};
  try { body = await req.json(); } catch { return new Response('Bad JSON', { status: 400 }); }
  const results: Record<string, unknown> = {};

  if (body.kind === 'photos') {
    for (const cid of body.company_ids ?? []) {
      const ok = await sql`insert into private.push_log (key, sent_at) values (${'photos:' + cid}, now())
        on conflict (key) do update set sent_at = now() where private.push_log.sent_at < now() - interval '20 minutes'
        returning key`;
      if (!ok.length) { results[cid] = 'recently notified'; continue; }
      const [co] = await sql`select name from public.companies where id = ${cid}`;
      const subs = await sql<Sub[]>`select s.id, s.endpoint, s.p256dh, s.auth from public.push_subscriptions s
        join public.profiles p on p.id = s.user_id
        where p.status = 'approved' and p.role = 'customer' and p.company_id = ${cid}`;
      results[cid] = await send(subs, { title: 'New inspection photos', body: 'New drone inspection photos' + (co ? ' for ' + co.name : '') + ' are being posted in GridView.', url: APP, tag: 'photos-' + cid });
    }
  } else if (body.kind === 'signup') {
    const subs = await sql<Sub[]>`select s.id, s.endpoint, s.p256dh, s.auth from public.push_subscriptions s
      join public.profiles p on p.id = s.user_id where p.status = 'approved' and p.role = 'owner'`;
    results.signup = await send(subs, { title: 'New GridView access request', body: 'Someone requested access. Open GridView to approve or deny.', url: APP, tag: 'signup' });
  } else if (body.kind === 'selftest') {
    results.selftest = 'ok';
  }
  return new Response(JSON.stringify(results), { headers: { 'Content-Type': 'application/json' } });
});
