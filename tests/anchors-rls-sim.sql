-- Label points (inventory_anchors) RLS against the LIVE schema. Temp users/rows; everything rolls back (ends with RAISE).
-- Run with the Supabase SQL editor / MCP execute_sql; read the RESULT line.
do $$
declare
  dte uuid := '9ec651a7-e4a7-460a-8905-2eee5bbe7d57'; cons uuid := 'b371859e-cae6-4c7f-a7af-2cc698dfca96';
  u_own uuid := gen_random_uuid(); u_pa uuid := gen_random_uuid(); u_pb uuid := gen_random_uuid(); u_cd uuid := gen_random_uuid(); u_cc uuid := gen_random_uuid();
  ph0 uuid := gen_random_uuid(); ph90 uuid := gen_random_uuid(); pole uuid; item uuid; anc uuid; out text := ''; ok boolean; n int; r record;
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at) values
    (u_own,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','ancsim-own@example.invalid','{"requested_role":"pilot"}',now(),now()),
    (u_pa,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','ancsim-pa@example.invalid','{"requested_role":"pilot"}',now(),now()),
    (u_pb,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','ancsim-pb@example.invalid','{"requested_role":"pilot"}',now(),now()),
    (u_cd,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','ancsim-cd@example.invalid','{"requested_role":"customer"}',now(),now()),
    (u_cc,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','ancsim-cc@example.invalid','{"requested_role":"customer"}',now(),now());
  update public.profiles set role='owner', status='approved', company_id=null where id=u_own;
  update public.profiles set role='pilot', status='approved', company_id=null where id in (u_pa, u_pb);
  update public.profiles set role='customer', status='approved', company_id=dte where id=u_cd;
  update public.profiles set role='customer', status='approved', company_id=cons where id=u_cc;
  insert into public.photos (id, company_id, storage_path, pilot_id, angle_slot, lat, lng) values
    (ph0, dte, 'sim/a.jpg', u_pa, '0', 42.3, -83.1), (ph90, dte, 'sim/b.jpg', u_pa, '90', 42.3, -83.1);
  insert into public.inventory_poles (company_id, lat, lng, photo_ids) values (dte, 42.3, -83.1, array[ph0, ph90]) returning id into pole;
  insert into public.inventory_items (pole_id, company_id, kind, value) values (pole, dte, 'rus_unit', 'C1.11') returning id into item;

  -- uploader pilot places a point (tries to fake AI fields)
  perform set_config('request.jwt.claims', json_build_object('sub', u_pa, 'role', 'authenticated')::text, true); set local role authenticated;
  insert into public.inventory_anchors (item_id, photo_id, company_id, x, y, source, status) values (item, ph0, cons, .5, .4, 'ai', 'suggested') returning id into anc;
  select * into r from public.inventory_anchors where id = anc;
  out := out || format('uploader_insert=ok forced(company=%s source=%s status=%s) | ', r.company_id = dte, r.source, r.status);
  begin insert into public.inventory_anchors (item_id, photo_id, x, y) values (item, ph90, .5, .5); ok := true; exception when others then ok := false; end;
  out := out || format('point_on_90deg_photo_allowed=%s | ', ok);
  -- several components of the same unit on the same photo (e.g. three pin insulators)
  begin insert into public.inventory_anchors (item_id, photo_id, x, y, component, item_letter) values (item, ph0, .3, .2, 'pin insulator', 'a'), (item, ph0, .7, .2, 'pin insulator', 'a'); ok := true; exception when others then ok := false; end;
  select count(*) into n from public.inventory_anchors where item_id = item and photo_id = ph0;
  out := out || format('multi_points_same_photo=%s (count=%s) | ', ok, n);
  reset role;
  -- other pilot (did not upload the photo)
  perform set_config('request.jwt.claims', json_build_object('sub', u_pb, 'role', 'authenticated')::text, true); set local role authenticated;
  update public.inventory_anchors set x = .1 where id = anc; get diagnostics n = row_count;
  out := out || format('other_pilot_can_move=%s | ', n > 0);
  reset role;
  -- DTE customer: reads, cannot move
  perform set_config('request.jwt.claims', json_build_object('sub', u_cd, 'role', 'authenticated')::text, true); set local role authenticated;
  select count(*) into n from public.inventory_anchors where id = anc; out := out || format('dte_customer_sees=%s ', n);
  update public.inventory_anchors set x = .2 where id = anc; get diagnostics n = row_count; out := out || format('dte_customer_can_move=%s | ', n > 0);
  reset role;
  -- other utility's customer
  perform set_config('request.jwt.claims', json_build_object('sub', u_cc, 'role', 'authenticated')::text, true); set local role authenticated;
  select count(*) into n from public.inventory_anchors where id = anc; out := out || format('other_utility_customer_sees=%s | ', n);
  reset role;
  -- anon
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true); set local role anon;
  select count(*) into n from public.inventory_anchors where id = anc; out := out || format('anon_sees_dte=%s ', n);
  select count(*) into n from public.inventory_anchors; out := out || format('anon_sees_total=%s (demo only=%s) | ', n,
    (select count(*) = 0 from public.inventory_anchors where company_id <> '8b3990cb-168e-48af-b62e-2b481da4ad7f'));
  begin insert into public.inventory_anchors (item_id, photo_id, x, y) values (item, ph0, .3, .3); ok := true; exception when others then ok := false; end;
  out := out || format('anon_can_insert=%s | ', ok);
  reset role;
  -- owner moves it
  perform set_config('request.jwt.claims', json_build_object('sub', u_own, 'role', 'authenticated')::text, true); set local role authenticated;
  update public.inventory_anchors set x = .6 where id = anc; get diagnostics n = row_count; out := out || format('owner_can_move=%s', n > 0);
  reset role;
  raise exception 'RESULT %', out;
end $$;
