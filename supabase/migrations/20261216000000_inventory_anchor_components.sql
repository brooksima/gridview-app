-- Component-level labels: several points per RUS unit per photo (e.g. 3 pin insulators),
-- each naming the component and its RUS drawing item letter.
alter table public.inventory_anchors
  add column if not exists component text check (component is null or char_length(component) <= 80),
  add column if not exists item_letter text check (item_letter is null or char_length(item_letter) <= 6);

-- The unique (item_id, photo_id) limit allowed only one point per unit per photo; drop it.
-- It also served as the item_id foreign-key index, so add a plain one first.
create index if not exists inventory_anchors_item_idx on public.inventory_anchors (item_id);
alter table public.inventory_anchors drop constraint if exists inventory_anchors_item_id_photo_id_key;

comment on column public.inventory_anchors.component is 'Plain component name the leader points to, e.g. pin insulator';
comment on column public.inventory_anchors.item_letter is 'RUS 1728F-804 drawing item letter, e.g. a (insulator, pin type)';
