-- Отметка прихода на рабочей станции и уникальность ПИНа (миграция 469). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/station-checkin.sql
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
create function pg_temp.d() returns date language sql as $f$ select current_setting('test.d')::date $f$;
create function pg_temp.h(k text) returns text language sql as $f$ select encode(sha256(convert_to(k,'utf8')),'hex') $f$;
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;
-- Отметка ПИНом на станции w с ключом k.
create function pg_temp.mark(pin text) returns jsonb language sql as $f$
 select public.workstation_check_in(pg_temp.id('w'),pg_temp.h('k'),pin,'10.3.3.3')
$f$;
create function pg_temp.fails_n() returns int language sql as $f$
 select cardinality(pin_fail_at) from private.workstations where id=pg_temp.id('w')
$f$;
create function pg_temp.marks(e uuid) returns bigint language sql as $f$
 select count(*) from public.payroll_station_marks where employee_id=e
$f$;

-- Права: таблица и функции закрыты снаружи, серверные — только ключу сервиса.
do $$declare f text;begin
 foreach f in array array['public.workstation_check_in(uuid,text,text,text)','public.workstation_check_in_self(uuid,uuid)'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon can execute '||f);
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'execute'),'authenticated can execute '||f);
  perform pg_temp.ok(has_function_privilege('service_role',f,'execute'),'service_role cannot execute '||f);
 end loop;
 foreach f in array array['private.ws_pin_people(uuid,text)','private.ws_match_pin(uuid,text)'] loop
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'execute') and not has_function_privilege('service_role',f,'execute'),
   'internal function callable from outside: '||f);
 end loop;
 perform pg_temp.ok(not has_table_privilege('authenticated','public.payroll_station_marks','select')
  and not has_table_privilege('anon','public.payroll_station_marks','select')
  and not has_table_privilege('authenticated','public.payroll_station_marks','insert'),'payroll_station_marks open to users');
 perform pg_temp.ok((select relrowsecurity from pg_class where oid='public.payroll_station_marks'::regclass),'RLS off on payroll_station_marks');
 raise notice 'PASS: privileges';
end $$;

-- Фикстура: заведение vh, где сейчас 00:xx по местному времени (рабочий день с 09:00 —
-- значит, ещё вчерашний), и vo. Станция w с ключом k.
--   uh — хостес (доступ к станции), ПИН 5101, смена D 22:00–04:00;
--   us — сотрудник, ПИН 5102: закончившаяся смена D 12:00–18:00, смена «сейчас» (началась
--        10 минут назад) и смена через 5 часов;
--   un — сотрудник без смены, ПИН 5103;   ux — сотрудник без карточки зарплаты, ПИН 5104;
--   ec — подменный, ПИН кассы 5105, смена D 20:00–02:00;
--   ud — сотрудник с ПИНом 5106 и подменный ecd с тем же ПИНом (старые данные).
do $$
declare o uuid;a uuid;vh uuid;vo uuid;rh uuid;rs uuid;w uuid;h int;tz text;d date;pm uuid;
 uh uuid:=gen_random_uuid();us uuid:=gen_random_uuid();un uuid:=gen_random_uuid();ux uuid:=gen_random_uuid();ud uuid:=gen_random_uuid();
 eh uuid;es uuid;en uuid;ed uuid;ec uuid;ecd uuid;
 sh uuid;s0 uuid;s1 uuid;s2 uuid;sc uuid;begin
 select id into o from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',o::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',o,'role','authenticated')::text,true),set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 h:=(0-extract(hour from now() at time zone 'UTC')::int+48)%24;
 if h>14 then h:=h-24;end if;
 tz:=case when h>0 then 'Etc/GMT-'||h when h<0 then 'Etc/GMT+'||(-h) else 'Etc/GMT' end;
 insert into public.venues(account_id,name,type,timezone)values(a,'QA checkin H','restaurant',tz)returning id into vh;
 insert into public.venues(account_id,name,type)values(a,'QA checkin O','restaurant')returning id into vo;
 insert into public.roles(venue_id,name,code)values(vh,'QA hostess','qa_ci_hostess')returning id into rh;
 insert into public.roles(venue_id,name,code)values(vh,'QA staff','qa_ci_staff')returning id into rs;
 delete from public.role_permissions where role_id in(rh,rs);
 perform pg_temp.grant_perm(rh,'workstation.access');
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wsci-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,us,un,ux,ud])u;
 insert into public.profiles(id,first_name,last_name,gender,active_venue_id)values
  (uh,'Анна','Хостес','female',vh),(us,'Иван','Двухсменный','male',vh),(un,'Пётр','Безсмены','male',vh),
  (ux,'Олег','Безучёта','male',vh),(ud,'Дмитрий','Дубль','male',vh)
  on conflict(id)do update set first_name=excluded.first_name,last_name=excluded.last_name,gender=excluded.gender,active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values
  (uh,vh,rh,'active','5101'),(us,vh,rs,'active','5102'),(un,vh,rs,'active','5103'),(ux,vh,rs,'active','5104'),(ud,vh,rs,'active','5106');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values
  (a,vh,'Анна Хостес','Хостес',uh)returning id into eh;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values
  (a,vh,'Иван Двухсменный','Официант',us)returning id into es;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values
  (a,vh,'Пётр Безсмены','Официант',un)returning id into en;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values
  (a,vh,'Дмитрий Дубль','Официант',ud)returning id into ed;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_pin)values
  (a,vh,'Сергей Подменный','Раннер',true,'5105')returning id into ec;
 -- Совпавший ПИН — старые данные: триггер ПИНа такое не пропустит, вставка в обход триггеров.
 set local session_replication_role=replica;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_pin)values
  (a,vh,'Захар Совпавший','Раннер',true,'5106')returning id into ecd;
 set local session_replication_role=origin;
 d:=private.crm_venue_today(vh);
 perform pg_temp.ok(d=(now() at time zone tz)::date-1,'fixture: business day of vh must be yesterday by calendar, got '||d);
 insert into public.payroll_models(account_id,venue_id,name,role_name,basis)values(a,vh,'QA разовая модель','Раннер','none')returning id into pm;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (vh,uh,rh,'QA вечер',(d::timestamp+interval '22 hours') at time zone tz,(d::timestamp+interval '28 hours') at time zone tz,true)returning id into sh;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (vh,us,rs,'QA день',(d::timestamp+interval '12 hours') at time zone tz,(d::timestamp+interval '18 hours') at time zone tz,true)returning id into s0;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (vh,us,rs,'QA сейчас',now()-interval '10 minutes',now()+interval '3 hours',true)returning id into s1;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (vh,us,rs,'QA позже',now()+interval '5 hours',now()+interval '10 hours',true)returning id into s2;
 -- Черновик и смена прошлого рабочего дня не отмечаются.
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (vh,un,rs,'QA черновик',(d::timestamp+interval '20 hours') at time zone tz,(d::timestamp+interval '26 hours') at time zone tz,false),
  (vh,un,rs,'QA вчера',((d-1)::timestamp+interval '20 hours') at time zone tz,((d-1)::timestamp+interval '26 hours') at time zone tz,true);
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)values
  (vh,ec,pm,'QA разовая',(d::timestamp+interval '20 hours') at time zone tz,(d::timestamp+interval '26 hours') at time zone tz,true)returning id into sc;
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(a,vh,'QA стойка',o,now(),pg_temp.h('k'),now())returning id into w;
 insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id,role_marks_from)values(vh,a,date_trunc('month',d)::date,990467,'2100-01-01');
 insert into public.payroll_source_days(venue_id,account_id,business_date,state)values(vh,a,d,'complete');
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('vh',vh),('vo',vo),('rh',rh),('rs',rs),
  ('uh',uh),('us',us),('un',un),('ux',ux),('ud',ud),('eh',eh),('es',es),('en',en),('ed',ed),('ec',ec),('ecd',ecd),
  ('sh',sh),('s0',s0),('s1',s1),('s2',s2),('sc',sc),('w',w))x(k,v);
 perform set_config('test.d',d::text,true);
end $$;

-- Кто вводит ПИН: сотрудники (с карточкой зарплаты и без) и подменные; вход — только сотрудники.
do $$begin
 perform pg_temp.ok((select array_agg(user_id) from private.ws_pin_people(pg_temp.id('vh'),'5101'))=array[pg_temp.id('uh')]
  and (select employee_id from private.ws_pin_people(pg_temp.id('vh'),'5101'))=pg_temp.id('eh'),'pin people of staff');
 perform pg_temp.ok((select count(*) from private.ws_pin_people(pg_temp.id('vh'),'5104') where user_id=pg_temp.id('ux') and employee_id is null)=1,
  'staff without payroll card');
 perform pg_temp.ok((select count(*) from private.ws_pin_people(pg_temp.id('vh'),'5105') where user_id is null and employee_id=pg_temp.id('ec'))=1,
  'casual by quickresto_pin');
 perform pg_temp.ok((select count(*) from private.ws_pin_people(pg_temp.id('vh'),'5106'))=2,'shared pin gives two people');
 perform pg_temp.ok((select count(*) from private.ws_pin_people(pg_temp.id('vo'),'5101'))=0,'pin of another venue');
 -- Вход по ПИНу — как в 456: только учётные записи, подменный не входит.
 perform pg_temp.ok((select array_agg(m) from private.ws_match_pin(pg_temp.id('vh'),'5106') m)=array[pg_temp.id('ud')],'ws_match_pin: staff only');
 perform pg_temp.ok((select count(*) from private.ws_match_pin(pg_temp.id('vh'),'5105'))=0,'ws_match_pin: casual must not log in');
 -- Уволенный и подменный, которого убрали, не вводят ПИН.
 update public.user_venue_roles set fired_at=now() where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 perform pg_temp.ok((select count(*) from private.ws_pin_people(pg_temp.id('vh'),'5104'))=0,'fired staff still matches');
 update public.user_venue_roles set fired_at=null where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 update public.payroll_employees set active=false where id=pg_temp.id('ec');
 perform pg_temp.ok((select count(*) from private.ws_pin_people(pg_temp.id('vh'),'5105'))=0,'inactive casual still matches');
 update public.payroll_employees set active=true where id=pg_temp.id('ec');
 raise notice 'PASS: pin people';
end $$;

-- Отметка сотрудника со сменой, повтор, журнал, рабочий день станции, день зарплаты в pending.
do $$declare r jsonb;m public.payroll_station_marks;n bigint;begin
 n:=(select count(*) from public.audit_logs where action_code='payroll.attendance.checked_in' and venue_id=pg_temp.id('vh'));
 r:=pg_temp.mark('5101');
 perform pg_temp.ok(r->>'status'='marked' and r->>'name'='Анна' and r->>'gender'='female' and (r->>'shiftId')::uuid=pg_temp.id('sh')
  and (r->>'markedAt')::timestamptz=date_trunc('milliseconds',now()),'staff mark: '||r::text);
 -- Пояс заведения (471): время отметки на экране — по нему.
 perform pg_temp.ok(r->>'timezone'=(select tz from private.crm_hall_clock(pg_temp.id('vh'))),'staff mark timezone: '||r::text);
 select * into m from public.payroll_station_marks where employee_id=pg_temp.id('eh');
 perform pg_temp.ok(m.shift_id=pg_temp.id('sh') and m.station_id=pg_temp.id('w') and m.venue_id=pg_temp.id('vh') and m.account_id=pg_temp.id('a')
  and m.created_by=pg_temp.id('uh') and m.fact_id>=9000000000000001,'mark row: '||row_to_json(m)::text);
 -- Сейчас 00:xx: рабочий день — вчерашний по календарю.
 perform pg_temp.ok(m.business_date=pg_temp.d() and m.business_date<(now() at time zone (select timezone from public.venues where id=pg_temp.id('vh')))::date,
  'business_date of 00:xx mark: '||m.business_date);
 perform pg_temp.ok((select state='pending' and not resync_requested from public.payroll_source_days where venue_id=pg_temp.id('vh') and business_date=pg_temp.d()),
  'source day not requeued');
 perform pg_temp.ok((select count(*) from public.audit_logs where action_code='payroll.attendance.checked_in' and venue_id=pg_temp.id('vh'))=n+1,'checked_in not logged');
 perform pg_temp.ok((select entity_type='payroll_employee' and entity_id=pg_temp.id('eh') and user_id=pg_temp.id('uh')
   and (details->>'markId')::uuid=m.id and (details->>'shiftId')::uuid=pg_temp.id('sh') and (details->>'stationId')::uuid=pg_temp.id('w')
   and details::text not like '%5101%'
  from public.audit_logs where action_code='payroll.attendance.checked_in' and entity_id=pg_temp.id('eh')),'checked_in details');
 -- Повтор: «уже», то же время, ничего не пишется.
 r:=pg_temp.mark('5101');
 perform pg_temp.ok(r->>'status'='already' and (r->>'markedAt')::timestamptz=m.marked_at and (r->>'shiftId')::uuid=pg_temp.id('sh'),'repeat: '||r::text);
 perform pg_temp.ok(pg_temp.marks(pg_temp.id('eh'))=1,'repeat wrote a mark');
 perform pg_temp.ok((select count(*) from public.audit_logs where action_code='payroll.attendance.checked_in' and venue_id=pg_temp.id('vh'))=n+1,'repeat logged');
 perform pg_temp.ok(pg_temp.fails_n()=0,'valid PIN counted as failure');
 raise notice 'PASS: staff mark';
end $$;

-- Несколько смен в рабочий день (решения 01.12.2026): закончившаяся не берётся, идущая — да;
-- повторный ввод, пока отмеченная смена идёт, — «уже», а не приход на следующую смену (через
-- 5 часов); после конца первой смены ПИН отмечает вторую, как бы рано это ни было.
do $$declare r jsonb;t timestamptz;begin
 r:=pg_temp.mark('5102');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=pg_temp.id('s1'),'current shift: '||r::text);
 -- Отметка была минуту назад.
 update public.payroll_station_marks set marked_at=marked_at-interval '1 minute' where employee_id=pg_temp.id('es') returning marked_at into t;
 r:=pg_temp.mark('5102');
 perform pg_temp.ok(r->>'status'='already' and (r->>'markedAt')::timestamptz=t and (r->>'shiftId')::uuid=pg_temp.id('s1'),'repeat during an open shift: '||r::text);
 perform pg_temp.ok(pg_temp.marks(pg_temp.id('es'))=1,'repeat during an open shift wrote a mark');
 -- Первая смена закончилась: ПИН отмечает вторую (до её начала ещё 5 часов).
 update public.schedule_shifts set ends_at=now()-interval '1 second' where id=pg_temp.id('s1');
 r:=pg_temp.mark('5102');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=pg_temp.id('s2'),'second shift after the first ended: '||r::text);
 r:=pg_temp.mark('5102');
 perform pg_temp.ok(r->>'status'='already' and (r->>'shiftId')::uuid=pg_temp.id('s2'),'repeat during the second shift: '||r::text);
 perform pg_temp.ok(pg_temp.marks(pg_temp.id('es'))=2
  and not exists(select 1 from public.payroll_station_marks where shift_id=pg_temp.id('s0')),'ended shift marked / marks count');
 raise notice 'PASS: several shifts';
end $$;

-- Приход за 6 часов до смены (генеральная уборка) — отметка на эту смену.
do $$declare r jsonb;u uuid:=gen_random_uuid();e uuid;s uuid;begin
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  values(u,'authenticated','authenticated','wsci-'||u||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,last_name,gender,active_venue_id)values(u,'Глеб','Уборка','male',pg_temp.id('vh'))
  on conflict(id)do update set first_name=excluded.first_name,gender=excluded.gender;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(u,pg_temp.id('vh'),pg_temp.id('rs'),'active','5108');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(pg_temp.id('a'),pg_temp.id('vh'),'Глеб Уборка','Официант',u)returning id into e;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),u,pg_temp.id('rs'),'QA после уборки',now()+interval '6 hours',now()+interval '11 hours',true)returning id into s;
 r:=pg_temp.mark('5108');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=s and pg_temp.marks(e)=1,'6 h early mark: '||r::text);
 r:=pg_temp.mark('5108');
 perform pg_temp.ok(r->>'status'='already' and (r->>'shiftId')::uuid=s and pg_temp.marks(e)=1,'repeat before the shift: '||r::text);
 raise notice 'PASS: 6 h early';
end $$;

-- Без смены (черновик и вчерашняя не в счёт): отметка без смены, повтор — «уже». Смену
-- поставили потом: следующий ввод ПИНа отдаёт её самой ранней отметке без смены, новой
-- отметки нет, ответ — «уже» со временем той отметки.
do $$declare r jsonb;s uuid;first public.payroll_station_marks;begin
 r:=pg_temp.mark('5103');
 perform pg_temp.ok(r->>'status'='marked' and r->'shiftId'='null'::jsonb and r->>'name'='Пётр' and r->>'gender'='male','no shift: '||r::text);
 perform pg_temp.ok((select shift_id is null and business_date=pg_temp.d() from public.payroll_station_marks where employee_id=pg_temp.id('en')),'no-shift row');
 r:=pg_temp.mark('5103');
 perform pg_temp.ok(r->>'status'='already','no shift repeat: '||r::text);
 perform pg_temp.ok(pg_temp.marks(pg_temp.id('en'))=1,'no shift repeat wrote a mark');
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),pg_temp.id('un'),pg_temp.id('rs'),'QA поставили',now()-interval '5 minutes',now()+interval '5 hours',true)returning id into s;
 select * into first from public.payroll_station_marks where employee_id=pg_temp.id('en');
 update public.payroll_source_days set state='complete' where venue_id=pg_temp.id('vh') and business_date=pg_temp.d();
 r:=pg_temp.mark('5103');
 perform pg_temp.ok(r->>'status'='already' and (r->>'shiftId')::uuid=s and (r->>'markedAt')::timestamptz=first.marked_at
  and pg_temp.marks(pg_temp.id('en'))=1,'shift added after a shiftless mark: '||r::text);
 perform pg_temp.ok((select shift_id from public.payroll_station_marks where id=first.id)=s,'shiftless mark attached to the shift');
 perform pg_temp.ok((select state from public.payroll_source_days where venue_id=pg_temp.id('vh') and business_date=pg_temp.d())='pending',
  'attached mark re-queues the day');
 perform pg_temp.ok(not exists(select 1 from public.audit_logs where action_code='payroll.attendance.checked_in' and entity_id=pg_temp.id('en')
  and (details->>'shiftId')::uuid=s),'attaching is not a new check-in in the journal');
 r:=pg_temp.mark('5103');
 perform pg_temp.ok(r->>'status'='already' and pg_temp.marks(pg_temp.id('en'))=1,'repeat after shift mark: '||r::text);
 raise notice 'PASS: no shift';
end $$;

-- Утренняя отметка без смены (за 8 часов до вечерней смены, решение 01.12.2026): смену,
-- поставленную позже, получает она — ПИН перед сменой новой отметки не пишет.
do $$declare r jsonb;u uuid:=gen_random_uuid();e uuid;s uuid;early public.payroll_station_marks;begin
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  values(u,'authenticated','authenticated','wsci-'||u||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,last_name,gender,active_venue_id)values(u,'Елена','Ранняя','female',pg_temp.id('vh'))
  on conflict(id)do update set first_name=excluded.first_name,gender=excluded.gender;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(u,pg_temp.id('vh'),pg_temp.id('rs'),'active','5107');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(pg_temp.id('a'),pg_temp.id('vh'),'Елена Ранняя','Официант',u)returning id into e;
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id,created_by)
  values(pg_temp.id('a'),pg_temp.id('vh'),pg_temp.d(),e,null,now()-interval '8 hours',pg_temp.id('w'),u)returning * into early;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),u,pg_temp.id('rs'),'QA вечер поздно',now()+interval '10 minutes',now()+interval '5 hours',true)returning id into s;
 r:=pg_temp.mark('5107');
 perform pg_temp.ok(r->>'status'='already' and (r->>'shiftId')::uuid=s and (r->>'markedAt')::timestamptz=early.marked_at
  and pg_temp.marks(e)=1,'early shiftless mark is attached: '||r::text);
 perform pg_temp.ok((select shift_id from public.payroll_station_marks where id=early.id)=s,'early mark holds the shift');
 raise notice 'PASS: early shiftless mark';
end $$;

-- Отметка без смены в 08:00, смены 09–13 и 18–23 поставили позже, ПИН в 17:50: ранняя отметка —
-- приход на 09–13 (так её посчитает и загрузка дня), поэтому 18–23 получает новую отметку.
-- Отмеченная смена, снятая с публикации, «уже» не даёт: ПИН отмечает следующую.
do $$declare r jsonb;u uuid:=gen_random_uuid();e uuid;a1 uuid;b1 uuid;c1 uuid;early public.payroll_station_marks;begin
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  values(u,'authenticated','authenticated','wsci-'||u||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,last_name,gender,active_venue_id)values(u,'Ольга','Двесмены','female',pg_temp.id('vh'))
  on conflict(id)do update set first_name=excluded.first_name,gender=excluded.gender;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(u,pg_temp.id('vh'),pg_temp.id('rs'),'active','5109');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(pg_temp.id('a'),pg_temp.id('vh'),'Ольга Двесмены','Официант',u)returning id into e;
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id,created_by)
  values(pg_temp.id('a'),pg_temp.id('vh'),pg_temp.d(),e,null,now()-interval '10 hours',pg_temp.id('w'),u)returning * into early;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),u,pg_temp.id('rs'),'QA утро',now()-interval '9 hours',now()-interval '5 hours',true)returning id into a1;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),u,pg_temp.id('rs'),'QA вечер',now()+interval '10 minutes',now()+interval '5 hours',true)returning id into b1;
 r:=pg_temp.mark('5109');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=b1 and pg_temp.marks(e)=2,'shiftless mark before an earlier shift is not attached: '||r::text);
 perform pg_temp.ok((select shift_id from public.payroll_station_marks where id=early.id) is null,'early mark stays for the morning shift');
 -- Вечернюю смену сняли с публикации: отметка на ней не «идёт», ПИН отмечает следующую смену.
 update public.schedule_shifts set published=false where id=b1;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),u,pg_temp.id('rs'),'QA ночь',now()+interval '1 hour',now()+interval '6 hours',true)returning id into c1;
 r:=pg_temp.mark('5109');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=c1,'unpublished marked shift does not block: '||r::text);
 raise notice 'PASS: early mark and two later shifts';
end $$;

-- Подменный по ПИНу кассы — во время загрузки дня: отметка пишется, день остаётся loading
-- и пересчитается после загрузки.
do $$declare r jsonb;begin
 update public.payroll_source_days set state='loading' where venue_id=pg_temp.id('vh') and business_date=pg_temp.d();
 r:=pg_temp.mark('5105');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=pg_temp.id('sc') and r->>'name'='Сергей' and r->'gender'='null'::jsonb,
  'casual mark: '||r::text);
 perform pg_temp.ok((select created_by is null and shift_id=pg_temp.id('sc') from public.payroll_station_marks where employee_id=pg_temp.id('ec')),'casual row');
 perform pg_temp.ok((select state='loading' and resync_requested from public.payroll_source_days where venue_id=pg_temp.id('vh') and business_date=pg_temp.d()),
  'loading day changed');
 raise notice 'PASS: casual during loading';
end $$;

-- Отказы: неверный ПИН (в счёт), совпавший ПИН (в счёт, ничего не пишется), без карточки
-- зарплаты (в счёт), формат, блокировка ввода, чужой ключ.
do $$declare r jsonb;f int;begin
 f:=pg_temp.fails_n();
 r:=pg_temp.mark('0000');
 perform pg_temp.ok(r->>'error'='Неверный ПИН' and pg_temp.fails_n()=f+1,'wrong PIN: '||r::text);
 r:=pg_temp.mark('5106');
 perform pg_temp.ok(r->>'error'='У этого ПИНа несколько сотрудников — обратитесь к управляющему' and pg_temp.fails_n()=f+2,'shared PIN: '||r::text);
 perform pg_temp.ok(pg_temp.marks(pg_temp.id('ed'))=0 and pg_temp.marks(pg_temp.id('ecd'))=0,'shared PIN wrote a mark');
 r:=pg_temp.mark('5104');
 perform pg_temp.ok(r->>'error'='Обратитесь к управляющему: вас нет в зарплатном учёте' and pg_temp.fails_n()=f+3,'no payroll card: '||r::text);
 r:=pg_temp.mark('51a1');
 perform pg_temp.ok(r->>'error'='Введите ПИН из 4 цифр' and pg_temp.fails_n()=f+3,'malformed PIN: '||r::text);
 r:=public.workstation_check_in(pg_temp.id('w'),pg_temp.h('nope'),'5101','10.3.3.3');
 perform pg_temp.ok(r->>'error'='Станция не узнана','foreign key: '||r::text);
 update private.workstations set pin_locked_until=now()+interval '3 minutes' where id=pg_temp.id('w');
 r:=pg_temp.mark('5101');
 perform pg_temp.ok(r->>'error' like 'Слишком много неверных ПИНов%','locked input: '||r::text);
 update private.workstations set pin_locked_until=null,pin_fail_at='{}' where id=pg_temp.id('w');
 raise notice 'PASS: refusals';
end $$;

-- Отметка при входе по ПИНу: только смена сегодня и источник «рабочая станция» — или
-- переходная неделя (дата перехода задана, приход пока по Quick Resto).
do $$declare r jsonb;s3 uuid;tz text;begin
 select timezone into tz from public.venues where id=pg_temp.id('vh');
 delete from public.payroll_station_marks where employee_id=pg_temp.id('eh');
 r:=public.workstation_check_in_self(pg_temp.id('uh'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='skipped' and pg_temp.marks(pg_temp.id('eh'))=0,'self mark with quickresto source: '||r::text);
 update public.payroll_settings set station_marks_from=pg_temp.d()+6 where venue_id=pg_temp.id('vh');
 r:=public.workstation_check_in_self(pg_temp.id('uh'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=pg_temp.id('sh') and pg_temp.marks(pg_temp.id('eh'))=1,
  'self mark in the transition week: '||r::text);
 delete from public.payroll_station_marks where employee_id=pg_temp.id('eh');
 -- Рабочий день — уже не раньше даты перехода, а правило «Quick Resto»: только касса.
 update public.payroll_settings set station_marks_from=pg_temp.d() where venue_id=pg_temp.id('vh');
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,valid_from,source,reason)
  values(pg_temp.id('a'),pg_temp.id('vh'),pg_temp.id('eh'),pg_temp.d(),'quickresto','QA касса после перехода');
 r:=public.workstation_check_in_self(pg_temp.id('uh'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='skipped' and pg_temp.marks(pg_temp.id('eh'))=0,'self mark with quickresto rule after cutover: '||r::text);
 delete from public.payroll_attendance_rules where employee_id=pg_temp.id('eh');
 update public.payroll_settings set station_marks_from=null where venue_id=pg_temp.id('vh');
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,valid_from,source,reason)
  values(pg_temp.id('a'),pg_temp.id('vh'),pg_temp.id('eh'),pg_temp.d(),'workstation','QA переход')
       ,(pg_temp.id('a'),pg_temp.id('vh'),pg_temp.id('en'),pg_temp.d(),'workstation','QA переход');
 r:=public.workstation_check_in_self(pg_temp.id('uh'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='marked' and (r->>'shiftId')::uuid=pg_temp.id('sh') and r->>'name'='Анна','self mark: '||r::text);
 r:=public.workstation_check_in_self(pg_temp.id('uh'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='skipped' and pg_temp.marks(pg_temp.id('eh'))=1,'self mark twice: '||r::text);
 -- Без смены сегодня вход отметку не создаёт.
 r:=public.workstation_check_in_self(pg_temp.id('un'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='skipped' and pg_temp.marks(pg_temp.id('en'))=1,'self mark without unmarked shift: '||r::text);
 -- Вход на станцию тоже отдаёт смену ранней отметке без смены.
 update public.payroll_station_marks set shift_id=null where employee_id=pg_temp.id('en');
 r:=public.workstation_check_in_self(pg_temp.id('un'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='already' and r->>'shiftId' is not null and pg_temp.marks(pg_temp.id('en'))=1,'self login attaches shiftless mark: '||r::text);
 -- Без карточки зарплаты и на неизвестной станции — ничего.
 r:=public.workstation_check_in_self(pg_temp.id('ux'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='skipped','self mark without payroll card: '||r::text);
 r:=public.workstation_check_in_self(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(r->>'status'='skipped','self mark at unknown station: '||r::text);
 raise notice 'PASS: self mark';
end $$;

-- ПИН: 4 цифры и уникальность среди действующих сотрудников и подменных заведения.
do $$declare ro uuid;begin
 perform pg_temp.fails(format('update public.user_venue_roles set terminal_pin=%L where user_id=%L and venue_id=%L','123',pg_temp.id('un'),pg_temp.id('vh')),
  'ПИН — 4 цифры');
 perform pg_temp.fails(format('update public.user_venue_roles set terminal_pin=%L where user_id=%L and venue_id=%L','12a4',pg_temp.id('un'),pg_temp.id('vh')),
  'ПИН — 4 цифры');
 perform pg_temp.fails(format('update public.user_venue_roles set terminal_pin=%L where user_id=%L and venue_id=%L','5101',pg_temp.id('un'),pg_temp.id('vh')),
  'Этот ПИН уже занят в заведении');
 -- Занят подменным.
 perform pg_temp.fails(format('update public.user_venue_roles set terminal_pin=%L where user_id=%L and venue_id=%L','5105',pg_temp.id('un'),pg_temp.id('vh')),
  'Этот ПИН уже занят в заведении');
 -- Подменному — занятый сотрудником.
 perform pg_temp.fails(format('update public.payroll_employees set quickresto_pin=%L where id=%L','5102',pg_temp.id('ec')),'Этот ПИН уже занят в заведении');
 perform pg_temp.fails(format('update public.payroll_employees set quickresto_pin=%L where id=%L','51',pg_temp.id('ec')),'ПИН — 4 цифры');
 perform pg_temp.fails(format('insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(%L,%L,%L,%L,%L)',
  pg_temp.id('uh'),pg_temp.id('vo'),pg_temp.id('rs'),'active','12'),'ПИН — 4 цифры');
 -- Свободный ПИН, пустой, тот же ПИН в другом заведении, ПИН уволенного — можно.
 update public.user_venue_roles set terminal_pin='5199' where user_id=pg_temp.id('un') and venue_id=pg_temp.id('vh');
 update public.user_venue_roles set terminal_pin=null where user_id=pg_temp.id('un') and venue_id=pg_temp.id('vh');
 update public.user_venue_roles set terminal_pin='' where user_id=pg_temp.id('un') and venue_id=pg_temp.id('vh');
 insert into public.roles(venue_id,name,code)values(pg_temp.id('vo'),'QA other','qa_ci_other')returning id into ro;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(pg_temp.id('us'),pg_temp.id('vo'),ro,'active','5101');
 -- Импорт при подключении: ПИН отклонён — строка добавляется без ПИНа (повтор без terminal_pin).
 perform pg_temp.fails(format('insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(%L,%L,%L,%L,%L)'
  ||' on conflict(user_id,venue_id) do update set terminal_pin=excluded.terminal_pin',pg_temp.id('uh'),pg_temp.id('vo'),ro,'active','5101'),
  'Этот ПИН уже занят в заведении');
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(pg_temp.id('uh'),pg_temp.id('vo'),ro,'active')
  on conflict(user_id,venue_id) do update set role_id=excluded.role_id,status=excluded.status;
 perform pg_temp.ok((select terminal_pin is null from public.user_venue_roles where user_id=pg_temp.id('uh') and venue_id=pg_temp.id('vo')),'import without PIN');
 update public.user_venue_roles set fired_at=now() where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 update public.user_venue_roles set terminal_pin='5104' where user_id=pg_temp.id('un') and venue_id=pg_temp.id('vh');
 update public.payroll_employees set quickresto_pin='5198' where id=pg_temp.id('ec');
 -- Повторный импорт Quick Resto (upsert) с ПИНом, уже сохранённым у этой строки, — даже со
 -- старым совпавшим (5106 у ud и подменного ecd) — без отказа; новый занятый — отказ.
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)
  values(pg_temp.id('ud'),pg_temp.id('vh'),pg_temp.id('rs'),'active','5106')
  on conflict(user_id,venue_id) do update set role_id=excluded.role_id,status=excluded.status,terminal_pin=excluded.terminal_pin;
 perform pg_temp.fails(format('insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(%L,%L,%L,%L,%L)'
  ||' on conflict(user_id,venue_id) do update set terminal_pin=excluded.terminal_pin',
  pg_temp.id('ud'),pg_temp.id('vh'),pg_temp.id('rs'),'active','5101'),'Этот ПИН уже занят в заведении');
 -- ПИН кассы у карточки не-подменного (осталась после перевода в штат) не проверяется.
 update public.payroll_employees set quickresto_pin='5101' where id=pg_temp.id('eh');
 -- Свой же ПИН (без изменения) и правка другого поля со старым неверным ПИНом — без отказа.
 update public.user_venue_roles set terminal_pin='5101' where user_id=pg_temp.id('uh') and venue_id=pg_temp.id('vh');
 set local session_replication_role=replica;
 update public.user_venue_roles set terminal_pin='77' where user_id=pg_temp.id('ud') and venue_id=pg_temp.id('vh');
 set local session_replication_role=origin;
 update public.user_venue_roles set status='active' where user_id=pg_temp.id('ud') and venue_id=pg_temp.id('vh');
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)
  values(pg_temp.id('ud'),pg_temp.id('vh'),pg_temp.id('rs'),'active','77')
  on conflict(user_id,venue_id) do update set terminal_pin=excluded.terminal_pin;
 -- Подменный со старым совпавшим ПИНом: правка другого поля проходит.
 update public.payroll_employees set role_name='Раннер 2' where id=pg_temp.id('ecd');
 raise notice 'PASS: pin triggers';
end $$;

-- Возврат уволенного: старый ПИН, выданный за это время другому, сбрасывается (возврат не падает);
-- свободный старый ПИН остаётся.
do $$begin
 -- ux уволен (выше), его ПИН 5104 выдан un. Возвращаем ux.
 update public.user_venue_roles set fired_at=null where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 perform pg_temp.ok((select terminal_pin is null from public.user_venue_roles where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh')),
  'restored employee: taken PIN is cleared');
 perform pg_temp.ok((select terminal_pin='5104' from public.user_venue_roles where user_id=pg_temp.id('un') and venue_id=pg_temp.id('vh')),
  'restored employee: the PIN holder keeps it');
 -- Тот же путь, что staff_apply_restore (status fired → active): занятый ПИН сбрасывается.
 set local session_replication_role=replica;
 update public.user_venue_roles set status='fired',fired_at=now(),terminal_pin='5101'
  where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 set local session_replication_role=origin;
 update public.user_venue_roles set status='active',fired_at=null where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 perform pg_temp.ok((select terminal_pin is null from public.user_venue_roles where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh')),
  'restore by status: taken PIN is cleared');
 -- Свободный ПИН при возврате остаётся.
 update public.user_venue_roles set fired_at=now(),terminal_pin='5190' where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 update public.user_venue_roles set fired_at=null where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh');
 perform pg_temp.ok((select terminal_pin='5190' from public.user_venue_roles where user_id=pg_temp.id('ux') and venue_id=pg_temp.id('vh')),
  'restore with a free PIN keeps it');
 raise notice 'PASS: restore re-checks PIN';
end $$;

rollback;
