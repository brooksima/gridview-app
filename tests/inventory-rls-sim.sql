-- Simulates customers / full pilot / pending user against LIVE inventory RLS. Temp users; everything rolls back.
do $$
declare
  dte uuid := '9ec651a7-e4a7-460a-8905-2eee5bbe7d57'; cons uuid := 'b371859e-cae6-4c7f-a7af-2cc698dfca96';
  demo uuid := '8b3990cb-168e-48af-b62e-2b481da4ad7f';
  u_cons uuid := gen_random_uuid(); u_demo uuid := gen_random_uuid(); u_pilot uuid := gen_random_uuid(); u_pend uuid := gen_random_uuid();
  dte_pole uuid; out text := ''; who record; r record; n int; ok boolean;
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at) values
    (u_cons,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','invsim-cons@example.invalid','{"requested_role":"customer"}',now(),now()),
    (u_demo,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','invsim-demo@example.invalid','{"requested_role":"customer"}',now(),now()),
    (u_pilot,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','invsim-pilot@example.invalid','{"requested_role":"pilot"}',now(),now()),
    (u_pend,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','invsim-pend@example.invalid','{"requested_role":"customer"}',now(),now());
  update public.profiles set role='customer', status='approved', company_id=cons where id=u_cons;
  update public.profiles set role='customer', status='approved', company_id=demo where id=u_demo;
  update public.profiles set role='pilot', status='approved', company_id=null where id=u_pilot;
  -- a temporary DTE inventory pole (rolled back) to prove other utilities can't see it
  insert into public.inventory_poles (company_id, lat, lng) values (dte, 42.3, -83.1) returning id into dte_pole;
  insert into public.inventory_items (pole_id, company_id, kind, value) values (dte_pole, dte, 'rus_unit', 'C1.11');
  for who in select * from (values ('consumers_customer', u_cons), ('demo_customer', u_demo), ('full_pilot', u_pilot), ('pending', u_pend)) v(label, uid) loop
    perform set_config('request.jwt.claims', json_build_object('sub', who.uid, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) total, count(*) filter (where company_id=dte) dte_rows, count(*) filter (where company_id=demo) demo_rows into r from public.inventory_poles;
    select count(*) into n from public.inventory_items where company_id = dte;
    begin
      insert into public.inventory_poles (company_id, lat, lng) values (dte, 42.31, -83.11); ok := true;
    exception when others then ok := false; end;
    out := out || format('%s: poles=%s (dte=%s demo=%s) dte_items=%s settings=%s usage=%s can_insert_dte=%s | ', who.label, r.total, r.dte_rows, r.demo_rows, n,
      (select count(*) from public.ai_settings), (select count(*) from public.ai_usage), ok);
    reset role;
  end loop;
  raise exception 'RESULT %', out;
end $$;
