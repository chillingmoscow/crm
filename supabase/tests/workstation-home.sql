-- Главная рабочей станции (миграция 463): набор станции, настройка блоков, данные блоков,
-- отметка «Выдал(а)». Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/workstation-home.sql
begin;
-- Действовать от имени пользователя u в сессии session (session_id из JWT GoTrue).
create function pg_temp.as_(u uuid,session uuid) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'session_id',session,'role','authenticated')::text,true),
  set_config('app.ctx_ready','0',true);
$f$;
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
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;
create function pg_temp.audits(code text) returns bigint language sql as $f$
 select count(*) from public.audit_logs where action_code=code and venue_id=pg_temp.id('vh')
$f$;

-- Реестр: набор станции ровно из 12 кодов, права на функции.
do $$declare f text;begin
 perform pg_temp.ok((select array_agg(code order by code) from public.permissions where station_only)=
  array['crm.cancel_reservation','crm.delete_reservations','crm.manage_guests','crm.manage_reservations','crm.view_guest_details','crm.view_guests',
   'crm.view_loyalty','crm.view_reservations','kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review'],
  'station set: '||(select array_agg(code order by code) from public.permissions where station_only)::text);
 perform pg_temp.ok(exists(select 1 from public.permissions where code='payroll.hand_out' and module='workstation'
  and description='Отмечать выдачу зарплаты на руки'),'payroll.hand_out in registry');
 perform pg_temp.ok(not exists(select 1 from public.permissions where code='schedule.view_all' and station_only),'schedule.view_all in station set');
 -- Переключатель «Доступ к рабочей станции» выдаёт и выдачу на руки: 463 доносит её
 -- ролям, у которых доступ уже был, — ни одной роли «1 из 2».
 perform pg_temp.ok(not exists(select 1 from public.role_permissions rp join public.permissions a on a.id=rp.permission_id
   where a.code='workstation.access' and rp.granted and not exists(
    select 1 from public.role_permissions x join public.permissions h on h.id=x.permission_id
     where x.role_id=rp.role_id and h.code='payroll.hand_out' and x.granted)),'role with workstation.access lacks payroll.hand_out');
 foreach f in array array['public.station_home_blocks(uuid)','public.station_home_set(uuid,jsonb)','public.station_home_metrics()',
  'public.station_home_shift()','public.station_home_payouts()','public.station_payout_hand_out(uuid,boolean)'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon can execute '||f);
  perform pg_temp.ok(has_function_privilege('authenticated',f,'execute'),'authenticated cannot execute '||f);
 end loop;
 perform pg_temp.ok(not has_function_privilege('anon','public.station_home_metrics()','execute'),'anon: station_home_metrics');
 perform pg_temp.ok(not has_function_privilege('authenticated','private.ws_home_venue()','execute'),'ws_home_venue callable from outside');
 perform pg_temp.ok(not has_table_privilege('authenticated','private.workstation_home','select'),'workstation_home readable from outside');
 perform pg_temp.ok(exists(select 1 from pg_constraint where conrelid='public.payroll_payout_rows'::regclass and contype='f'
  and conkey=array[(select attnum from pg_attribute where attrelid='public.payroll_payout_rows'::regclass and attname='handed_out_by')]
  and confdeltype='n'),'handed_out_by FK is not on delete set null');
 raise notice 'PASS: registry';
end $$;

-- Фикстура: аккаунт seed-владельца; заведение vh, где сейчас 01:xx по местному времени
-- (рабочий день с 09:00 — значит, ещё вчерашний), и заведение vo.
--   uh — хостес vh с доступом к станции; um — управляющий vh (org.manage_venues), без доступа.
do $$
declare o uuid;a uuid;vh uuid;vo uuid;rh uuid;rm uuid;uh uuid:=gen_random_uuid();um uuid:=gen_random_uuid();
 h int;tz text;w uuid;s uuid:=gen_random_uuid();sm uuid:=gen_random_uuid();d date;begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();
 -- Сдвиг от UTC, при котором местное время сейчас — 01:xx.
 h:=(1-extract(hour from now() at time zone 'UTC')::int+48)%24;
 if h>14 then h:=h-24;end if;
 tz:=case when h>0 then 'Etc/GMT-'||h when h<0 then 'Etc/GMT+'||(-h) else 'Etc/GMT' end;
 insert into public.venues(account_id,name,type,timezone)values(a,'QA home H','restaurant',tz)returning id into vh;
 insert into public.venues(account_id,name,type)values(a,'QA home O','restaurant')returning id into vo;
 insert into public.roles(venue_id,name,code)values(vh,'QA hostess','qa_home_hostess')returning id into rh;
 insert into public.roles(venue_id,name,code)values(vh,'QA manager','qa_home_manager')returning id into rm;
 delete from public.role_permissions where role_id in(rh,rm);
 perform pg_temp.grant_perm(rh,'workstation.access');
 perform pg_temp.grant_perm(rm,'org.manage_venues');
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wsh-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,um])u;
 insert into public.profiles(id,first_name,last_name,gender,active_venue_id)values(uh,'Анна','Хостес','female',vh),(um,'Иван','Управляющий','male',vh)
  on conflict(id)do update set first_name=excluded.first_name,last_name=excluded.last_name,gender=excluded.gender,active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(uh,vh,rh,'active'),(um,vh,rm,'active');
 d:=private.crm_venue_today(vh);
 perform pg_temp.ok(d=(now() at time zone tz)::date-1,'fixture: business day of vh must be yesterday by calendar, got '||d);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)values(a,vh,'QA стойка',o,now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values
  (s,a,vh,w,uh,d),(sm,a,vh,w,um,d);
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('vh',vh),('vo',vo),('rh',rh),('rm',rm),('uh',uh),('um',um),
  ('w',w),('s',s),('sm',sm))x(k,v);
 perform set_config('test.d',d::text,true);
end $$;

-- Обычная (не станционная) сессия: блоки недоступны.
do $$begin
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.fails('select public.station_home_metrics()','Доступно только на рабочей станции');
 perform pg_temp.fails('select public.station_home_shift()','Доступно только на рабочей станции');
 perform pg_temp.fails('select public.station_home_payouts()','Доступно только на рабочей станции');
 perform pg_temp.fails('select public.station_payout_hand_out(gen_random_uuid(),true)','Доступно только на рабочей станции');
 perform pg_temp.as_(pg_temp.id('um'),gen_random_uuid());
 perform pg_temp.fails('select public.station_home_metrics()','Доступно только на рабочей станции');
 perform pg_temp.fails('select public.station_payout_hand_out(gen_random_uuid(),true)','Доступно только на рабочей станции');
 raise notice 'PASS: off station';
end $$;

-- Настройка блоков.
do $$declare r jsonb;n bigint;
 blocks jsonb:='[{"block":"shift","enabled":true},{"block":"metrics","enabled":false},{"block":"payouts","enabled":true}]';begin
 -- Управляющий вне станции: пусто, пока не сохранено.
 perform pg_temp.as_(pg_temp.id('um'),gen_random_uuid());
 perform pg_temp.ok(public.station_home_blocks(pg_temp.id('vh'))='[]'::jsonb,'blocks before save: '||public.station_home_blocks(pg_temp.id('vh'))::text);
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),
  '[{"block":"tasks","enabled":true},{"block":"tasks","enabled":false}]'),'Неверный список блоков главного экрана');
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),'{"block":"news"}'),'Неверный список блоков главного экрана');
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),'[{"block":"news","enabled":true}]'),'Неверный список блоков главного экрана');
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),'[{"block":"tasks","enabled":"yes"}]'),'Неверный список блоков главного экрана');
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),'[{"enabled":true}]'),'Неверный список блоков главного экрана');
 -- Чужое заведение — нет права.
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vo'),blocks),'Нет права управлять рабочими станциями заведения');
 n:=pg_temp.audits('org.workstation.home_changed');
 r:=public.station_home_set(pg_temp.id('vh'),blocks);
 perform pg_temp.ok(r=blocks,'set returns: '||r::text);
 perform pg_temp.ok(public.station_home_blocks(pg_temp.id('vh'))=blocks,'blocks after save');
 perform pg_temp.ok(pg_temp.audits('org.workstation.home_changed')=n+1,'home_changed not logged');
 perform pg_temp.ok((select details->'blocks' from public.audit_logs where action_code='org.workstation.home_changed' and venue_id=pg_temp.id('vh')
  order by created_at desc limit 1)=blocks,'home_changed details');
 perform public.station_home_set(pg_temp.id('vh'),blocks);
 perform pg_temp.ok(pg_temp.audits('org.workstation.home_changed')=n+1,'same list logged again');
 -- Хостес вне станции — не управляющий.
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.fails(format('select public.station_home_blocks(%L)',pg_temp.id('vh')),'Нет права управлять рабочими станциями заведения');
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),blocks),'Нет права управлять рабочими станциями заведения');
 -- В сессии станции: читать можно (заведение — станции), менять нельзя даже управляющему.
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(public.station_home_blocks()=blocks,'station reads blocks: '||public.station_home_blocks()::text);
 perform pg_temp.ok(public.station_home_blocks(pg_temp.id('vo'))=blocks,'station ignores p_venue');
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),'[]'),'Нет права управлять рабочими станциями заведения');
 perform pg_temp.as_(pg_temp.id('um'),pg_temp.id('sm'));
 perform pg_temp.fails(format('select public.station_home_set(%L,%L::jsonb)',pg_temp.id('vh'),'[]'),'Нет права управлять рабочими станциями заведения');
 raise notice 'PASS: home blocks';
end $$;

-- Показатели дня.
do $$declare r jsonb;begin
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 r:=public.station_home_metrics();
 perform pg_temp.ok(r->>'businessDate'=pg_temp.d()::text,'metrics businessDate: '||r::text);
 perform pg_temp.ok(r->'today'='null'::jsonb and r->'lastWeek'='null'::jsonb,'metrics without sales_days: '||r::text);
 insert into public.sales_days(account_id,venue_id,business_date,status,calculated,overrides)
  values(pg_temp.id('a'),pg_temp.id('vh'),pg_temp.d(),'preliminary',
         '{"turnover":100,"checks":7,"tips":10,"deposits":3,"hookah":40,"taxi":2,"tips_total":12}','{"taxi":1}'),
        (pg_temp.id('a'),pg_temp.id('vh'),pg_temp.d()-7,'complete','{"turnover":90,"bar":50}','{"tips":5,"parking":1}'),
        (pg_temp.id('a'),pg_temp.id('vo'),pg_temp.d(),'complete','{"revenue":1}','{}');
 r:=public.station_home_metrics();
 perform pg_temp.ok(r->'today'='{"status":"preliminary","calculated":{"turnover":100,"checks":7,"tips":10,"deposits":3},"overrides":{}}'::jsonb,'metrics today: '||r::text);
 perform pg_temp.ok(r->'lastWeek'='{"status":"complete","calculated":{"turnover":90},"overrides":{"tips":5}}'::jsonb,'metrics lastWeek: '||r::text);
 raise notice 'PASS: metrics';
end $$;

-- Смена сейчас: рабочий день D, сейчас D+1 01:xx.
do $$declare c record;d date:=pg_temp.d();late uuid;prev uuid;draft uuid;other uuid;noon uuid;r jsonb;
 eu uuid;ec uuid;pm uuid;casual uuid;begin
 select * into c from private.crm_hall_clock(pg_temp.id('vh'));
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),pg_temp.id('uh'),pg_temp.id('rh'),'QA вечер',(d::timestamp+interval '22 hours') at time zone c.tz,(d::timestamp+interval '28 hours') at time zone c.tz,true)
  returning id into late;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),pg_temp.id('uh'),pg_temp.id('rh'),'QA вчера',((d-1)::timestamp+interval '22 hours') at time zone c.tz,((d-1)::timestamp+interval '28 hours') at time zone c.tz,true)
  returning id into prev;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),pg_temp.id('um'),pg_temp.id('rm'),'QA черновик',(d::timestamp+interval '12 hours') at time zone c.tz,(d::timestamp+interval '18 hours') at time zone c.tz,false)
  returning id into draft;
 insert into public.schedule_shifts(venue_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vo'),'QA другое заведение',(d::timestamp+interval '12 hours') at time zone 'Europe/Moscow',(d::timestamp+interval '18 hours') at time zone 'Europe/Moscow',true)
  returning id into other;
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),pg_temp.id('um'),pg_temp.id('rm'),'QA день',(d::timestamp+interval '12 hours') at time zone c.tz,(d::timestamp+interval '18 hours') at time zone c.tz,true)
  returning id into noon;
 -- Отметки табеля: у вечерней смены — подтверждённый приход (и более ранняя «missing», которая
 -- не считается), у дневной — только «missing».
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,shift_id,status)values
  (pg_temp.id('a'),pg_temp.id('vh'),d,990001,(d::timestamp+interval '22 hours 7 minutes') at time zone c.tz,late,'confirmed'),
  (pg_temp.id('a'),pg_temp.id('vh'),d,990002,(d::timestamp+interval '21 hours') at time zone c.tz,late,'missing'),
  (pg_temp.id('a'),pg_temp.id('vh'),d,990003,(d::timestamp+interval '12 hours') at time zone c.tz,noon,'missing');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 r:=public.station_home_shift();
 perform pg_temp.ok(jsonb_array_length(r)=2,'shift rows: '||r::text);
 perform pg_temp.ok((r->0->>'shiftId')::uuid=noon and (r->1->>'shiftId')::uuid=late,'shift order / late shift of business day D not shown: '||r::text);
 perform pg_temp.ok(r->0->'arrivedAt'='null'::jsonb,'arrivedAt from a missing mark: '||r::text);
 perform pg_temp.ok(r->1->>'name'='Анна Хостес' and r->1->>'role'='QA hostess' and r->1->>'gender'='female'
  and (r->1->>'userId')::uuid=pg_temp.id('uh') and r->1->'casualId'='null'::jsonb,'shift row: '||r::text);
 perform pg_temp.ok((r->1->>'arrivedAt')::timestamptz=(d::timestamp+interval '22 hours 7 minutes') at time zone c.tz,'arrivedAt of confirmed mark: '||r::text);
 -- Отметки, которые сверка не связала со сменой (shift_id null): засчитываются по сотруднику,
 -- только за тот же рабочий день. Карточка Quick Resto управляющего um — eu; разовый
 -- сотрудник ec со своей сменой casual (payroll_employee_id).
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)
  values(pg_temp.id('a'),pg_temp.id('vh'),'QA управляющий','Управляющий',pg_temp.id('um'))returning id into eu;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual)
  values(pg_temp.id('a'),pg_temp.id('vh'),'QA разовый','Раннер',true)returning id into ec;
 insert into public.payroll_models(account_id,venue_id,name,role_name,basis)
  values(pg_temp.id('a'),pg_temp.id('vh'),'QA разовая модель','Раннер','none')returning id into pm;
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),ec,pm,'QA разовая',(d::timestamp+interval '14 hours') at time zone c.tz,(d::timestamp+interval '20 hours') at time zone c.tz,true)
  returning id into casual;
 -- Не считаются: отметка eu прошлого дня без смены, отметка eu, связанная с другой сменой, и
 -- несвязанная отметка eu, закончившаяся до начала дневной смены (приход на другую смену).
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,ends_at,employee_id,shift_id,status)values
  (pg_temp.id('a'),pg_temp.id('vh'),d,990008,(d::timestamp+interval '8 hours') at time zone c.tz,(d::timestamp+interval '11 hours') at time zone c.tz,eu,null,'confirmed'),
  (pg_temp.id('a'),pg_temp.id('vh'),d-1,990004,((d-1)::timestamp+interval '11 hours') at time zone c.tz,((d-1)::timestamp+interval '19 hours') at time zone c.tz,eu,null,'unplanned'),
  (pg_temp.id('a'),pg_temp.id('vh'),d,990005,(d::timestamp+interval '9 hours') at time zone c.tz,(d::timestamp+interval '10 hours') at time zone c.tz,eu,prev,'deviation');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select x->'arrivedAt' from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=noon)='null'::jsonb,
  'arrivedAt from a mark of another day / another shift: '||r::text);
 perform pg_temp.ok((select x->'arrivedAt' from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=casual)='null'::jsonb,
  'casual arrivedAt without marks: '||r::text);
 -- Считаются: приход eu задолго до дневной смены (unplanned, не связан) и отметка ec без смены.
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,ends_at,employee_id,shift_id,status)values
  (pg_temp.id('a'),pg_temp.id('vh'),d,990006,(d::timestamp+interval '10 hours 40 minutes') at time zone c.tz,(d::timestamp+interval '18 hours') at time zone c.tz,eu,null,'unplanned'),
  (pg_temp.id('a'),pg_temp.id('vh'),d,990007,(d::timestamp+interval '13 hours 55 minutes') at time zone c.tz,null,ec,null,'open');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=noon)
  =(d::timestamp+interval '10 hours 40 minutes') at time zone c.tz,'arrivedAt of an unlinked mark by local_user_id: '||r::text);
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=casual)
  =(d::timestamp+interval '13 hours 55 minutes') at time zone c.tz,'arrivedAt of an unlinked mark by payroll_employee_id: '||r::text);
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=late)
  =(d::timestamp+interval '22 hours 7 minutes') at time zone c.tz,'late arrivedAt changed: '||r::text);
 raise notice 'PASS: shift';
end $$;

-- Смена сейчас: отметки «Отметить приход» (471) видны сразу, без загрузки дня в табель.
do $$declare c record;d date:=pg_temp.d();r jsonb;late uuid;eh uuid;ek uuid;pm uuid;kshift uuid;kearly uuid;begin
 select * into c from private.crm_hall_clock(pg_temp.id('vh'));
 select id into late from public.schedule_shifts where venue_id=pg_temp.id('vh') and title='QA вечер';
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)
  values(pg_temp.id('a'),pg_temp.id('vh'),'QA хостес','Хостес',pg_temp.id('uh'))returning id into eh;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual)
  values(pg_temp.id('a'),pg_temp.id('vh'),'QA подменный','Раннер',true)returning id into ek;
 insert into public.payroll_models(account_id,venue_id,name,role_name,basis)
  values(pg_temp.id('a'),pg_temp.id('vh'),'QA модель подменного','Раннер','none')returning id into pm;
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),ek,pm,'QA подменный утро',(d::timestamp+interval '9 hours') at time zone c.tz,(d::timestamp+interval '11 hours') at time zone c.tz,true)
  returning id into kearly;
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)values
  (pg_temp.id('vh'),ek,pm,'QA подменный вечер',(d::timestamp+interval '19 hours') at time zone c.tz,(d::timestamp+interval '23 hours') at time zone c.tz,true)
  returning id into kshift;
 -- Не считаются для вечерней смены подменного (19:00): отметка без смены прошлого рабочего дня,
 -- отметка, привязанная к его утренней смене, и отметка без смены в 10:30 — две смены в день,
 -- утренняя (до 11:00) ещё идёт: она — приход на утреннюю.
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id)values
  (pg_temp.id('a'),pg_temp.id('vh'),d-1,ek,null,((d-1)::timestamp+interval '18 hours') at time zone c.tz,pg_temp.id('w')),
  (pg_temp.id('a'),pg_temp.id('vh'),d,ek,kearly,(d::timestamp+interval '8 hours 58 minutes') at time zone c.tz,pg_temp.id('w')),
  (pg_temp.id('a'),pg_temp.id('vh'),d,ek,null,(d::timestamp+interval '10 hours 30 minutes') at time zone c.tz,pg_temp.id('w'));
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select x->'arrivedAt' from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=kshift)='null'::jsonb,
  'station mark of another day / another shift counted: '||r::text);
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=kearly)
  =(d::timestamp+interval '8 hours 58 minutes') at time zone c.tz,'station mark linked to shift: '||r::text);
 -- Считаются: отметка без смены того же дня по сотруднику смены (подменный — payroll_employee_id)
 -- и отметка, привязанная к вечерней смене хостес раньше прихода из табеля (берётся самая ранняя).
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id,created_by)values
  (pg_temp.id('a'),pg_temp.id('vh'),d,ek,null,(d::timestamp+interval '18 hours 50 minutes') at time zone c.tz,pg_temp.id('w'),null),
  (pg_temp.id('a'),pg_temp.id('vh'),d,eh,late,(d::timestamp+interval '22 hours 3 minutes') at time zone c.tz,pg_temp.id('w'),pg_temp.id('uh'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=kshift)
  =(d::timestamp+interval '18 hours 50 minutes') at time zone c.tz,'shiftless station mark by payroll_employee_id: '||r::text);
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=late)
  =(d::timestamp+interval '22 hours 3 minutes') at time zone c.tz,'earliest of attendance and station mark: '||r::text);
 -- Отметка без смены хостес (по local_user_id) засчитывается её смене (22:00), если пришла до
 -- конца смены, как бы рано (решение 01.12.2026: нижней границы нет); привязанная к смене
 -- отметка прошлого рабочего дня (смену передвинули) — нет.
 delete from public.payroll_station_marks where employee_id=eh;
 delete from public.payroll_attendance where shift_id=late;
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id,created_by)values
  (pg_temp.id('a'),pg_temp.id('vh'),d-1,eh,late,((d-1)::timestamp+interval '22 hours') at time zone c.tz,pg_temp.id('w'),pg_temp.id('uh'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select x->'arrivedAt' from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=late)='null'::jsonb,
  'mark of another day counted: '||r::text);
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,ends_at,employee_id,shift_id,status)values
  (pg_temp.id('a'),pg_temp.id('vh'),d,990009,(d::timestamp+interval '12 hours 5 minutes') at time zone c.tz,null,eh,null,'unplanned');
 r:=public.station_home_shift();
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=late)
  =(d::timestamp+interval '12 hours 5 minutes') at time zone c.tz,'unlinked attendance row long before the shift: '||r::text);
 insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,marked_at,station_id,created_by)values
  (pg_temp.id('a'),pg_temp.id('vh'),d,eh,null,(d::timestamp+interval '12 hours') at time zone c.tz,pg_temp.id('w'),pg_temp.id('uh'));
 r:=public.station_home_shift();
 perform pg_temp.ok((select (x->>'arrivedAt')::timestamptz from jsonb_array_elements(r)x where (x->>'shiftId')::uuid=late)
  =(d::timestamp+interval '12 hours') at time zone c.tz,'shiftless station mark 10 h before the shift: '||r::text);
 raise notice 'PASS: shift station marks';
end $$;

-- Выплаты сегодня и отметка «Выдал(а)».
do $$
declare a uuid:=pg_temp.id('a');vh uuid:=pg_temp.id('vh');vo uuid:=pg_temp.id('vo');d date:=pg_temp.d();m date:=date_trunc('month',pg_temp.d())::date;
 e1 uuid;e2 uuid;e3 uuid;e4 uuid;e5 uuid;pm uuid;pt uuid;pd uuid;po uuid;
 r_issued uuid;r_planned uuid;r_day uuid;r_transfer uuid;r_other uuid;r_draft uuid;r_partial uuid;
 pay_before bigint;rows_before jsonb;r jsonb;n_on bigint;n_off bigint;begin
 insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id)values(vh,a,m,1),(vo,a,m,2);
 insert into public.payroll_payout_settings(account_id,venue_id)values(a,vh),(a,vo);
 insert into public.payroll_employees(account_id,venue_id,name,role_name)values(a,vh,'Борис','Официант')returning id into e1;
 insert into public.payroll_employees(account_id,venue_id,name,role_name)values(a,vh,'Вера','Бармен')returning id into e2;
 insert into public.payroll_employees(account_id,venue_id,name,role_name)values(a,vh,'Глеб','Повар')returning id into e3;
 insert into public.payroll_employees(account_id,venue_id,name,role_name)values(a,vh,'Дина','Хостес')returning id into e4;
 insert into public.payroll_employees(account_id,venue_id,name,role_name)values(a,vo,'Егор','Официант')returning id into e5;
 insert into public.payroll_payout_plans(account_id,venue_id,schedule,month,payout_no,window_from,window_to,state)
  values(a,vh,'main',m,1,d,d,'approved')returning id into pm;
 insert into public.payroll_payout_plans(account_id,venue_id,schedule,month,payout_no,window_from,window_to,state)
  values(a,vh,'transfer',m,1,d,d,'approved')returning id into pt;
 insert into public.payroll_payout_plans(account_id,venue_id,schedule,month,payout_no,window_from,window_to,state)
  values(a,vh,'main',m,2,d,d,'draft')returning id into pd;
 insert into public.payroll_payout_plans(account_id,venue_id,schedule,month,payout_no,window_from,window_to,state)
  values(a,vo,'main',m,1,d,d,'approved')returning id into po;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vh,pm,e1,d,1000,1000,'issued')returning id into r_issued;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vh,pm,e2,d,2000,0,'planned')returning id into r_planned;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vh,pm,e3,d-1,3000,3000,'issued')returning id into r_day;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vh,pm,e4,d,4000,1500,'partial')returning id into r_partial;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vh,pt,e1,d,500,500,'issued')returning id into r_transfer;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vh,pd,e1,d,700,700,'issued')returning id into r_draft;
 insert into public.payroll_payout_rows(account_id,venue_id,plan_id,employee_id,pay_date,amount,issued,state)
  values(a,vo,po,e5,d,900,900,'issued')returning id into r_other;
 select count(*) into pay_before from public.payroll_payments where venue_id in(vh,vo);
 select jsonb_agg(jsonb_build_array(id,state,issued,amount) order by id) into rows_before from public.payroll_payout_rows where venue_id in(vh,vo);

 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(public.has_permission('payroll.hand_out'),'hostess on station lacks payroll.hand_out');
 r:=public.station_home_payouts();
 perform pg_temp.ok((select array_agg((x->>'rowId')::uuid) from jsonb_array_elements(r)x)=array[r_issued,r_planned,r_partial],'payout rows: '||r::text);
 perform pg_temp.ok(r->0->>'name'='Борис' and (r->0->>'amount')::numeric=1000 and (r->0->>'issued')::numeric=1000 and r->0->>'state'='issued'
  and (r->0->>'planId')::uuid=pm and (r->0->>'employeeId')::uuid=e1 and r->0->'handedOutAt'='null'::jsonb and r->0->'handedOutByName'='null'::jsonb,'payout row shape: '||(r->0)::text);

 n_on:=pg_temp.audits('payroll.payout_plan.handed_out');n_off:=pg_temp.audits('payroll.payout_plan.hand_out_cancelled');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,true)',r_planned),'Эта выплата ещё не выдана');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,true)',r_day),'Эта выплата не относится к сегодняшней смене');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,true)',r_transfer),'Эта выплата не относится к сегодняшней смене');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,true)',r_draft),'Эта выплата не относится к сегодняшней смене');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,true)',r_other),'Эта выплата не относится к сегодняшней смене');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,false)',r_other),'Эта выплата не относится к сегодняшней смене');
 perform pg_temp.ok(not exists(select 1 from public.payroll_payout_rows where venue_id in(vh,vo) and handed_out_at is not null),'refused rows marked');
 perform pg_temp.ok(pg_temp.audits('payroll.payout_plan.handed_out')=n_on,'refusal logged');

 r:=public.station_payout_hand_out(r_issued,true);
 perform pg_temp.ok((r->>'rowId')::uuid=r_issued and r->>'handedOutAt' is not null and r->>'handedOutByName'='Анна Хостес','hand_out result: '||r::text);
 perform pg_temp.ok(exists(select 1 from public.payroll_payout_rows where id=r_issued and handed_out_at=now() and handed_out_by=pg_temp.id('uh')),'hand_out not stored');
 perform pg_temp.ok(pg_temp.audits('payroll.payout_plan.handed_out')=n_on+1,'handed_out not logged once');
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='payroll.payout_plan.handed_out' and venue_id=vh
  and entity_type='payroll_payout_plan' and entity_id=pm and user_id=pg_temp.id('uh') and details->>'rowId'=r_issued::text
  and details->>'employeeId'=e1::text and details->>'name'='Борис' and (details->>'amount')::numeric=1000),'handed_out audit row');
 -- Повтор — без изменений и без журнала.
 perform public.station_payout_hand_out(r_issued,true);
 perform pg_temp.ok(pg_temp.audits('payroll.payout_plan.handed_out')=n_on+1,'repeated hand_out logged');
 -- Частично выданную тоже можно отметить.
 perform public.station_payout_hand_out(r_partial,true);
 perform pg_temp.ok(pg_temp.audits('payroll.payout_plan.handed_out')=n_on+2,'partial hand_out not logged');
 -- Снятие отметки.
 r:=public.station_payout_hand_out(r_issued,false);
 perform pg_temp.ok(r->'handedOutAt'='null'::jsonb and r->'handedOutByName'='null'::jsonb,'cancel result: '||r::text);
 perform pg_temp.ok(exists(select 1 from public.payroll_payout_rows where id=r_issued and handed_out_at is null and handed_out_by is null),'cancel not stored');
 perform pg_temp.ok(pg_temp.audits('payroll.payout_plan.hand_out_cancelled')=n_off+1,'hand_out_cancelled not logged');
 perform public.station_payout_hand_out(r_issued,false);
 perform pg_temp.ok(pg_temp.audits('payroll.payout_plan.hand_out_cancelled')=n_off+1,'repeated cancel logged');
 -- Деньги, состояние и суммы не тронуты.
 perform pg_temp.ok((select count(*) from public.payroll_payments where venue_id in(vh,vo))=pay_before,'payroll_payments changed');
 perform pg_temp.ok((select jsonb_agg(jsonb_build_array(id,state,issued,amount) order by id) from public.payroll_payout_rows where venue_id in(vh,vo))=rows_before,'payout rows state/issued changed');

 -- Вошедший без доступа к станции — отказ раньше проверки права.
 perform pg_temp.as_(pg_temp.id('um'),pg_temp.id('sm'));
 perform pg_temp.fails('select public.station_home_payouts()','Нет доступа к рабочей станции');
 -- Право выдачи не в наборе станции: у хостес с доступом его нет — отказ по праву. Пока право
 -- в наборе, эта ветка недостижима; моделируем снятием из набора (откатывается).
 update public.permissions set station_only=false where code='payroll.hand_out';
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.fails('select public.station_home_payouts()','Нет права отмечать выдачу зарплаты');
 perform pg_temp.fails(format('select public.station_payout_hand_out(%L,true)',r_issued),'Нет права отмечать выдачу зарплаты');
 update public.permissions set station_only=true where code='payroll.hand_out';
 raise notice 'PASS: payouts';
end $$;
rollback;
