-- Company-scoped pilots upload with upsert (tus x-upsert), which needs SELECT on the object before
-- its photo row exists. Let such a pilot read files in their own company's folder (they can already
-- read every photo row of that company).
drop policy if exists photos_obj_read on storage.objects;
create policy photos_obj_read on storage.objects for select to authenticated using (
  bucket_id = 'photos' and (
    public.is_staff()
    or (public.my_role() = 'pilot' and (storage.foldername(name))[1] = public.my_company()::text)
    or (public.my_role() in ('customer', 'pilot') and exists (
      select 1 from public.photos p
      where p.company_id = public.my_company()
        and (p.storage_path = storage.objects.name or p.thumb_path = storage.objects.name)))
  )
);
