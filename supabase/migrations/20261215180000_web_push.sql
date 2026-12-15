-- Free web push notifications (no third-party service): new inspection photos → that company's customers;
-- new access request → the owner. Keys/secret live in the non-exposed "private" schema and are set
-- once outside migrations (they are secrets). The push-notify Edge Function reads them via SUPABASE_DB_URL.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.push_config (
  id             int primary key default 1 check (id = 1),
  vapid_public   text not null,
  vapid_private  text not null,
  vapid_subject  text not null,
  webhook_secret text not null,
  function_url   text not null
);
create table if not exists private.push_log (
  key     text primary key,
  sent_at timestamptz not null default now()
);

create or replace function private.push_notify(payload jsonb) returns void
language plpgsql security definer set search_path = private, extensions as $$
declare cfg private.push_config;
begin
  select * into cfg from private.push_config where id = 1;
  if cfg is null then return; end if;
  perform net.http_post(
    url := cfg.function_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', cfg.webhook_secret),
    body := payload,
    timeout_milliseconds := 5000);
exception when others then
  raise warning 'push_notify failed: %', sqlerrm;   -- never block an upload or sign-up
end $$;
revoke execute on function private.push_notify(jsonb) from public, anon, authenticated;

create or replace function public.photos_push_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform private.push_notify(jsonb_build_object('kind', 'photos',
    'company_ids', (select jsonb_agg(distinct company_id) from new_rows)));
  return null;
end $$;
revoke execute on function public.photos_push_trigger() from public, anon, authenticated;
drop trigger if exists photos_push on public.photos;
create trigger photos_push after insert on public.photos
  referencing new table as new_rows
  for each statement execute function public.photos_push_trigger();

create or replace function public.profiles_push_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform private.push_notify(jsonb_build_object('kind', 'signup'));
  return new;
end $$;
revoke execute on function public.profiles_push_trigger() from public, anon, authenticated;
drop trigger if exists profiles_push on public.profiles;
create trigger profiles_push after insert on public.profiles
  for each row execute function public.profiles_push_trigger();
