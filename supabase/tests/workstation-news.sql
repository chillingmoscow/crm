-- «Что нового» на станции (миграция 503): свои отметки, только в сессии станции. Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/workstation-news.sql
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

do $$declare f text;begin
 foreach f in array array['public.station_news_state()','public.station_news_mark(text[],text)'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon: '||f);
  perform pg_temp.ok(not has_function_privilege('service_role',f,'execute'),'service_role: '||f);
  perform pg_temp.ok(has_function_privilege('authenticated',f,'execute'),'authenticated: '||f);
 end loop;
 perform pg_temp.ok(not has_table_privilege('authenticated','private.station_news_seen','select'),'table readable');
 raise notice 'PASS: grants';
end $$;

do $$declare o uuid;a uuid;v uuid;r uuid;u1 uuid:=gen_random_uuid();u2 uuid:=gen_random_uuid();w uuid;
 s1 uuid:=gen_random_uuid();s2 uuid:=gen_random_uuid();d date;x jsonb;
 id1 text:='2026-12-07-whats-new';id2 text:='2026-12-08-second';begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name,type)values(a,'QA news','restaurant')returning id into v;
 insert into public.roles(venue_id,name,code)values(v,'QA news role','qa_news_role')returning id into r;
 delete from public.role_permissions where role_id=r;
 insert into public.role_permissions(role_id,permission_id,granted)
  select r,id,true from public.permissions where code='workstation.access';
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','wsn-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[u1,u2])u;
 insert into public.profiles(id,first_name,active_venue_id)values(u1,'Анна',v),(u2,'Иван',v)
  on conflict(id)do update set active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u1,v,r,'active'),(u2,v,r,'active');
 d:=private.crm_venue_today(v);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)values(a,v,'QA стойка',o,now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values
  (s1,a,v,w,u1,d),(s2,a,v,w,u2,d);

 -- Вне станции.
 perform pg_temp.as_(u1,gen_random_uuid());
 perform pg_temp.fails('select public.station_news_state()','Доступно только на рабочей станции');
 perform pg_temp.fails(format('select public.station_news_mark(array[%L],%L)',id1,'shown'),'Доступно только на рабочей станции');

 perform pg_temp.as_(u1,s1);
 perform pg_temp.ok(public.station_news_state()='[]'::jsonb,'empty at start');
 perform public.station_news_mark(array[id1,id2],'shown');
 perform public.station_news_mark(array[id1],'shown');
 perform public.station_news_mark(array[id2,id2],'done');
 perform public.station_news_mark(array[id2],'done');
 x:=public.station_news_state();
 perform pg_temp.ok(x=jsonb_build_array(
  jsonb_build_object('releaseId',id1,'shows',2,'done',false),
  jsonb_build_object('releaseId',id2,'shows',1,'done',true)),'state: '||x::text);
 perform pg_temp.fails('select public.station_news_mark(array[''../x''],''shown'')','Неверный список обновлений');
 perform pg_temp.fails('select public.station_news_mark(array[]::text[],''shown'')','Неверный список обновлений');
 perform pg_temp.fails('select public.station_news_mark(array[null]::text[],''shown'')','Неверный список обновлений');
 perform pg_temp.fails(format('select public.station_news_mark(array[%L],%L)',id1,'other'),'Неверная отметка');

 for i in 0..11 loop
  perform public.station_news_mark(array(select '2027-01-01-x-'||(i*50+g) from generate_series(1,50) g),'shown');
 end loop;
 perform pg_temp.ok(jsonb_array_length(public.station_news_state())=500,'row cap');

 perform pg_temp.as_(u2,s2);
 perform pg_temp.ok(public.station_news_state()='[]'::jsonb,'second user sees only own');
 raise notice 'PASS: marks';
end $$;
rollback;
