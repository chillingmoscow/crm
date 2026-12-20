-- ПИН подменного: public.payroll_casual_set_pin (миграция 473). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/payroll-casual-set-pin.sql
begin;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.as_user(u uuid) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true),
  set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.set_pin(e text,pin text,expected text) returns text language sql as $f$
 select format('select public.payroll_casual_set_pin(%L,%L,%L)',pg_temp.id(e),pin,expected)
$f$;
create function pg_temp.pin(e text) returns text language sql as $f$
 select quickresto_pin from public.payroll_employees where id=pg_temp.id(e)
$f$;

-- Права.
do $$begin
 perform pg_temp.ok(not has_function_privilege('anon','public.payroll_casual_set_pin(uuid,text,text)','execute'),'anon cannot call');
 perform pg_temp.ok(not has_function_privilege('service_role','public.payroll_casual_set_pin(uuid,text,text)','execute'),'service_role cannot call');
 perform pg_temp.ok(has_function_privilege('authenticated','public.payroll_casual_set_pin(uuid,text,text)','execute'),'authenticated can call');
 raise notice 'PASS: privileges';
end $$;

-- Фикстура: заведение v; подменные c1 (ПИН 6101, журнал заведения доведён, шаг employee с ПИНом),
-- c2 (ПИН 6102, журнал не доведён), c3 (ПИН 6103, идёт заведение — аренда), c4 (без ПИНа и журнала);
-- сотрудник s с ПИНом 6109; uv — сотрудник без права менять сотрудников.
do $$declare o uuid;a uuid;v uuid;v2 uuid;r uuid;r2 uuid;uv uuid:=gen_random_uuid();us uuid:=gen_random_uuid();c1 uuid;c2 uuid;c3 uuid;c4 uuid;begin
 select id into o from auth.users where email='owner@test.com';
 if o is null then raise exception 'Требуется локальный тестовый владелец';end if;
 perform pg_temp.as_user(o);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name,type)values(a,'QA casual pin','restaurant')returning id into v;
 insert into public.venues(account_id,name,type)values(a,'QA casual pin other','restaurant')returning id into v2;
 insert into public.roles(venue_id,name,code)values(v,'QA viewer','qa_casual_pin')returning id into r;
 insert into public.roles(venue_id,name,code)values(v2,'QA viewer 2','qa_casual_pin2')returning id into r2;
 delete from public.role_permissions where role_id=r;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','cpin-'||u||'@qa.invalid','{}','{}',now(),now() from unnest(array[uv,us])u;
 insert into public.profiles(id,first_name,active_venue_id)values(uv,'Вера',v),(us,'Семён',v)
  on conflict(id)do update set active_venue_id=excluded.active_venue_id;
 update public.profiles set active_venue_id=v where id=o;
 -- Владелец действует в заведении через свою строку (активное заведение требует её).
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(uv,v,r,'active',null),(us,v,r,'active','6109'),
  (o,v,r,'active',null),(o,v2,r2,'active',null)
  on conflict(user_id,venue_id) do update set status='active';
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_pin,quickresto_provisioning)values
  (a,v,'Подменный Один','Раннер',true,'6101','{"complete":true,"steps":{"employee":{"state":"done","id":12345678901234567890,"pin":"6101"}}}')
  returning id into c1;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_pin,quickresto_provisioning)values
  (a,v,'Подменный Два','Раннер',true,'6102','{"steps":{"employee":{"state":"prepared","pin":"6102"}}}')returning id into c2;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_pin,quickresto_lease_until)values
  (a,v,'Подменный Три','Раннер',true,'6103',now()+interval '1 minute')returning id into c3;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual)values
  (a,v,'Подменный Четыре','Раннер',true)returning id into c4;
 perform set_config('test.'||k,x::text,true)from(values('o',o),('v',v),('v2',v2),('uv',uv),('c1',c1),('c2',c2),('c3',c3),('c4',c4))t(k,x);
end $$;

do $$begin
 -- Без права — отказ.
 perform pg_temp.as_user(pg_temp.id('uv'));
 perform pg_temp.fails(pg_temp.set_pin('c1','6201','6101'),'Нет права редактировать сотрудников');
 perform pg_temp.as_user(pg_temp.id('o'));
 -- Формат, аренда, недоведённый журнал, устаревший ПИН, занятый ПИН, чужое заведение.
 perform pg_temp.fails(pg_temp.set_pin('c1','12a4','6101'),'ПИН — 4 цифры');
 perform pg_temp.fails(pg_temp.set_pin('c3','6203','6103'),'сейчас заводят в Quick Resto');
 perform pg_temp.fails(pg_temp.set_pin('c2','6202','6102'),'не доведено');
 perform pg_temp.fails(pg_temp.set_pin('c1','6201','6100'),'только что изменили');
 perform pg_temp.fails(pg_temp.set_pin('c1','6109','6101'),'Этот ПИН уже занят в заведении');
 perform pg_temp.ok(pg_temp.pin('c1')='6101','refusals change nothing');
 update public.profiles set active_venue_id=pg_temp.id('v2') where id=pg_temp.id('o');
 perform pg_temp.fails(pg_temp.set_pin('c1','6201','6101'),'Подменный не найден в заведении');
 update public.profiles set active_venue_id=pg_temp.id('v') where id=pg_temp.id('o');
 -- Смена: ПИН и шаг employee журнала; большое число в журнале не теряется.
 execute pg_temp.set_pin('c1','6201','6101');
 perform pg_temp.ok(pg_temp.pin('c1')='6201','c1 pin changed');
 perform pg_temp.ok((select quickresto_provisioning from public.payroll_employees where id=pg_temp.id('c1'))=
  '{"complete":true,"steps":{"employee":{"state":"done","id":12345678901234567890,"pin":"6201"}}}'::jsonb,'c1 ledger pin updated');
 -- Тот же ПИН — ничего не делает; без ПИНа и журнала — пишется только ПИН.
 execute pg_temp.set_pin('c1','6201','6201');
 execute pg_temp.set_pin('c4','6204',null);
 perform pg_temp.ok(pg_temp.pin('c4')='6204','c4 pin set');
 perform pg_temp.ok((select quickresto_provisioning='{}'::jsonb from public.payroll_employees where id=pg_temp.id('c4')),'c4 ledger untouched');
 raise notice 'PASS: set casual pin';
end $$;

rollback;
