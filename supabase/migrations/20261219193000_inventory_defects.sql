-- Missing, detached, broken, and damaged part tracking on inventory_items.
-- Uses existing tenant-isolated RLS on public.inventory_items and public.inventory_anchors.

alter type public.inventory_kind add value if not exists 'defect';

alter table public.inventory_items
  add column if not exists defect_condition text
    check (defect_condition is null or defect_condition in ('missing', 'detached', 'broken', 'damaged')),
  add column if not exists defect_severity public.severity;
