-- Звук при отметке прихода на станции (миграция 477): чтение, сохранение, журнал, права.
-- Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/station-check-in-sound.sql
begin;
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
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;
create function pg_temp.audits() returns bigint language sql as $f$
 select count(*) from public.audit_logs where action_code='org.workstation.home_changed' and venue_id=pg_temp.id('vh')
$f$;

-- Права на функции.
do $$declare f text;begin
 foreach f in array array['public.station_check_in_sound(uuid)','public.station_check_in_sound_set(uuid,boolean)'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon can execute '||f);
  perform pg_temp.ok(not has_function_privilege('service_role',f,'execute'),'service_role can execute '||f);
  perform pg_temp.ok(has_function_privilege('authenticated',f,'execute'),'authenticated cannot execute '||f);
 end loop;
 perform pg_temp.ok(not has_table_privilege('authenticated','private.workstation_home','select'),'workstation_home readable from outside');
 raise notice 'PASS: grants';
end $$;

-- Фикстура: заведение vh со станцией, vo — чужое. uh — хостес с доступом к станции, um — управляющий.
do $$
declare o uuid;a uuid;vh uuid;vo uuid;rh uuid;rm uuid;uh uuid:=gen_random_uuid();um uuid:=gen_random_uuid();
 w uuid;s uuid:=gen_random_uuid();d date;begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name,type)values(a,'QA sound H','restaurant')returning id into vh;
 insert into public.venues(account_id,name,type)values(a,'QA sound O','restaurant')returning id into vo;
 insert into public.roles(venue_id,name,code)values(vh,'QA hostess','qa_sound_hostess')returning id into rh;
 insert into public.roles(venue_id,name,code)values(vh,'QA manager','qa_sound_manager')returning id into rm;
 delete from public.role_permissions where role_id in(rh,rm);
 perform pg_temp.grant_perm(rh,'workstation.access');
 perform pg_temp.grant_perm(rm,'org.manage_venues');
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wss-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,um])u;
 insert into public.profiles(id,first_name,last_name,active_venue_id)values(uh,'Анна','Хостес',vh),(um,'Иван','Управляющий',vh)
  on conflict(id)do update set first_name=excluded.first_name,active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(uh,vh,rh,'active'),(um,vh,rm,'active');
 d:=private.crm_venue_today(vh);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)values(a,vh,'QA стойка',o,now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values(s,a,vh,w,uh,d);
 perform set_config('test.'||k,v::text,true)from(values('vh',vh),('vo',vo),('uh',uh),('um',um),('s',s))x(k,v);
end $$;

-- Управляющий вне станции.
do $$declare n bigint;blocks jsonb:='[{"block":"tasks","enabled":true}]';begin
 perform pg_temp.as_(pg_temp.id('um'),gen_random_uuid());
 perform pg_temp.ok(public.station_check_in_sound(pg_temp.id('vh')),'default must be on');
 perform pg_temp.fails(format('select public.station_check_in_sound(%L)',pg_temp.id('vo')),'Нет права управлять рабочими станциями заведения');
 perform pg_temp.fails(format('select public.station_check_in_sound_set(%L,false)',pg_temp.id('vo')),'Нет права управлять рабочими станциями заведения');
 perform pg_temp.fails(format('select public.station_check_in_sound_set(%L,null)',pg_temp.id('vh')),'Неверное значение настройки звука');
 n:=pg_temp.audits();
 -- То же значение, что по умолчанию, — без строки и без журнала.
 perform pg_temp.ok(public.station_check_in_sound_set(pg_temp.id('vh'),true),'set true returns true');
 perform pg_temp.ok(pg_temp.audits()=n,'unchanged value logged');
 perform pg_temp.ok(not exists(select 1 from private.workstation_home where venue_id=pg_temp.id('vh')),'row created for unchanged value');
 -- Выключить: строка с пустым списком блоков, одна запись журнала.
 perform pg_temp.ok(not public.station_check_in_sound_set(pg_temp.id('vh'),false),'set false returns false');
 perform pg_temp.ok(not public.station_check_in_sound(pg_temp.id('vh')),'reads off');
 perform pg_temp.ok((select h.blocks from private.workstation_home h where venue_id=pg_temp.id('vh'))='[]'::jsonb,'new row blocks');
 perform pg_temp.ok(pg_temp.audits()=n+1,'off not logged');
 perform pg_temp.ok((select details from public.audit_logs where action_code='org.workstation.home_changed' and venue_id=pg_temp.id('vh')
  order by created_at desc limit 1)='{"checkInSound":false}'::jsonb,'details');
 perform public.station_check_in_sound_set(pg_temp.id('vh'),false);
 perform pg_temp.ok(pg_temp.audits()=n+1,'same value logged again');
 -- Блоки главной не затирают звук, звук не затирает блоки.
 perform public.station_home_set(pg_temp.id('vh'),blocks);
 perform pg_temp.ok(not public.station_check_in_sound(pg_temp.id('vh')),'blocks save reset sound');
 perform public.station_check_in_sound_set(pg_temp.id('vh'),true);
 perform pg_temp.ok(public.station_home_blocks(pg_temp.id('vh'))=blocks,'sound save reset blocks');
 perform public.station_check_in_sound_set(pg_temp.id('vh'),false);
 raise notice 'PASS: manager';
end $$;

-- Хостес вне станции — не управляющий; в сессии станции — читает заведение станции, менять нельзя.
do $$begin
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.fails(format('select public.station_check_in_sound(%L)',pg_temp.id('vh')),'Нет права управлять рабочими станциями заведения');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(not public.station_check_in_sound(),'station reads off');
 perform pg_temp.ok(not public.station_check_in_sound(pg_temp.id('vo')),'station ignores p_venue');
 perform pg_temp.fails(format('select public.station_check_in_sound_set(%L,true)',pg_temp.id('vh')),'Нет права управлять рабочими станциями заведения');
 raise notice 'PASS: station';
end $$;

rollback;
