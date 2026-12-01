-- Пульс заведения — broadcast базы (миграция 476): одно сообщение на транзакцию на
-- (раздел, заведение), приватный канал (кто получает), права, никаких общих строк.
-- Всё откатывается. Тест идёт одной транзакцией: «новую транзакцию» изображает
-- pg_temp.new_tx() — сбрасывает локальные отметки отправки.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/station-live-pulse.sql
begin;
create function pg_temp.as_(u uuid,session uuid) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'session_id',session,'role','authenticated')::text,true),
  set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
-- Сколько сообщений пульса раздела ушло заведению в этой транзакции.
create function pg_temp.sent(v uuid,sec text) returns bigint language sql as $f$
 select count(*) from realtime.messages where topic='station:pulse:'||v and event='pulse' and extension='broadcast'
  and private and payload->>'s'=sec
$f$;
create function pg_temp.new_tx() returns void language plpgsql as $f$
declare v uuid;s text;begin
 foreach v in array array[pg_temp.id('vh'),pg_temp.id('vo')] loop
  foreach s in array array['reservations','tasks','marks','attendance','shifts','payouts','sales'] loop
   perform set_config('app.pulse_'||s||'_v'||replace(v::text,'-',''),'',true);
  end loop;
 end loop;
end $f$;

-- Права, политика, триггеры.
do $$declare f text;begin
 perform pg_temp.ok(to_regclass('public.venue_pulse') is null,'venue_pulse table must not exist');
 foreach f in array array['private.station_pulse_send(uuid,text)','private.station_pulse_bump()'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon executes '||f);
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'execute'),'authenticated executes '||f);
  perform pg_temp.ok(not has_function_privilege('service_role',f,'execute'),'service_role executes '||f);
  perform pg_temp.ok((select prosecdef and proconfig::text like '%search_path=public, pg_catalog%' from pg_proc where oid=f::regprocedure),
   f||' not security definer with search_path');
 end loop;
 foreach f in array array['public.venue_pulse_readable(uuid)','public.station_pulse_topic_readable(text)'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon executes '||f);
  perform pg_temp.ok(has_function_privilege('authenticated',f,'execute'),'authenticated cannot execute '||f);
 end loop;
 perform pg_temp.ok(exists(select 1 from pg_policies where schemaname='realtime' and tablename='messages'
  and policyname='station_pulse_receive' and cmd='SELECT' and roles=array['authenticated']::name[]),'receive policy');
 -- Слать в канал пульса из браузера нельзя.
 perform pg_temp.ok(not exists(select 1 from pg_policies where schemaname='realtime' and tablename='messages'
  and cmd in('INSERT','ALL') and coalesce(qual,'')||coalesce(with_check,'') like '%station_pulse%'),'insert policy on pulse');
 perform pg_temp.ok((select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
   where t.tgname in('station_pulse_ins','station_pulse_upd','station_pulse_del') and not t.tgisinternal
    and c.relname in('reservations','reservation_tables','venue_tables','venue_halls','schedule_task_occurrences',
     'payroll_station_marks','payroll_attendance','schedule_shifts','payroll_payout_rows','sales_days'))=30,'pulse triggers missing');
 perform pg_temp.ok(not exists(select 1 from pg_trigger where tgname like 'station_pulse_%' and (tgtype & 1)=1),'row-level pulse trigger');
 perform pg_temp.ok(not public.station_pulse_topic_readable('station:pulse:not-a-uuid'),'bad topic');
 perform pg_temp.ok(not public.station_pulse_topic_readable(null),'null topic');
 raise notice 'PASS: privileges';
end $$;

-- Фикстура: аккаунт seed-владельца, заведения vh и vo; uh — сотрудник vh, uo — сотрудник vo,
-- uf — уволенный из vh. Станция в vh, вход uh на ней.
do $$
declare o uuid;a uuid;vh uuid;vo uuid;r uuid;ro uuid;uh uuid:=gen_random_uuid();uo uuid:=gen_random_uuid();uf uuid:=gen_random_uuid();
 w uuid;s uuid:=gen_random_uuid();d date;begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name,type)values(a,'QA pulse H','restaurant')returning id into vh;
 insert into public.venues(account_id,name,type)values(a,'QA pulse O','restaurant')returning id into vo;
 insert into public.roles(venue_id,name,code)values(vh,'QA pulse','qa_pulse_h')returning id into r;
 insert into public.roles(venue_id,name,code)values(vo,'QA pulse','qa_pulse_o')returning id into ro;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','pulse-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,uo,uf])u;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(uh,vh,r,'active'),(uo,vo,ro,'active');
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,fired_at)values(uf,vh,r,'fired',now());
 d:=private.crm_venue_today(vh);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)values(a,vh,'QA pulse',o,now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values(s,a,vh,w,uh,d);
 perform set_config('test.'||k,v::text,true)from(values('a',a),('vh',vh),('vo',vo),('uh',uh),('uo',uo),('uf',uf),('s',s))x(k,v);
end $$;

-- Одно сообщение на транзакцию: 100 строк табеля, правка тех же строк и цикл по одной строке.
create function pg_temp.written() returns name[] language sql as $f$
 select coalesce(array_agg(distinct c.relname order by c.relname),'{}') from pg_locks l join pg_class c on c.oid=l.relation
  where l.pid=pg_backend_pid() and l.mode='RowExclusiveLock' and c.relnamespace='public'::regnamespace and c.relkind in('r','p')
$f$;
do $$declare vh uuid:=pg_temp.id('vh');vo uuid:=pg_temp.id('vo');a uuid:=pg_temp.id('a');i int;before name[]:=pg_temp.written();begin
 perform pg_temp.new_tx();
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,status)
  select a,vh,current_date,g,now(),'open' from generate_series(1,100)g;
 perform pg_temp.ok(pg_temp.sent(vh,'attendance')=1,'insert of 100 rows: '||pg_temp.sent(vh,'attendance'));
 update public.payroll_attendance set status='confirmed' where venue_id=vh;
 perform pg_temp.ok(pg_temp.sent(vh,'attendance')=1,'same transaction sent again');
 -- Построчный цикл PL/pgSQL — тоже одно сообщение.
 perform pg_temp.new_tx();
 for i in 101..110 loop
  insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,status)values(a,vh,current_date,i,now(),'open');
 end loop;
 perform pg_temp.ok(pg_temp.sent(vh,'attendance')=2,'loop of 10 inserts: '||pg_temp.sent(vh,'attendance'));
 -- Другие разделы и другое заведение не тронуты.
 perform pg_temp.ok(pg_temp.sent(vh,'marks')=0 and pg_temp.sent(vh,'reservations')=0,'other sections sent');
 perform pg_temp.ok(pg_temp.sent(vo,'attendance')=0,'other venue sent');
 -- Перенос строк в другое заведение — обоим.
 perform pg_temp.new_tx();
 update public.payroll_attendance set venue_id=vo where venue_id=vh and external_id<=10;
 perform pg_temp.ok(pg_temp.sent(vh,'attendance')=3 and pg_temp.sent(vo,'attendance')=1,'move between venues');
 perform pg_temp.new_tx();
 delete from public.payroll_attendance where venue_id in(vh,vo);
 perform pg_temp.ok(pg_temp.sent(vh,'attendance')=4 and pg_temp.sent(vo,'attendance')=2,'delete');
 -- Общей строки нет: правки табеля не пишут ни в одну другую таблицу public.
 perform pg_temp.ok((select coalesce(array_agg(x order by x),'{}') from unnest(pg_temp.written()) x where x<>all(before))='{payroll_attendance}'::name[],
  'pulse wrote to a shared public table: '||(select string_agg(x,',') from unnest(pg_temp.written()) x where x<>all(before)));
 raise notice 'PASS: one message per transaction';
end $$;

-- Резервы: зал, стол, резерв, стол резерва; удаление стола каскадом снимает стол резерва.
do $$declare vh uuid:=pg_temp.id('vh');a uuid:=pg_temp.id('a');h uuid;t uuid;r uuid;n bigint;begin
 perform pg_temp.new_tx();
 insert into public.venue_halls(venue_id,name)values(vh,'QA pulse hall')returning id into h;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=1,'hall insert');
 perform pg_temp.new_tx();
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,max_guests)values(a,vh,h,'P1','P1',4)returning id into t;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=2,'table insert');
 perform pg_temp.new_tx();
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel)
  values(a,vh,current_date,now()+interval '1 hour',120,2,'call')returning id into r;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=3,'reservation insert');
 perform pg_temp.new_tx();
 insert into public.reservation_tables(account_id,reservation_id,table_id,period)
  values(a,r,t,tstzrange(now()+interval '1 hour',now()+interval '3 hours'));
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=4,'reservation_tables insert');
 perform pg_temp.new_tx();
 update public.reservation_tables set active=false where reservation_id=r;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=5,'reservation_tables update');
 -- Только стол резерва (без самого резерва) по резерву тоже находит заведение.
 perform pg_temp.new_tx();
 delete from public.reservation_tables where reservation_id=r;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=6,'reservation_tables delete');
 perform pg_temp.new_tx();
 delete from public.reservations where id=r;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=7,'reservation delete');
 -- Каскад: удаление резерва снимает его стол резерва — пульс одним сообщением на транзакцию.
 perform pg_temp.new_tx();
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel)
  values(a,vh,current_date,now()+interval '1 hour',120,2,'call')returning id into r;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period)
  values(a,r,t,tstzrange(now()+interval '1 hour',now()+interval '3 hours'));
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=8,'create in one transaction');
 perform pg_temp.new_tx();
 delete from public.reservations where id=r;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=9,'cascade delete: '||pg_temp.sent(vh,'reservations'));
 perform pg_temp.new_tx();
 delete from public.venue_tables where id=t;
 perform pg_temp.ok(pg_temp.sent(vh,'reservations')=10,'table delete');
 perform pg_temp.ok(pg_temp.sent(vh,'tasks')=0,'sections mixed up');
 raise notice 'PASS: reservations';
end $$;

-- Получатели: сотрудник видит сообщения своего заведения, чужое и уволенный — нет; станция —
-- только своё и только действующий вход. Тему ставит realtime (realtime.topic()).
create function pg_temp.visible(v uuid) returns bigint language plpgsql as $f$
declare c bigint;begin
 perform set_config('realtime.topic','station:pulse:'||v,true);
 set local role authenticated;
 select count(*) into c from realtime.messages where topic='station:pulse:'||v;
 reset role;
 return c;
end $f$;
do $$declare vh uuid:=pg_temp.id('vh');vo uuid:=pg_temp.id('vo');begin
 perform pg_temp.ok(pg_temp.sent(vh,'attendance')>0 and pg_temp.sent(vo,'attendance')>0,'fixture: messages exist');
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(pg_temp.visible(vh)>0,'member does not receive own venue pulse');
 perform pg_temp.ok(pg_temp.visible(vo)=0,'member receives other venue pulse');
 perform pg_temp.as_(pg_temp.id('uo'),gen_random_uuid());
 perform pg_temp.ok(pg_temp.visible(vh)=0,'other venue member receives pulse');
 perform pg_temp.ok(pg_temp.visible(vo)>0,'other venue member does not receive own pulse');
 perform pg_temp.as_(pg_temp.id('uf'),gen_random_uuid());
 perform pg_temp.ok(pg_temp.visible(vh)=0,'fired employee receives pulse');
 -- Вход станции uh: своё заведение — да.
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(pg_temp.visible(vh)>0,'station does not receive own venue pulse');
 -- Закрытый вход станции — нет.
 update private.workstation_sessions set closed_at=now() where session_id=pg_temp.id('s');
 perform pg_temp.ok(pg_temp.visible(vh)=0,'closed station session receives pulse');
 raise notice 'PASS: receivers';
end $$;

rollback;
