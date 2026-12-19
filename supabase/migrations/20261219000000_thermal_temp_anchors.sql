-- Allow temperature callout anchors on thermal photos (is_thermal = true) as well as 0°/180° visual photos.
alter table public.inventory_anchors
  add column if not exists temp_f numeric(6,2)
    check (temp_f is null or (temp_f >= -60 and temp_f <= 1000));

comment on column public.inventory_anchors.temp_f is
  'Measured component temperature in degrees Fahrenheit (from DJI radiometric thermal data), for thermal photo callouts.';

create or replace function public.inventory_anchor_guard()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare
  item_company uuid;
  slot text;
  therm boolean;
begin
  select company_id into item_company from public.inventory_items where id = new.item_id;
  if item_company is null then raise exception 'item not found' using errcode = '23503'; end if;
  new.company_id := item_company;
  select angle_slot, is_thermal into slot, therm
    from public.photos
    where id = new.photo_id and company_id = item_company;
  if not found then raise exception 'photo not found for this company' using errcode = '42501'; end if;
  if tg_op = 'INSERT' then
    if slot is distinct from '0' and slot is distinct from '180' and not coalesce(therm, false) then
      raise exception 'labels go on the 0, 180, or thermal photos only' using errcode = '22023';
    end if;
    if auth.uid() is not null then
      new.source := 'human'; new.status := 'confirmed'; new.created_by := auth.uid(); new.created_at := now();
    end if;
  else
    if new.item_id is distinct from old.item_id or new.photo_id is distinct from old.photo_id then
      raise exception 'anchor item/photo cannot be changed' using errcode = '42501'; end if;
    if auth.uid() is not null then
      new.created_by := old.created_by; new.created_at := old.created_at;
      if new.x is distinct from old.x or new.y is distinct from old.y
         or new.temp_f is distinct from old.temp_f
         or new.component is distinct from old.component then
        new.source := 'human'; new.status := 'confirmed';
      else
        new.source := old.source;
        if new.status = 'rejected' then new.status := old.status; end if;
      end if;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $function$;
