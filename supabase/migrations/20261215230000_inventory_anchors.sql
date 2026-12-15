-- RUS unit callouts on photos: an optional anchor point per inventory item per photo (normalized x,y on the 0° or 180° photo).
-- Additive only. The photo viewer draws a small tag with the code off to the side and a thin leader line to this point,
-- so the hardware itself stays visible. AI-placed points arrive as suggestions (source 'ai', status 'suggested');
-- a person moving or placing a point makes it confirmed (source 'human').
create table if not exists public.inventory_anchors (
  id          uuid primary key default gen_random_uuid(),
  item_id     uuid not null references public.inventory_items (id) on delete cascade,
  photo_id    uuid not null references public.photos (id) on delete cascade,
  company_id  uuid not null references public.companies (id) on delete cascade,
  x           real not null check (x >= 0 and x <= 1),
  y           real not null check (y >= 0 and y <= 1),
  source      text not null default 'human' check (source in ('ai', 'human')),
  status      public.inventory_item_status not null default 'confirmed',
  created_by  uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (item_id, photo_id)
);
comment on table public.inventory_anchors is 'Where an inventory item (RUS unit) sits on a 0°/180° photo; x,y are 0..1 of image width/height from top-left';
create index if not exists inventory_anchors_photo_idx on public.inventory_anchors (photo_id);
create index if not exists inventory_anchors_company_idx on public.inventory_anchors (company_id);
create index if not exists inventory_anchors_created_by_idx on public.inventory_anchors (created_by);

-- Guard: company comes from the item; photo must be the same company and tagged 0° or 180°; app users can't fake AI fields.
create or replace function public.inventory_anchor_guard() returns trigger
language plpgsql security invoker set search_path = public as $$
declare item_company uuid; slot text;
begin
  select company_id into item_company from public.inventory_items where id = new.item_id;
  if item_company is null then raise exception 'item not found' using errcode = '23503'; end if;
  new.company_id := item_company;
  select angle_slot into slot from public.photos where id = new.photo_id and company_id = item_company;
  if not found then raise exception 'photo not found for this company' using errcode = '42501'; end if;
  if tg_op = 'INSERT' then
    if slot is distinct from '0' and slot is distinct from '180' then
      raise exception 'labels go on the 0 or 180 degree photos only' using errcode = '22023';
    end if;
    if auth.uid() is not null then
      new.source := 'human'; new.status := 'confirmed'; new.created_by := auth.uid(); new.created_at := now();
    end if;
  else
    if new.item_id is distinct from old.item_id or new.photo_id is distinct from old.photo_id then
      raise exception 'anchor item/photo cannot be changed' using errcode = '42501';
    end if;
    if auth.uid() is not null then
      new.created_by := old.created_by; new.created_at := old.created_at;
      if new.x is distinct from old.x or new.y is distinct from old.y then
        new.source := 'human'; new.status := 'confirmed';
      else
        new.source := old.source;
        if new.status = 'rejected' then new.status := old.status; end if;
      end if;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.inventory_anchor_guard() from public, anon, authenticated;
drop trigger if exists inventory_anchors_guard on public.inventory_anchors;
create trigger inventory_anchors_guard before insert or update on public.inventory_anchors
  for each row execute function public.inventory_anchor_guard();

-- Who may place/move labels: the owner, or a pilot who may edit this company's inventory AND uploaded that photo.
create or replace function public.can_edit_anchor(cid uuid, pid uuid) returns boolean
language sql stable security invoker set search_path = public as $$
  select coalesce(public.is_owner()
    or (public.can_edit_inventory(cid) and exists (select 1 from public.photos ph where ph.id = pid and ph.pilot_id = auth.uid())), false)
$$;
revoke execute on function public.can_edit_anchor(uuid, uuid) from public, anon;
grant execute on function public.can_edit_anchor(uuid, uuid) to authenticated;

alter table public.inventory_anchors enable row level security;
revoke all on public.inventory_anchors from anon, authenticated;
grant select on public.inventory_anchors to anon;
grant select, insert, update, delete on public.inventory_anchors to authenticated;

drop policy if exists inv_anchors_read on public.inventory_anchors;
create policy inv_anchors_read on public.inventory_anchors for select to authenticated using (
  (select public.is_staff()) or ((select public.my_role()) in ('customer', 'pilot') and company_id = (select public.my_company())));
drop policy if exists inv_anchors_read_demo_anon on public.inventory_anchors;
create policy inv_anchors_read_demo_anon on public.inventory_anchors for select to anon using (
  company_id = (select public.demo_company_id())
  and exists (select 1 from public.inventory_items i join public.inventory_poles p on p.id = i.pole_id
              where i.id = item_id and p.public_demo));
drop policy if exists inv_anchors_insert on public.inventory_anchors;
create policy inv_anchors_insert on public.inventory_anchors for insert to authenticated
  with check (public.can_edit_anchor(company_id, photo_id));
drop policy if exists inv_anchors_update on public.inventory_anchors;
create policy inv_anchors_update on public.inventory_anchors for update to authenticated
  using (public.can_edit_anchor(company_id, photo_id)) with check (public.can_edit_anchor(company_id, photo_id));
drop policy if exists inv_anchors_delete on public.inventory_anchors;
create policy inv_anchors_delete on public.inventory_anchors for delete to authenticated
  using (public.can_edit_anchor(company_id, photo_id));
