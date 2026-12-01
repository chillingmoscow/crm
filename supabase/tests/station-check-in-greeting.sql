-- «Отметить приход»: поля приветствия в ответе workstation_check_in (миграция 474). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/station-check-in-greeting.sql
begin;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.h(k text) returns text language sql as $f$ select encode(sha256(convert_to(k,'utf8')),'hex') $f$;
create function pg_temp.mark(pin text) returns jsonb language sql as $f$
 select public.workstation_check_in(pg_temp.id('w'),pg_temp.h('k'),pin,'10.4.4.4')
$f$;

-- Права не изменились: только ключ сервиса.
do $$begin
 perform pg_temp.ok(not has_function_privilege('anon','public.workstation_check_in(uuid,text,text,text)','execute')
  and not has_function_privilege('authenticated','public.workstation_check_in(uuid,text,text,text)','execute')
  and has_function_privilege('service_role','public.workstation_check_in(uuid,text,text,text)','execute'),'privileges');
 raise notice 'PASS: privileges';
end $$;

-- Фикстура: заведение, где сейчас 00:xx (рабочий день с 09:00 — ещё вчерашний), станция w.
--   ul — опоздал: смена началась 16 мин 20 с назад (ПИН 5201), должность смены «QA мастер»;
--        в профиле только photo_url — фото не отдаётся (как в «Смене сейчас», только avatar_url);
--   ut — вовремя: смена началась 29 с назад — по округлению зарплаты 0 мин (ПИН 5202), фото профиля;
--   un — без смены (ПИН 5203);
--   ec — подменный без учётной записи, смена началась 40 с назад — 1 мин (ПИН 5204), должность в зарплате.
do $$
declare o uuid;a uuid;v uuid;r uuid;w uuid;h int;tz text;
 ul uuid:=gen_random_uuid();ut uuid:=gen_random_uuid();un uuid:=gen_random_uuid();ec uuid;pm uuid;begin
 select id into o from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',o::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',o,'role','authenticated')::text,true),set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 h:=(0-extract(hour from now() at time zone 'UTC')::int+48)%24;
 if h>14 then h:=h-24;end if;
 tz:=case when h>0 then 'Etc/GMT-'||h when h<0 then 'Etc/GMT+'||(-h) else 'Etc/GMT' end;
 insert into public.venues(account_id,name,type,timezone)values(a,'QA greet','restaurant',tz)returning id into v;
 insert into public.roles(venue_id,name,code)values(v,'QA мастер','qa_greet_master')returning id into r;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wsgr-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[ul,ut,un])u;
 insert into public.profiles(id,first_name,last_name,gender,avatar_url,photo_url,active_venue_id)values
  (ul,'Кристина','Опоздавшая','female',null,'https://example.invalid/p.jpg',v),(ut,'Никита','Вовремя','male','https://example.invalid/a.jpg',null,v),
  (un,'Пётр','Безсмены','male',null,null,v)
  on conflict(id)do update set first_name=excluded.first_name,last_name=excluded.last_name,gender=excluded.gender,
   avatar_url=excluded.avatar_url,photo_url=excluded.photo_url,active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values
  (ul,v,r,'active','5201'),(ut,v,r,'active','5202'),(un,v,r,'active','5203');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values
  (a,v,'Кристина Опоздавшая','Менеджер',ul),(a,v,'Никита Вовремя','Мастер',ut),(a,v,'Пётр Безсмены','Официант',un);
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual,quickresto_pin)values
  (a,v,'Сергей Подменный','Раннер',true,'5204')returning id into ec;
 insert into public.payroll_models(account_id,venue_id,name,role_name,basis)values(a,v,'QA разовая','Раннер','none')returning id into pm;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (v,ul,r,'QA опоздание',now()-interval '16 minutes 20 seconds',now()+interval '5 hours',true),
  (v,ut,r,'QA вовремя',now()-interval '29 seconds',now()+interval '6 hours',true);
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)values
  (v,ec,pm,'QA разовая',now()-interval '40 seconds',now()+interval '4 hours',true);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(a,v,'QA стойка',o,now(),pg_temp.h('k'),now())returning id into w;
 perform set_config('test.w',w::text,true);
end $$;

do $$declare r jsonb;again jsonb;begin
 -- Опоздал: 16 полных минут, смена и должность смены, без фото.
 r:=pg_temp.mark('5201');
 perform pg_temp.ok(r->>'status'='marked','late: marked '||r::text);
 perform pg_temp.ok((r->>'lateMinutes')::int=16,'late: lateMinutes=16, got '||r::text);
 perform pg_temp.ok(r->>'roleName'='QA мастер','late: role of shift');
 perform pg_temp.ok(r->>'fullName'='Кристина Опоздавшая','late: full name');
 perform pg_temp.ok(r->'avatarUrl'='null'::jsonb,'late: photo_url is not the avatar');
 perform pg_temp.ok((r->>'shiftStartsAt')::timestamptz<now() and (r->>'shiftEndsAt')::timestamptz>now(),'late: shift times');
 perform pg_temp.ok(r->>'timezone' like 'Etc/GMT%','late: timezone');
 -- Повтор ПИНа — «уже», с теми же сменой и опозданием.
 again:=pg_temp.mark('5201');
 perform pg_temp.ok(again->>'status'='already' and (again->>'lateMinutes')::int=16 and again->>'shiftStartsAt'=r->>'shiftStartsAt',
  'already: same shift and lateness '||again::text);
 -- Вовремя: 29 с после начала — 0 минут, фото профиля.
 r:=pg_temp.mark('5202');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'lateMinutes')::int=0,'on time: lateMinutes=0 '||r::text);
 perform pg_temp.ok(r->>'avatarUrl'='https://example.invalid/a.jpg','on time: avatar');
 -- Без смены: полей смены и опоздания нет.
 r:=pg_temp.mark('5203');
 perform pg_temp.ok(r->>'status'='marked' and r->'lateMinutes'='null'::jsonb and r->'shiftStartsAt'='null'::jsonb
  and r->'roleName'='null'::jsonb,'no shift: nulls '||r::text);
 -- Подменный: имя и должность из зарплаты, 40 с — опоздание 1 мин (округление), фото нет.
 r:=pg_temp.mark('5204');
 perform pg_temp.ok(r->>'status'='marked' and (r->>'lateMinutes')::int=1 and r->>'roleName'='Раннер'
  and r->>'fullName'='Сергей Подменный' and r->'avatarUrl'='null'::jsonb,'casual '||r::text);
 raise notice 'PASS: greeting fields';
end $$;

rollback;
