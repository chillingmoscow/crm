-- Отметки рабочей станции в табеле и переход с Quick Resto (миграция 468). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/payroll-workstation-source.sql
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
-- Время рабочего дня D (20.11.2026, Москва): D + часы.
create function pg_temp.at(hours numeric) returns timestamptz language sql as $f$
 select ('2026-11-20'::timestamp+make_interval(secs=>hours*3600)) at time zone 'Europe/Moscow'
$f$;

-- Фикстура. Заведения: vw — со станцией, vn — без станции, vr — станция отозвана.
--   В vw: ew — сотрудник (по умолчанию Quick Resto), es — сотрудник с правилом «по графику»,
--   ez — сотрудник без отметки, ec — подменный без отметки, ek — подменный без кода Quick Resto
--   с отметкой станции. В vn — en, в vr — er.
do $$
declare o uuid;a uuid;vw uuid;vn uuid;vr uuid;r uuid;
 uw uuid:=gen_random_uuid();us uuid:=gen_random_uuid();uz uuid:=gen_random_uuid();un uuid:=gen_random_uuid();ur uuid:=gen_random_uuid();
 ew uuid;es uuid;ez uuid;ec uuid;ek uuid;en uuid;er uuid;w uuid;pm uuid;s1 uuid;s2 uuid;s3 uuid;s4 uuid;begin
 select id into o from auth.users where email='owner@test.com';
 if o is null then raise exception 'Требуется локальный тестовый владелец';end if;
 perform set_config('request.jwt.claim.sub',o::text,true),set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name,type,timezone)values(a,'QA ws source W','restaurant','Europe/Moscow')returning id into vw;
 insert into public.venues(account_id,name,type,timezone)values(a,'QA ws source N','restaurant','Europe/Moscow')returning id into vn;
 insert into public.venues(account_id,name,type,timezone)values(a,'QA ws source R','restaurant','Europe/Moscow')returning id into vr;
 insert into public.roles(venue_id,name,code)values(vw,'QA ws staff','qa_ws_source')returning id into r;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wssrc-'||u||'@qa.invalid','{}','{}',now(),now() from unnest(array[uw,us,uz,un,ur])u;
 insert into public.profiles(id,first_name,last_name)values(uw,'Иван','Опоздавший'),(us,'Сергей','Графиковый'),
  (uz,'Захар','Безотметки'),(un,'Нина','Безстанции'),(ur,'Роман','Отозванный')
  on conflict(id)do update set first_name=excluded.first_name;
 insert into public.sales_settings(venue_id,account_id,enabled,timezone,day_start_hour)
  select v,a,false,'Europe/Moscow',6 from unnest(array[vw,vn,vr])v
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=6;
 insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id)
  select v,a,'2026-11-01',990468 from unnest(array[vw,vn,vr])v;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id,quickresto_id)values(a,vw,'Иван Опоздавший','Официант',uw,946801)returning id into ew;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,vw,'Сергей Графиковый','Официант',us)returning id into es;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,vw,'Захар Безотметки','Официант',uz)returning id into ez;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_id)values(a,vw,'Сергей Подменный','Раннер',true,946802)returning id into ec;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual)values(a,vw,'Кирилл Подменный','Раннер',true)returning id into ek;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,vn,'Нина Безстанции','Официант',un)returning id into en;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,vr,'Роман Отозванный','Официант',ur)returning id into er;
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason)
  values(a,vw,es,'schedule','2026-11-01','QA по графику');
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(a,vw,'QA стойка W',o,now(),repeat('a',64),now())returning id into w;
 insert into private.workstations(account_id,venue_id,name,status,approved_by,approved_at,key_hash,key_rotated_at)
  values(a,vr,'QA стойка R','revoked',o,now(),repeat('b',64),now());
 insert into public.payroll_models(account_id,venue_id,name,role_name,basis)values(a,vw,'QA разовая модель','Раннер','none')returning id into pm;
 -- Смены рабочего дня D, 19:00–02:00.
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)
  values(vw,uw,r,'QA ew',pg_temp.at(19),pg_temp.at(26),true)returning id into s1;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)
  values(vw,uz,r,'QA ez',pg_temp.at(19),pg_temp.at(26),true)returning id into s2;
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)
  values(vw,ec,pm,'QA ec',pg_temp.at(19),pg_temp.at(26),true)returning id into s3;
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)
  values(vw,ek,pm,'QA ek',pg_temp.at(19),pg_temp.at(26),true)returning id into s4;
 insert into public.payroll_discipline_settings(venue_id,account_id)values(vw,a)on conflict(venue_id)do nothing;
 update public.payroll_discipline_settings set enabled=true,valid_from='2026-11-01',late_enabled=true,late_grace=5,late_step=10,
  late_amount=100,late_max=1000,late_tiers='[]',late_bonus=false,missing_enabled=true,missing_amount=500,
  missing_mark_strict_from='2026-11-01 00:00+03',unclosed_enabled=false where venue_id=vw;
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('vw',vw),('vn',vn),('vr',vr),('w',w),
  ('ew',ew),('es',es),('ez',ez),('ec',ec),('ek',ek),('en',en),('er',er),('s1',s1),('s2',s2),('s3',s3),('s4',s4))x(k,v);
end $$;

-- Переход: дата и правила — только у заведения с действующей станцией.
do $$declare n int;begin
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ew'),'2026-11-20')='quickresto','before transition: quickresto');
 n:=private.payroll_switch_to_station_marks('2026-11-15');
 perform pg_temp.ok((select station_marks_from from public.payroll_settings where venue_id=pg_temp.id('vw'))='2026-11-15','vw transition date');
 perform pg_temp.ok((select station_marks_from from public.payroll_settings where venue_id=pg_temp.id('vn')) is null,'vn has no station');
 perform pg_temp.ok((select station_marks_from from public.payroll_settings where venue_id=pg_temp.id('vr')) is null,'vr station revoked');
 perform pg_temp.ok((select count(*) from public.payroll_attendance_rules where employee_id=pg_temp.id('ew') and source='workstation'
  and valid_from='2026-11-15' and created_by is null and reason='Переход на отметки рабочей станции')=1,'ew switched');
 perform pg_temp.ok((select count(*) from public.payroll_attendance_rules where employee_id in(pg_temp.id('ez'),pg_temp.id('ec'),pg_temp.id('ek'))
  and source='workstation')=3,'ez, ec, ek switched');
 perform pg_temp.ok(not exists(select 1 from public.payroll_attendance_rules where employee_id in(pg_temp.id('es'),pg_temp.id('en'),pg_temp.id('er'))
  and source='workstation'),'schedule source and venues without station stay');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('es'),'2026-11-20')='schedule','es keeps schedule');
 perform pg_temp.ok(private.payroll_switch_to_station_marks('2026-11-16')=0,'second transition is a no-op');
 -- Без своего правила: после даты перехода — станция, до неё — Quick Resto; без станции — Quick Resto.
 delete from public.payroll_attendance_rules where employee_id=pg_temp.id('ez');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ez'),'2026-11-15')='workstation','default after transition');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ez'),'2026-11-14')='quickresto','default before transition');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('en'),'2026-11-20')='quickresto','default without station');
 raise notice 'PASS: transition';
end $$;

-- Загрузка дня D с отметками станции.
do $$declare m1 public.payroll_station_marks;m4 public.payroll_station_marks;lease uuid:=gen_random_uuid();
 s3 public.schedule_shifts;row public.payroll_attendance;x public.payroll_adjustments;begin
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id)
  values(pg_temp.id('a'),pg_temp.id('vw'),'2026-11-20',pg_temp.id('ew'),pg_temp.id('s1'),pg_temp.at(19.2),pg_temp.id('w'))returning * into m1;
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id)
  values(pg_temp.id('a'),pg_temp.id('vw'),'2026-11-20',pg_temp.id('ek'),pg_temp.id('s4'),pg_temp.at(19.2),pg_temp.id('w'))returning * into m4;
 perform pg_temp.ok(m1.fact_id>=9000000000000001,'station fact id range');
 -- Отметка Quick Resto, загруженная раньше (до правила): после перехода не учитывается.
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,employee_id,starts_at,ends_at,shift_id,role_name,status)
  values(pg_temp.id('a'),pg_temp.id('vw'),'2026-11-20',946899,pg_temp.id('ew'),pg_temp.at(19),pg_temp.at(26),pg_temp.id('s1'),'Официант','confirmed');
 select * into s3 from public.schedule_shifts where id=pg_temp.id('s3');
 insert into public.payroll_source_days(account_id,venue_id,business_date,state,lease_token)
  values(pg_temp.id('a'),pg_temp.id('vw'),'2026-11-20','loading',lease)
  on conflict(venue_id,business_date)do update set state='loading',lease_token=excluded.lease_token;
 -- Строку станции без отметки табель не принимает.
 perform pg_temp.fails(format($q$select public.payroll_commit_day(%L::jsonb)$q$,jsonb_build_object('account_id',pg_temp.id('a'),
  'venue_id',pg_temp.id('vw'),'date','2026-11-20','lease_token',lease,'accruals','[]'::jsonb,'cashbox','[]'::jsonb,
  'source',jsonb_build_object('shift_attendance','{}'::jsonb),'attendance',jsonb_build_array(jsonb_build_object(
   'external_id',m1.fact_id,'employee_id',pg_temp.id('ew'),'starts_at',pg_temp.at(19),'ends_at',pg_temp.at(26),
   'shift_id',pg_temp.id('s1'),'role_name','Официант','status','confirmed')))),'Отметка рабочей станции изменилась');
 perform public.payroll_commit_day(jsonb_build_object('account_id',pg_temp.id('a'),'venue_id',pg_temp.id('vw'),'date','2026-11-20',
  'lease_token',lease,'accruals','[]'::jsonb,'cashbox','[]'::jsonb,'source',jsonb_build_object('shift_attendance','{}'::jsonb),
  'attendance',jsonb_build_array(
   jsonb_build_object('external_id',m1.fact_id,'employee_id',pg_temp.id('ew'),'starts_at',m1.marked_at,'ends_at',pg_temp.at(26),
    'shift_id',pg_temp.id('s1'),'role_name','Официант','status','confirmed'),
   jsonb_build_object('external_id',m4.fact_id,'employee_id',pg_temp.id('ek'),'starts_at',m4.marked_at,'ends_at',pg_temp.at(26),
    'shift_id',pg_temp.id('s4'),'role_name','Раннер','status','confirmed'),
   -- Подменный без отметки — по графику.
   jsonb_build_object('external_id',s3.payroll_fact_id,'employee_id',pg_temp.id('ec'),'starts_at',s3.starts_at,'ends_at',s3.ends_at,
    'shift_id',s3.id,'role_name','Раннер','status','confirmed'))));
 select * into row from public.payroll_attendance where external_id=m1.fact_id and venue_id=pg_temp.id('vw');
 perform pg_temp.ok(row.status='confirmed' and row.issue is null and row.source='workstation','station row kept: '||to_jsonb(row)::text);
 select * into row from public.payroll_attendance where external_id=946899 and venue_id=pg_temp.id('vw');
 perform pg_temp.ok(row.status='ignored' and row.issue='Приход учитывается по отметкам рабочей станции' and row.source='quickresto',
  'quickresto row of a station employee: '||to_jsonb(row)::text);
 perform pg_temp.ok(not exists(select 1 from public.payroll_attendance where venue_id=pg_temp.id('vw') and issue='Отметка удалена в Quick Resto'),
  'nothing marked deleted in Quick Resto');
 -- Опоздание 12 минут по отметке станции — штраф по настройкам: ceil(12/10)·100.
 select * into x from public.payroll_adjustments where venue_id=pg_temp.id('vw') and automation_key=pg_temp.id('s1')||':lateness';
 perform pg_temp.ok(x.employee_id=pg_temp.id('ew') and x.kind='deduction' and x.amount=-200 and x.reason='Опоздание на 12 мин.','lateness: '||coalesce(to_jsonb(x)::text,'none'));
 select * into x from public.payroll_adjustments where venue_id=pg_temp.id('vw') and automation_key=pg_temp.id('s4')||':lateness';
 perform pg_temp.ok(x.employee_id=pg_temp.id('ek') and x.amount=-200,'casual lateness by station mark: '||coalesce(to_jsonb(x)::text,'none'));
 -- Сотрудник станции без отметки — «нет отметки» с текстом станции; подменный без отметки — ничего.
 select * into x from public.payroll_adjustments where venue_id=pg_temp.id('vw') and automation_key=pg_temp.id('s2')||':attendance';
 perform pg_temp.ok(x.employee_id=pg_temp.id('ez') and x.origin='missing_clockin' and x.reason='Нет отметки о смене на рабочей станции',
  'missing station mark: '||coalesce(to_jsonb(x)::text,'none'));
 perform pg_temp.ok(not exists(select 1 from public.payroll_adjustments where employee_id=pg_temp.id('ec')),'casual without a mark has no fine');
 perform pg_temp.ok(not exists(select 1 from public.payroll_adjustments where employee_id=pg_temp.id('ew') and origin='missing_clockin'),
  'marked employee has no missing fine');
 raise notice 'PASS: day load with station marks';
end $$;

-- Отметка станции, которую загрузка дня не передала, у сотрудника другого источника не учитывается.
do $$declare row public.payroll_attendance;begin
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason)
  values(pg_temp.id('a'),pg_temp.id('vw'),pg_temp.id('ew'),'quickresto','2026-11-20','QA обратно на кассу');
 update public.payroll_attendance set status='deviation',issue='Отметка удалена в Quick Resto'
  where venue_id=pg_temp.id('vw') and employee_id=pg_temp.id('ew') and external_id>=9000000000000001 returning * into row;
 perform pg_temp.ok(row.status='ignored' and row.issue='Приход учитывается не по рабочей станции','station row of quickresto employee: '||to_jsonb(row)::text);
 raise notice 'PASS: station row of another source';
end $$;

rollback;
