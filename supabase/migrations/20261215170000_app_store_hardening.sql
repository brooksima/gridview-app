-- App Store readiness: security hardening, company-scoped pilots (App Review sandbox),
-- public-demo opt-in flag, and in-app account deletion.

-- 1) SECURITY DEFINER helpers: not callable by anon (Postgres grants EXECUTE to PUBLIC by default).
revoke execute on function public.my_role(), public.my_company(), public.is_owner(), public.is_staff(),
  public.pilot_names(uuid[]) from public, anon;
grant execute on function public.my_role(), public.my_company(), public.is_owner(), public.is_staff(),
  public.pilot_names(uuid[]) to authenticated;
-- Trigger-only functions: nobody calls these over the API.
revoke execute on function public.handle_new_user(), public.guard_profile_update(), public.bootstrap_owner()
  from public, anon, authenticated;

-- 2) Company-scoped pilots. A pilot with company_id = NULL is full staff (unchanged).
--    A pilot WITH a company_id only sees and uploads to that one company (used for the App Review
--    demo login, so Apple's reviewer can try the camera without seeing any utility's data).
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'owner'
               or (public.my_role() = 'pilot' and public.my_company() is null), false)
$$;
revoke execute on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

-- 3) Public demo is opt-in per photo. Only rows flagged public_demo are visible to the no-login demo.
alter table public.photos add column if not exists public_demo boolean not null default false;
update public.photos set public_demo = true
 where company_id = public.demo_company_id() and public_demo = false;

-- Uploader may be removed when they delete their account; the photo (utility's data) stays.
alter table public.photos alter column pilot_id drop not null;

create or replace function public.photo_defaults() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  -- New uploads never go to the public demo automatically; the owner opts each photo in.
  if new.public_demo and not public.is_owner() then new.public_demo := false; end if;
  if new.company_id is distinct from public.demo_company_id() then new.public_demo := false; end if;
  return new;
end $$;
revoke execute on function public.photo_defaults() from public, anon, authenticated;
drop trigger if exists photos_defaults on public.photos;
create trigger photos_defaults before insert on public.photos
  for each row execute function public.photo_defaults();

create or replace function public.guard_photo_update() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.id is distinct from old.id
     or (new.pilot_id is distinct from old.pilot_id
         and not (new.pilot_id is null and current_setting('gridview.unlink_pilot', true) = 'on'))
     or new.created_at is distinct from old.created_at
     or new.storage_path is distinct from old.storage_path
     or new.thumb_path is distinct from old.thumb_path
     or new.original_name is distinct from old.original_name then
    raise exception 'uploader, created and file fields cannot be changed' using errcode = '42501';
  end if;
  if new.public_demo is distinct from old.public_demo and auth.uid() is not null and not public.is_owner() then
    raise exception 'only the owner can change demo visibility' using errcode = '42501';
  end if;
  if new.public_demo and new.company_id is distinct from public.demo_company_id() then
    new.public_demo := false;   -- moving a photo out of Demo always takes it out of the public demo
  end if;
  return new;
end $$;
revoke execute on function public.guard_photo_update() from public, anon, authenticated;

-- 4) Row policies
drop policy if exists photos_read on public.photos;
create policy photos_read on public.photos for select to authenticated using (
  public.is_staff()
  or (public.my_role() in ('customer', 'pilot') and company_id = public.my_company())
);
drop policy if exists photos_insert on public.photos;
create policy photos_insert on public.photos for insert to authenticated with check (
  pilot_id = (select auth.uid())
  and (public.is_staff() or (public.my_role() = 'pilot' and company_id = public.my_company()))
);
drop policy if exists photos_update on public.photos;
create policy photos_update on public.photos for update to authenticated
  using (public.is_owner() or (public.my_role() = 'pilot' and pilot_id = (select auth.uid())
         and (public.my_company() is null or company_id = public.my_company())))
  with check (public.is_owner() or (public.my_role() = 'pilot' and pilot_id = (select auth.uid())
         and (public.my_company() is null or company_id = public.my_company())));
drop policy if exists photos_delete on public.photos;
create policy photos_delete on public.photos for delete to authenticated
  using (public.is_owner() or (public.my_role() = 'pilot' and pilot_id = (select auth.uid())
         and (public.my_company() is null or company_id = public.my_company())));

drop policy if exists photos_read_demo_anon on public.photos;
create policy photos_read_demo_anon on public.photos for select to anon
  using (company_id = public.demo_company_id() and public_demo);

-- 5) Storage policies (file access follows the photo row)
drop policy if exists photos_obj_read on storage.objects;
create policy photos_obj_read on storage.objects for select to authenticated using (
  bucket_id = 'photos' and (
    public.is_staff()
    or (public.my_role() in ('customer', 'pilot') and exists (
      select 1 from public.photos p
      where p.company_id = public.my_company()
        and (p.storage_path = storage.objects.name or p.thumb_path = storage.objects.name)))
  )
);
drop policy if exists photos_obj_insert on storage.objects;
create policy photos_obj_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'photos' and (
    public.is_staff()
    or (public.my_role() = 'pilot' and (storage.foldername(name))[1] = public.my_company()::text))
);
drop policy if exists photos_obj_update on storage.objects;
create policy photos_obj_update on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (public.is_staff()
    or (public.my_role() = 'pilot' and (storage.foldername(name))[1] = public.my_company()::text)))
  with check (bucket_id = 'photos' and (public.is_staff()
    or (public.my_role() = 'pilot' and (storage.foldername(name))[1] = public.my_company()::text)));
-- (photos_obj_read_demo_anon is unchanged: its subquery runs under anon RLS, so it now only
--  matches public_demo rows automatically.)

-- 6) In-app account deletion (Apple guideline 5.1.1(v)).
--    Deletes the caller's login + profile. Inspection photos belong to the utility and are kept;
--    they are just un-linked from the deleted uploader. The business owner account can't self-delete.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if exists (select 1 from public.profiles where id = uid and role = 'owner') then
    raise exception 'The GridView owner account cannot be deleted from the app.' using errcode = '42501';
  end if;
  perform set_config('gridview.unlink_pilot', 'on', true);
  update public.photos set pilot_id = null where pilot_id = uid;
  delete from public.push_subscriptions where user_id = uid;
  delete from auth.users where id = uid;   -- profile row cascades
end $$;

-- 7) Web push subscriptions (one row per device). Users manage only their own.
create table if not exists public.push_subscriptions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
drop policy if exists push_own_select on public.push_subscriptions;
drop policy if exists push_own_insert on public.push_subscriptions;
drop policy if exists push_own_update on public.push_subscriptions;
drop policy if exists push_own_delete on public.push_subscriptions;
create policy push_own_select on public.push_subscriptions for select to authenticated using (user_id = (select auth.uid()));
create policy push_own_insert on public.push_subscriptions for insert to authenticated with check (user_id = (select auth.uid()));
create policy push_own_update on public.push_subscriptions for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy push_own_delete on public.push_subscriptions for delete to authenticated using (user_id = (select auth.uid()));

revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
