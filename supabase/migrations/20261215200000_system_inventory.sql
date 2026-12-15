-- AI-assisted system inventory (HomeWorks request): per-pole RUS assembly units, conductor type by color,
-- and splice locations. AI suggests, a pilot/owner confirms. Tenant-isolated like photos.

-- 1) Reference table: RUS Bulletin 1728F-804 (Oct 2005) 12.47/7.2 kV construction assembly units.
create table if not exists public.rus_units (
  code          text primary key,
  section       text not null,
  category      text not null,
  section_title text not null,
  description   text not null,
  old_code      text,
  is_guide      boolean not null default false,
  source        text not null default 'RUS Bulletin 1728F-804 (Oct 2005), 12.47/7.2 kV line construction'
);
alter table public.rus_units enable row level security;
revoke all on public.rus_units from anon, authenticated;
grant select on public.rus_units to anon, authenticated;
drop policy if exists rus_units_read on public.rus_units;
create policy rus_units_read on public.rus_units for select to anon, authenticated using (true);

-- 2) Inventory per pole
do $$ begin
  create type public.inventory_status as enum ('draft', 'suggested', 'confirmed');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.inventory_kind as enum ('rus_unit', 'wire', 'splice');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.inventory_item_status as enum ('suggested', 'confirmed', 'rejected');
exception when duplicate_object then null; end $$;

create table if not exists public.inventory_poles (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies (id) on delete cascade,
  lat           double precision not null check (lat between -90 and 90),
  lng           double precision not null check (lng between -180 and 180),
  label         text,
  circuit       text,
  territory     text,
  photo_ids     uuid[] not null default '{}',
  status        public.inventory_status not null default 'draft',
  ai_provider   text,
  ai_model      text,
  ai_run_at     timestamptz,
  ai_notes      text,
  confirmed_by  uuid references public.profiles (id) on delete set null,
  confirmed_at  timestamptz,
  public_demo   boolean not null default false,
  created_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists inventory_poles_company_idx on public.inventory_poles (company_id, lat, lng);
create index if not exists inventory_poles_confirmed_by_idx on public.inventory_poles (confirmed_by);
create index if not exists inventory_poles_created_by_idx on public.inventory_poles (created_by);

create table if not exists public.inventory_items (
  id             uuid primary key default gen_random_uuid(),
  pole_id        uuid not null references public.inventory_poles (id) on delete cascade,
  company_id     uuid not null references public.companies (id) on delete cascade,
  kind           public.inventory_kind not null,
  value          text not null,                 -- RUS unit code, wire type, or splice label
  ai_value       text,                          -- what the AI originally suggested (null for human-added)
  ai_confidence  real check (ai_confidence is null or ai_confidence between 0 and 1),
  source         text not null default 'human' check (source in ('ai', 'human')),
  status         public.inventory_item_status not null default 'suggested',
  photo_id       uuid references public.photos (id) on delete set null,
  lat            double precision,
  lng            double precision,
  note           text,
  reviewed_by    uuid references public.profiles (id) on delete set null,
  reviewed_at    timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists inventory_items_pole_idx on public.inventory_items (pole_id);
create index if not exists inventory_items_company_kind_idx on public.inventory_items (company_id, kind);
create index if not exists inventory_items_photo_idx on public.inventory_items (photo_id);
create index if not exists inventory_items_reviewed_by_idx on public.inventory_items (reviewed_by);

-- Human review log: every confirm / fix / reject / add. Used later as few-shot examples for the AI.
create table if not exists public.inventory_corrections (
  id             bigint generated always as identity primary key,
  company_id     uuid not null references public.companies (id) on delete cascade,
  pole_id        uuid references public.inventory_poles (id) on delete cascade,
  item_id        uuid,
  kind           public.inventory_kind not null,
  action         text not null check (action in ('confirm', 'fix', 'reject', 'add')),
  ai_value       text,
  ai_confidence  real,
  human_value    text,
  photo_id       uuid references public.photos (id) on delete set null,
  ai_provider    text,
  ai_model       text,
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists inventory_corrections_company_idx on public.inventory_corrections (company_id, created_at desc);
create index if not exists inventory_corrections_pole_idx on public.inventory_corrections (pole_id);
create index if not exists inventory_corrections_photo_idx on public.inventory_corrections (photo_id);
create index if not exists inventory_corrections_created_by_idx on public.inventory_corrections (created_by);

-- 3) AI cost controls (single row) and usage ledger
create table if not exists public.ai_settings (
  id                     int primary key default 1 check (id = 1),
  enabled                boolean not null default false,
  provider               text not null default 'mock' check (provider in ('mock', 'gemini')),
  model                  text not null default 'gemini-3.5-flash-lite',
  monthly_photo_cap      int not null default 3000 check (monthly_photo_cap >= 0),
  monthly_budget_usd     numeric(8, 2) not null default 5.00 check (monthly_budget_usd >= 0),
  max_photos_per_pole    int not null default 6 check (max_photos_per_pole between 1 and 12),
  enabled_company_ids    uuid[] not null default '{}',
  updated_at             timestamptz not null default now(),
  updated_by             uuid references public.profiles (id) on delete set null
);
insert into public.ai_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.ai_usage (
  id             bigint generated always as identity primary key,
  company_id     uuid references public.companies (id) on delete set null,
  pole_id        uuid references public.inventory_poles (id) on delete set null,
  user_id        uuid references public.profiles (id) on delete set null,
  provider       text not null,
  model          text,
  photos         int not null default 0,
  input_tokens   int not null default 0,
  output_tokens  int not null default 0,
  cost_usd       numeric(12, 6) not null default 0,
  status         text not null default 'ok' check (status in ('pending', 'ok', 'error', 'blocked')),
  error          text,
  created_at     timestamptz not null default now()
);
create index if not exists ai_usage_created_idx on public.ai_usage (created_at desc);
create index if not exists ai_usage_company_idx on public.ai_usage (company_id);
create index if not exists ai_usage_pole_idx on public.ai_usage (pole_id);
create index if not exists ai_usage_user_idx on public.ai_usage (user_id, created_at desc);

-- 4) Guards (server-owned fields, demo flag, tenant consistency)
create or replace function public.inventory_pole_guard() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
      new.status := 'draft'; new.ai_provider := null; new.ai_model := null; new.ai_run_at := null; new.ai_notes := null;
      new.confirmed_by := null; new.confirmed_at := null;
      if not public.is_owner() then new.public_demo := false; end if;
    end if;
  else
    if new.company_id is distinct from old.company_id or new.id is distinct from old.id
       or new.created_at is distinct from old.created_at then
      raise exception 'pole company cannot be changed' using errcode = '42501';
    end if;
    if auth.uid() is not null then
      if new.created_by is not null then new.created_by := old.created_by; end if;   -- null = uploader account deleted
      new.ai_provider := old.ai_provider; new.ai_model := old.ai_model; new.ai_run_at := old.ai_run_at; new.ai_notes := old.ai_notes;
      if new.public_demo is distinct from old.public_demo and not public.is_owner() then
        raise exception 'only the owner can change demo visibility' using errcode = '42501';
      end if;
      if new.status = 'confirmed' and old.status is distinct from 'confirmed' then
        new.confirmed_by := auth.uid(); new.confirmed_at := now();
      elsif new.status is distinct from 'confirmed' then
        new.confirmed_by := null; new.confirmed_at := null;
      elsif new.confirmed_by is not null then
        new.confirmed_by := old.confirmed_by; new.confirmed_at := old.confirmed_at;
      end if;
    end if;
    new.updated_at := now();
  end if;
  if new.company_id is distinct from public.demo_company_id() then new.public_demo := false; end if;
  return new;
end $$;
revoke execute on function public.inventory_pole_guard() from public, anon, authenticated;
drop trigger if exists inventory_poles_guard on public.inventory_poles;
create trigger inventory_poles_guard before insert or update on public.inventory_poles
  for each row execute function public.inventory_pole_guard();

create or replace function public.inventory_item_guard() returns trigger
language plpgsql security invoker set search_path = public as $$
declare pole_company uuid;
begin
  select company_id into pole_company from public.inventory_poles where id = new.pole_id;
  if pole_company is null then raise exception 'pole not found' using errcode = '23503'; end if;
  new.company_id := pole_company;
  if new.photo_id is not null and not exists (select 1 from public.photos where id = new.photo_id and company_id = pole_company) then
    new.photo_id := null;   -- never link a photo from another company
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null then          -- app users add items by hand; only the server (AI) sets ai_* fields
      new.source := 'human'; new.ai_value := null; new.ai_confidence := null;
      new.status := case when new.status = 'rejected' then 'rejected' else 'confirmed' end::public.inventory_item_status;
      new.reviewed_by := auth.uid(); new.reviewed_at := now();
    end if;
  else
    if new.pole_id is distinct from old.pole_id or new.kind is distinct from old.kind then
      raise exception 'item pole/kind cannot be changed' using errcode = '42501';
    end if;
    if auth.uid() is not null then
      new.source := old.source; new.ai_value := old.ai_value; new.ai_confidence := old.ai_confidence; new.created_at := old.created_at;
      if new.status is distinct from old.status or new.value is distinct from old.value then
        new.reviewed_by := auth.uid(); new.reviewed_at := now();
      elsif new.reviewed_by is not null then
        new.reviewed_by := old.reviewed_by; new.reviewed_at := old.reviewed_at;
      end if;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.inventory_item_guard() from public, anon, authenticated;
drop trigger if exists inventory_items_guard on public.inventory_items;
create trigger inventory_items_guard before insert or update on public.inventory_items
  for each row execute function public.inventory_item_guard();

-- Corrections log (security definer: users can't write the log directly; it is filled from their reviews).
create or replace function public.inventory_log_review() returns trigger
language plpgsql security definer set search_path = public as $$
declare act text; p public.inventory_poles;
begin
  if auth.uid() is null then return null; end if;           -- AI writes are not reviews
  if tg_op = 'INSERT' then
    act := 'add';
  elsif new.status is distinct from old.status or new.value is distinct from old.value then
    act := case when new.status = 'rejected' then 'reject'
                when new.ai_value is not null and new.value is distinct from new.ai_value then 'fix'
                when new.source = 'human' then 'fix'
                else 'confirm' end;
  else
    return null;
  end if;
  select * into p from public.inventory_poles where id = new.pole_id;
  insert into public.inventory_corrections (company_id, pole_id, item_id, kind, action, ai_value, ai_confidence, human_value,
                                            photo_id, ai_provider, ai_model, created_by)
  values (new.company_id, new.pole_id, new.id, new.kind, act, new.ai_value, new.ai_confidence,
          case when act = 'reject' then null else new.value end, new.photo_id, p.ai_provider, p.ai_model, auth.uid());
  return null;
end $$;
revoke execute on function public.inventory_log_review() from public, anon, authenticated;
drop trigger if exists inventory_items_log on public.inventory_items;
create trigger inventory_items_log after insert or update on public.inventory_items
  for each row execute function public.inventory_log_review();

create or replace function public.ai_settings_guard() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  new.updated_at := now();
  if auth.uid() is not null then new.updated_by := auth.uid(); end if;
  return new;
end $$;
revoke execute on function public.ai_settings_guard() from public, anon, authenticated;
drop trigger if exists ai_settings_touch on public.ai_settings;
create trigger ai_settings_touch before update on public.ai_settings
  for each row execute function public.ai_settings_guard();

-- 5) Row Level Security
alter table public.inventory_poles enable row level security;
alter table public.inventory_items enable row level security;
alter table public.inventory_corrections enable row level security;
alter table public.ai_settings enable row level security;
alter table public.ai_usage enable row level security;

revoke all on public.inventory_poles, public.inventory_items, public.inventory_corrections, public.ai_settings, public.ai_usage from anon, authenticated;
grant select on public.inventory_poles, public.inventory_items to anon;
grant select, insert, update, delete on public.inventory_poles, public.inventory_items to authenticated;
grant select on public.inventory_corrections, public.ai_usage to authenticated;
grant select, update on public.ai_settings to authenticated;

-- who may edit a company's inventory: owner, full-staff pilots, or a pilot scoped to that company
create or replace function public.can_edit_inventory(cid uuid) returns boolean
language sql stable security invoker set search_path = public as $$
  select coalesce(public.is_staff() or (public.my_role() = 'pilot' and cid = public.my_company()), false)
$$;
revoke execute on function public.can_edit_inventory(uuid) from public, anon;
grant execute on function public.can_edit_inventory(uuid) to authenticated;

drop policy if exists inv_poles_read on public.inventory_poles;
create policy inv_poles_read on public.inventory_poles for select to authenticated using (
  public.is_staff() or (public.my_role() in ('customer', 'pilot') and company_id = public.my_company()));
drop policy if exists inv_poles_read_demo_anon on public.inventory_poles;
create policy inv_poles_read_demo_anon on public.inventory_poles for select to anon
  using (company_id = public.demo_company_id() and public_demo);
drop policy if exists inv_poles_insert on public.inventory_poles;
create policy inv_poles_insert on public.inventory_poles for insert to authenticated
  with check (public.can_edit_inventory(company_id));
drop policy if exists inv_poles_update on public.inventory_poles;
create policy inv_poles_update on public.inventory_poles for update to authenticated
  using (public.can_edit_inventory(company_id)) with check (public.can_edit_inventory(company_id));
drop policy if exists inv_poles_delete on public.inventory_poles;
create policy inv_poles_delete on public.inventory_poles for delete to authenticated
  using (public.can_edit_inventory(company_id));

drop policy if exists inv_items_read on public.inventory_items;
create policy inv_items_read on public.inventory_items for select to authenticated using (
  public.is_staff() or (public.my_role() in ('customer', 'pilot') and company_id = public.my_company()));
drop policy if exists inv_items_read_demo_anon on public.inventory_items;
create policy inv_items_read_demo_anon on public.inventory_items for select to anon using (
  company_id = public.demo_company_id()
  and exists (select 1 from public.inventory_poles p where p.id = pole_id and p.public_demo));
drop policy if exists inv_items_insert on public.inventory_items;
create policy inv_items_insert on public.inventory_items for insert to authenticated
  with check (public.can_edit_inventory(company_id));
drop policy if exists inv_items_update on public.inventory_items;
create policy inv_items_update on public.inventory_items for update to authenticated
  using (public.can_edit_inventory(company_id)) with check (public.can_edit_inventory(company_id));
drop policy if exists inv_items_delete on public.inventory_items;
create policy inv_items_delete on public.inventory_items for delete to authenticated
  using (public.can_edit_inventory(company_id));

drop policy if exists inv_corr_read on public.inventory_corrections;
create policy inv_corr_read on public.inventory_corrections for select to authenticated
  using (public.can_edit_inventory(company_id));

drop policy if exists ai_settings_owner_read on public.ai_settings;
create policy ai_settings_owner_read on public.ai_settings for select to authenticated using (public.is_owner());
drop policy if exists ai_settings_owner_update on public.ai_settings;
create policy ai_settings_owner_update on public.ai_settings for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

drop policy if exists ai_usage_owner_read on public.ai_usage;
create policy ai_usage_owner_read on public.ai_usage for select to authenticated using (public.is_owner());

-- 6) Find-or-create the inventory pole for a group of photos (runs with the caller's rights / RLS).
create or replace function public.inventory_pole_for(p_company uuid, p_lat double precision, p_lng double precision,
  p_photo_ids uuid[], p_circuit text default null, p_territory text default null)
returns public.inventory_poles
language plpgsql security invoker set search_path = public as $$
declare r public.inventory_poles; dlat double precision := 15 / 111320.0; dlng double precision;
  ids uuid[];
begin
  if not public.can_edit_inventory(p_company) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- only photos of this same company can be attached
  select coalesce(array_agg(id), '{}') into ids from public.photos where id = any(p_photo_ids) and company_id = p_company;
  dlng := dlat / greatest(cos(radians(p_lat)), 0.01);
  select * into r from public.inventory_poles
   where company_id = p_company and lat between p_lat - dlat and p_lat + dlat and lng between p_lng - dlng and p_lng + dlng
   order by (lat - p_lat) ^ 2 + ((lng - p_lng) * cos(radians(p_lat))) ^ 2 limit 1;
  if found then
    update public.inventory_poles
       set photo_ids = (select coalesce(array_agg(distinct x), '{}') from unnest(r.photo_ids || ids) x),
           circuit = coalesce(circuit, p_circuit), territory = coalesce(territory, p_territory)
     where id = r.id returning * into r;
  else
    insert into public.inventory_poles (company_id, lat, lng, photo_ids, circuit, territory)
    values (p_company, p_lat, p_lng, ids, p_circuit, p_territory) returning * into r;
  end if;
  return r;
end $$;
revoke execute on function public.inventory_pole_for(uuid, double precision, double precision, uuid[], text, text) from public, anon;
grant execute on function public.inventory_pole_for(uuid, double precision, double precision, uuid[], text, text) to authenticated;

-- 7) Seed the RUS unit reference list
insert into public.rus_units (code, section, category, section_title, description, old_code, is_guide) values
('A1.01','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - PRIMARY','M5-2',false),
('A1.01P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - PRIMARY',null,false),
('A1.011','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - PRIMARY',null,false),
('A1.011P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - PRIMARY',null,false),
('A1.011L','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - PRIMARY',null,false),
('A1.04N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('A1.04NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('A1.1','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT (TANGENT)','A1',false),
('A1.2','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT (TANGENT)',null,false),
('A1.1P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT (TANGENT)','A1P',false),
('A1.2P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT (TANGENT)',null,false),
('A1.3','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT',null,false),
('A1.3P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT',null,false),
('A1.4N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A1.5N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A1.4NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A1.5NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A1.6N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('A1.6NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('A1.11','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM','A9-1',false),
('A1.11P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM','A9-1P',false),
('A1.12G','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE PHASE JUNCTION GUIDE',null,true),
('A2.01','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT - PRIMARY',null,false),
('A2.01P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT - PRIMARY',null,false),
('A2.021','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT - PRIMARY',null,false),
('A2.021P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT - PRIMARY',null,false),
('A2.04N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('A2.04NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('A2.1','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT (TANGENT)','A1-1',false),
('A2.2','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT (TANGENT)',null,false),
('A2.1P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT (TANGENT)','A1-1P',false),
('A2.2P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT (TANGENT)',null,false),
('A2.3','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT','A2',false),
('A2.3P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT','A2P',false),
('A2.4N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A2.5N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A2.4NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A2.5NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('A2.6N','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('A2.6NP','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('A2.21','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','A9',false),
('A2.21P','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','A9P',false),
('A3.1','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE','A3',false),
('A3.2','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.3','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.4','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.5','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.6','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.7','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.8','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A3.9','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('A4.1','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND ANGLE (90° - 150°)','A4',false),
('A4.2','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND ANGLE (15° - 90°)',null,false),
('A5.01','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS','M5-24',false),
('A5.02','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS','M5-8',false),
('A5.03','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.1','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS','A5',false),
('A5.2','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS','A5-2',false),
('A5.3','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.4','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.5','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.6','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.7','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.8','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.9','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('A5.2G','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE PHASE TAP GUIDE',null,true),
('A5.3NG','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE PHASE TAP GUIDE – NARROW PROFILE',null,true),
('A5.4NG','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE PHASE TAP GUIDE – NARROW PROFILE (WITH CUTOUT AND ARRESTER)',null,true),
('A5.21','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS','A7',false),
('A5.31','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS',null,false),
('A6.1','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND','A6',false),
('A6.2','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND',null,false),
('A6.21','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON CROSSARMS','A8',false),
('A6.22G','A','primary_1ph','SINGLE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND GUIDE',null,true),
('B1.1N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.2N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.1NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.2NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.3N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('B1.3NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('B1.4N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.5N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.4NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.5NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.6N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('B1.6NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('B1.7N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.8N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.7NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.8NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B1.9N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('B1.9NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('B1.11','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)','B1',false),
('B1.12','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)',null,false),
('B1.11P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)','B1P',false),
('B1.12P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)',null,false),
('B1.13','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM',null,false),
('B1.13P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM',null,false),
('B1.14','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT, NEUTRAL ON CROSSARM','B9-1',false),
('B1.14P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT, NEUTRAL ON CROSSARM','B9-1P',false),
('B2.1N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.2N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.1NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.2NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.3N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('B2.3NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('B2.4N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.5N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.4NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.5NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.6N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('B2.6NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('B2.7N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.8N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.7NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.8NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('B2.9N','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('B2.9NP','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('B2.21','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','B2',false),
('B2.21P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','B2P',false),
('B2.22','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT, NEUTRAL ON CROSSARMS','B9',false),
('B2.22P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT, NEUTRAL ON CROSSARMS','B9P',false),
('B2.24','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT','B1-1',false),
('B2.25','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT',null,false),
('B2.24P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT','B1-1P',false),
('B2.25P','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT',null,false),
('B3.1','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE','B3',false),
('B3.2','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.3','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.4','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.5','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.6','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.7','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.8','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B3.9','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('B4.1G','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND ANGLE GUIDE (90o – 150o)','(B4-1)',true),
('B4.2G','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND ANGLE GUIDE (15o – 90o)',null,true),
('B5.1','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS','B5-1',false),
('B5.2','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.3','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.4','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.5','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.6','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.7','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.8','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.9','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS',null,false),
('B5.21','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS','B7',false),
('B5.31','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS',null,false),
('B6.21','B','primary_2ph','TWO-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND CROSSARMS','B8',false),
('C1.1N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.2N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.1NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.2NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.3N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('C1.3NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('C1.4N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.5N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.4NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.5NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.6N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('C1.6NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('C1.7N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.8N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.7NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.8NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C1.9N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('C1.9NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT – NARROW PROFILE',null,false),
('C1.11','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)','C1',false),
('C1.12','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)',null,false),
('C1.11L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT) (LARGE CONDUCTORS)','C1-2',false),
('C1.12L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT) (LARGE CONDUCTORS)',null,false),
('C1.11P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)','C1P',false),
('C1.12P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (TANGENT)',null,false),
('C1.13','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM',null,false),
('C1.13L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM (LARGE CONDUCTORS)','C1-4',false),
('C1.13P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARM',null,false),
('C1.41','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT, NEUTRAL ON CROSSARM','C9-1',false),
('C1.41L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT, NEUTRAL ON CROSSARM','C9-3',false),
('C1.41P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT, NEUTRAL ON CROSSARM','C9-1P',false),
('C1.81G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','THREE-PHASE JUNCTION GUIDE',null,true),
('C2.1N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.2N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.1NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.2NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.3N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('C2.3NG','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,true),
('C2.3NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('C2.4N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.5N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.4NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.5NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.6N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('C2.6NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('C2.7N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.8N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.7NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.8NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE (TANGENT)',null,false),
('C2.9N','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('C2.9NP','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT – NARROW PROFILE',null,false),
('C2.21','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','C2',false),
('C2.21L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','C1-3',false),
('C2.21P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','C1-3P',false),
('C2.24','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT','C1-1',false),
('C2.25','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT','C1-1A',false),
('C2.24P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT','C1-1P',false),
('C2.25P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS - TANGENT (POST INSULATORS)','C1-1AP',false),
('C2.51','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT, NEUTRAL ON CROSSARMS','C9',false),
('C2.51L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT, NEUTRAL ON CROSSARMS','C9-2',false),
('C2.51P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT, NEUTRAL ON CROSSARMS','C9-2PL',false),
('C2.52','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON 10-FOOT CROSSARMS','C2-1',false),
('C2.52L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON 10-FOOT CROSSARMS (LARGE CONDUCTORS)','C2-2',false),
('C2.52P','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON 10-FOOT CROSSARMS','C2-2PL',false),
('C3.1','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE','C3',false),
('C3.2','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.3','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.4','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.5','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.6','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.7','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.8','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.9','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE',null,false),
('C3.1L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE (LARGE CONDUCTORS)','C3-1',false),
('C4.1G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND GUIDE (90° – 150°)','(C4-1)',true),
('C4.2G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND GUIDE (15° – 90°)',null,true),
('C5.1','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.2','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL','C5-1',false),
('C5.3','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.4','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.5','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.6','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.7','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.8','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.9','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADENDS - VERTICAL',null,false),
('C5.11G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE PHASE TAP GUIDE',null,true),
('C5.21','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS','C7',false),
('C5.31','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS',null,false),
('C5.21L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS (LARGE CONDUCTORS)',null,false),
('C5.32L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS (LARGE CONDUCTORS)',null,false),
('C5.22','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS - ALTERNATIVE','C7-2',false),
('C5.32','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARMS - ALTERNATIVE',null,false),
('C5.71L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE DEADEND ON CROSSARM ASSEMBLY','C7A',false),
('C5.82G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','THREE PHASE HORIZONTAL TAP GUIDE',null,true),
('C6.21','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON CROSSARMS','C8',false),
('C6.31','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON CROSSARMS',null,false),
('C6.21L','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON CROSSARMS (LARGE CONDUCTORS) C6.31l',null,false),
('C6.52','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON 10-FOOT CROSSARMS',null,false),
('C6.53','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON 10-FOOT CROSSARMS',null,false),
('C6.52G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADEND ON 10-FOOT CROSSARMS',null,true),
('C6.91G','C','primary_3ph','THREE-PHASE PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADENDS GUIDE',null,true),
('D1.4N','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - NARROW PROFILE (TANGENT)',null,false),
('D1.4NP','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - NARROW PROFILE (POST INSULATORS)',null,false),
('D1.5N','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - NARROW PROFILE (TANGENT)',null,false),
('D1.5NP','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT - NARROW PROFILE (POST INSULATORS)',null,false),
('D1.81','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (TANGENT)','DC-C1',false),
('D1.82','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (TANGENT)',null,false),
('D1.81L','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (TANGENT) (LARGE CONDUCTORS)',null,false),
('D1.82L','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (TANGENT) (LARGE CONDUCTORS)',null,false),
('D1.81P','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (TANGENT)',null,false),
('D1.82P','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (TANGENT)',null,false),
('D1.83','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS',null,false),
('D1.83L','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS (LARGE CONDUCTORS)',null,false),
('D1.83P','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SINGLE SUPPORT ON CROSSARMS',null,false),
('D2.9N','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT - NARROW PROFILE (POST INSULATORS)',null,false),
('D2.9NP','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT - NARROW PROFILE (POST INSULATORS)',null,false),
('D2.91','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS','DC-C2-1',false),
('D2.91L','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS (LARGE CONDUCTORS)',null,false),
('D2.91P','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE SUPPORT ON CROSSARMS',null,false),
('D3.1G','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','SUSPENSION ANGLE GUIDE',null,true),
('D4.1G','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DEADEND ANGLE GUIDE',null,true),
('D5.91G','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','THREE PHASE TAP GUIDE',null,true),
('D6.91','D','primary_double_circuit','DOUBLE CIRCUIT PRIMARY POLE TOP ASSEMBLY UNITS','DOUBLE DEADENDS ON CROSSARMS','DC-C8',false),
('E1.1','E','guy','GUYING ASSEMBLY UNITS','SINGLE DOWN GUY (THROUGH BOLT TYPE)','E1-2',false),
('E1.1L','E','guy','GUYING ASSEMBLY UNITS','SINGLE DOWN GUY - HEAVY DUTY (THROUGH BOLT TYPE)','E1-3',false),
('E1.2','E','guy','GUYING ASSEMBLY UNITS','SINGLE DOWN GUY (WRAPPED TYPE)','E3-3',false),
('E1.3L','E','guy','GUYING ASSEMBLY UNITS','SINGLE DOWN GUY - LARGE CONDUCTORS',null,false),
('E1.4','E','guy','GUYING ASSEMBLY UNITS','SINGLE OVERHEAD GUY - (THROUGH BOLT TYPE)','E2-2',false),
('E1.4L','E','guy','GUYING ASSEMBLY UNITS','SINGLE OVERHEAD GUY - HEAVY DUTY (THROUGH BOLT TYPE)','E2-3',false),
('E1.5','E','guy','GUYING ASSEMBLY UNITS','GUY STRAIN INSULATOR',null,false),
('E2.1G','E','guy','GUYING ASSEMBLY UNITS','DOUBLE DOWN GUY GUIDE - (THROUGH BOLT TYPE)',null,true),
('E3.1LG','E','guy','GUYING ASSEMBLY UNITS','THREE DOWN GUY GUIDE - HEAVY DUTY (THROUGH BOLT TYPE)',null,true),
('E4.3LG','E','guy','GUYING ASSEMBLY UNITS','FOUR DOWN GUY GUIDE - LARGE CONDUCTORS',null,true),
('F1.6','F','anchor','ANCHOR ASSEMBLY UNITS','EXPANDING TYPE ANCHORS','F1-1',false),
('F1.8','F','anchor','ANCHOR ASSEMBLY UNITS','EXPANDING TYPE ANCHORS','F1-2',false),
('F1.10','F','anchor','ANCHOR ASSEMBLY UNITS','EXPANDING TYPE ANCHORS','F1-3',false),
('F1.12','F','anchor','ANCHOR ASSEMBLY UNITS','EXPANDING TYPE ANCHORS','F1-4',false),
('F2.6','F','anchor','ANCHOR ASSEMBLY UNITS','SCREW ANCHORS','F1-1S',false),
('F2.8','F','anchor','ANCHOR ASSEMBLY UNITS','SCREW ANCHORS','F1-2S',false),
('F2.10','F','anchor','ANCHOR ASSEMBLY UNITS','SCREW ANCHORS','F1-3S',false),
('F2.12','F','anchor','ANCHOR ASSEMBLY UNITS','SCREW ANCHORS','F1-4S',false),
('F3.6','F','anchor','ANCHOR ASSEMBLY UNITS','PLATE TYPE ANCHORS','F1-1P',false),
('F3.8','F','anchor','ANCHOR ASSEMBLY UNITS','PLATE TYPE ANCHORS','F1-2P',false),
('F3.10','F','anchor','ANCHOR ASSEMBLY UNITS','PLATE TYPE ANCHORS','F1-3P',false),
('F3.12','F','anchor','ANCHOR ASSEMBLY UNITS','PLATE TYPE ANCHORS','F1-4P',false),
('F4.1','F','anchor','ANCHOR ASSEMBLY UNITS','SERVICE ANCHORS','F4-1E',false),
('F4.2','F','anchor','ANCHOR ASSEMBLY UNITS','SERVICE ANCHORS',null,false),
('F5.1','F','anchor','ANCHOR ASSEMBLY UNITS','ROCK ANCHORS','F5-1',false),
('F5.2','F','anchor','ANCHOR ASSEMBLY UNITS','ROCK ANCHORS','F5-2',false),
('F5.3','F','anchor','ANCHOR ASSEMBLY UNITS','ROCK ANCHORS','F5-3',false),
('F6.6','F','anchor','ANCHOR ASSEMBLY UNITS','SWAMP ANCHORS','F6-1',false),
('F6.8','F','anchor','ANCHOR ASSEMBLY UNITS','SWAMP ANCHORS','F6-2',false),
('F6.10','F','anchor','ANCHOR ASSEMBLY UNITS','SWAMP ANCHORS','F6-3',false),
('G1.1G','G','transformer','TRANSFORMER ASSEMBLY UNITS','TRANSFORMER INSTALLATION GUIDE','M27-1A',true),
('G1.2G','G','transformer','TRANSFORMER ASSEMBLY UNITS','POLE TYPE TRANSFORMER LOCATION GUIDE',null,true),
('G1.2','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CSP TRANSFORMER (TANGENT POLE)',null,false),
('G1.3','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CSP TRANSFORMER (DEADEND POLE)',null,false),
('G1.4','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CONVENTIONAL TRANSFORMER (TANGENT POLE)',null,false),
('G1.5','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CONVENTIONAL TRANSFORMER (TANGENT POLE)',null,false),
('G1.6','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CONVENTIONAL TRANSFORMER (DEADEND POLE)',null,false),
('G1.7','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CONVENTIONAL TRANSFORMER (TANGENT POLE)',null,false),
('G1.8','G','transformer','TRANSFORMER ASSEMBLY UNITS','SINGLE-PHASE, CONVENTIONAL TRANSFORMER (DEADEND POLE)',null,false),
('G2.1','G','transformer','TRANSFORMER ASSEMBLY UNITS','TWO-PHASE TRANSFORMER BANK',null,false),
('G2.1G','G','transformer','TRANSFORMER ASSEMBLY UNITS','TRANSFORMER / METER CONNECTION GUIDE THREE-PHASE, OPEN-WYE - OPEN DELTA FOR 120/240 VOLT POWER LOADS',null,true),
('G3.1','G','transformer','TRANSFORMER ASSEMBLY UNITS','THREE-PHASE TRANSFORMER BANK UNGROUNDED-WYE PRIMARY CENTER-TAP GROUNDED DELTA, 4 WIRE SECONDARY',null,false),
('G3.1G','G','transformer','TRANSFORMER ASSEMBLY UNITS','TRANSFORMER / METER CONNECTION GUIDE UNGROUNDED WYE - CENTER TAP GROUNDED DELTA FOR 120/240 VOLT POWER LOADS',null,true),
('G3.2','G','transformer','TRANSFORMER ASSEMBLY UNITS','THREE-PHASE TRANSFORMER BANK UNGROUNDED WYE - PRIMARY CORNER GROUNDED DELTA, 3 WIRE SECONDARY',null,false),
('G3.2G','G','transformer','TRANSFORMER ASSEMBLY UNITS','TRANSFORMER / METER CONNECTION GUIDE UNGROUNDED WYE - CORNER GROUNDED DELTA FOR 240 OR 480 VOLT POWER LOADS',null,true),
('G3.3','G','transformer','TRANSFORMER ASSEMBLY UNITS','THREE-PHASE TRANSFORMER BANK GROUNDED-WYE PRIMARY GROUNDED WYE, 4 WIRE SECONDARY',null,false),
('G3.3G','G','transformer','TRANSFORMER ASSEMBLY UNITS','TRANSFORMER / METER CONNECTION GUIDE GROUNDED WYE - GROUNDED WYE FOR 120/208 VOLT POWER LOADS',null,true),
('H1.1','H','grounding','GROUNDING ASSEMBLY UNITS','GROUNDING ASSEMBLY - GROUND ROD TYPE','M2-11',false),
('H2.1','H','grounding','GROUNDING ASSEMBLY UNITS','GROUNDING ASSEMBLY - TRENCH TYPE','M2-13',false),
('H3.1','H','grounding','GROUNDING ASSEMBLY UNITS','GROUNDING ASSEMBLY - GROUND ROD TYPE','M2-15',false),
('H4.1','H','grounding','GROUNDING ASSEMBLY UNITS','GROUNDING ASSEMBLY - PLATFORM TYPE','M2-15A',false),
('H5.1','H','grounding','GROUNDING ASSEMBLY UNITS','GROUNDING IMPROVEMENT ASSEMBLY – PLATE TYPE','M2-12',false),
('H5.2','H','grounding','GROUNDING ASSEMBLY UNITS','GROUNDING IMPROVEMENT ASSEMBLY –','M2-12A',false),
('H5.3','H','grounding','GROUNDING ASSEMBLY UNITS','WRAP-AROUND TYPE',null,false),
('J1.1','J','secondary','SECONDARY ASSEMBLY UNITS','SECONDARY ASSEMBLIES','J8',false),
('J1.2','J','secondary','SECONDARY ASSEMBLY UNITS','SECONDARY ASSEMBLIES',null,false),
('J2.1','J','secondary','SECONDARY ASSEMBLY UNITS','SECONDARY ASSEMBLIES - (LARGE ANGLE)','J10',false),
('J2.2','J','secondary','SECONDARY ASSEMBLY UNITS','SECONDARY ASSEMBLIES - (LARGE ANGLE)',null,false),
('J3.1','J','secondary','SECONDARY ASSEMBLY UNITS','SECONDARY ASSEMBLIES - (DEADEND, MISC.)',null,false),
('J4.1','J','secondary','SECONDARY ASSEMBLY UNITS','SECONDARY ASSEMBLIES - (DEADEND, MISC.)',null,false),
('K1.1','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES','K14C',false),
('K1.2','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES','K11C',false),
('K1.3','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES - (POLE MOUNTED)',null,false),
('K1.4','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES',null,false),
('K1.5','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES',null,false),
('K2.1','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES',null,false),
('K2.2','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES','K10C',false),
('K2.3','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES','K10C',false),
('K3.1','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES',null,false),
('K3.2','K','service','SERVICE ASSEMBLY UNITS','SERVICE ASSEMBLIES',null,false),
('K4.1G','K','service','SERVICE ASSEMBLY UNITS','CABLE SERVICE ASSEMBLY GUIDE','M24',true),
('K4.2G','K','service','SERVICE ASSEMBLY UNITS','MAST TYPE SERVICE ASSEMBLY GUIDE','M24-10',true),
('L1.1','L','tying','TYING ASSEMBLIES','TYING ASSEMBLIES',null,false),
('L1.2','L','tying','TYING ASSEMBLIES','TYING ASSEMBLIES',null,false),
('L1.3','L','tying','TYING ASSEMBLIES','PRIMARY ANGLE TYING ASSEMBLIES',null,false),
('L1.4','L','tying','TYING ASSEMBLIES','PRIMARY ANGLE TYING ASSEMBLIES',null,false),
('L1.5','L','tying','TYING ASSEMBLIES','PRIMARY ANGLE TYING ASSEMBLIES',null,false),
('L2.1','L','tying','TYING ASSEMBLIES','PRIMARY DEADEND TYING ASSEMBLIES',null,false),
('L2.2','L','tying','TYING ASSEMBLIES','PRIMARY DEADEND TYING ASSEMBLIES',null,false),
('L2.3','L','tying','TYING ASSEMBLIES','NEUTRAL ANGLE TYING ASSEMBLIES',null,false),
('L2.4','L','tying','TYING ASSEMBLIES','NEUTRAL ANGLE TYING ASSEMBLIES',null,false),
('L2.5','L','tying','TYING ASSEMBLIES','NEUTRAL ANGLE TYING ASSEMBLIES','M42-13',false),
('L3.1','L','tying','TYING ASSEMBLIES','NEUTRAL DEADEND TYING ASSEMBLIES',null,false),
('L3.2','L','tying','TYING ASSEMBLIES','NEUTRAL DEADEND TYING ASSEMBLIES',null,false),
('L3.3','L','tying','TYING ASSEMBLIES','NEUTRAL & SECONDARY ANGLE TYING ASSEMBLIES',null,false),
('L3.4','L','tying','TYING ASSEMBLIES','NEUTRAL & SECONDARY ANGLE TYING ASSEMBLIES',null,false),
('L3.5','L','tying','TYING ASSEMBLIES','NEUTRAL & SECONDARY DEADEND TYING ASSEMBLIES',null,false),
('L3.6','L','tying','TYING ASSEMBLIES','NEUTRAL & SECONDARY DEADEND TYING ASSEMBLIES',null,false),
('L4.1','L','tying','TYING ASSEMBLIES','TYING ASSEMBLIES, SERVICES',null,false),
('L4.2','L','tying','TYING ASSEMBLIES','TYING ASSEMBLIES, SERVICES',null,false),
('L4.3','L','tying','TYING ASSEMBLIES','TYING ASSEMBLIES, SERVICES',null,false),
('L4.4','L','tying','TYING ASSEMBLIES','TYING ASSEMBLIES, SERVICES',null,false),
('M1.30G','M','misc','MISCELLANEOUS ASSEMBLY UNITS AND GUIDES','RIGHT-OF-WAY CLEARING GUIDE','R1',true),
('N1.1','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES - TANGENT',null,false),
('N1.2','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES - TANGENT',null,false),
('N1.11','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL SUPPORTS ON CROSSARMS',null,false),
('N2.21','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL SUPPORTS ON CROSSARMS',null,false),
('N2.1','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES - LARGE ANGLE',null,false),
('N2.1L','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES - LARGE ANGLE',null,false),
('N5.1','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES','M5-25',false),
('N5.2','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES',null,false),
('N5.3','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLIES','M5-26',false),
('N6.1','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLY - DOUBLE DEADEND',null,false),
('N6.21','N','neutral','NEUTRAL ASSEMBLY UNITS','NEUTRAL ASSEMBLY - DOUBLE DEADEND ON CROSSARMS',null,false),
('P1.01','P','protection','PROTECTION ASSEMBLY UNITS','SURGE ARRESTERS - SINGLE PHASE','M5-6',false),
('P1.1','P','protection','PROTECTION ASSEMBLY UNITS','SURGE ARRESTERS - SINGLE PHASE',null,false),
('P1.1NG','P','protection','PROTECTION ASSEMBLY UNITS','SURGE ARRESTER GUIDE - NARROW PROFILE',null,true),
('P1.3','P','protection','PROTECTION ASSEMBLY UNITS','SURGE ARRESTERS - 3 SINGLE PHASE',null,false),
('P3.1G','P','protection','PROTECTION ASSEMBLY UNITS','RAPTOR PROTECTION ASSEMBLY GUIDE SUPPORT ON 8-FOOT CROSSARMS (TANGENT)',null,true),
('P3.2G','P','protection','PROTECTION ASSEMBLY UNITS','RAPTOR PROTECTION ASSEMBLY GUIDE SUPPORT ON 10-FOOT CROSSARMS (TANGENT)',null,true),
('P3.3G','P','protection','PROTECTION ASSEMBLY UNITS','RAPTOR PROTECTION, PERCH GUARDS - GUIDE',null,true),
('P3.4G','P','protection','PROTECTION ASSEMBLY UNITS','RAPTOR PROTECTION, SINGLE-PHASE, CSP TRANSFORMER (TANGENT POLE)',null,true),
('P3.5G','P','protection','PROTECTION ASSEMBLY UNITS','RAPTOR PROTECTION ASSEMBLY GUIDE THREE-PHASE TRANSFORMER BANK',null,true),
('Q1.1','Q','metering','METERING ASSEMBLY UNITS','SECONDARY METERING - SINGLE-PHASE, 120/240 VOLTS','M8',false),
('Q2.1G','Q','metering','METERING ASSEMBLY UNITS','POLE TYPE SERVICE ASSEMBLY GUIDE','M8-10',true),
('Q2.2G','Q','metering','METERING ASSEMBLY UNITS','YARD POLE METER INSTALLATION GUIDE','M8-9',true),
('Q3.1','Q','metering','METERING ASSEMBLY UNITS','SECONDARY METERING - THREE-PHASE, 120/240 VOLTS (4 WIRE DELTA)','M8-6',false),
('Q3.2','Q','metering','METERING ASSEMBLY UNITS','SECONDARY METERING - THREE-PHASE, 240 OR 480 VOLTS (3 WIRE CORNER GROUNDED DELTA)','M8-12',false),
('Q3.3','Q','metering','METERING ASSEMBLY UNITS','SECONDARY METERING - THREE-PHASE, 120/208 VOLTS (4 WIRE GROUNDED WYE)','M8-11',false),
('Q4.1','Q','metering','METERING ASSEMBLY UNITS','PRIMARY METERING, THREE-PHASE (4 WIRE GROUNDED WYE)','M8-15',false),
('R1.1','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','OIL CIRCUIT RECLOSER','M3-10',false),
('R1.2','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','OIL CIRCUIT RECLOSER - (WITH BYPASS CUTOUT)','M3-23A',false),
('R2.1','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','OIL CIRCUIT RECLOSERS','THREE',false),
('R3.1','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','OIL CIRCUIT RECLOSERS',null,false),
('R2.2','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','OIL CIRCUIT RECLOSERS (WITH BYPASS SWITCHES)','THREE',false),
('R3.2','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','OIL CIRCUIT RECLOSERS (WITH BYPASS SWITCHES)',null,false),
('R3.3','R','recloser','OIL CIRCUIT RECLOSER ASSEMBLY UNITS','THREE-PHASE OIL CIRCUIT RECLOSER WITH BY-PASS SWITCHES','M3-30',false),
('S1.01','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','MISCELLANEOUS CUTOUTS AND DISCONNECT SWITCH','M5-9',false),
('S1.02','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','MISCELLANEOUS CUTOUTS AND DISCONNECT SWITCH','M5-10',false),
('S2.01','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','MISCELLANEOUS CUTOUTS AND DISCONNECT SWITCH',null,false),
('S1.1','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','CUTOUT - SINGLE PHASE','M3-4',false),
('S1.1N','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','CUTOUT GUIDE - NARROW PROFILE',null,true),
('S1.3','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','CUTOUTS - (THREE SINGLE-PHASE)',null,false),
('S2.3','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','LINE TENSION SWITCHES – (THREE SINGLE-PHASE)','M3-3B',false),
('S2.21','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','DISCONNECT SWITCHES - (TWO OR THREE SINGLE-PHASE)','M3-2A',false),
('S2.31','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','DISCONNECT SWITCHES - (TWO OR THREE SINGLE-PHASE)',null,false),
('S2.32','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','GROUP-OPERATED AIRBREAK SWITCH - (THREE-PHASE)','M3-15',false),
('S3.1','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','SECTIONALIZER','M3-41',false),
('S3.2','S','sectionalizing','SECTIONALIZING ASSEMBLY UNITS','SECTIONALIZER (WITH BYPASS CUTOUT)',null,false),
('W1.1G','W','pole_crossarm','WOOD POLES, CROSSARMS AND BRACES','POLE FRAMING GUIDE','M20',true),
('W2.1G','W','pole_crossarm','WOOD POLES, CROSSARMS AND BRACES','DISTRIBUTION CROSSARM DRILLING GUIDE','M19',true),
('W3.1','W','pole_crossarm','WOOD POLES, CROSSARMS AND BRACES','CROSSARM BRACES','M5-17',false),
('W3.2','W','pole_crossarm','WOOD POLES, CROSSARMS AND BRACES','CROSSARM BRACES',null,false),
('Y1.1','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','VOLTAGE REGULATOR, POLE MOUNTED (ONE SINGLE-PHASE)','M7-11',false),
('Y1.3','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','VOLTAGE REGULATOR, PLATFORM MOUNTED (THREE SINGLE-PHASE)','M7-13',false),
('Y2.1','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','AUTOTRANSFORMER, POLE MOUNTED (ONE SINGLE-PHASE, STEP-DOWN)',null,false),
('Y2.2','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','AUTOTRANSFORMER, POLE MOUNTED (ONE SINGLE-PHASE, STEP-DOWN)',null,false),
('Y3.1','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','SINGLE-PHASE CAPACITOR BANK','M9-11',false),
('Y3.2','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','THREE-PHASE CAPACITOR BANK','M9-12',false),
('Y3.3','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','THREE-PHASE CAPACITOR BANK',null,false),
('Y3.4','Y','voltage_equipment','VOLTAGE ALTERATION EQUIPMENT ASSEMBLY UNITS','SWITCHED CAPACITOR BANK - THREE-PHASE',null,false)
on conflict (code) do update set section=excluded.section, category=excluded.category, section_title=excluded.section_title, description=excluded.description, old_code=excluded.old_code, is_guide=excluded.is_guide;
