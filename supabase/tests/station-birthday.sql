-- День рождения сотрудника на станции (миграция 488): признак «сегодня день рождения» в
-- отметке прихода, в «Смене сейчас» станции и строка главной. Дата рождения наружу не уходит;
-- праздник — один раз на человека в рабочий день, кто бы ни поздравил первым.
-- Всё откатывается.
-- psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/station-birthday.sql
begin;
create function pg_temp.as_(u uuid,session uuid) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'session_id',session,'role','authenticated')::text,true),
  set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.h(k text) returns text language sql as $f$ select encode(sha256(convert_to(k,'utf8')),'hex') $f$;
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;
-- В ответе нет даты рождения ни под каким ключом.
create function pg_temp.no_date(r jsonb) returns boolean language sql as $f$
 select r::text not like '%2000-%' and r::text not like '%birth_date%' and r::text not like '%birthDate%'
$f$;

-- Правило дня: месяц и день; 29 февраля в невисокосный год — 28-го.
do $$begin
 perform pg_temp.ok(private.ws_birthday_on('2000-02-29','2027-02-28'),'29.02 → 28.02 in a non-leap year');
 perform pg_temp.ok(not private.ws_birthday_on('2000-02-29','2028-02-28'),'29.02 not on 28.02 in a leap year');
 perform pg_temp.ok(private.ws_birthday_on('2000-02-29','2028-02-29'),'29.02 in a leap year');
 perform pg_temp.ok(not private.ws_birthday_on('2000-02-29','2027-03-01'),'29.02 not on 01.03');
 perform pg_temp.ok(private.ws_birthday_on('1990-12-01','2026-12-01'),'same month and day');
 perform pg_temp.ok(not private.ws_birthday_on('1990-12-02','2026-12-01'),'other day');
 perform pg_temp.ok(not private.ws_birthday_on(null,'2026-12-01'),'no birth date');
 -- Права: признак — только из функций; строка главной — пользователю, приход — ключу сервиса.
 perform pg_temp.ok(not has_function_privilege('authenticated','private.ws_birthday_on(date,date)','execute')
  and not has_function_privilege('anon','private.ws_birthday_on(date,date)','execute'),'ws_birthday_on is private');
 perform pg_temp.ok(not has_function_privilege('authenticated','private.ws_birthday_claim(uuid,uuid,date)','execute')
  and not has_table_privilege('authenticated','private.ws_birthday_greetings','select'),'greetings are private');
 perform pg_temp.ok(has_function_privilege('authenticated','public.home_shift_birthdays(uuid)','execute')
  and not has_function_privilege('anon','public.home_shift_birthdays(uuid)','execute'),'home_shift_birthdays privileges');
 perform pg_temp.ok(not has_function_privilege('authenticated','public.workstation_check_in(uuid,text,text,text)','execute')
  and not has_function_privilege('authenticated','public.workstation_check_in_self(uuid,uuid)','execute')
  and has_function_privilege('service_role','public.workstation_check_in_self(uuid,uuid)','execute'),'check-in privileges');
 raise notice 'PASS: birthday rule and privileges';
end $$;

-- Фикстура: заведение, где сейчас 00:xx (рабочий день с 09:00 — ещё вчерашний, D), станция w.
--   ub — день рождения в D (рабочая дата), смена идёт (ПИН 5301);
--   uc — день рождения сегодня по календарю, но не в рабочую дату (ПИН 5302), смена идёт;
--   ud — день рождения в D, смена идёт (ПИН 5303): сначала вход своим ПИНом, потом «Отметить приход»;
--   ue — день рождения в D, но смена только три дня назад — не на смене сегодня;
--   uh — хостес со станцией (без schedule.view_all), сессия станции s.
do $$
declare o uuid;a uuid;v uuid;r uuid;rh uuid;w uuid;h int;tz text;d date;s uuid:=gen_random_uuid();
 ub uuid:=gen_random_uuid();uc uuid:=gen_random_uuid();uh uuid:=gen_random_uuid();
 ud uuid:=gen_random_uuid();ue uuid:=gen_random_uuid();begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();
 h:=(0-extract(hour from now() at time zone 'UTC')::int+48)%24;
 if h>14 then h:=h-24;end if;
 tz:=case when h>0 then 'Etc/GMT-'||h when h<0 then 'Etc/GMT+'||(-h) else 'Etc/GMT' end;
 insert into public.venues(account_id,name,type,timezone)values(a,'QA birthday','restaurant',tz)returning id into v;
 d:=private.crm_venue_today(v);
 perform pg_temp.ok(d=(now() at time zone tz)::date-1,'fixture: business day must be yesterday by calendar, got '||d);
 insert into public.roles(venue_id,name,code)values(v,'QA бариста','qa_bday_barista')returning id into r;
 insert into public.roles(venue_id,name,code)values(v,'QA хостес','qa_bday_hostess')returning id into rh;
 delete from public.role_permissions where role_id in(r,rh);
 perform pg_temp.grant_perm(rh,'workstation.access');
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wsbd-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[ub,uc,uh,ud,ue])u;
 insert into public.profiles(id,first_name,last_name,gender,birth_date,active_venue_id)values
  (ub,'Никита','Именинник','male',make_date(2000,extract(month from d)::int,extract(day from d)::int),v),
  (uc,'Анна','Календарная','female',make_date(2000,extract(month from d+1)::int,extract(day from d+1)::int),v),
  (uh,'Ольга','Хостес','female',null,v),
  (ud,'Павел','Входящий','male',make_date(1999,extract(month from d)::int,extract(day from d)::int),v),
  (ue,'Лев','Прошлый','male',make_date(2000,extract(month from d)::int,extract(day from d)::int),v)
  on conflict(id)do update set first_name=excluded.first_name,last_name=excluded.last_name,gender=excluded.gender,
   birth_date=excluded.birth_date,active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values
  (ub,v,r,'active','5301'),(uc,v,r,'active','5302'),(uh,v,rh,'active',null),
  (ud,v,r,'active','5303'),(ue,v,r,'active','5304');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values
  (a,v,'Никита Именинник','Бариста',ub),(a,v,'Анна Календарная','Бариста',uc),
  (a,v,'Павел Входящий','Бариста',ud),(a,v,'Лев Прошлый','Бариста',ue);
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (v,ub,r,'QA именинник',now()-interval '1 minute',now()+interval '5 hours',true),
  (v,uc,r,'QA календарь',now()-interval '2 minutes',now()+interval '5 hours',true),
  (v,ud,r,'QA вход',now()-interval '4 minutes',now()+interval '5 hours',true),
  (v,ue,r,'QA прошлое',now()-interval '3 days',now()-interval '3 days'+interval '6 hours',true);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(a,v,'QA стойка',o,now(),pg_temp.h('k'),now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values(s,a,v,w,uh,d);
 perform set_config('test.'||k,x::text,true)from(values('o',o),('v',v),('w',w),('s',s),('ub',ub),('uc',uc),('uh',uh),('ud',ud),('ue',ue))t(k,x);
 perform set_config('test.d',d::text,true);
end $$;

-- «Отметить приход» первым: праздник; повтор и вход своим ПИНом после — без праздника.
do $$declare r jsonb;begin
 r:=public.workstation_check_in(pg_temp.id('w'),pg_temp.h('k'),'5301','10.5.5.5');
 perform pg_temp.ok(r->>'status'='marked' and r->'birthday'='true'::jsonb and r->'birthdayFirst'='true'::jsonb,
  'check-in on birthday: '||r::text);
 perform pg_temp.ok(pg_temp.no_date(r),'check-in leaks the birth date: '||r::text);
 r:=public.workstation_check_in(pg_temp.id('w'),pg_temp.h('k'),'5301','10.5.5.5');
 perform pg_temp.ok(r->>'status'='already' and r->'birthday'='true'::jsonb and r->'birthdayFirst'='false'::jsonb,
  'already on birthday: '||r::text);
 r:=public.workstation_check_in_self(pg_temp.id('ub'),pg_temp.id('w'));
 perform pg_temp.ok(r->'birthday'='true'::jsonb and r->'birthdayFirst'='false'::jsonb,'self after check-in: '||r::text);
 perform pg_temp.ok((select count(*) from private.ws_birthday_greetings where user_id=pg_temp.id('ub'))=1,'one greeting row for ub');
 r:=public.workstation_check_in(pg_temp.id('w'),pg_temp.h('k'),'5302','10.5.5.5');
 perform pg_temp.ok(r->>'status'='marked' and r->'birthday'='false'::jsonb and r->'birthdayFirst'='false'::jsonb,
  'calendar today is not the business day: '||r::text);
 perform pg_temp.ok(not exists(select 1 from private.ws_birthday_greetings where user_id=pg_temp.id('uc')),'no greeting for uc');
 raise notice 'PASS: workstation_check_in birthday';
end $$;

-- Вход своим ПИНом первым: праздник; второй вход и «Отметить приход» после — без праздника.
do $$declare r jsonb;begin
 r:=public.workstation_check_in_self(pg_temp.id('ud'),pg_temp.id('w'));
 perform pg_temp.ok(r->'birthday'='true'::jsonb and r->'birthdayFirst'='true'::jsonb and r->'sound'='true'::jsonb,
  'self on birthday: '||r::text);
 perform pg_temp.ok(pg_temp.no_date(r),'self leaks the birth date: '||r::text);
 r:=public.workstation_check_in_self(pg_temp.id('ud'),pg_temp.id('w'));
 perform pg_temp.ok(r->'birthday'='true'::jsonb and r->'birthdayFirst'='false'::jsonb,'second self: '||r::text);
 r:=public.workstation_check_in(pg_temp.id('w'),pg_temp.h('k'),'5303','10.5.5.5');
 perform pg_temp.ok(r->>'status' in('marked','already') and r->'birthday'='true'::jsonb and r->'birthdayFirst'='false'::jsonb,
  'check-in after self: '||r::text);
 r:=public.workstation_check_in_self(pg_temp.id('uh'),pg_temp.id('w'));
 perform pg_temp.ok(r->>'status'='skipped' and r->'birthday'='false'::jsonb,'self without payroll card: '||r::text);
 insert into private.workstation_home(venue_id,account_id,blocks,check_in_sound)
  select pg_temp.id('v'),account_id,'[]'::jsonb,false from public.venues where id=pg_temp.id('v');
 r:=public.workstation_check_in_self(pg_temp.id('uc'),pg_temp.id('w'));
 perform pg_temp.ok(r->'birthday'='false'::jsonb and r->'sound'='false'::jsonb,'self: sound off: '||r::text);
 raise notice 'PASS: workstation_check_in_self birthday';
end $$;

-- «Смена сейчас» станции: торт у именинника.
do $$declare r jsonb;begin
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select x->'birthday' from jsonb_array_elements(r)x where (x->>'userId')::uuid=pg_temp.id('ub'))='true'::jsonb,
  'station shift: birthday of ub: '||r::text);
 perform pg_temp.ok((select x->'birthday' from jsonb_array_elements(r)x where (x->>'userId')::uuid=pg_temp.id('uc'))='false'::jsonb,
  'station shift: uc is not today: '||r::text);
 perform pg_temp.ok(pg_temp.no_date(r),'station shift leaks the birth date');
 raise notice 'PASS: station_home_shift birthday';
end $$;

-- Главная: только тем, кто планирует график; день и окно — рабочий день заведения сейчас.
do $$declare r jsonb;begin
 -- Хостес в обычной сессии: без schedule.view_all — пусто.
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 r:=public.home_shift_birthdays(pg_temp.id('v'));
 perform pg_temp.ok(r='[]'::jsonb,'no schedule.view_all: '||r::text);
 -- Владелец: именинники смены этого рабочего дня; ue (смена три дня назад) — нет.
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 r:=public.home_shift_birthdays(pg_temp.id('v'));
 perform pg_temp.ok(jsonb_array_length(r)=2
  and exists(select 1 from jsonb_array_elements(r)x where (x->>'userId')::uuid=pg_temp.id('ub') and x->>'firstName'='Никита' and x->>'gender'='male')
  and exists(select 1 from jsonb_array_elements(r)x where (x->>'userId')::uuid=pg_temp.id('ud'))
  and not exists(select 1 from jsonb_array_elements(r)x where (x->>'userId')::uuid=pg_temp.id('ue')),'owner: birthday list '||r::text);
 perform pg_temp.ok(pg_temp.no_date(r),'home leaks the birth date: '||r::text);
 -- Окно и день не выбираются: функции с прежней сигнатурой нет.
 perform pg_temp.ok(not exists(select 1 from pg_proc where proname='home_shift_birthdays' and pronargs<>1),'only home_shift_birthdays(uuid)');
 -- Чужое заведение (нет права) — пусто.
 r:=public.home_shift_birthdays(gen_random_uuid());
 perform pg_temp.ok(r='[]'::jsonb,'unknown venue: '||r::text);
 raise notice 'PASS: home_shift_birthdays';
end $$;

rollback;
