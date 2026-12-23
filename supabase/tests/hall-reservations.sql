-- Venue tables and reservations (migration 432). Every fixture rolls back.
-- Run from the repository root: the shared vectors are read from src/lib/hall/*.vectors.json
-- (psql `cat` with a relative path), e.g. psql "$DB" -f supabase/tests/hall-reservations.sql.
begin;
-- Helpers: act as a user, run a reservation command with a fresh request, expect an error text.
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.at(d date,hm text) returns timestamptz language sql as $f$
 select ((d::text||' '||hm)::timestamp at time zone 'Europe/Moscow');
$f$;
create function pg_temp.cmd(act text,rid uuid,input jsonb,req uuid default null) returns jsonb language plpgsql as $f$
declare rev integer;begin
 if rid is not null then select revision into rev from public.reservations where id=rid;end if;
 return public.crm_reservation_command(current_setting('test.va')::uuid,act,rid,rev,coalesce(req,gen_random_uuid()),input);
end $f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
-- Business day of the venue, so no test depends on the wall clock.
-- fixed: day starts at 09:00 — bookings on date D (a week ahead) at 12:00…00:30 belong to D.
-- shifted: the day started ~12 hours ago, so now() ± 4 hours never crosses a business-day boundary.
create function pg_temp.clock(shifted boolean) returns void language sql as $f$
 update public.sales_settings set timezone='Europe/Moscow',
  day_start_hour=case when shifted then (extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24 else 9 end
 where venue_id=current_setting('test.va')::uuid;
$f$;
create function pg_temp.tbl(code text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=$1 and archived_at is null;
$f$;
create function pg_temp.guest_of(rid uuid) returns uuid language sql as $f$ select guest_id from public.reservations where id=rid $f$;

-- One rule for table periods: the same vectors as src/lib/hall/table-period.test.mts.
-- Run from the repository root (psql reads the vectors file with cat).
\set table_period_vectors `cat src/lib/hall/table-period.vectors.json`
create temp table table_period_vectors as select :'table_period_vectors'::jsonb v;
do $$
declare x jsonb;b record;base timestamptz:='2026-01-01 00:00+00';m text;n integer:=0;begin
 for x in select jsonb_array_elements(v) from table_period_vectors loop
  n:=n+1;
  select * into b from private.crm_hall_table_bounds(x->>'state',base+make_interval(mins=>(x->>'start')::integer),(x->>'dur')::integer,
   base+make_interval(mins=>(x->>'arrived')::integer),base+make_interval(mins=>(x->>'finished')::integer),base+make_interval(mins=>(x->>'since')::integer));
  if b.lo<>base+make_interval(mins=>(x->>'from')::integer) or b.hi<>base+make_interval(mins=>(x->>'to')::integer) then
   raise exception 'Table period vector "%" got %–%',x->>'name',extract(epoch from b.lo-base)/60,extract(epoch from b.hi-base)/60;end if;
 end loop;
 -- An emptied or truncated file must not pass silently (the node test expects the same count).
 if n<>13 then raise exception 'Table period vectors: loaded %, want 13',n;end if;
 raise notice 'PASS: table period vectors shared with the client';
end $$;

-- Deposit hours per table stint: the same vectors as src/lib/hall/deposit.test.mts.
\set deposit_vectors `cat src/lib/hall/deposit.vectors.json`
create temp table deposit_vectors as select :'deposit_vectors'::jsonb v;
do $$
declare x jsonb;got integer;base timestamptz:='2026-01-01 00:00+00';n integer:=0;begin
 for x in select jsonb_array_elements(v) from deposit_vectors loop
  n:=n+1;
  got:=private.crm_deposit_stint_hours(base+make_interval(mins=>(x->>'start')::integer),(x->>'dur')::integer,
   base+make_interval(mins=>(x->>'since')::integer),base+make_interval(mins=>(x->>'released')::integer));
  if got<>(x->>'hours')::integer then raise exception 'Deposit vector "%" got % hours, want %',x->>'name',got,x->>'hours';end if;
 end loop;
 if n<>10 then raise exception 'Deposit vectors: loaded %, want 10',n;end if;
 raise notice 'PASS: deposit stint vectors shared with the client';
end $$;

-- Recorded lateness: the same vectors as src/lib/hall/status.test.mts.
\set lateness_vectors `cat src/lib/hall/lateness.vectors.json`
create temp table lateness_vectors as select :'lateness_vectors'::jsonb v;
do $$
declare x jsonb;got integer;n integer:=0;begin
 for x in select jsonb_array_elements(v) from lateness_vectors loop
  n:=n+1;
  got:=private.crm_recorded_late((x->>'raw')::integer,(x->>'confirmed')::boolean);
  if got<>(x->>'late')::integer then raise exception 'Lateness vector "%" got %, want %',x->>'name',got,x->>'late';end if;
 end loop;
 if n<>8 then raise exception 'Lateness vectors: loaded %, want 8',n;end if;
 raise notice 'PASS: lateness vectors shared with the client';
end $$;

-- Fixtures: seed owner in venue A, Moscow time, day starts at 09:00; a user with view+manage only.
do $$
declare u uuid;a uuid;va uuid;h uuid;rm uuid;m uuid;d date;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 insert into public.venue_halls(venue_id,name)values(va,'QA hall')returning id into h;
 d:=((now() at time zone 'Europe/Moscow')-interval '9 hours')::date+7;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order,closed_on)values
  (a,va,h,'1','QA table 1',1,4,null,false,null,1,null),
  (a,va,h,'2','QA table 2',1,4,'ps5',false,null,2,null),
  (a,va,h,'V1','QA VIP',2,8,'ps5',true,3000,3,null),
  (a,va,h,'3','QA table 3',1,4,null,false,null,4,null),
  (a,va,h,'4','QA table 4',1,4,null,false,null,5,null),
  (a,va,h,'5','QA table 5',1,4,null,false,null,6,null),
  (a,va,h,'6','QA table 6',1,4,null,false,null,7,null),
  (a,va,h,'7','QA table 7',1,4,null,false,null,8,d),
  (a,va,h,'8','QA table 8',1,4,null,false,null,9,null),
  (a,va,h,'V2','QA VIP 2',2,8,null,true,3000,10,null),
  (a,va,h,'9','QA table 9',1,4,null,false,null,11,null);
 insert into public.roles(venue_id,name,code)values(va,'QA hall no cancel','qa_hall_no_cancel')returning id into rm;
 insert into public.role_permissions(role_id,permission_id,granted)select rm,id,true from public.permissions where code in('crm.view_reservations','crm.manage_reservations');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','hall-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rm,'active');
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);perform set_config('test.d',d::text,true);
end $$;

-- overlap rejected by constraint
do $$
declare d date:=current_setting('test.d')::date;r1 jsonb;rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 r1:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Main','contactKind','phone','contact','8 916 111-22-33'),
  'startsAt',pg_temp.at(d,'21:00'),'durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','call'));
 perform set_config('test.r1',r1->>'id',true);
 if (select state||'/'||business_date||'/'||channel from public.reservations where id=(r1->>'id')::uuid) is distinct from 'booked/'||d||'/call' then raise exception 'create stored wrong state/date';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA Other'),'startsAt',pg_temp.at(d,'22:00'),'durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','call')),'Стол 1 уже занят в это время: QA Main, 21:00–23:00');
 -- The database itself rejects it, not only the command.
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,d,pg_temp.at(d,'22:00'),120,2,'call')returning id into rid;
 begin
  insert into public.reservation_tables(account_id,reservation_id,table_id,period)values(current_setting('test.a')::uuid,rid,pg_temp.tbl('1'),tstzrange(pg_temp.at(d,'22:00'),pg_temp.at(d,'22:00')+interval '2 hours'));
  raise exception 'Overlapping period accepted by the table';
 exception when exclusion_violation then null;end;
 delete from public.reservations where id=rid;
 -- Adjacent booking (ends exactly when the next starts) is fine; a closed table is not.
 perform set_config('test.r5',pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Next'),'startsAt',pg_temp.at(d,'23:00'),'durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','telegram'))->>'id',true);
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA Closed'),'startsAt',pg_temp.at(d,'20:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('7')),'channel','call')),'не используется');
 -- A known phone in another spelling links the same guest.
 rid:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Main again','contactKind','phone','contact','+7 (916) 1112233'),'startsAt',pg_temp.at(d,'14:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('8')),'channel','call'))->>'id')::uuid;
 if pg_temp.guest_of(rid) is distinct from pg_temp.guest_of((r1->>'id')::uuid) then raise exception 'Known phone did not link the existing guest';end if;
 raise notice 'PASS: overlap rejected by constraint';
end $$;

-- multi-table booking blocks both tables
do $$
declare d date:=current_setting('test.d')::date;r jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 r:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Big party'),'startsAt',pg_temp.at(d,'18:00'),'durationMin',120,'partySize',10,'tableIds',jsonb_build_array(pg_temp.tbl('2'),pg_temp.tbl('V1')),'channel','whatsapp'));
 if (select count(*) from public.reservation_tables where reservation_id=(r->>'id')::uuid and active)<>2 then raise exception 'Multi-table booking did not hold two tables';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA X'),'startsAt',pg_temp.at(d,'19:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('V1')),'channel','call')),'Стол V1 уже занят');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA X'),'startsAt',pg_temp.at(d,'19:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('2')),'channel','call')),'Стол 2 уже занят');
 -- Deposit counted only over the VIP table: 3000 × 2 started hours.
 if (select deposit->>'calculated' from public.reservations where id=(r->>'id')::uuid)::numeric<>6000 then raise exception 'Multi-table deposit wrong';end if;
 raise notice 'PASS: multi-table booking blocks both tables';
end $$;

-- seat early stores late 0; up to 15 minutes is not late; over 15 only when the hostess confirms
do $$
declare r jsonb;g uuid;x jsonb;l1 uuid;l2 uuid;l3 uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  select account_id,venue_id,hall_id,c,'QA late '||c,1,4,o from public.venue_tables,(values('L1',51),('L2',52),('L3',53))v(c,o) where id=pg_temp.tbl('1');
 r:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Early'),'startsAt',now()+interval '20 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('3')),'channel','call'));
 perform pg_temp.cmd('seat',(r->>'id')::uuid,'{}');
 if (select state||'/'||late_min||'/'||(arrived_at=now()) from public.reservations where id=(r->>'id')::uuid)<>'seated/0/true' then raise exception 'Early seat not stored with late 0';end if;
 if (select period from public.reservation_tables where reservation_id=(r->>'id')::uuid)<>tstzrange(now(),now()+interval '140 minutes') then raise exception 'Early seat must start the period at arrival and keep the end';end if;
 -- 12 minutes: the venue holds the table for 15 — not late, nothing asked.
 r:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Late'),'startsAt',now()-interval '12 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('4')),'channel','call'));
 if (pg_temp.cmd('seat',(r->>'id')::uuid,'{}')->>'lateMin')::integer is distinct from 0 then raise exception 'Seat within 15 minutes recorded lateness';end if;
 if (select late_min from public.reservations where id=(r->>'id')::uuid) is distinct from 0 then raise exception 'Seat within 15 minutes stored lateness';end if;
 g:=pg_temp.guest_of((r->>'id')::uuid);
 if private.crm_guest_stats(current_setting('test.a')::uuid,g)-array['lastVisit','isNew','status','brief']<>'{"visits":1,"late":0,"avgLate":0,"noshow":0,"cancel":0}'::jsonb then raise exception 'Stats count a 12-minute arrival: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','seat',r->>'id','{}'),'Резерв уже');
 -- 23 minutes, the hostess confirms «Опоздали на 23 мин»: recorded, in the answer, stats and audit.
 r:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Really late'),'startsAt',now()-interval '23 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('L1')),'channel','call'));
 l1:=(r->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','seat',l1,'{"late":"yes"}'),'Проверьте поля резерва');
 if (pg_temp.cmd('seat',l1,'{"late":true}')->>'lateMin')::integer is distinct from 23 then raise exception 'Confirmed lateness missing from the seat answer';end if;
 if (select late_min||'/'||(arrived_at=now()) from public.reservations where id=l1)<>'23/true' then raise exception 'Confirmed lateness not stored';end if;
 g:=pg_temp.guest_of(l1);
 if private.crm_guest_stats(current_setting('test.a')::uuid,g)-array['lastVisit','isNew','status','brief']<>'{"visits":1,"late":1,"avgLate":23,"noshow":0,"cancel":0}'::jsonb then raise exception 'Late stats wrong: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;
 if (public.crm_guest_search(current_setting('test.va')::uuid,'QA Really late')->0->'stats'->>'late')::integer is distinct from 1 then raise exception 'crm_guest_search lost stats';end if;
 select details into x from public.audit_logs where entity_id=l1 and action_code='crm.reservation.seated';
 if x->'after'->>'late_min'<>'23' or x?'onTime' then raise exception 'Confirmed lateness audit: %',x;end if;
 -- 27 minutes, «Пришли вовремя, отмечаю позже»: arrival is now, lateness 0, the audit says so.
 l2:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA On time'),'startsAt',now()-interval '27 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('L2')),'channel','call'))->>'id')::uuid;
 if (pg_temp.cmd('seat',l2,'{"late":false}')->>'lateMin')::integer is distinct from 0 then raise exception 'On-time choice answered a lateness';end if;
 if (select late_min||'/'||(arrived_at=now()) from public.reservations where id=l2)<>'0/true' then raise exception 'On-time choice stored lateness';end if;
 if private.crm_guest_stats(current_setting('test.a')::uuid,pg_temp.guest_of(l2))->>'late'<>'0' then raise exception 'Stats count an on-time choice';end if;
 select details into x from public.audit_logs where entity_id=l2 and action_code='crm.reservation.seated';
 if x->>'onTime' is distinct from 'true' or x->>'lateBy'<>'27' then raise exception 'On-time audit: %',x;end if;
 -- Over 15 without the hostess's choice: not counted silently.
 l3:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA No choice'),'startsAt',now()-interval '20 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('L3')),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',l3,'{}');
 if (select late_min from public.reservations where id=l3) is distinct from 0 then raise exception 'Lateness over 15 recorded without a choice';end if;
 if (select details from public.audit_logs where entity_id=l3 and action_code='crm.reservation.seated')?'onTime' then raise exception 'No choice must not read as on time';end if;
 -- Undo works as before; a late seat again with the choice.
 perform pg_temp.cmd('revert',l1,'{}');
 if (select state||'/'||coalesce(late_min::text,'-') from public.reservations where id=l1)<>'booked/-' then raise exception 'Undo of a confirmed late seat failed';end if;
 perform pg_temp.cmd('seat',l1,'{"late":true}');
 foreach g in array array[l1,l2,l3] loop perform pg_temp.cmd('finish',g,'{}');end loop;
 raise notice 'PASS: seat early stores late 0; up to 15 minutes not late; over 15 only when confirmed';
end $$;

-- extend into next booking rejected; deposit recalculated on extend; deposit override needs reason
do $$
declare d date:=current_setting('test.d')::date;r1 uuid:=current_setting('test.r1')::uuid;v jsonb;vid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','extend',r1,'{"durationMin":180}'),'Стол 1 уже занят в это время: QA Next, 23:00–01:00');
 if (select duration_min from public.reservations where id=r1)<>120 then raise exception 'Rejected extend changed the duration';end if;
 v:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA VIP guest'),'startsAt',pg_temp.at(d,'21:00'),'durationMin',120,'partySize',4,'tableIds',jsonb_build_array(pg_temp.tbl('V1')),'channel','instagram'));
 vid:=(v->>'id')::uuid;
 if (select (deposit->>'calculated')::numeric||'/'||(deposit->>'final')::numeric from public.reservations where id=vid)<>'6000/6000' then raise exception 'VIP deposit not 6000';end if;
 perform pg_temp.cmd('extend',vid,'{"durationMin":180}');
 if (select (deposit->>'calculated')::numeric||'/'||(deposit->>'final')::numeric from public.reservations where id=vid)<>'9000/9000' then raise exception 'Extend did not recalculate deposit to 9000';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','deposit',vid,'{"final":0}'),'Укажите причину');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','deposit',vid,'{"final":0,"reason":"  "}'),'Укажите причину');
 perform pg_temp.cmd('deposit',vid,'{"final":0,"reason":"Все места заняты"}');
 if (select (deposit->>'calculated')::numeric||'/'||(deposit->>'final')::numeric||'/'||(deposit->>'reason')||'/'||(deposit->>'changedBy' is not null) from public.reservations where id=vid)<>'9000/0/Все места заняты/true' then raise exception 'Deposit override not stored: %',(select deposit from public.reservations where id=vid);end if;
 -- A later extend recalculates the estimate but keeps the hostess's override.
 perform pg_temp.cmd('extend',vid,'{"durationMin":240}');
 if (select (deposit->>'calculated')::numeric||'/'||(deposit->>'final')::numeric from public.reservations where id=vid)<>'12000/0' then raise exception 'Override lost on extend';end if;
 if (select count(*) from public.audit_logs where entity_id=vid and action_code like 'crm.reservation.%')<>4 then raise exception 'One audit row per command expected';end if;
 if (select count(*) from public.audit_logs where entity_id=vid and action_code='crm.reservation.extended')<>2 then raise exception 'Extend audit code wrong';end if;
 raise notice 'PASS: extend into next booking rejected; deposit recalculated on extend; override needs reason';
end $$;

-- manual discount survives extend
do $$
declare d date:=current_setting('test.d')::date;v uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 v:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Discount'),'startsAt',pg_temp.at(d,'21:00'),'durationMin',120,'partySize',4,'tableIds',jsonb_build_array(pg_temp.tbl('V2')),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('deposit',v,'{"final":4000,"reason":"Постоянный гость"}');
 perform pg_temp.cmd('extend',v,'{"durationMin":180}');
 if (select (deposit->>'calculated')||'/'||(deposit->>'final')||'/'||(deposit->>'reason') from public.reservations where id=v)<>'9000/7000/Постоянный гость' then raise exception 'Discount not kept on extend: %',(select deposit from public.reservations where id=v);end if;
 perform pg_temp.cmd('move',v,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('8'))));
 if (select deposit from public.reservations where id=v) is not null then raise exception 'Non-VIP table kept a deposit';end if;
 perform pg_temp.cmd('move',v,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('V2'))));
 if (select (deposit->>'calculated')||'/'||(deposit->>'final')||'/'||coalesce(deposit->>'reason','-') from public.reservations where id=v)<>'9000/9000/-' then raise exception 'Back to VIP must recalculate without the old discount';end if;
 raise notice 'PASS: manual discount survives extend';
end $$;

-- cancel needs cancel right; update (перенос) is not a cancellation; no_show counted
do $$
declare d date:=current_setting('test.d')::date;c1 uuid;c2 uuid;c3 uuid;g uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 c1:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Canceller'),'startsAt',pg_temp.at(d,'15:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('5')),'channel','call'))->>'id')::uuid;
 g:=pg_temp.guest_of(c1);
 c2:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',pg_temp.at(d,'17:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('5')),'channel','call'))->>'id')::uuid;
 c3:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',pg_temp.at(d,'19:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('5')),'channel','call'))->>'id')::uuid;
 -- Перенос: new time and party size.
 perform pg_temp.cmd('update',c1,jsonb_build_object('startsAt',pg_temp.at(d,'15:30'),'partySize',3));
 if (select starts_at=pg_temp.at(d,'15:30') and party_size=3 and state='booked' from public.reservations where id=c1) is not true then raise exception 'Update not applied';end if;
 if (select lower(period) from public.reservation_tables where reservation_id=c1)<>pg_temp.at(d,'15:30') then raise exception 'Update did not move the table period';end if;
 if (select details->'fields' from public.audit_logs where entity_id=c1 and action_code='crm.reservation.updated')<>'["party_size","starts_at"]'::jsonb
  or (select details->'before'->>'party_size' from public.audit_logs where entity_id=c1 and action_code='crm.reservation.updated')<>'2' then raise exception 'Update audit does not say what changed';end if;
 -- Фраза журнала: гость и часы брони по поясу заведения, прежнее время при переносе.
 if (select details->>'guest'||'|'||(details->>'date')||'|'||(details->>'start')||'–'||(details->>'end')||'|'||(details->'was'->>'start')||'|'||(details->>'state')
     from public.audit_logs where entity_id=c1 and action_code='crm.reservation.updated')<>'QA Canceller|'||d||'|15:30–16:30|15:00|booked'
  then raise exception 'Update audit lacks local times: %',(select details from public.audit_logs where entity_id=c1 and action_code='crm.reservation.updated');end if;
 if (select details->'was' from public.audit_logs where entity_id=c1 and action_code='crm.reservation.created')<>'null'::jsonb then raise exception 'Created audit must not carry a previous time';end if;
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','cancel',c2,'{}'),'Нет права отменять резервы');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','no_show',c3,'{}'),'Нет права отменять резервы');
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.cmd('cancel',c2,'{"reason":"Передумали"}');
 if (select state from public.reservations where id=c2)<>'cancelled' or (select active from public.reservation_tables where reservation_id=c2) then raise exception 'Cancel did not free the table';end if;
 -- The freed slot can be booked again.
 perform pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Replacement'),'startsAt',pg_temp.at(d,'17:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('5')),'channel','call'));
 -- No-show only once the booking has started.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','no_show',c3,'{}'),'Неявку можно отметить после начала резерва');
 update public.reservations set starts_at=now()-interval '1 minute' where id=c3;
 perform pg_temp.cmd('no_show',c3,'{}');
 if private.crm_guest_stats(current_setting('test.a')::uuid,g)-array['lastVisit','isNew','status','brief']<>'{"visits":0,"late":0,"avgLate":0,"noshow":1,"cancel":1}'::jsonb then raise exception 'Cancel stats wrong: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;
 raise notice 'PASS: cancel needs cancel right; update is not a cancellation';
end $$;

-- walk_in not counted as late
do $$
declare r jsonb;g uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 -- Next booking on table 6 in 90 minutes caps the walk-in duration.
 perform pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA After walk-in'),'startsAt',now()+interval '90 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('6')),'channel','call'));
 r:=pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('6')),'partySize',3,'guest',jsonb_build_object('name','QA Walker')));
 if (select state||'/'||channel||'/'||late_min||'/'||duration_min||'/'||(starts_at=now() and arrived_at=now()) from public.reservations where id=(r->>'id')::uuid)<>'seated/walk_in/0/90/true' then raise exception 'Walk-in stored wrong: %',(select to_jsonb(x) from public.reservations x where id=(r->>'id')::uuid);end if;
 g:=pg_temp.guest_of((r->>'id')::uuid);
 if private.crm_guest_stats(current_setting('test.a')::uuid,g)-array['lastVisit','isNew','status','brief']<>'{"visits":1,"late":0,"avgLate":0,"noshow":0,"cancel":0}'::jsonb then raise exception 'Walk-in stats wrong';end if;
 -- Without a following booking the walk-in gets 3 hours; without a guest it stays anonymous.
 r:=pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('2')),'partySize',2));
 if (select duration_min::text||'/'||coalesce(guest_id::text,'none') from public.reservations where id=(r->>'id')::uuid)<>'180/none' then raise exception 'Anonymous walk-in wrong';end if;
 perform set_config('test.walk',r->>'id',true);
 raise notice 'PASS: walk_in not counted as late';
end $$;

-- Свои столы блока, чтобы не зависеть от резервов соседних проверок.
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;c text;begin
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 foreach c in array array['S1','S2','S3'] loop
  insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,c,'QA shared '||c,1,4,40);
 end loop;
end $$;

-- несколько компаний за столом (499): фактическая посадка пересекается, резервы — нет
do $$
declare w uuid;w2 uuid;b uuid;s uuid;x uuid;d date:=current_setting('test.d')::date;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 -- Засидевшиеся не закрыты: рядом садятся ещё гости — без резерва, «Пришли» и пересадка.
 w:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S1')),'partySize',2))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '4 hours',arrived_at=now()-interval '4 hours',duration_min=180 where id=w;
 update public.reservation_tables set period=tstzrange(now()-interval '4 hours',now()-interval '1 hour') where reservation_id=w;
 w2:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S1')),'partySize',2))->>'id')::uuid;
 b:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Shared'),'startsAt',now()+interval '4 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('S1')),'channel','call'))->>'id')::uuid;
 if not (select holds from public.reservation_tables where reservation_id=b) then raise exception 'Booked row must hold the table';end if;
 if (select bool_or(holds) from public.reservation_tables where reservation_id in(w,w2)) then raise exception 'Seated rows must not hold';end if;
 -- Посадка без резерва за стол, который держит резерв.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Held'),'startsAt',now()+interval '10 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('S2')),'channel','call'))->>'id')::uuid;
 s:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S2')),'partySize',2))->>'id')::uuid;
 -- Пересадка сидящих к другим сидящим и «Пришли» за занятый стол.
 perform pg_temp.cmd('move',s,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S1'))));
 perform pg_temp.cmd('move',s,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S2'))));
 perform pg_temp.cmd('seat',x,'{}');
 if (select count(*) from public.reservation_tables t join public.reservations r on r.id=t.reservation_id
   where t.table_id=pg_temp.tbl('S2') and t.released_at is null and r.state='seated')<>2 then raise exception 'Two parties expected at table 5';end if;
 -- «Отменить» «Пришли» возвращает резерв, хотя за столом уже сидят другие.
 perform pg_temp.cmd('revert',x,'{}');
 if (select state from public.reservations where id=x)<>'booked' or not (select holds from public.reservation_tables where reservation_id=x) then raise exception 'Revert of seat';end if;
 -- Правка без смены времени и стола не спотыкается о соседей.
 perform pg_temp.cmd('update',x,'{"partySize":3}');
 -- Добавили стол, оставив тот, за которым уже сидят другие: проверяется только новый.
 perform pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S2')),'partySize',1));
 perform pg_temp.cmd('update',x,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S2'),pg_temp.tbl('S3'))));
 perform pg_temp.cmd('update',x,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S2'))));
 -- Добавить стол с сидящими — отказ.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',x,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S2'),pg_temp.tbl('S1')))),'занят в это время');
 -- Перенос времени на занятое сидящими — отказ, как новый резерв поверх них.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',x,jsonb_build_object('startsAt',now()+interval '20 minutes','durationMin',60)),'занят в это время');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA Over'),'startsAt',now()+interval '10 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('S2')),'channel','call')),'занят в это время');
 -- Закрыть одну компанию, пока вторая сидит.
 perform pg_temp.cmd('finish',s,'{}');
 perform pg_temp.cmd('finish',w2,'{}');
 perform pg_temp.cmd('finish',w,'{}');
 perform pg_temp.cmd('cancel',x,'{}');
 perform pg_temp.cmd('cancel',b,'{}');
 raise notice 'PASS: several parties share a table; bookings still exclusive';
end $$;

-- «Отменить» посадку, возвращающую «ждём» на время, занятое другим резервом, — отказ
do $$
declare x uuid;y uuid;s uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Revert'),'startsAt',now()+interval '2 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('S3')),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',x,'{}');
 -- Пока гости сидят, на то же время записали другой резерв напрямую (строки сидящих не держат стол).
 insert into public.reservations(id,account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state)
  select gen_random_uuid(),account_id,venue_id,business_date,starts_at,60,2,'call','booked' from public.reservations where id=x returning id into y;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  select account_id,y,pg_temp.tbl('S3'),tstzrange(starts_at,starts_at+interval '1 hour'),true from public.reservations where id=y;
 -- Отказ называет тот резерв, что держит время, а не сидящих без резерва.
 s:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('S3')),'partySize',2))->>'id')::uuid;
 update public.reservations set guest_id=pg_temp.guest_of(x) where id=y;
 update public.reservations set guest_id=null where id=x;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',x,'{}'),'QA Revert');
 delete from public.reservations where id=y;
 perform pg_temp.cmd('finish',s,'{}');
 perform pg_temp.cmd('finish',x,'{}');
 raise notice 'PASS: undo of seating refused when another booking holds the time';
end $$;

-- seat only today and not earlier than 3 hours before the start
do $$
declare d date:=current_setting('test.d')::date;e uuid;t uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 e:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Next week'),'startsAt',pg_temp.at(d,'16:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','call'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','seat',e,'{}'),'Рано отмечать приход: резерв на '||to_char(d,'DD.MM')||' 16:00');
 t:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Tonight'),'startsAt',now()+interval '4 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('9')),'channel','call'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','seat',t,'{}'),'Рано отмечать приход');
 raise notice 'PASS: seat time window';
end $$;

-- voided not counted in stats; revert rules
do $$
declare d date:=current_setting('test.d')::date;w jsonb;c jsonb;s uuid;g uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 w:=pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('8')),'partySize',2,'guest',jsonb_build_object('name','QA Voided')));
 g:=pg_temp.guest_of((w->>'id')::uuid);
 perform pg_temp.cmd('revert',(w->>'id')::uuid,'{}');
 if (select voided from public.reservations where id=(w->>'id')::uuid) is not true or (select active from public.reservation_tables where reservation_id=(w->>'id')::uuid) then raise exception 'Reverted walk-in not voided';end if;
 c:=pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',pg_temp.at(d,'16:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('3')),'channel','call'));
 if not exists(select 1 from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,(select business_date from public.reservations where id=(c->>'id')::uuid))->'reservations')x where x->>'id'=c->>'id') then raise exception 'Booking missing from its own hall day';end if;
 perform pg_temp.cmd('revert',(c->>'id')::uuid,'{}');
 if private.crm_guest_stats(current_setting('test.a')::uuid,g)-array['isNew','status','brief']<>'{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'::jsonb then raise exception 'Voided counted in stats: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;
 if exists(select 1 from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,(select business_date from public.reservations where id=(c->>'id')::uuid))->'reservations')x where x->>'id'=c->>'id') then raise exception 'Voided booking shown in the hall';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',c->>'id','{}'),'Отменить можно');
 -- Seat → revert by another user is refused; by the author within 5 minutes it restores the booking.
 s:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',now()+interval '10 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('8')),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',s,'{}');
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',s,'{}'),'Отменить можно');
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.cmd('revert',s,'{}');
 if (select state||'/'||coalesce(arrived_at::text,'-')||'/'||coalesce(late_min::text,'-') from public.reservations where id=s)<>'booked/-/-' then raise exception 'Seat revert did not restore booking';end if;
 if (select period from public.reservation_tables where reservation_id=s)<>tstzrange(now()+interval '10 minutes',now()+interval '70 minutes') then raise exception 'Seat revert did not restore the period';end if;
 -- Older than 5 minutes: refused.
 perform pg_temp.cmd('seat',s,'{}');
 update private.crm_reservation_requests set created_at=now()-interval '6 minutes' where reservation_id=s and action='seat' and reverted_at is null;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',s,'{}'),'Отменить можно');
 -- Finish shortens the period; revert of finish reopens it.
 perform pg_temp.cmd('finish',s,'{}');
 if (select not(isempty(period) or upper(period)=now()) from public.reservation_tables where reservation_id=s) or (select state||'/'||(finished_at=now()) from public.reservations where id=s)<>'finished/true' then raise exception 'Finish did not shorten the period';end if;
 perform pg_temp.cmd('revert',s,'{}');
 if (select state||'/'||(finished_at is null) from public.reservations where id=s)<>'seated/true' or (select upper(period) from public.reservation_tables where reservation_id=s)<>now()+interval '70 minutes' then raise exception 'Finish revert did not reopen the table';end if;
 if (select count(*) from public.audit_logs where entity_id=s and action_code='crm.reservation.reverted')<>2 then raise exception 'Revert audit missing';end if;
 raise notice 'PASS: voided not counted in stats; revert rules';
end $$;

-- details: cars, rules, hookah, phone go to the reservation and the guest
do $$
declare d date:=current_setting('test.d')::date;r1 uuid:=current_setting('test.r1')::uuid;g uuid;t uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 g:=pg_temp.guest_of(r1);
 perform pg_temp.cmd('details',r1,'{"cars":["А123ВС77"],"rulesAck":true,"hookah":{"prepare":true,"mix":"Ягоды"},"wishes":"У окна","channel":"telegram"}');
 if (select cars='{А123ВС77}' and rules_ack and hookah->>'mix'='Ягоды' and wishes='У окна' and channel='telegram' from public.reservations where id=r1) is not true then raise exception 'Details not stored on reservation';end if;
 if (select rules_ack_at is not null and 'А123ВС77'=any(cars) from private.crm_guests where id=g) is not true then raise exception 'Details not stored on guest';end if;
 t:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Telegram','contactKind','telegram','contact','@qa_tg'),'startsAt',pg_temp.at(d,'13:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('3')),'channel','telegram'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','details',t,'{"phone":"+7 916 111 22 33"}'),'уже записан');
 perform pg_temp.cmd('details',t,'{"phone":"8 903 000-11-22"}');
 if (select phone_key from private.crm_guests where id=pg_temp.guest_of(t)) is distinct from '9030001122' then raise exception 'Phone from details not stored';end if;
 -- Журнал читают и без права на подробности гостя: ни номеров машин, ни телефона в значениях.
 if (select details->'fields' ? 'cars' and details->'after'->'cars'='1'::jsonb and details->'before'->'cars'='0'::jsonb
     from public.audit_logs where entity_id=r1 and action_code='crm.reservation.updated' and details->>'action'='details') is not true
  then raise exception 'Details audit must keep the cars field with a count only: %',(select details from public.audit_logs where entity_id=r1 and details->>'action'='details');end if;
 if exists(select 1 from public.audit_logs where action_code like 'crm.reservation.%' and entity_id in(r1,t) and(details::text like '%А123ВС77%' or details::text like '%9030001122%' or details::text like '%903 000%'))
  then raise exception 'Reservation audit leaks car plates or the guest phone';end if;
 raise notice 'PASS: details go to reservation and guest';
end $$;

-- hall day includes after-midnight booking; phone only with details right
do $$
declare d date:=current_setting('test.d')::date;n uuid;x jsonb;r jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 n:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',pg_temp.guest_of(current_setting('test.r1')::uuid)),'startsAt',pg_temp.at(d+1,'00:30'),'durationMin',150,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('2')),'channel','call'))->>'id')::uuid;
 if (select business_date from public.reservations where id=n)<>d then raise exception 'After-midnight booking got the wrong business date';end if;
 x:=public.crm_hall_day(current_setting('test.va')::uuid,d);
 select e into r from jsonb_array_elements(x->'reservations')e where e->>'id'=n::text;
 if r is null then raise exception 'Hall day lost the after-midnight booking';end if;
 if r->'tableIds'<>jsonb_build_array(pg_temp.tbl('2')) or r->'guest'->>'phone' is distinct from '+79161112233' or r->'guest'->>'name' is distinct from 'QA Main' then raise exception 'Hall day reservation shape wrong: %',r;end if;
 if x->>'businessDate'<>d::text or x->>'timezone'<>'Europe/Moscow' or (x->>'dayStartHour')::integer<>9 or (x->>'canManage')::boolean is not true or (x->>'canCancel')::boolean is not true then raise exception 'Hall day header wrong';end if;
 if not exists(select 1 from jsonb_array_elements(x->'tables')t where t->>'code'='7' and (t->>'closedToday')::boolean) then raise exception 'Closed table not marked';end if;
 if jsonb_array_length(x->'halls')<1 then raise exception 'Halls missing';end if;
 if exists(select 1 from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,d+1)->'reservations')e where e->>'id'=n::text) then raise exception 'After-midnight booking leaked into the next day';end if;
 perform pg_temp.as_user(current_setting('test.m'));
 x:=public.crm_hall_day(current_setting('test.va')::uuid,d);
 select e into r from jsonb_array_elements(x->'reservations')e where e->>'id'=n::text;
 if r->'guest'->'phone'<>'null'::jsonb or r->'guest'->'note'<>'null'::jsonb or r->'guest'->'prefs'<>'[]'::jsonb or (x->>'canCancel')::boolean or (x->>'canSeeDetails')::boolean then raise exception 'Details leaked without the right: %',r->'guest';end if;
 if r->'guest'->'stats' is null then raise exception 'Stats missing';end if;
 raise notice 'PASS: hall day includes after-midnight booking';
end $$;

-- request key retry returns same result
do $$
declare d date:=current_setting('test.d')::date;req uuid:=gen_random_uuid();input jsonb;a jsonb;b jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 input:=jsonb_build_object('guest',jsonb_build_object('name','QA Retry'),'startsAt',pg_temp.at(d,'12:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','call');
 a:=pg_temp.cmd('create',null,input,req);b:=pg_temp.cmd('create',null,input,req);
 if a is distinct from b then raise exception 'Retry changed result: % %',a,b;end if;
 if (select count(*) from public.reservations where starts_at=pg_temp.at(d,'12:00') and venue_id=current_setting('test.va')::uuid)<>1 then raise exception 'Retry created a second booking';end if;
 -- 479: the same key with edited input (form restored after an app update) returns the
 -- booking already made, marked repeated: no second booking, the first unchanged.
 b:=pg_temp.cmd('create',null,input||'{"partySize":3}',req);
 if b->>'id' is distinct from a->>'id' or (b->>'repeated')::boolean is not true then raise exception 'Edited create repeat: %',b;end if;
 if (select party_size from public.reservations where id=(a->>'id')::uuid)<>2 then raise exception 'Edited create repeat changed the booking';end if;
 if (b->>'partySize')::integer is distinct from 2 then raise exception 'Repeat must report the stored party size: %',b;end if;
 if (b->>'guestId') is distinct from (select guest_id::text from public.reservations where id=(a->>'id')::uuid) then raise exception 'Repeat must report the stored guest: %',b;end if;
 if (select count(*) from public.reservations where venue_id=current_setting('test.va')::uuid and business_date=d and party_size in(2,3) and starts_at=pg_temp.at(d,'12:00'))<>1 then raise exception 'Edited create repeat created a second booking';end if;
 -- A create key is still not a key for another command.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L,%L)','extend',a->>'id','{"durationMin":90}',req),'Запрос уже использован');
 -- 479: the same command of the same booking with the same key and edited input (the
 -- answer was lost during a deploy) is not applied twice: «Изменение уже сохранено…».
 declare ureq uuid:=gen_random_uuid();begin
  perform pg_temp.cmd('extend',(a->>'id')::uuid,'{"durationMin":90}',ureq);
  perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L,%L)','extend',a->>'id','{"durationMin":120}',ureq),'Изменение уже сохранено — обновите карточку и проверьте');
  if (select duration_min from public.reservations where id=(a->>'id')::uuid)<>90 then raise exception 'Edited update repeat applied twice';end if;
 end;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','extend',a->>'id','{"durationMin":20}'),'Проверьте');
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,%L,%s,%L,%L)',current_setting('test.va'),'extend',a->>'id',99,gen_random_uuid(),'{"durationMin":90}'),'Резерв уже изменился');
 raise notice 'PASS: request key retry returns same result';
end $$;

-- guest search birthday uses the venue business date
do $$
declare va uuid:=current_setting('test.va')::uuid;tz text;h integer;bd date;x jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 -- Day starts an hour from now, so the business date is yesterday (at 23:xx Moscow use
 -- Vladivostok, where it is 06:xx).
 tz:=case when extract(hour from now() at time zone 'Europe/Moscow')=23 then 'Asia/Vladivostok' else 'Europe/Moscow' end;
 h:=extract(hour from now() at time zone tz)::integer+1;
 update public.sales_settings set timezone=tz,day_start_hour=h where venue_id=va;
 bd:=private.crm_business_date(now(),tz,h);
 if bd<>(now() at time zone tz)::date-1 then raise exception 'Birthday fixture did not shift the business date';end if;
 update private.crm_guests set local_data=local_data||jsonb_build_object('day',extract(day from bd)::integer,'month',extract(month from bd)::integer) where id=pg_temp.guest_of(current_setting('test.r1')::uuid);
 select e into x from jsonb_array_elements(public.crm_guest_search(va,'QA Main'))e where e->>'name'='QA Main';
 if (x->'flags'->>'birthdayToday')::boolean is not true then raise exception 'Search birthday not on business date: %',x;end if;
 perform pg_temp.clock(false);
 raise notice 'PASS: guest search birthday uses business date';
end $$;

-- device check blocks writes
do $$begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 create or replace function private.crm_hall_device_allowed(p_venue uuid) returns boolean language sql stable set search_path=public,pg_catalog as $f$ select false $f$;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',current_setting('test.walk'),'{}'),'только с рабочей станции');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','walk_in',jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('4')),'partySize',2)),'только с рабочей станции');
 if (public.crm_hall_day(current_setting('test.va')::uuid,null)->>'canManage')::boolean then raise exception 'canManage true off the workstation';end if;
 -- The right is checked before the device: without it the answer is «нет права», not «только со станции».
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','cancel',current_setting('test.r1'),'{}'),'Нет права отменять резервы');
 perform pg_temp.as_user(current_setting('test.u'));
 create or replace function private.crm_hall_device_allowed(p_venue uuid) returns boolean language sql stable set search_path=public,pg_catalog as $f$ select true $f$;
 raise notice 'PASS: device check blocks writes';
end $$;

-- RLS: tables readable with view_reservations, writable only with org.manage_venues; reservations not writable directly
do $$
declare n integer;begin
 perform pg_temp.as_user(current_setting('test.m'));
 set local role authenticated;
 select count(*) into n from public.venue_tables where venue_id=current_setting('test.va')::uuid;
 if n<9 then raise exception 'Hall user cannot read tables';end if;
 select count(*) into n from public.reservations where venue_id=current_setting('test.va')::uuid;
 if n=0 then raise exception 'Hall user cannot read reservations';end if;
 begin update public.venue_tables set name='hacked' where venue_id=current_setting('test.va')::uuid;
  get diagnostics n=row_count;if n>0 then raise exception 'Tables writable without org.manage_venues';end if;
 exception when insufficient_privilege then null;end;
 begin update public.reservations set party_size=1;raise exception 'Reservations writable directly';exception when insufficient_privilege then null;end;
 begin insert into public.reservation_tables(account_id,reservation_id,table_id,period)values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'empty');raise exception 'Reservation tables writable directly';exception when insufficient_privilege then null;end;
 reset role;
 perform pg_temp.as_user(current_setting('test.u'));
 set local role authenticated;
 update public.venue_tables set name='QA renamed' where code='1' and venue_id=current_setting('test.va')::uuid;
 get diagnostics n=row_count;if n<>1 then raise exception 'Manager could not rename a table';end if;
 -- archived_by is always the current user, whatever the request says.
 update public.venue_tables set archived_at=now(),archived_by=current_setting('test.m')::uuid where code='7' and venue_id=current_setting('test.va')::uuid;
 if (select archived_by from public.venue_tables where code='7' and venue_id=current_setting('test.va')::uuid) is distinct from current_setting('test.u')::uuid then raise exception 'archived_by not forced to the current user';end if;
 update public.venue_tables set archived_at=null where code='7' and venue_id=current_setting('test.va')::uuid;
 if (select archived_by from public.venue_tables where code='7' and venue_id=current_setting('test.va')::uuid) is not null then raise exception 'archived_by not cleared on restore';end if;
 begin insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests)select account_id,venue_id,hall_id,'1','dup',1,2 from public.venue_tables where code='1' and venue_id=current_setting('test.va')::uuid;
  raise exception 'Duplicate table code accepted';exception when unique_violation then null;end;
 reset role;
 raise notice 'PASS: RLS on tables and reservations';
end $$;

-- reorder: atomic, exactly the live tables of one hall, needs org.manage_venues
do $$
declare ids uuid[];h uuid;v uuid:=current_setting('test.va')::uuid;begin
 select hall_id into h from public.venue_tables where venue_id=v and archived_at is null group by hall_id order by count(*) desc limit 1;
 select array_agg(id order by code desc) into ids from public.venue_tables where venue_id=v and hall_id=h and archived_at is null;
 perform pg_temp.as_user(current_setting('test.m'));
 set local role authenticated;
 begin perform public.venue_tables_reorder(v,ids);raise exception 'Reorder allowed without org.manage_venues';exception when others then if sqlerrm not like 'Недостаточно прав%' then raise;end if;end;
 reset role;
 perform pg_temp.as_user(current_setting('test.u'));
 set local role authenticated;
 begin perform public.venue_tables_reorder(v,ids[2:]);raise exception 'Partial list accepted';exception when others then if sqlerrm not like 'Список столов устарел%' then raise;end if;end;
 perform public.venue_tables_reorder(v,ids);
 reset role;
 if (select array_agg(id order by sort_order) from public.venue_tables where venue_id=v and hall_id=h and archived_at is null) is distinct from ids then raise exception 'Reorder did not apply';end if;
 raise notice 'PASS: reorder tables';
end $$;

-- month load: bookings per business day; cancelled and walk-ins not counted
do $$
declare v uuid:=current_setting('test.va')::uuid;d date:=current_setting('test.d')::date+1;n0 integer;n1 integer;rid uuid;x jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 select coalesce(max((e->>'count')::integer),0) into n0 from jsonb_array_elements(public.crm_hall_month_load(v,d))e where (e->>'date')::date=d;
 rid:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Month'),'startsAt',pg_temp.at(d,'20:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Month 2'),'startsAt',pg_temp.at(d,'21:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('3')),'channel','call'));
 x:=public.crm_hall_month_load(v,date_trunc('month',d)::date+20);
 select coalesce(max((e->>'count')::integer),0) into n1 from jsonb_array_elements(x)e where (e->>'date')::date=d;
 if n1<>n0+2 then raise exception 'Month load did not count new bookings: % → %',n0,n1;end if;
 if exists(select 1 from jsonb_array_elements(x)e where date_trunc('month',(e->>'date')::date)<>date_trunc('month',d)) then raise exception 'Month load leaked another month: %',x;end if;
 perform pg_temp.cmd('cancel',rid,'{}');
 select coalesce(max((e->>'count')::integer),0) into n1 from jsonb_array_elements(public.crm_hall_month_load(v,d))e where (e->>'date')::date=d;
 if n1<>n0+1 then raise exception 'Cancelled booking still counted';end if;
 perform pg_temp.fails('select public.crm_hall_month_load(current_setting(''test.va'')::uuid,null)','Проверьте месяц');
 perform pg_temp.fails('select public.crm_hall_month_load(gen_random_uuid(),current_date)','Заведение изменилось');
 perform pg_temp.as_user(current_setting('test.m'));
 if public.crm_hall_month_load(v,d) is null then raise exception 'Month load needs only view_reservations';end if;
 raise notice 'PASS: month load counts bookings per day';
end $$;

-- businessDate backstop: the client's business date must match the computed one
do $$
declare d date:=current_setting('test.d')::date+2;input jsonb;rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 -- 07:30 next calendar morning belongs to d (day starts at 09:00); the client meant d.
 input:=jsonb_build_object('guest',jsonb_build_object('name','QA Night'),'startsAt',pg_temp.at(d+1,'07:30'),'businessDate',d::text,'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('1')),'channel','call');
 rid:=(pg_temp.cmd('create',null,input)->>'id')::uuid;
 if (select business_date from public.reservations where id=rid)<>d then raise exception 'Night booking got the wrong day';end if;
 -- 07:30 on d itself is the previous business day: refused when the client said d.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',input||jsonb_build_object('startsAt',pg_temp.at(d,'07:30'))),'Время не попадает в выбранный день');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',rid,jsonb_build_object('startsAt',pg_temp.at(d,'07:30'),'businessDate',d::text)),'Время не попадает в выбранный день');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',input||'{"businessDate":5}'),'Время не попадает в выбранный день');
 raise notice 'PASS: businessDate backstop';
end $$;

-- guest search for a booking: by id, favourite tables, phone presence, rules, cars only with details
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;g uuid;x jsonb;k integer;rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key,cars,rules_ack_at)values(a,v,'{"name":"QA Favourite"}','9035550011','{К001КК77}',now()-interval '3 days')returning id into g;
 -- Two visits at table 4, one at table 5: only table 4 is a favourite.
 foreach k in array array[14,21,28] loop
  rid:=gen_random_uuid();
  insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,late_min,channel)
   values(rid,a,v,g,current_date-k,now()-make_interval(days=>k),120,2,'finished',now()-make_interval(days=>k),now()-make_interval(days=>k)+interval '2 hours',0,'call');
  insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
   values(a,rid,pg_temp.tbl(case when k=28 then '5' else '4' end),tstzrange(now()-make_interval(days=>k),now()-make_interval(days=>k)+interval '2 hours'),true);
 end loop;
 x:=public.crm_guest_search(v,g::text);
 if jsonb_array_length(x)<>1 or x->0->>'id'<>g::text then raise exception 'Search by guest id failed: %',x;end if;
 if x->0->'favTables'<>jsonb_build_array(pg_temp.tbl('4')) then raise exception 'Favourite tables wrong: %',x->0->'favTables';end if;
 if (x->0->>'hasPhone')::boolean is not true or x->0->>'rulesAckAt' is null or x->0->'cars'<>'["К001КК77"]'::jsonb then raise exception 'Booking fields wrong: %',x->0;end if;
 if jsonb_array_length(public.crm_guest_search(v,upper(g::text)))<>1 then raise exception 'Search by id is case-sensitive';end if;
 if jsonb_array_length(public.crm_guest_search(v,gen_random_uuid()::text))<>0 then raise exception 'Unknown id matched a guest';end if;
 perform pg_temp.as_user(current_setting('test.m'));
 x:=public.crm_guest_search(v,g::text);
 if x->0->'cars'<>'[]'::jsonb or x->0->'phone'<>'null'::jsonb or (x->0->>'hasPhone')::boolean is not true then raise exception 'Cars or phone leaked without details: %',x->0;end if;
 raise notice 'PASS: guest search for a booking';
end $$;

-- mini card: guest card fields in the hall day, a guest attached to an overstayed walk-in, a time change is not a cancellation
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;t uuid;g uuid;w uuid;b uuid;rid uuid;k integer;x jsonb;r jsonb;st jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'10','QA table 10',1,4,12)returning id into t;
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(a,v,
  '{"name":"QA Card","note":"Любит тишину","personality":["Спокойный"," "],"hobbies":[],"alcohol":"Белое сухое","mobility":null}','9037770011')returning id into g;
 -- Two finished visits at table 10: it is the favourite table.
 foreach k in array array[10,17] loop
  rid:=gen_random_uuid();
  insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,late_min,channel)
   values(rid,a,v,g,current_date-k,now()-make_interval(days=>k),120,2,'finished',now()-make_interval(days=>k),now()-make_interval(days=>k)+interval '2 hours',0,'call');
  insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)values(a,rid,t,tstzrange(now()-make_interval(days=>k),now()-make_interval(days=>k)+interval '2 hours'),true);
 end loop;
 -- Walk-in without a guest that has overstayed: guest attached by phone, the time is left alone.
 w:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(t),'partySize',2))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '4 hours',arrived_at=now()-interval '4 hours',duration_min=60 where id=w;
 update public.reservation_tables set period=tstzrange(now()-interval '4 hours',now()-interval '3 hours') where reservation_id=w;
 perform pg_temp.cmd('update',w,jsonb_build_object('guest',jsonb_build_object('name','Кто-то','contactKind','phone','contact','8 903 777-00-11')));
 if pg_temp.guest_of(w) is distinct from g then raise exception 'Walk-in not attached to the guest found by phone';end if;
 if (select state||'/'||duration_min from public.reservations where id=w)<>'seated/60' then raise exception 'Attaching a guest changed the visit';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',w,'{"durationMin":90}'),'Новое время окончания уже прошло');
 perform pg_temp.cmd('finish',w,'{}');
 -- Moving a booking to another time keeps it a booking: no cancellation in the guest history.
 b:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',now()+interval '2 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(t),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('update',b,jsonb_build_object('startsAt',now()+interval '3 hours','durationMin',90,'partySize',3));
 st:=private.crm_guest_stats(a,g);
 if (select state||'/'||duration_min||'/'||party_size from public.reservations where id=b)<>'booked/90/3' or (st->>'cancel')::integer<>0 or (st->>'visits')::integer<>3 then raise exception 'Time change counted as a cancellation: %',st;end if;
 -- Hall day guest: grouped preferences, note, group, favourite tables; preferences and note only with details.
 x:=public.crm_hall_day(v,null);
 select e into r from jsonb_array_elements(x->'reservations')e where e->>'id'=b::text;
 if r->'guest'->'prefs'<>'[{"kind":"personality","values":["Спокойный"]},{"kind":"alcohol","values":["Белое сухое"]}]'::jsonb
  or r->'guest'->>'note' is distinct from 'Любит тишину' or not(r->'guest'?'group') or r->'guest'->'favTables'<>jsonb_build_array(t) then raise exception 'Hall day guest card wrong: %',r->'guest';end if;
 perform pg_temp.cmd('details',b,'{"cars":["Е001ЕЕ77"]}');
 update public.reservations set starts_at=now()-interval '1 minute' where id=b;
 perform pg_temp.cmd('no_show',b,'{"reason":"Не дозвонились"}');
 if (private.crm_guest_stats(a,g)->>'noshow')::integer<>1 then raise exception 'No-show not counted';end if;
 perform pg_temp.as_user(current_setting('test.m'));
 select e into r from jsonb_array_elements(public.crm_hall_day(v,null)->'reservations')e where e->>'id'=b::text;
 if r->'guest'->'prefs'<>'[]'::jsonb or r->'guest'->'note'<>'null'::jsonb or r->'guest'->'favTables'<>jsonb_build_array(t) or r->'cars'<>'[]'::jsonb then raise exception 'Guest card without details wrong: %',r;end if;
 raise notice 'PASS: mini card fields, walk-in guest, time change';
end $$;

-- move seated guests: per-table periods (the old table is released at the move, the new one is taken from now)
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;ta uuid;tb uuid;tc uuid;g uuid;y uuid;z uuid;x uuid;rid uuid;w uuid;k integer;st jsonb;r jsonb;bd date;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 bd:=private.crm_business_date(now(),'Europe/Moscow',(select day_start_hour from public.sales_settings where venue_id=v));
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'11','QA table 11',1,4,13)returning id into ta;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'12','QA table 12',1,4,14)returning id into tb;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'13','QA table 13',1,4,15)returning id into tc;
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,v,'{"name":"QA Mover"}')returning id into g;
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,v,'{"name":"QA Before"}')returning id into y;
 -- Table 12: earlier guests sat from 90 to 30 minutes ago and left.
 rid:=gen_random_uuid();
 insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,late_min,channel)
  values(rid,a,v,y,bd,now()-interval '90 minutes',120,2,'finished',now()-interval '90 minutes',now()-interval '30 minutes',0,'call');
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)values(a,rid,tb,tstzrange(now()-interval '90 minutes',now()-interval '30 minutes'),true);
 -- Our guests at table 11 since an hour ago, booked for 4 hours.
 x:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(ta),'partySize',2,'guest',jsonb_build_object('id',g)))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '60 minutes',arrived_at=now()-interval '60 minutes',duration_min=240 where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '60 minutes',now()+interval '3 hours') where reservation_id=x;
 -- Table 12 was busy during part of their stay, but is free now: the move is accepted.
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(tb)));
 if (select count(*) from public.reservation_tables where reservation_id=x)<>2
  or (select period from public.reservation_tables where reservation_id=x and table_id=ta)<>tstzrange(now()-interval '60 minutes',now())
  or (select released_at from public.reservation_tables where reservation_id=x and table_id=ta) is distinct from now()
  or (select period from public.reservation_tables where reservation_id=x and table_id=tb and released_at is null)<>tstzrange(now(),now()+interval '3 hours')
  then raise exception 'Move did not split the periods: %',(select jsonb_agg(to_jsonb(t)-'account_id') from public.reservation_tables t where reservation_id=x);end if;
 -- The hall shows the guests only at table 12; table 11 is free right away.
 select e into r from jsonb_array_elements(public.crm_hall_day(v,null)->'reservations')e where e->>'id'=x::text;
 if r->'tableIds'<>jsonb_build_array(tb) then raise exception 'Hall day still shows the old table: %',r->'tableIds';end if;
 w:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(ta),'partySize',2))->>'id')::uuid;
 perform pg_temp.cmd('revert',w,'{}');
 -- A third table with other guests: both parties sit there (499).
 w:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(tc),'partySize',2))->>'id')::uuid;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(tc)));
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(tb)));
 perform pg_temp.cmd('finish',w,'{}');
 -- Extend after the move: only the current table grows; the closed one keeps its period.
 perform pg_temp.cmd('extend',x,'{"durationMin":300}');
 if (select period from public.reservation_tables where reservation_id=x and table_id=tb and released_at is null)<>tstzrange(now(),now()+interval '4 hours')
  or (select period from public.reservation_tables where reservation_id=x and table_id=ta)<>tstzrange(now()-interval '60 minutes',now()) then raise exception 'Extend after move changed the wrong rows';end if;
 -- Finish after the move: the current table is released now, the closed row is history.
 perform pg_temp.cmd('finish',x,'{}');
 if (select state from public.reservations where id=x)<>'finished' or not(select isempty(period) from public.reservation_tables where reservation_id=x and table_id=tb and released_at is null)
  or (select period from public.reservation_tables where reservation_id=x and table_id=ta)<>tstzrange(now()-interval '60 minutes',now()) then raise exception 'Finish after move changed the wrong rows';end if;
 -- Undo the finish: back at table 12 until the booked end.
 perform pg_temp.cmd('revert',x,'{}');
 if (select state from public.reservations where id=x)<>'seated' or (select period from public.reservation_tables where reservation_id=x and table_id=tb and released_at is null)<>tstzrange(now(),now()+interval '4 hours') then raise exception 'Revert of finish after move wrong';end if;
 -- One visit, however many tables it used.
 st:=private.crm_guest_stats(a,g);
 if (st->>'visits')::integer<>1 then raise exception 'Moved visit double-counted: %',st;end if;
 -- Favourite tables count visits, not table rows: one visit with two stints at table 13 is not a favourite.
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,v,'{"name":"QA Back and forth"}')returning id into z;
 rid:=gen_random_uuid();
 insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,late_min,channel)
  values(rid,a,v,z,current_date-20,now()-interval '20 days',240,2,'finished',now()-interval '20 days',now()-interval '20 days'+interval '4 hours',0,'call');
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active,released_at)values
  (a,rid,tc,tstzrange(now()-interval '20 days',now()-interval '20 days'+interval '1 hour'),true,now()-interval '20 days'+interval '1 hour'),
  (a,rid,ta,tstzrange(now()-interval '20 days'+interval '1 hour',now()-interval '20 days'+interval '2 hours'),true,now()-interval '20 days'+interval '2 hours'),
  (a,rid,tc,tstzrange(now()-interval '20 days'+interval '2 hours',now()-interval '20 days'+interval '4 hours'),true,null);
 if exists(select 1 from private.crm_guest_fav_tables(a,v,array[z])) then raise exception 'One visit made a favourite table';end if;
 -- The hall day carries the occupancy rows the constraint uses: the closed stint at 11 and the current one at 12.
 select e into r from jsonb_array_elements(public.crm_hall_day(v,null)->'reservations')e where e->>'id'=x::text;
 if jsonb_array_length(r->'stints')<>2 or (r->'stints'->0->>'tableId')::uuid<>ta or (r->'stints'->0->>'current')::boolean or (r->'stints'->0->>'to')::timestamptz<>now()
  or (r->'stints'->1->>'tableId')::uuid<>tb or not(r->'stints'->1->>'current')::boolean or (r->'stints'->1->>'from')::timestamptz<>now() then raise exception 'Hall day stints wrong: %',r->'stints';end if;
 -- A booking whose time has started moves onto a table whose guests left 10 minutes ago: taken from now.
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'14','QA table 14',1,4,16)returning id into tc;
 rid:=gen_random_uuid();
 insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,late_min,channel)
  values(rid,a,v,y,bd,now()-interval '100 minutes',120,2,'finished',now()-interval '100 minutes',now()-interval '10 minutes',0,'call');
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)values(a,rid,tc,tstzrange(now()-interval '100 minutes',now()-interval '10 minutes'),true);
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'15','QA table 15',1,4,17)returning id into w;
 rid:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',z),'startsAt',now()-interval '20 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(w),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('move',rid,jsonb_build_object('tableIds',jsonb_build_array(tc)));
 if (select period from public.reservation_tables where reservation_id=rid and released_at is null)<>tstzrange(now(),now()+interval '100 minutes') then raise exception 'Late booking move not taken from now';end if;
 raise notice 'PASS: move seated guests uses per-table periods';
end $$;

-- deposit follows the stints: VIP time before a move is kept, VIP after a move is counted from the move
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;vip uuid;vip2 uuid;reg uuid;reg2 uuid;x uuid;reg3 uuid;
 dep text;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,is_vip,vip_hour_price,sort_order)values(a,v,h,'V7','QA VIP 7',1,8,true,3000,20)returning id into vip;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,is_vip,vip_hour_price,sort_order)values(a,v,h,'V8','QA VIP 8',1,8,true,3000,21)returning id into vip2;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'18','QA table 18',1,8,22)returning id into reg;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'19','QA table 19',1,8,23)returning id into reg2;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'22','QA table 22',1,8,26)returning id into reg3;
 -- VIP for 3 hours, a concession of 2 000, moved to a regular table after 1 h 10 min: 2 started hours on VIP.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA VIP mover'),'startsAt',now()-interval '70 minutes','durationMin',180,'partySize',2,'tableIds',jsonb_build_array(vip),'channel','call'))->>'id')::uuid;
 if (select deposit->>'calculated' from public.reservations where id=x)::numeric<>9000 then raise exception 'VIP 3 h deposit not 9000';end if;
 perform pg_temp.cmd('deposit',x,'{"final":7000,"reason":"Постоянный гость"}');
 perform pg_temp.cmd('seat',x,'{}');
 update public.reservations set arrived_at=starts_at where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '70 minutes',now()+interval '110 minutes') where reservation_id=x;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(reg)));
 select (deposit->>'calculated')||'/'||(deposit->>'final') into dep from public.reservations where id=x;
 if dep<>'6000/4000' then raise exception 'VIP→regular deposit: % (want 6000/4000: 2 started hours, concession kept)',dep;end if;
 -- Extending at the regular table does not change the VIP part.
 perform pg_temp.cmd('extend',x,'{"durationMin":240}');
 if (select deposit->>'calculated' from public.reservations where id=x)::numeric<>6000 then raise exception 'Extend after VIP move changed the VIP part';end if;
 -- VIP for 2 hours, moved after 1 h 10 min: still 2 started hours.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA VIP two'),'startsAt',now()-interval '70 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(vip2),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',x,'{}');
 update public.reservations set arrived_at=starts_at where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '70 minutes',now()+interval '50 minutes') where reservation_id=x;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(reg2)));
 if (select deposit->>'calculated' from public.reservations where id=x)::numeric<>6000 then raise exception 'VIP 2 h moved after 1 h 10 min: want 2 started hours';end if;
 -- Regular for 3 hours, moved to VIP after 1 hour: VIP counted from the move, 2 hours.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA to VIP'),'startsAt',now()-interval '60 minutes','durationMin',180,'partySize',2,'tableIds',jsonb_build_array(reg3),'channel','call'))->>'id')::uuid;
 if (select deposit from public.reservations where id=x) is not null then raise exception 'Regular table got a deposit';end if;
 perform pg_temp.cmd('seat',x,'{}');
 update public.reservations set arrived_at=starts_at where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '60 minutes',now()+interval '120 minutes') where reservation_id=x;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(vip)));
 select (deposit->>'calculated')||'/'||(deposit->>'final') into dep from public.reservations where id=x;
 if dep<>'6000/6000' then raise exception 'Regular→VIP deposit: % (want 6000: 2 hours from the move)',dep;end if;
 raise notice 'PASS: deposit follows the table stints';
end $$;

-- deposit after a move off VIP counts the booked time on VIP, not the time since arrival
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;vip uuid;vip2 uuid;vip3 uuid;reg uuid;reg2 uuid;x uuid;dep text;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,is_vip,vip_hour_price,sort_order)values(a,v,h,'V11','QA VIP 11',1,8,true,3000,30)returning id into vip;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,is_vip,vip_hour_price,sort_order)values(a,v,h,'V12','QA VIP 12',1,8,true,3000,31)returning id into vip2;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,is_vip,vip_hour_price,sort_order)values(a,v,h,'V13','QA VIP 13',1,8,true,3000,32)returning id into vip3;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'31','QA table 31',1,8,33)returning id into reg;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'32','QA table 32',1,8,34)returning id into reg2;
 -- Late: VIP 3 h from 70 min ago, arrived 40 min late, moved now: VIP held 70 min of booked time, 2 hours, not 1.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA VIP late'),'startsAt',now()-interval '70 minutes','durationMin',180,'partySize',2,'tableIds',jsonb_build_array(vip),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',x,'{}');
 update public.reservations set arrived_at=now()-interval '30 minutes' where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '30 minutes',now()+interval '110 minutes') where reservation_id=x;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(reg)));
 if (select lower(period) from public.reservation_tables where reservation_id=x and table_id=vip)<>now()-interval '30 minutes' then raise exception 'Late arrival: VIP stint not from arrival';end if;
 select (deposit->>'calculated')||'/'||(deposit->>'final') into dep from public.reservations where id=x;
 if dep<>'6000/6000' then raise exception 'Late arrival then move off VIP: % (want 6000: 70 min of booked time)',dep;end if;
 -- Early: VIP 2 h from 90 min ago, arrived an hour early, moved now: 90 min of booked time, 2 hours, not 3.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA VIP early'),'startsAt',now()-interval '90 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(vip2),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',x,'{}');
 update public.reservations set arrived_at=now()-interval '150 minutes' where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '150 minutes',now()+interval '30 minutes') where reservation_id=x;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(reg2)));
 select (deposit->>'calculated')||'/'||(deposit->>'final') into dep from public.reservations where id=x;
 if dep<>'6000/6000' then raise exception 'Early arrival then move off VIP: % (want 6000, not more than unmoved)',dep;end if;
 -- Unmoved late arrival, recalculated (extend to the same length): the booked hours, as before arrival.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA VIP unmoved'),'startsAt',now()-interval '70 minutes','durationMin',120,'partySize',2,'tableIds',jsonb_build_array(vip3),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',x,'{}');
 update public.reservations set arrived_at=now()-interval '10 minutes' where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '10 minutes',now()+interval '50 minutes') where reservation_id=x;
 perform pg_temp.cmd('extend',x,'{"durationMin":120}');
 if (select deposit->>'calculated' from public.reservations where id=x)::numeric<>6000 then raise exception 'Unmoved late arrival: deposit not the booked 2 hours';end if;
 raise notice 'PASS: deposit after a move off VIP does not depend on arrival';
end $$;

-- overstaying guests moved to another table still hold it in the hall day
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;t1 uuid;t2 uuid;x uuid;r jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'20','QA table 20',1,4,24)returning id into t1;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'21','QA table 21',1,4,25)returning id into t2;
 x:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(t1),'partySize',2))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '3 hours',arrived_at=now()-interval '3 hours',duration_min=120 where id=x;
 update public.reservation_tables set period=tstzrange(now()-interval '3 hours',now()-interval '1 hour') where reservation_id=x;
 perform pg_temp.cmd('move',x,jsonb_build_object('tableIds',jsonb_build_array(t2)));
 select e into r from jsonb_array_elements(public.crm_hall_day(v,null)->'reservations')e where e->>'id'=x::text;
 if not exists(select 1 from jsonb_array_elements(r->'stints')s where (s->>'tableId')::uuid=t2 and (s->>'current')::boolean and (s->>'to')::timestamptz>=now())
  then raise exception 'Moved overstaying guests dropped from the stints: %',r->'stints';end if;
 -- Overstay is a flag from the database (the client does not infer it from its clock); table since comes separately.
 if not exists(select 1 from jsonb_array_elements(r->'stints')s where (s->>'tableId')::uuid=t2 and (s->>'overstay')::boolean)
  then raise exception 'Overstay not flagged in the stints: %',r->'stints';end if;
 if exists(select 1 from jsonb_array_elements(r->'stints')s where (s->>'tableId')::uuid=t1 and (s->>'overstay')::boolean)
  then raise exception 'Released table flagged as overstay: %',r->'stints';end if;
 if (r->'tableSince'->>t2::text)::timestamptz is distinct from (select since from public.reservation_tables where reservation_id=x and table_id=t2 and released_at is null)
  or r->'tableSince'->>t2::text is null then raise exception 'tableSince missing for the current table: %',r->'tableSince';end if;
 raise notice 'PASS: moved overstaying guests hold their table in the stints';
end $$;

-- cancel and no-show: undo within 5 minutes by the author; the booking holds its table again
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;h uuid;t1 uuid;t2 uuid;c uuid;x uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 select hall_id into h from public.venue_tables where id=pg_temp.tbl('1');
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'U1','QA undo 1',1,4,20)returning id into t1;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(a,v,h,'U2','QA undo 2',1,4,21)returning id into t2;
 c:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Undo cancel'),'startsAt',now()+interval '30 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(t1),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('cancel',c,'{"reason":"Ошиблись"}');
 -- Another user cannot undo it.
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',c,'{}'),'Отменить можно');
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.cmd('revert',c,'{}');
 if (select state from public.reservations where id=c)<>'booked' or (select active from public.reservation_tables where reservation_id=c) is not true then raise exception 'Cancel undo did not restore the booking';end if;
 if (select details->>'reverted' from public.audit_logs where entity_id=c and action_code='crm.reservation.reverted') is distinct from 'cancel' then raise exception 'Cancel undo audit missing';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',c,'{}'),'Отменить можно');
 -- No-show (the booking has started) → undo.
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Undo no-show'),'startsAt',now()-interval '10 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(t2),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('no_show',x,'{}');
 perform pg_temp.cmd('revert',x,'{}');
 if (select state from public.reservations where id=x)<>'booked' or (select active from public.reservation_tables where reservation_id=x) is not true then raise exception 'No-show undo did not restore the booking';end if;
 if (select details->>'reverted' from public.audit_logs where entity_id=x and action_code='crm.reservation.reverted') is distinct from 'no_show' then raise exception 'No-show undo audit missing';end if;
 -- Older than 5 minutes: refused.
 perform pg_temp.cmd('no_show',x,'{}');
 update private.crm_reservation_requests set created_at=now()-interval '6 minutes' where reservation_id=x and action='no_show' and reverted_at is null;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',x,'{}'),'Отменить можно');
 -- The table was taken after the cancellation: undo says by whom, the booking stays cancelled.
 perform pg_temp.cmd('cancel',c,'{}');
 perform pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Took the table'),'startsAt',now()+interval '30 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(t1),'channel','call'));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',c,'{}'),'Стол U1 уже занят в это время: QA Took the table');
 if (select state from public.reservations where id=c)<>'cancelled' then raise exception 'Refused undo changed the booking';end if;
 -- The author lost the cancel right after cancelling: the undo is refused by right, not only by authorship.
 insert into public.role_permissions(role_id,permission_id,granted)
  select uvr.role_id,p.id,true from public.user_venue_roles uvr cross join public.permissions p
  where uvr.user_id=current_setting('test.m')::uuid and uvr.venue_id=v and p.code='crm.cancel_reservation';
 x:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Undo no right'),'startsAt',now()+interval '3 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(t2),'channel','call'))->>'id')::uuid;
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.cmd('cancel',x,'{}');
 delete from public.role_permissions rp using public.permissions p,public.user_venue_roles uvr
  where rp.permission_id=p.id and p.code='crm.cancel_reservation' and rp.role_id=uvr.role_id and uvr.user_id=current_setting('test.m')::uuid and uvr.venue_id=v;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','revert',x,'{}'),'Нет права отменять резервы');
 if (select state from public.reservations where id=x)<>'cancelled' then raise exception 'Undo without the right changed the booking';end if;
 perform pg_temp.as_user(current_setting('test.u'));
 raise notice 'PASS: cancel and no-show undo';
end $$;

-- past business day: a booking is not created or moved there; walk-ins are unaffected
do $$
declare b uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 -- The business day started 12–13 hours ago: 13 hours ago is the previous day.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA Yesterday'),'startsAt',now()-interval '13 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('3')),'channel','call')),'Этот день уже прошёл');
 b:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Not yesterday'),'startsAt',now()+interval '20 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('3')),'channel','call'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',b,jsonb_build_object('startsAt',now()-interval '13 hours')),'Этот день уже прошёл');
 -- A booking left in the previous day is not edited either (cancel or no-show only).
 update public.reservations set starts_at=now()-interval '13 hours',
  business_date=private.crm_business_date(now()-interval '13 hours','Europe/Moscow',(select day_start_hour from public.sales_settings where venue_id=current_setting('test.va')::uuid)) where id=b;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',b,'{"wishes":"У окна"}'),'Этот день уже прошёл');
 perform pg_temp.cmd('no_show',b,'{}');
 -- A walk-in starts now: always today's business day, the rule does not touch it.
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  select account_id,venue_id,hall_id,'P1','QA walk-in today',1,4,31 from public.venue_tables where id=pg_temp.tbl('1');
 b:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('P1')),'partySize',2))->>'id')::uuid;
 if (select state||'/'||business_date from public.reservations where id=b)
  <>'seated/'||private.crm_business_date(now(),'Europe/Moscow',(select day_start_hour from public.sales_settings where venue_id=current_setting('test.va')::uuid))
  then raise exception 'Walk-in affected by the past-day rule';end if;
 perform pg_temp.cmd('finish',b,'{}');
 raise notice 'PASS: past business day refused for bookings';
end $$;

-- left over from a past business day: a booking is cancelled or marked no-show, a table is
-- closed with a departure time; today's screen counts what is left (bookings — 7 business
-- days back, open seatings — any age) and carries open seatings over (carryOver)
do $$
declare va uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;bk uuid;st uuid;old uuid;old_seat uuid;gone uuid;vb uuid;today_seat uuid;y date;today date;dsh integer;
 x jsonb;lo timestamptz;hi timestamptz;per tstzrange;left_at timestamptz;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 dsh:=(select day_start_hour from public.sales_settings where venue_id=va);
 today:=private.crm_business_date(now(),'Europe/Moscow',dsh);
 -- 13 hours ago is the previous business day (the day started 12–13 hours ago).
 y:=private.crm_business_date(now()-interval '13 hours','Europe/Moscow',dsh);
 if y<>today-1 then raise exception 'Fixture: yesterday is %, today %',y,today;end if;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  select account_id,venue_id,hall_id,c,'QA left over '||c,1,4,o from public.venue_tables,(values('Y1',41),('Y2',42),('Y3',43),('Y4',44),('Y5',45),('Y6',46))v(c,o) where id=pg_temp.tbl('1');
 -- Nothing left over yet.
 if public.crm_hall_day(va,null)->'unclosed'<>'null'::jsonb then raise exception 'Unclosed before any left-over: %',public.crm_hall_day(va,null)->'unclosed';end if;
 -- A booking still «ждём» yesterday (moved there directly: the command does not create it).
 bk:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Left booked'),'startsAt',now()+interval '20 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('Y1')),'channel','call'))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '13 hours',business_date=y where id=bk;
 update public.reservation_tables set period=tstzrange(now()-interval '13 hours',now()-interval '12 hours') where reservation_id=bk;
 -- A table still «сидят» since yesterday: seated 14 hours ago for an hour, never closed.
 st:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('Y2')),'partySize',2))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '14 hours',arrived_at=now()-interval '14 hours',duration_min=60,business_date=y where id=st;
 update public.reservation_tables set period=tstzrange(now()-interval '14 hours',now()-interval '13 hours') where reservation_id=st;
 -- Older than 7 business days: not counted.
 old:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Left long ago'),'startsAt',now()+interval '21 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('Y3')),'channel','call'))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '8 days 13 hours',business_date=today-8 where id=old;
 update public.reservation_tables set period=tstzrange(now()-interval '8 days 13 hours',now()-interval '8 days 12 hours') where reservation_id=old;
 -- A seating forgotten 9 days ago: no age limit — it still holds its table today.
 old_seat:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('Y5')),'partySize',3))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '9 days 14 hours',arrived_at=now()-interval '9 days 14 hours',duration_min=60,business_date=today-9 where id=old_seat;
 update public.reservation_tables set period=tstzrange(now()-interval '9 days 14 hours',now()-interval '9 days 13 hours') where reservation_id=old_seat;
 -- Not counted and not carried over: a voided seating, and another venue's left-overs.
 gone:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('Y6')),'partySize',2))->>'id')::uuid;
 update public.reservations set starts_at=now()-interval '14 hours',arrived_at=now()-interval '14 hours',duration_min=60,business_date=y,voided=true where id=gone;
 update public.reservation_tables set period=tstzrange(now()-interval '14 hours',now()-interval '13 hours'),active=false where reservation_id=gone;
 insert into public.venues(account_id,name)values(a,'QA left-over other venue')returning id into vb;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state)values(a,vb,y,now()-interval '13 hours',60,2,'call','booked');
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at)values(a,vb,y,now()-interval '13 hours',60,2,'call','seated',now()-interval '13 hours');

 x:=public.crm_hall_day(va,null)->'unclosed';
 if x is distinct from jsonb_build_object('count',3,'firstDate',today-9) then raise exception 'Unclosed for the owner: %',x;end if;
 -- Only on today's screen; a user without the cancel right sees only tables to close.
 if public.crm_hall_day(va,y)->'unclosed'<>'null'::jsonb then raise exception 'Unclosed shown on a past day';end if;
 perform pg_temp.as_user(current_setting('test.m'));
 x:=public.crm_hall_day(va,null)->'unclosed';
 if x is distinct from jsonb_build_object('count',2,'firstDate',today-9) then raise exception 'Unclosed without the cancel right: %',x;end if;
 perform pg_temp.as_user(current_setting('test.u'));
 -- carryOver: today's screen carries the open seatings of any past day (not in reservations),
 -- each with its stints held up to now; a past day's screen does not.
 x:=public.crm_hall_day(va,null);
 if (select array_agg((e->>'id')::uuid order by e->>'id') from jsonb_array_elements(x->'carryOver')e)<>(select array_agg(i order by i::text) from unnest(array[st,old_seat])i)
  then raise exception 'carryOver: %',x->'carryOver';end if;
 if exists(select 1 from jsonb_array_elements(x->'reservations')e where (e->>'id')::uuid in(st,old_seat)) then raise exception 'carryOver mixed into the day';end if;
 if (select e->>'businessDate' from jsonb_array_elements(x->'carryOver')e where (e->>'id')::uuid=old_seat)<>(today-9)::text
  or (select e->'stints'->0->>'overstay' from jsonb_array_elements(x->'carryOver')e where (e->>'id')::uuid=st)<>'true'
  or (select (e->'stints'->0->>'to')::timestamptz from jsonb_array_elements(x->'carryOver')e where (e->>'id')::uuid=st)<>now()
  then raise exception 'carryOver entries lack the day or the held stint: %',x->'carryOver';end if;
 if not exists(select 1 from jsonb_array_elements(x->'tables')e where (e->>'id')::uuid=pg_temp.tbl('Y5')) then raise exception 'carryOver table missing from the day tables';end if;
 if jsonb_array_length(public.crm_hall_day(va,y)->'carryOver')<>0 then raise exception 'carryOver on a past day';end if;
 -- The booking: no «Пришли», no «Изменить»; cancel and no-show work, and undo returns it.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','seat',bk,'{}'),'Резерв был на');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',bk,'{"partySize":3}'),'Этот день уже прошёл');
 perform pg_temp.cmd('cancel',bk,'{"reason":"Не дозвонились"}');
 if (select state from public.reservations where id=bk)<>'cancelled' then raise exception 'Past-day booking not cancelled';end if;
 perform pg_temp.cmd('revert',bk,'{}');
 perform pg_temp.cmd('no_show',bk,'{}');
 if (select state from public.reservations where id=bk)<>'no_show' then raise exception 'Past-day no-show not written';end if;
 perform pg_temp.cmd('revert',bk,'{}');
 if (select state from public.reservations where id=bk)<>'booked' then raise exception 'Past-day no-show undo did not return the booking';end if;
 perform pg_temp.cmd('no_show',bk,'{}');

 -- The table: a departure time only for a past day, between arrival and now.
 today_seat:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('Y4')),'partySize',2))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',today_seat,jsonb_build_object('finishedAt',now())),'только для стола прошлого дня');
 perform pg_temp.cmd('finish',today_seat,'{}');
 -- Without a departure time the close would record «now», days after the guests left.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,'{}'),'во сколько ушли гости');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,jsonb_build_object('finishedAt',now()-interval '15 hours')),'раньше, чем пришли');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,jsonb_build_object('finishedAt',now()+interval '1 minute')),'ещё не наступило');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,'{"finishedAt":"вчера"}'),'Проверьте время ухода');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,'{"finishedAt":90}'),'Проверьте время ухода');
 -- Not after the end of the booking's business day (the screen has the same bound).
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,jsonb_build_object('finishedAt',private.crm_business_day_end(y,'Europe/Moscow',dsh))),'не позже конца рабочего дня');
 -- Not before the guests were moved to this table.
 update public.reservation_tables set since=now()-interval '13 hours 40 minutes' where reservation_id=st;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','finish',st,jsonb_build_object('finishedAt',now()-interval '13 hours 50 minutes')),'уйти раньше они не могли');
 update public.reservation_tables set since=null where reservation_id=st;
 if (select state from public.reservations where id=st)<>'seated' then raise exception 'Refused departure changed the table';end if;
 -- Left half an hour into the booking: the period ends at the departure by the one rule.
 left_at:=now()-interval '13 hours 30 minutes';
 perform pg_temp.cmd('finish',st,jsonb_build_object('finishedAt',left_at));
 select b.lo,b.hi into lo,hi from public.reservations r,private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,null)b where r.id=st;
 select period into per from public.reservation_tables where reservation_id=st;
 if (select state||'/'||finished_at from public.reservations where id=st) is distinct from 'finished/'||left_at or per<>tstzrange(lo,hi) or upper(per)<>left_at then
  raise exception 'Backdated close stored %/% (period %)',(select state from public.reservations where id=st),(select finished_at from public.reservations where id=st),per;end if;
 select details into x from public.audit_logs where entity_id=st and action_code='crm.reservation.finished' order by id desc limit 1;
 if x->>'backdated' is distinct from 'true' or x->>'left' is distinct from to_char(left_at at time zone 'Europe/Moscow','HH24:MI') or x->>'date'<>y::text then
  raise exception 'Backdated close audit: %',x;end if;
 -- Undo from the notification works as for any close; closing again frees the table today.
 perform pg_temp.cmd('revert',st,'{}');
 if (select state||'/'||coalesce(finished_at::text,'-') from public.reservations where id=st)<>'seated/-' then raise exception 'Undo of a backdated close failed';end if;
 perform pg_temp.cmd('finish',st,jsonb_build_object('finishedAt',left_at));
 if (select array_agg((e->>'id')::uuid) from jsonb_array_elements(public.crm_hall_day(va,null)->'carryOver')e)<>array[old_seat] then raise exception 'Closed table still carried over';end if;
 perform pg_temp.cmd('finish',old_seat,jsonb_build_object('finishedAt',now()-interval '9 days 13 hours 30 minutes'));
 if jsonb_array_length(public.crm_hall_day(va,null)->'carryOver')<>0 then raise exception 'carryOver after closing everything';end if;
 if public.crm_hall_day(va,null)->'unclosed'<>'null'::jsonb then raise exception 'Unclosed after closing everything: %',public.crm_hall_day(va,null)->'unclosed';end if;
 today_seat:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('Y2')),'partySize',2))->>'id')::uuid;
 perform pg_temp.cmd('finish',today_seat,'{}');
 delete from public.reservations where id in(old,gone);
 -- Bookings are guest history: a venue with past or closed bookings is not deleted for good.
 perform pg_temp.fails(format('delete from public.venues where id=%L',vb),'история резервов');
 if not exists(select 1 from public.venues where id=vb) then raise exception 'Venue with booking history was deleted';end if;
 -- Only future «ждём» bookings (and voided ones) go with a venue that has no history.
 delete from public.reservations where venue_id=vb and(state<>'booked' or business_date<private.crm_venue_today(vb)) and not voided;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state)values(a,vb,private.crm_venue_today(vb)+1,now()+interval '30 hours',60,2,'call','booked');
 delete from public.venues where id=vb;
 if exists(select 1 from public.reservations where venue_id=vb) then raise exception 'Future bookings stayed after the venue delete';end if;
 raise notice 'PASS: left-over bookings and tables of past days; carryOver and open seats agree; booking history blocks a venue delete';
end $$;

-- an edit without a new time keeps the business date (day start changed meanwhile)
do $$
declare d date:=current_setting('test.d')::date;r uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 r:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Day start'),'startsAt',pg_temp.at(d,'21:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('9')),'channel','call'))->>'id')::uuid;
 -- The venue now starts its day at 22:00: 21:00 would belong to the previous business date.
 update public.sales_settings set day_start_hour=22 where venue_id=current_setting('test.va')::uuid;
 perform pg_temp.cmd('update',r,'{"partySize":3}');
 if (select business_date||'/'||party_size from public.reservations where id=r) is distinct from d||'/3' then raise exception 'Edit without a new time moved the booking: %',(select business_date from public.reservations where id=r);end if;
 perform pg_temp.cmd('update',r,jsonb_build_object('startsAt',pg_temp.at(d,'21:00')));
 if (select business_date from public.reservations where id=r) is distinct from d-1 then raise exception 'A new time did not recompute the business date';end if;
 perform pg_temp.clock(false);
 perform pg_temp.cmd('cancel',r,'{}');
 raise notice 'PASS: business date recomputed only with a new time';
end $$;

-- a table with guests or bookings is not archived or closed for the day; seat re-checks the table
do $$
declare va uuid:=current_setting('test.va')::uuid;b uuid;w uuid;s uuid;today date;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 today:=private.crm_venue_today(va);
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  select account_id,venue_id,hall_id,c,'QA guard '||c,1,4,o from public.venue_tables,(values('G1',61),('G2',62),('G3',63))v(c,o) where id=pg_temp.tbl('1');
 b:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Guarded'),'startsAt',now()+interval '1 hour','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('G1')),'channel','call'))->>'id')::uuid;
 set local role authenticated;
 perform pg_temp.fails(format('update public.venue_tables set archived_at=now() where id=%L',pg_temp.tbl('G1')),'На стол G1 есть резервы (1)');
 -- «Не используется сегодня» — только командой (437): прямая запись closed_on закрыта.
 perform pg_temp.fails(format('select public.crm_table_set_closed_today(%L,%L,true,%L)',va,pg_temp.tbl('G1'),'QA'),'На стол G1 есть резервы (1)');
 perform pg_temp.fails(format('select public.crm_table_set_closed_today(%L,%L,true,%L)',va,pg_temp.tbl('G1'),' '),'Укажите причину');
 perform pg_temp.fails(format('update public.venue_tables set closed_on=null where id=%L',pg_temp.tbl('G1')),'permission denied');
 reset role;
 -- Closing another day without bookings is fine (the guard checks the closed day only).
 update public.venue_tables set closed_on=today+30 where id=pg_temp.tbl('G1');
 update public.venue_tables set closed_on=null where id=pg_temp.tbl('G1');
 w:=(pg_temp.cmd('walk_in',null,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('G2')),'partySize',2))->>'id')::uuid;
 set local role authenticated;
 perform pg_temp.fails(format('update public.venue_tables set archived_at=now() where id=%L',pg_temp.tbl('G2')),'За столом G2 сидят гости');
 perform pg_temp.fails(format('select public.crm_table_set_closed_today(%L,%L,true,%L)',va,pg_temp.tbl('G2'),'QA'),'За столом G2 сидят гости');
 reset role;
 perform pg_temp.cmd('finish',w,'{}');
 -- The table was closed for today behind the guard's back (an old row): seat refuses.
 s:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Seat closed'),'startsAt',now()+interval '20 minutes','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('G3')),'channel','call'))->>'id')::uuid;
 alter table public.venue_tables disable trigger venue_tables_guard_bookings;
 update public.venue_tables set closed_on=today where id=pg_temp.tbl('G3');
 alter table public.venue_tables enable trigger venue_tables_guard_bookings;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','seat',s,'{}'),'Стол G3 не используется в этот день');
 alter table public.venue_tables disable trigger venue_tables_guard_bookings;
 update public.venue_tables set closed_on=null where id=pg_temp.tbl('G3');
 alter table public.venue_tables enable trigger venue_tables_guard_bookings;
 perform pg_temp.cmd('cancel',s,'{}');perform pg_temp.cmd('cancel',b,'{}');
 -- Cancelled bookings no longer hold the table: it goes to the archive and back.
 update public.venue_tables set archived_at=now() where id=pg_temp.tbl('G1');
 update public.venue_tables set archived_at=null where venue_id=va and code='G1' and archived_at is not null;
 perform pg_temp.clock(false);
 raise notice 'PASS: tables with guests or bookings are guarded; seat re-checks the table';
end $$;

-- car plates are details: not readable from the table without crm.view_guest_details; live tables are not deleted directly
do $$
declare n integer;t uuid;begin
 perform pg_temp.as_user(current_setting('test.m'));
 set local role authenticated;
 begin
  perform cars from public.reservations limit 1;
  raise exception 'Car plates readable without the details right';
 exception when insufficient_privilege then null;end;
 select count(*) into n from(select id,state,party_size,wishes,hookah,deposit,revision from public.reservations where venue_id=current_setting('test.va')::uuid)x;
 if n=0 then raise exception 'Hall user lost the other reservation columns';end if;
 reset role;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  select account_id,venue_id,hall_id,'D1','QA delete',1,2,30 from public.venue_tables where id=pg_temp.tbl('1') returning id into t;
 perform pg_temp.as_user(current_setting('test.u'));
 set local role authenticated;
 delete from public.venue_tables where id=t;
 get diagnostics n=row_count;if n<>0 then raise exception 'Live table deleted directly';end if;
 update public.venue_tables set archived_at=now() where id=t;
 delete from public.venue_tables where id=t;
 get diagnostics n=row_count;if n<>1 then raise exception 'Archived table not deleted';end if;
 reset role;
 raise notice 'PASS: car plates hidden from the table; only archived tables deleted';
end $$;

-- guest cars: upper case, no case duplicates, the 20-car cap is reported
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;g uuid;b uuid;rev integer;res jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 g:=(public.crm_guest_command(v,'create',null,0,gen_random_uuid(),'{"name":"QA Cars","cars":["а123вс77"," А123ВС77 ","в001вв77"]}','Тест')->>'id')::uuid;
 if (select cars from private.crm_guests where id=g)<>'{А123ВС77,В001ВВ77}' then raise exception 'Guest cars not upper-cased and deduplicated: %',(select cars from private.crm_guests where id=g);end if;
 b:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',now()+interval '5 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('8')),'channel','call'))->>'id')::uuid;
 res:=pg_temp.cmd('details',b,'{"cars":["а123вс77"]}');
 if (select cars from private.crm_guests where id=g)<>'{А123ВС77,В001ВВ77}' or res?'carsDropped' then raise exception 'Case duplicate added to the guest: %',(select cars from private.crm_guests where id=g);end if;
 -- 20 cars already: new plates stay on the booking, the answer says how many did not fit.
 update private.crm_guests set cars=array(select 'Т'||lpad(i::text,3,'0')||'ТТ77' from generate_series(1,20)i) where id=g;
 res:=pg_temp.cmd('details',b,'{"cars":["Х111ХХ77","Х222ХХ77"]}');
 if (res->>'carsDropped')::integer is distinct from 2 or (select cardinality(cars) from private.crm_guests where id=g)<>20 or (select cars from public.reservations where id=b)<>'{Х111ХХ77,Х222ХХ77}' then raise exception 'Car cap not reported: %',res;end if;
 raise notice 'PASS: guest cars upper case, deduplicated, cap reported';
end $$;

-- a phone taken by another guest between the check and the write: Russian text, not a constraint error
create function public.qa_steal_phone() returns trigger language plpgsql set search_path=public,pg_catalog as $f$
begin
 if new.phone_key is not null and old.phone_key is null then
  insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(new.account_id,new.venue_id,'{"name":"QA Thief"}',new.phone_key);
 end if;
 return new;
end $f$;
create trigger qa_steal_phone before update on private.crm_guests for each row execute function public.qa_steal_phone();
do $$
declare b uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 b:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA No phone yet'),'startsAt',now()+interval '6 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('8')),'channel','call'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','details',b,'{"phone":"+7 903 444-55-66"}'),'Этот телефон уже записан у другого гостя');
 raise notice 'PASS: phone unique violation mapped in details';
end $$;
drop trigger qa_steal_phone on private.crm_guests;
drop function public.qa_steal_phone();

-- tenancy: a reservation, a table or a guest of another venue or account is refused
do $$
declare v uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;vb uuid;hb uuid;tb uuid;rb uuid;own uuid;
 other uuid;ac uuid;vc uuid;gc uuid;g uuid;hid bigint;rq uuid:=gen_random_uuid();begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(true);
 insert into public.venues(account_id,name)values(a,'QA second hall venue')returning id into vb;
 insert into public.venue_halls(venue_id,name)values(vb,'QA hall B')returning id into hb;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests)values(a,vb,hb,'B1','QA table B1',1,4)returning id into tb;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel)
  values(a,vb,current_date,now()+interval '2 hours',60,2,'call')returning id into rb;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period)values(a,rb,tb,tstzrange(now()+interval '2 hours',now()+interval '3 hours'));
 -- Foreign account with a guest.
 other:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(other,'authenticated','authenticated','hall-foreign-'||other||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name)values(other,'QA')on conflict(id)do nothing;
 insert into public.accounts(name,owner_id)values('QA foreign hall account',other)returning id into ac;
 insert into public.venues(account_id,name)values(ac,'QA foreign hall venue')returning id into vc;
 insert into private.crm_guests(account_id,venue_id,local_data)values(ac,vc,'{"name":"QA Foreign guest"}')returning id into gc;
 -- A reservation of the other venue, even by its own id.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',rb,'{"partySize":3}'),'Резерв недоступен');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','cancel',rb,'{}'),'Резерв недоступен');
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,%L,1,gen_random_uuid(),%L)',vb,'update',rb,'{"partySize":3}'),'Заведение изменилось или недоступно');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',vb),'Заведение изменилось или недоступно');
 -- A table of the other venue: neither in a new booking nor in a move.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('name','QA Foreign table'),'startsAt',now()+interval '4 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(tb),'channel','call')),'Стол недоступен');
 own:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Own booking'),'startsAt',now()+interval '7 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('8')),'channel','call'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','move',own,jsonb_build_object('tableIds',jsonb_build_array(tb))),'Стол недоступен');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',own,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('8'),tb))),'Стол недоступен');
 -- A guest of another account.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','create',jsonb_build_object('guest',jsonb_build_object('id',gc),'startsAt',now()+interval '8 hours','durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('8')),'channel','call')),'Гость недоступен');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',own,jsonb_build_object('guest',jsonb_build_object('id',gc))),'Гость недоступен');
 -- A 36-character dash string is not a guest id (no English cast error).
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',own,jsonb_build_object('guest',jsonb_build_object('id',repeat('-',36)))),'Укажите гостя');
 -- The guest of the network keeps its history when the venue it was written in is deleted.
 g:=pg_temp.guest_of(own);
 insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,actor_name,reason)values(g,a,vb,'update',1,'QA','Запись в другом заведении')returning id into hid;
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result)values(rq,a,vb,current_setting('test.u')::uuid,'x','{"id":"kept"}');
 delete from public.venues where id=vb;
 if (select venue_id from private.crm_guest_history where id=hid) is not null or not exists(select 1 from private.crm_guest_history where id=hid) then raise exception 'Guest history lost with the venue';end if;
 if not exists(select 1 from jsonb_array_elements(public.crm_guest_detail(v,g)->'history')e where (e->>'id')::bigint=hid) then raise exception 'Guest card does not show history of a deleted venue';end if;
 -- The request key survives too, without a venue, and still answers its result.
 if (select venue_id is null and result->>'id'='kept' from private.crm_guest_requests where id=rq) is not true then raise exception 'Guest request key lost or kept its venue';end if;
 raise notice 'PASS: tenancy of reservation commands; guest history survives venue delete';
end $$;

-- the whole account goes away together with its booking history (cascade from accounts)
do $$
declare acc uuid;ven uuid;begin
 perform pg_temp.clock(false);
 insert into public.accounts(name,owner_id)values('QA cascade hall account',current_setting('test.u')::uuid)returning id into acc;
 insert into public.venues(account_id,name)values(acc,'QA cascade venue')returning id into ven;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,finished_at)
  values(acc,ven,current_date-3,now()-interval '3 days',60,2,'call','finished',now()-interval '3 days',now()-interval '3 days'+interval '1 hour');
 perform pg_temp.fails(format('delete from public.venues where id=%L',ven),'история резервов');
 delete from public.accounts where id=acc;
 if exists(select 1 from public.reservations where account_id=acc) or exists(select 1 from public.venues where id=ven) then raise exception 'Account cascade kept the venue or its bookings';end if;
 raise notice 'PASS: account cascade removes the venue with its booking history';
end $$;

-- parking pass (445, 446): only the reservation's own cars count; the mark lives on the reservation,
-- does not bump its revision, logs once per change and resets when cars, day, time or guest change
do $$
declare d date:=current_setting('test.d')::date;rid uuid;plain uuid;rev integer;j jsonb;v uuid;rv uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));perform pg_temp.clock(false);
 rid:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Pass'),'startsAt',pg_temp.at(d,'15:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('9')),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('details',rid,'{"cars":["а123вс77"]}');
 plain:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA No car'),'startsAt',pg_temp.at(d,'17:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('9')),'channel','call'))->>'id')::uuid;
 select e into j from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,d)->'reservations')e where e->>'id'=rid::text;
 if j->'needsPass'<>'true' or j->'pass'<>'null' then raise exception 'Pass before mark: %',j;end if;
 select e into j from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,d)->'reservations')e where e->>'id'=plain::text;
 if j->'needsPass'<>'false' then raise exception 'Reservation without cars needs a pass';end if;
 -- The guest card has the car now, but another reservation of the same guest without a car needs no pass.
 if not exists(select 1 from private.crm_guests where id=pg_temp.guest_of(rid) and cardinality(cars)>0) then raise exception 'Fixture: guest card has no car';end if;
 v:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',pg_temp.guest_of(rid)),'startsAt',pg_temp.at(d,'19:00'),'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('9')),'channel','call'))->>'id')::uuid;
 select e into j from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,d)->'reservations')e where e->>'id'=v::text;
 if j->'needsPass'<>'false' then raise exception 'Guest card car must not require a pass';end if;
 select revision into rev from public.reservations where id=rid;
 perform public.crm_reservation_pass(current_setting('test.va')::uuid,rid,true);
 perform public.crm_reservation_pass(current_setting('test.va')::uuid,rid,true);
 if (select pass_ordered_by::text from public.reservations where id=rid) is distinct from current_setting('test.u') then raise exception 'Pass author not stored';end if;
 if (select revision from public.reservations where id=rid)<>rev then raise exception 'Pass mark bumped the revision';end if;
 if (select count(*) from public.audit_logs where entity_id=rid and action_code='crm.reservation.pass_ordered')<>1 then raise exception 'Pass mark must log exactly once';end if;
 if exists(select 1 from public.audit_logs where entity_id=rid and action_code like 'crm.reservation.pass_%' and details::text ilike '%а123вс77%') then raise exception 'Car plate leaked into the audit log';end if;
 select e into j from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,d)->'reservations')e where e->>'id'=rid::text;
 if j->'pass'->>'orderedAt' is null or j->'pass'->>'by' is null then raise exception 'Hall day lost the pass mark: %',j;end if;
 perform public.crm_reservation_pass(current_setting('test.va')::uuid,rid,false);
 if (select pass_ordered_at is not null or pass_ordered_by is not null from public.reservations where id=rid) then raise exception 'Pass mark not cleared';end if;
 -- 446: unrelated edits keep the mark; other cars or another time drop it.
 perform public.crm_reservation_pass(current_setting('test.va')::uuid,rid,true);
 perform pg_temp.cmd('details',rid,'{"wishes":"У окна"}');
 if (select pass_ordered_at is null from public.reservations where id=rid) then raise exception 'Wishes edit dropped the pass mark';end if;
 perform pg_temp.cmd('details',rid,'{"cars":["в456ор799"]}');
 if (select pass_ordered_at is not null or pass_ordered_by is not null from public.reservations where id=rid) then raise exception 'New cars kept the pass mark';end if;
 perform public.crm_reservation_pass(current_setting('test.va')::uuid,rid,true);
 perform pg_temp.cmd('update',rid,jsonb_build_object('startsAt',pg_temp.at(d,'15:30'),'businessDate',d));
 if (select pass_ordered_at is not null from public.reservations where id=rid) then raise exception 'New time kept the pass mark';end if;
 if (select count(*) from public.audit_logs where entity_id=rid and action_code='crm.reservation.pass_cleared')<>1 then raise exception 'Pass clear not logged';end if;
 -- View-only user: no right to change reservations.
 select va into v from (select current_setting('test.va')::uuid va) x;
 insert into public.roles(venue_id,name,code)values(v,'QA hall view only','qa_hall_view_only')returning id into rv;
 insert into public.role_permissions(role_id,permission_id,granted)select rv,id,true from public.permissions where code='crm.view_reservations';
 declare w uuid:=gen_random_uuid();begin
  insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(w,'authenticated','authenticated','hall-'||w||'@qa.invalid','{}','{}',now(),now());
  insert into public.profiles(id,first_name,active_venue_id)values(w,'QA',v)on conflict(id)do update set active_venue_id=v;
  insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(w,v,rv,'active');
  perform pg_temp.as_user(w::text);
  perform pg_temp.fails(format('select public.crm_reservation_pass(%L,%L,true)',v,rid),'Нет права менять резервы');
 end;
 -- Closed reservation: no pass to order.
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.cmd('cancel',rid,'{}');
 perform pg_temp.fails(format('select public.crm_reservation_pass(%L,%L,true)',v,rid),'пропуск не нужен');
 if has_function_privilege('anon','public.crm_reservation_pass(uuid,uuid,boolean)','execute') then raise exception 'anon can execute crm_reservation_pass';end if;
 if has_function_privilege('authenticated','public.reservations_pass_reset()','execute') then raise exception 'Pass reset trigger function exposed';end if;
 raise notice 'PASS: parking pass mark';
end $$;

-- anon cannot execute
do $$
declare f text;begin
 foreach f in array array['public.crm_hall_day(uuid,date)','public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)','public.crm_hall_month_load(uuid,date)'] loop
  if has_function_privilege('anon',f,'execute') then raise exception 'anon can execute %',f;end if;
  if not has_function_privilege('authenticated',f,'execute') then raise exception 'authenticated cannot execute %',f;end if;
 end loop;
 foreach f in array array['private.crm_hall_device_allowed(uuid)','private.crm_guest_stats(uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Internal hall function exposed: %',f;end if;
 end loop;
 -- No live call as anon: SET ROLE anon + a caught privilege error inside DO crashes the local
 -- Postgres backend (reproduces with 431 functions too), so grants are checked by catalog.
 raise notice 'PASS: anon cannot execute';
end $$;
rollback;
