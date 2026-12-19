-- «Поменять столами» и «Ещё не пришли» (миграция 524). Всё откатывается.
-- psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/hall-swap-unseat.sql
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('request.jwt.claims','',true),set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.tbl(code text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=$1 and archived_at is null;
$f$;
create function pg_temp.rev(rid uuid) returns integer language sql as $f$ select revision from public.reservations where id=rid $f$;
create function pg_temp.cmd(act text,rid uuid,input jsonb default '{}') returns jsonb language plpgsql as $f$
declare rev integer:=0;begin
 if rid is not null then rev:=pg_temp.rev(rid);end if;
 return public.crm_reservation_command(current_setting('test.va')::uuid,act,rid,rev,gen_random_uuid(),input);
end $f$;
-- Резерв на start (момент), 120 минут, на столах codes.
create function pg_temp.book(name text,start timestamptz,codes text[]) returns uuid language sql as $f$
 select (pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name',name),'startsAt',start,'durationMin',120,'partySize',2,
  'tableIds',(select jsonb_agg(pg_temp.tbl(c)) from unnest(codes)c),'channel','call'))->>'id')::uuid;
$f$;
create function pg_temp.codes(rid uuid) returns text language sql as $f$
 select string_agg(t.code,',' order by t.code) from public.reservation_tables x join public.venue_tables t on t.id=x.table_id
 where x.reservation_id=rid and x.released_at is null;
$f$;
create function pg_temp.swap(a uuid,b uuid,req uuid default gen_random_uuid()) returns jsonb language sql as $f$
 select public.crm_reservation_swap(current_setting('test.va')::uuid,a,pg_temp.rev(a),b,pg_temp.rev(b),req);
$f$;
create function pg_temp.unseat(rid uuid) returns jsonb language sql as $f$
 select public.crm_reservation_unseat(current_setting('test.va')::uuid,rid,pg_temp.rev(rid),gen_random_uuid());
$f$;

do $$
declare u uuid;a uuid;va uuid;h uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 insert into public.venue_halls(venue_id,name)values(va,'QA swap hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order)
  select a,va,h,'SW'||n,'QA swap table '||n,1,6,null,n=4,case when n=4 then 1000 end,n from generate_series(1,6)n;
 perform set_config('test.u',u::text,true);perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
 -- Будущий день: 19:00 по Москве через неделю.
 perform set_config('test.d',(((now() at time zone 'Europe/Moscow')-interval '9 hours')::date+7)::text,true);
end $$;

-- 1. Два ждущих резерва меняются столами; журнал — по строке на каждый; повтор тем же ключом —
--    тот же ответ; депозит VIP-стола переходит вместе со столом.
do $$
declare d date:=current_setting('test.d')::date;ra uuid;rb uuid;req uuid:=gen_random_uuid();v jsonb;v2 jsonb;l jsonb;begin
 ra:=pg_temp.book('QA Swap A',(d::text||' 19:00')::timestamp at time zone 'Europe/Moscow',array['SW1']);
 rb:=pg_temp.book('QA Swap B',(d::text||' 20:00')::timestamp at time zone 'Europe/Moscow',array['SW4']);
 if (select deposit from public.reservations where id=rb) is null then raise exception 'Fixture: VIP deposit missing';end if;
 v:=pg_temp.swap(ra,rb,req);
 if pg_temp.codes(ra)<>'SW4' or pg_temp.codes(rb)<>'SW1' then raise exception 'Not swapped: % %',pg_temp.codes(ra),pg_temp.codes(rb);end if;
 if (select deposit from public.reservations where id=ra) is null or (select deposit from public.reservations where id=rb) is not null then
  raise exception 'Deposit did not follow the VIP table';end if;
 if (v->'a'->>'revision')::integer<>pg_temp.rev(ra) or (v->'b'->>'revision')::integer<>pg_temp.rev(rb) then raise exception 'Wrong result %',v;end if;
 -- Повтор после потерянного ответа: ревизии в запросе — прежние.
 v2:=public.crm_reservation_swap(current_setting('test.va')::uuid,ra,pg_temp.rev(ra)-1,rb,pg_temp.rev(rb)-1,req);
 if v2<>v then raise exception 'Repeat gave %',v2;end if;
 if (select count(*) from public.audit_logs where entity_id in(ra,rb) and action_code='crm.reservation.moved' and details->>'swap'='true')<>2 then
  raise exception 'Expected two swap audit rows';end if;
 select details into l from public.audit_logs where entity_id=ra and action_code='crm.reservation.moved';
 if l->'tablesBefore'<>'["SW1"]' or l->'tables'<>'["SW4"]' or l->>'swapGuest'<>'QA Swap B' then raise exception 'Audit wrong %',l;end if;
 -- Встречный обмен возвращает как было.
 perform pg_temp.swap(rb,ra);
 if pg_temp.codes(ra)<>'SW1' or pg_temp.codes(rb)<>'SW4' then raise exception 'Swap back failed';end if;
 raise notice 'PASS: two booked reservations swap tables; repeat is idempotent; deposit follows';
end $$;

-- 2. Отказы: тот же резерв, старая ревизия, третий резерв на новом столе в это время.
do $$
declare d date:=current_setting('test.d')::date;ra uuid;rb uuid;rc uuid;begin
 ra:=pg_temp.book('QA Swap C',(d::text||' 19:00')::timestamp at time zone 'Europe/Moscow',array['SW2']);
 rb:=pg_temp.book('QA Swap D',(d::text||' 23:00')::timestamp at time zone 'Europe/Moscow',array['SW3']);
 rc:=pg_temp.book('QA Swap E',(d::text||' 19:30')::timestamp at time zone 'Europe/Moscow',array['SW3']);
 perform pg_temp.fails(format('select pg_temp.swap(%L,%L)',ra,ra),'Выберите два разных резерва');
 perform pg_temp.fails(format('select public.crm_reservation_swap(%L,%L,%s,%L,%s,gen_random_uuid())',current_setting('test.va'),ra,pg_temp.rev(ra)-1,rb,pg_temp.rev(rb)),'Резерв уже изменился');
 perform pg_temp.fails(format('select pg_temp.swap(%L,%L)',ra,rb),'Стол SW3 уже занят в это время');
 if pg_temp.codes(ra)<>'SW2' or pg_temp.codes(rb)<>'SW3' then raise exception 'Refused swap changed tables';end if;
 raise notice 'PASS: swap refusals keep tables';
end $$;

-- 3. Сегодня: сидящие меняются с ждущими — сидящих пересаживает «сейчас», прежний стол в истории.
--    «Ещё не пришли»: резерв снова ждёт, приход и опоздание стёрты, история пересадок убрана,
--    стол снова держится; журнал — «reverted» с notArrived.
do $$
declare ra uuid;rb uuid;w uuid;l jsonb;begin
 ra:=pg_temp.book('QA Swap F',date_trunc('minute',now())-interval '20 minutes',array['SW5']);
 rb:=pg_temp.book('QA Swap G',date_trunc('minute',now())+interval '30 minutes',array['SW6']);
 perform pg_temp.cmd('seat',ra,'{"late":true}');
 -- В транзакции now() один: «сидят уже 10 минут».
 update public.reservations set arrived_at=now()-interval '10 minutes' where id=ra;
 perform private.crm_hall_periods_sync(ra);
 perform pg_temp.swap(ra,rb);
 if pg_temp.codes(ra)<>'SW6' or pg_temp.codes(rb)<>'SW5' then raise exception 'Today swap failed: % %',pg_temp.codes(ra),pg_temp.codes(rb);end if;
 if not exists(select 1 from public.reservation_tables x where x.reservation_id=ra and x.released_at is not null and x.table_id=pg_temp.tbl('SW5'))
  or exists(select 1 from public.reservation_tables x where x.reservation_id=ra and x.released_at is null and x.since is null) then
  raise exception 'Seated swap must be a move from now';end if;

 perform pg_temp.fails(format('select pg_temp.unseat(%L)',rb),'Гости уже не сидят');
 perform pg_temp.unseat(ra);
 if (select (state,arrived_at,late_min) from public.reservations where id=ra)::text<>'(booked,,)' then
  raise exception 'Not back to booked: %',(select (state,arrived_at,late_min) from public.reservations where id=ra);end if;
 if exists(select 1 from public.reservation_tables x where x.reservation_id=ra and(x.released_at is not null or x.since is not null))
  or not exists(select 1 from public.reservation_tables x where x.reservation_id=ra and x.holds and x.active and pg_temp.codes(ra)='SW6') then
  raise exception 'Tables of the unseated reservation wrong';end if;
 select details into l from public.audit_logs where entity_id=ra and action_code='crm.reservation.reverted';
 if l->>'notArrived'<>'true' or l->>'reverted'<>'seat' or l->>'arrived' is null then raise exception 'Unseat audit wrong %',l;end if;
 -- Посадку без резерва в «Ждём» не возвращают.
 w:=(pg_temp.cmd('walk_in',null,jsonb_build_object('partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('SW1'))))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.unseat(%L)',w),'Это посадка без резерва');
 raise notice 'PASS: seated swaps from now; unseat returns the reservation to booked; walk-in refused';
end $$;

-- 4. Права наружу.
do $$begin
 if has_function_privilege('anon','public.crm_reservation_swap(uuid,uuid,integer,uuid,integer,uuid)','execute')
  or has_function_privilege('anon','public.crm_reservation_unseat(uuid,uuid,integer,uuid)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_unseat(uuid,uuid,integer,uuid)','execute') then
  raise exception 'grants wrong';end if;
 raise notice 'PASS: grants';
end $$;

rollback;
