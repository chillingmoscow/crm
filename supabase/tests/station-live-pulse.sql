-- Пульс заведения для живого обновления станции (миграция 476): RLS, одно событие на оператор,
-- права, публикация. Всё откатывается.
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
create function pg_temp.pulse(v uuid,sec text) returns bigint language sql as $f$
 select coalesce((select (to_jsonb(p)->>sec)::bigint from public.venue_pulse p where venue_id=v),0)
$f$;

-- Права и публикация.
do $$declare f text;begin
 perform pg_temp.ok((select count(*) from pg_publication_tables where pubname='supabase_realtime' and schemaname='public'
  and tablename='venue_pulse')=1,'venue_pulse not in supabase_realtime');
 perform pg_temp.ok(not has_table_privilege('anon','public.venue_pulse','select'),'anon reads venue_pulse');
 perform pg_temp.ok(has_table_privilege('authenticated','public.venue_pulse','select'),'authenticated cannot read venue_pulse');
 foreach f in array array['insert','update','delete','truncate'] loop
  perform pg_temp.ok(not has_table_privilege('authenticated','public.venue_pulse',f),'authenticated can '||f||' venue_pulse');
  perform pg_temp.ok(not has_table_privilege('anon','public.venue_pulse',f),'anon can '||f||' venue_pulse');
 end loop;
 perform pg_temp.ok((select relrowsecurity from pg_class where oid='public.venue_pulse'::regclass),'RLS off on venue_pulse');
 foreach f in array array['private.venue_pulse_touch(uuid[],text)','private.venue_pulse_bump()'] loop
  perform pg_temp.ok(not has_function_privilege('anon',f,'execute'),'anon executes '||f);
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'execute'),'authenticated executes '||f);
  perform pg_temp.ok(not has_function_privilege('service_role',f,'execute'),'service_role executes '||f);
  perform pg_temp.ok((select prosecdef and proconfig::text like '%search_path=public, pg_catalog%' from pg_proc where oid=f::regprocedure),
   f||' not security definer with search_path');
 end loop;
 perform pg_temp.ok(not has_function_privilege('anon','public.venue_pulse_readable(uuid)','execute'),'anon executes venue_pulse_readable');
 perform pg_temp.ok((select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid
   where t.tgname in('venue_pulse_ins','venue_pulse_upd','venue_pulse_del') and not t.tgisinternal
    and c.relname in('reservations','reservation_tables','schedule_task_occurrences','payroll_station_marks',
     'payroll_attendance','payroll_payout_rows','sales_days'))=21,'pulse triggers missing');
 -- Только на уровне оператора (tgtype бит 0 = ROW).
 perform pg_temp.ok(not exists(select 1 from pg_trigger where tgname like 'venue_pulse_%' and (tgtype & 1)=1),'row-level pulse trigger');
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

-- Одно событие на оператор: 100 строк табеля вставкой, правкой и удалением — по +1.
do $$declare vh uuid:=pg_temp.id('vh');vo uuid:=pg_temp.id('vo');a uuid:=pg_temp.id('a');n bigint;begin
 perform pg_temp.ok(not exists(select 1 from public.venue_pulse where venue_id in(vh,vo)),'pulse rows before changes');
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,status)
  select a,vh,current_date,g,now(),'open' from generate_series(1,100)g;
 perform pg_temp.ok(pg_temp.pulse(vh,'attendance')=1,'insert of 100 rows: '||pg_temp.pulse(vh,'attendance'));
 update public.payroll_attendance set status='confirmed' where venue_id=vh;
 perform pg_temp.ok(pg_temp.pulse(vh,'attendance')=2,'update of 100 rows: '||pg_temp.pulse(vh,'attendance'));
 -- Оператор без строк — тоже одно событие (ничего не поменялось, но и шквала нет).
 n:=pg_temp.pulse(vh,'attendance');
 update public.payroll_attendance set status='open' where venue_id=vh and false;
 perform pg_temp.ok(pg_temp.pulse(vh,'attendance')=n,'empty update bumped');
 -- Другие разделы и другое заведение не тронуты.
 perform pg_temp.ok(pg_temp.pulse(vh,'reservations')=0 and pg_temp.pulse(vh,'sales')=0,'other sections bumped');
 perform pg_temp.ok(not exists(select 1 from public.venue_pulse where venue_id=vo),'other venue bumped');
 -- Перенос строк в другое заведение — оба заведения по +1.
 update public.payroll_attendance set venue_id=vo where venue_id=vh and external_id<=10;
 perform pg_temp.ok(pg_temp.pulse(vh,'attendance')=n+1 and pg_temp.pulse(vo,'attendance')=1,'move between venues');
 delete from public.payroll_attendance where venue_id in(vh,vo);
 perform pg_temp.ok(pg_temp.pulse(vh,'attendance')=n+2 and pg_temp.pulse(vo,'attendance')=2,'delete');
 raise notice 'PASS: one bump per statement';
end $$;

-- Резервы: резерв и его стол (у reservation_tables заведение — через стол), по +1 на оператор.
do $$declare vh uuid:=pg_temp.id('vh');a uuid:=pg_temp.id('a');h uuid;t uuid;r uuid;n bigint;begin
 n:=pg_temp.pulse(vh,'reservations');
 insert into public.venue_halls(venue_id,name)values(vh,'QA pulse hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,max_guests)values(a,vh,h,'P1','P1',4)returning id into t;
 perform pg_temp.ok(pg_temp.pulse(vh,'reservations')=n,'venue_tables bumped reservations');
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel)
  values(a,vh,current_date,now()+interval '1 hour',120,2,'call')returning id into r;
 perform pg_temp.ok(pg_temp.pulse(vh,'reservations')=n+1,'reservation insert: '||pg_temp.pulse(vh,'reservations'));
 insert into public.reservation_tables(account_id,reservation_id,table_id,period)
  values(a,r,t,tstzrange(now()+interval '1 hour',now()+interval '3 hours'));
 perform pg_temp.ok(pg_temp.pulse(vh,'reservations')=n+2,'reservation_tables insert: '||pg_temp.pulse(vh,'reservations'));
 update public.reservation_tables set active=false where reservation_id=r;
 perform pg_temp.ok(pg_temp.pulse(vh,'reservations')=n+3,'reservation_tables update');
 delete from public.reservations where id=r;
 perform pg_temp.ok(pg_temp.pulse(vh,'reservations')>=n+4,'reservation delete');
 perform pg_temp.ok(pg_temp.pulse(vh,'attendance')>0 and pg_temp.pulse(vh,'tasks')=0,'sections mixed up');
 raise notice 'PASS: reservations';
end $$;

-- RLS: сотрудник видит пульс своего заведения, чужое и уволенный — нет; станция — только своё.
do $$declare vh uuid:=pg_temp.id('vh');vo uuid:=pg_temp.id('vo');c bigint;begin
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 set local role authenticated;
 select count(*) into c from public.venue_pulse where venue_id=vh;
 perform pg_temp.ok(c=1,'member does not see own venue pulse');
 select count(*) into c from public.venue_pulse where venue_id=vo;
 perform pg_temp.ok(c=0,'member sees other venue pulse');
 reset role;
 perform pg_temp.as_(pg_temp.id('uo'),gen_random_uuid());
 set local role authenticated;
 select count(*) into c from public.venue_pulse where venue_id=vh;
 perform pg_temp.ok(c=0,'other venue member sees pulse');
 select count(*) into c from public.venue_pulse where venue_id=vo;
 perform pg_temp.ok(c=1,'other venue member does not see own pulse');
 reset role;
 perform pg_temp.as_(pg_temp.id('uf'),gen_random_uuid());
 set local role authenticated;
 select count(*) into c from public.venue_pulse;
 perform pg_temp.ok(c=0,'fired employee sees pulse');
 reset role;
 -- Вход станции uh: своё заведение — да.
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 set local role authenticated;
 select count(*) into c from public.venue_pulse where venue_id=vh;
 perform pg_temp.ok(c=1,'station does not see own venue pulse');
 reset role;
 -- Закрытый вход станции — нет.
 update private.workstation_sessions set closed_at=now() where session_id=pg_temp.id('s');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 set local role authenticated;
 select count(*) into c from public.venue_pulse;
 perform pg_temp.ok(c=0,'closed station session sees pulse');
 reset role;
 -- Аноним — нет права на таблицу вовсе.
 perform pg_temp.ok(not has_table_privilege('anon','public.venue_pulse','select'),'anon');
 raise notice 'PASS: RLS';
end $$;

rollback;
