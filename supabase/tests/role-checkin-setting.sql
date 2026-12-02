-- Должность «Не отмечает приход» (миграция 492). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/role-checkin-setting.sql
begin;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;

-- Фикстура: заведение со станцией с 2026-11-01; роли «Клинер» и «Официант»; клинер uc,
-- официант uw, клинер с собственным правилом «Quick Resto» uq, подменный ec.
do $$
declare o uuid;a uuid;v uuid;rc uuid;rw uuid;
 uc uuid:=gen_random_uuid();uw uuid:=gen_random_uuid();uq uuid:=gen_random_uuid();
 ec uuid;ew uuid;eq uuid;ecas uuid;begin
 select id into o from auth.users where email='owner@test.com';
 if o is null then raise exception 'Требуется локальный тестовый владелец';end if;
 perform set_config('request.jwt.claim.sub',o::text,true),set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name,type,timezone)values(a,'QA role marks','restaurant','Europe/Moscow')returning id into v;
 insert into public.roles(venue_id,name,code)values(v,'QA Клинер','qa_cleaner')returning id into rc;
 insert into public.roles(venue_id,name,code)values(v,'QA Официант','qa_waiter')returning id into rw;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','rolemarks-'||u||'@qa.invalid','{}','{}',now(),now() from unnest(array[uc,uw,uq])u;
 insert into public.profiles(id,first_name,last_name)values(uc,'Клава','Клинер'),(uw,'Олег','Официант'),(uq,'Кира','Кассовая')
  on conflict(id)do update set first_name=excluded.first_name;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(uc,v,rc,'active'),(uw,v,rw,'active'),(uq,v,rc,'active');
 insert into public.payroll_settings(venue_id,account_id,starts_on,station_marks_from,quickresto_venue_id,role_marks_from)values(v,a,'2026-11-01','2026-11-15',990469,'2026-11-20');
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,v,'Клава Клинер','Клинер',uc)returning id into ec;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,v,'Олег Официант','Официант',uw)returning id into ew;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,local_user_id)values(a,v,'Кира Кассовая','Клинер',uq)returning id into eq;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,casual)values(a,v,'Подменный','Клинер',true)returning id into ecas;
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason)
  values(a,v,eq,'quickresto','2026-11-01','QA своё правило');
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)
  select o,v,id,'active' from public.roles where code='owner' and venue_id is null on conflict(user_id,venue_id)do nothing;
 update public.profiles set active_venue_id=v where id=o;
 perform set_config('test.'||k,x::text,true)from(values('o',o),('a',a),('v',v),('rc',rc),('rw',rw),('ec',ec),('ew',ew),('eq',eq),('ecas',ecas))t(k,x);
end $$;

do $$declare t date:=private.crm_venue_today(pg_temp.id('v'));begin
 -- По умолчанию все отмечаются: станция после даты перехода.
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),t)='workstation','default: workstation');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),'2026-11-10')='quickresto','default before transition: quickresto');
 -- До role_marks_from (20.11) личные правила действуют по-старому, с него — не действуют.
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('eq'),'2026-11-10')='quickresto','own rule before role_marks_from');
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason)
  values(pg_temp.id('a'),pg_temp.id('v'),pg_temp.id('ew'),'excluded','2026-11-02','QA личное «не учитывать»');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ew'),'2026-11-10')='excluded','personal excluded before role_marks_from');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ew'),t)='workstation','personal excluded ignored after role_marks_from');
 perform pg_temp.fails(format('select public.payroll_set_attendance_source(%L,%L,%L,%L,null)',pg_temp.id('ew'),'schedule',t,'QA причина'),'задаётся должностью');
 -- Выключаем у клинера.
 perform pg_temp.ok(public.role_set_marks_attendance(pg_temp.id('rc'),false)=t,'switch off returns the start date');
 perform pg_temp.ok(public.role_set_marks_attendance(pg_temp.id('rc'),false) is null,'switch off again is a no-op');
 perform pg_temp.ok((select count(*) from public.audit_logs where action_code='role.checkin_changed' and entity_id=pg_temp.id('rc') and (details->>'marks')='false')=1,'one audit row per real change');
 perform pg_temp.ok((select count(*) from public.role_attendance_rules where role_id=pg_temp.id('rc'))=1,'one rule');
 -- С сегодняшнего дня — по графику; прошлые дни не переписываются.
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),t)='schedule','cleaner: schedule from today');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),t+5)='schedule','cleaner: schedule later');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),t-1)<>'schedule','cleaner: past day is not rewritten');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),'2026-11-10')='quickresto','cleaner: before role_marks_from unchanged');
 -- Другая должность и подменный не затронуты; личное правило после role_marks_from не действует.
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ew'),t)='workstation','waiter unaffected');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ecas'),t)='workstation','casual unaffected');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('eq'),t)='schedule','personal rule does not override the role');
 -- Версии для приложения.
 perform pg_temp.ok((select count(*) from public.payroll_role_mark_rules(pg_temp.id('v')) where marks=false)=2,'rules for the two cleaners (staff only)');
 perform pg_temp.ok((select count(*) from public.payroll_role_mark_rules(pg_temp.id('v'),pg_temp.id('ew')))=0,'no rules for the waiter');
 -- Права: настройка активного заведения, чужая/неизвестная должность отклоняется.
 perform pg_temp.fails(format('select public.role_set_marks_attendance(%L,false)',gen_random_uuid()),'Должность не найдена');
 -- Уволенный сотрудник остаётся по должности (должность — текущая user_venue_roles.role_id).
 update public.user_venue_roles set fired_at=now() where user_id=(select local_user_id from public.payroll_employees where id=pg_temp.id('ec')) and venue_id=pg_temp.id('v');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),t)='schedule','fired cleaner stays by role');
 perform pg_temp.ok((select count(*) from public.payroll_role_mark_rules(pg_temp.id('v')) where employee_id=pg_temp.id('ec'))=1,'fired cleaner rules are returned');
 -- Загрузка дня в работе: настройку менять нельзя.
 insert into public.payroll_source_days(account_id,venue_id,business_date,state)values(pg_temp.id('a'),pg_temp.id('v'),t,'loading');
 perform pg_temp.fails(format('select public.role_set_marks_attendance(%L,true)',pg_temp.id('rc')),'Дождитесь завершения расчёта');
 delete from public.payroll_source_days where venue_id=pg_temp.id('v');
 -- Включаем обратно: с сегодняшнего дня источник снова по умолчанию.
 perform pg_temp.ok(public.role_set_marks_attendance(pg_temp.id('rc'),true)=t,'switch on changes');
 perform pg_temp.ok(private.payroll_attendance_source(pg_temp.id('ec'),t)='workstation','cleaner: back to workstation');
 perform pg_temp.ok((select count(*) from public.role_attendance_rules where role_id=pg_temp.id('rc'))=2,'two versions');
 raise notice 'PASS: role check-in setting';
end $$;

-- Без права на должности и зарплату настройку менять нельзя.
do $$declare u uuid:=gen_random_uuid();begin
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  values(u,'authenticated','authenticated','rolemarks-nop-'||u||'@qa.invalid','{}','{}',now(),now());
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform pg_temp.fails(format('select public.role_set_marks_attendance(%L,false)',pg_temp.id('rc')),'Нет доступа');
 raise notice 'PASS: permission';
end $$;
rollback;
