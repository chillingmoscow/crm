-- Случаи из ревью кассы (миграция 511): чужой чек, «Отменить», позднее закрытие стола.
-- Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-cash-review.sql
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
create function pg_temp.d(back integer) returns date language sql as $f$
 select private.crm_business_date(now(),'Europe/Moscow',9)-back;
$f$;
create function pg_temp.at(back integer,hm text) returns timestamptz language sql as $f$
 select ((pg_temp.d(back)::text||' '||hm)::timestamp at time zone 'Europe/Moscow');
$f$;
create function pg_temp.tbl(c text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=c and archived_at is null;
$f$;
create function pg_temp.guest(name text,card bigint default null) returns uuid language plpgsql as $f$
declare g uuid;begin
 insert into private.crm_guests(account_id,venue_id,local_data)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,jsonb_build_object('name',name))returning id into g;
 if card is not null then insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,g,card);end if;
 return g;
end $f$;
create function pg_temp.res(back integer,hm text,tcode text,g uuid default null,st text default 'booked',dur integer default 120) returns uuid language plpgsql as $f$
declare rid uuid;s timestamptz:=pg_temp.at(back,hm);begin
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,finished_at,confirmed)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,g,pg_temp.d(back),s,dur,2,'call',st,
   case when st='finished' then s end,case when st='finished' then s+make_interval(mins=>dur) end,true)returning id into rid;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(current_setting('test.a')::uuid,rid,pg_temp.tbl(tcode),tstzrange(s,s+make_interval(mins=>dur)),true);
 return rid;
end $f$;
create function pg_temp.chk(oid bigint,back integer,tcode text,o text,c text,card bigint default null) returns void language sql as $f$
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,opened_at,closed_at,qr_table_id,qr_id,total,times_read_at)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,oid,pg_temp.d(back),pg_temp.at(back,o),pg_temp.at(back,c),
  (select quickresto_table_id from public.venue_tables where id=pg_temp.tbl(tcode)),card,1000,now());
$f$;
create function pg_temp.job(back integer) returns void language sql as $f$
 insert into public.sales_sync_jobs(account_id,venue_id,business_date,status,phase,payload,finished_at)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,pg_temp.d(back),'success','commit','{}',now());
$f$;
create function pg_temp.ord(tcode text,mins integer,oid bigint) returns text language sql as $f$
 insert into public.venue_table_orders(account_id,venue_id,table_id,order_id,opened_at,total,guests)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,pg_temp.tbl(tcode),oid,now()-make_interval(mins=>mins),500,2)
 returning to_jsonb(opened_at)#>>'{}';
$f$;
create function pg_temp.seat(rq uuid,tcode text,opened text[],extra jsonb default '{}') returns jsonb language sql as $f$
 select public.crm_hall_cash_seat(current_setting('test.va')::uuid,rq,
  jsonb_build_object('tableId',pg_temp.tbl(tcode),'openedAt',to_jsonb(opened),'partySize',3,'durationMin',120)||extra);
$f$;
create function pg_temp.day() returns jsonb language sql as $f$ select public.crm_hall_day(current_setting('test.va')::uuid,pg_temp.d(0)) $f$;
create function pg_temp.order_res(tcode text) returns text language sql as $f$
 select o->>'reservationId' from jsonb_array_elements(pg_temp.day()->'openOrders')o where o->>'tableId'=pg_temp.tbl(tcode)::text limit 1;
$f$;

do $$
declare u uuid;a uuid;va uuid;h uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 -- Начало дня — два часа назад по Москве: чеки «минуты назад» всегда в сегодняшнем дне.
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)
  values(a,va,'Europe/Moscow',(extract(hour from now() at time zone 'Europe/Moscow')::integer+22)%24)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=excluded.day_start_hour;
 delete from public.venue_table_orders where venue_id=va;
 insert into public.venue_halls(venue_id,name)values(va,'QA cash')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id)
  select a,va,h,'CS'||n,'QA cash '||n,1,6,n,991000+n from generate_series(1,6)n;
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Один опрос кассы: p = {"CS1":["A", минут назад]}.
create function pg_temp.poll(p jsonb) returns jsonb language sql as $f$
 select public.crm_open_orders_save(current_setting('test.a')::uuid,array[current_setting('test.va')::uuid],
  coalesce((select jsonb_agg(jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl(e.key),'number',e.value->>0,
    'orderId',(random()*1000000)::int+1,'openedAt',now()-make_interval(mins=>(e.value->>1)::int),'total',100,'guests',2)) from jsonb_each(p)e),'[]'),true);
$f$;
create function pg_temp.hist(num text,frm text,ok boolean default true) returns text language sql as $f$
 select public.crm_open_orders_history(current_setting('test.a')::uuid,current_setting('test.va')::uuid,num,frm,ok);
$f$;
create function pg_temp.sit(tcode text) returns uuid language plpgsql as $f$
declare rid uuid;begin
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,confirmed)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,private.crm_venue_today(current_setting('test.va')::uuid),
   now()-interval '20 minutes',120,2,'call','seated',now()-interval '20 minutes',true)returning id into rid;
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  values(current_setting('test.a')::uuid,rid,pg_temp.tbl(tcode),now()-interval '20 minutes',tstzrange(now()-interval '20 minutes',now()+interval '100 minutes'),true);
 return rid;
end $f$;
create function pg_temp.at_tables(rid uuid) returns text language sql as $f$
 select coalesce(string_agg(t.code,',' order by t.code),'') from public.reservation_tables x join public.venue_tables t on t.id=x.table_id
 where x.reservation_id=rid and x.released_at is null;
$f$;
create function pg_temp.eq(got text,want text,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL %: % (ждали %)',what,got,want;end if;end $f$;

create function pg_temp.links(rid uuid) returns text language sql as $f$
 select count(*)::text from private.crm_reservation_orders where reservation_id=rid;
$f$;
create function pg_temp.reset() returns void language plpgsql as $f$
begin
 delete from public.venue_table_orders where venue_id=current_setting('test.va')::uuid;
 delete from private.crm_order_numbers where venue_id=current_setting('test.va')::uuid;
 update public.reservations set voided=true where venue_id=current_setting('test.va')::uuid and state='seated';
end $f$;

create function pg_temp.paid(rid uuid) returns text language sql as $f$
 select coalesce((select x->>'paid' from jsonb_array_elements(pg_temp.day()->'reservations')x where x->>'id'=rid::text),'false');
$f$;
create function pg_temp.asked() returns text language sql as $f$
 select jsonb_array_length(public.crm_hall_alerts(current_setting('test.va')::uuid)->'paid')::text;
$f$;
create function pg_temp.keep(rid uuid) returns void language sql as $f$
 select public.crm_hall_alert_ack(current_setting('test.va')::uuid,rid,'paid');
$f$;

-- Последний раз заказ видели 10 минут назад: в одной транзакции время опросов не идёт само.
create function pg_temp.gone(num text) returns void language sql as $f$
 update private.crm_order_numbers set seen_at=now()-interval '10 minutes' where venue_id=current_setting('test.va')::uuid and number=num;
$f$;
-- Новый заказ прочитан и привязан, как за два опроса.
create function pg_temp.settle(p jsonb) returns void language plpgsql as $f$
declare x record;res jsonb;begin
 res:=pg_temp.poll(p);
 for x in select e->>'number' n from jsonb_array_elements(res->'pending')e loop perform pg_temp.hist(x.n,null);end loop;
 perform pg_temp.poll(p);
end $f$;

do $$
declare r uuid;r2 uuid;res jsonb;begin
 -- 1. Рассчитались и ушли, стол не закрыли, сели новые: их чек не записывается за ушедшими.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS1');
 perform pg_temp.settle('{"CS1":["A1",15]}');
 perform pg_temp.eq(pg_temp.links(r),'1','чек записан');
 perform pg_temp.poll('{}');perform pg_temp.gone('A1');
 perform pg_temp.settle('{"CS1":["B1",1]}');
 perform pg_temp.eq(pg_temp.links(r),'1','чужой чек не записан');
 perform pg_temp.eq(pg_temp.paid(r),'true','вопрос остаётся');
 -- Стол закрыли поздно: чек новых гостей не считается чеком ушедших.
 update public.reservations set state='finished',finished_at=now() where id=r;
 perform pg_temp.eq(coalesce(pg_temp.order_res('CS1'),'нет'),'нет','чек новых гостей свободен');
 -- «Ещё сидят» — новый чек их.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS6');
 perform pg_temp.settle('{"CS6":["A2",15]}');
 perform pg_temp.poll('{}');perform pg_temp.gone('A2');
 perform pg_temp.settle('{"CS6":["B2",1]}');
 perform pg_temp.keep(r);
 perform pg_temp.poll('{"CS6":["B2",1]}');
 perform pg_temp.eq(pg_temp.links(r),'2','после «Ещё сидят» чек их');
 perform pg_temp.eq(pg_temp.paid(r),'false','новый чек открыт');
 -- 2. На столе чек компании и чужой: переезд не оставляет компанию с чужим чеком.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS2');
 perform pg_temp.settle('{"CS2":["C1",15]}');
 perform pg_temp.settle('{"CS2":["C1",15],"CS2x":["x",1]}'::jsonb-'CS2x');
 insert into public.venue_table_orders(account_id,venue_id,table_id,order_id,opened_at,total,guests)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,pg_temp.tbl('CS2'),555,now()-interval '3 minutes',100,1);
 insert into private.crm_order_numbers(account_id,venue_id,number,table_id,opened_at,order_id,checked)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,'F1',pg_temp.tbl('CS2'),now()-interval '3 minutes',555,true);
 res:=public.crm_open_orders_save(current_setting('test.a')::uuid,array[current_setting('test.va')::uuid],jsonb_build_array(
  jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl('CS2'),'number','F1','orderId',555,'openedAt',now()-interval '3 minutes','total',100,'guests',1),
  jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl('CS3'),'number','C3','orderId',556,'openedAt',now()-interval '1 minute','total',100,'guests',2)),true);
 perform pg_temp.eq(pg_temp.hist('C3','C1'),'moved','переезд');
 perform pg_temp.eq(pg_temp.at_tables(r),'CS3','гости переехали');
 -- 3. «Отменить» «Пришли» и отмена посадки снимают чек.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS4');
 perform pg_temp.settle('{"CS4":["D1",15]}');
 update public.reservations set state='booked',arrived_at=null where id=r;
 perform pg_temp.eq(pg_temp.links(r),'0','после возврата в «ждём»');
 delete from public.reservations where id=r;
 perform pg_temp.reset();
 r:=pg_temp.sit('CS4');
 perform pg_temp.settle('{"CS4":["D2",15]}');
 update public.reservations set voided=true where id=r;
 perform pg_temp.eq(pg_temp.links(r),'0','после отмены посадки');
 -- 4. Посадили без резерва за стол с давно открытым чужим чеком.
 perform pg_temp.reset();
 perform pg_temp.settle('{"CS5":["E1",20]}');
 r:=pg_temp.sit('CS5');
 update public.reservations set channel='walk_in',arrived_at=now(),starts_at=now() where id=r;
 update public.reservation_tables set since=now() where reservation_id=r;
 perform pg_temp.poll('{"CS5":["E1",20]}');
 perform pg_temp.eq(pg_temp.links(r),'0','чужой чек посадке без резерва');
 raise notice 'OK review links';
end $$;

do $$
declare r uuid;res jsonb;oid bigint;begin
 -- 5. История не прочиталась: после пяти попыток — повтор через 5 минут.
 perform pg_temp.reset();
 perform pg_temp.poll('{"CS1":["H1",1]}');
 for i in 1..5 loop perform pg_temp.hist('H1',null,false);end loop;
 res:=pg_temp.poll('{"CS1":["H1",1]}');
 perform pg_temp.eq(jsonb_array_length(res->'pending')::text,'0','пауза');
 update private.crm_order_numbers set tried_at=now()-interval '6 minutes' where venue_id=current_setting('test.va')::uuid and number='H1';
 res:=pg_temp.poll('{"CS1":["H1",1]}');
 perform pg_temp.eq(jsonb_array_length(res->'pending')::text,'1','пробуем снова');
 -- 6. Непрочитанный заказ заглушает вопрос только 10 минут.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS2');
 perform pg_temp.settle('{"CS2":["I1",19]}');
 perform pg_temp.poll('{"CS3":["I3",11]}');
 perform pg_temp.eq(pg_temp.paid(r),'true','давний непрочитанный не мешает');
 -- 7. «Нет» запоминает стол и время и переезжает с чеком.
 perform pg_temp.reset();
 perform pg_temp.settle('{"CS4":["N1",10]}');
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,confirmed)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,private.crm_venue_today(current_setting('test.va')::uuid),
   now()-interval '5 minutes',120,2,'call','booked',true)returning id into r;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(current_setting('test.a')::uuid,r,pg_temp.tbl('CS4'),tstzrange(now()-interval '5 minutes',now()+interval '115 minutes'),true);
 select order_id into oid from public.venue_table_orders where table_id=pg_temp.tbl('CS4');
 perform public.crm_hall_alert_ack(current_setting('test.va')::uuid,r,'order_match',oid);
 perform pg_temp.eq((select (table_id=pg_temp.tbl('CS4') and opened_at is not null)::text from private.crm_hall_alert_acks where reservation_id=r),'true','стол и время «Нет»');
 perform pg_temp.poll('{"CS5":["N5",1]}');
 perform pg_temp.hist('N5','N1');
 perform pg_temp.eq((select (table_id=pg_temp.tbl('CS5'))::text from private.crm_hall_alert_acks where reservation_id=r),'true','«Нет» переехало');
 -- 8. Резерв, время которого вышло, не предлагается посадить.
 perform pg_temp.reset();
 delete from private.crm_hall_alert_acks where reservation_id=r;
 update public.reservations set starts_at=now()-interval '70 minutes',duration_min=60 where id=r;
 update public.reservation_tables set period=tstzrange(now()-interval '70 minutes',now()-interval '10 minutes') where reservation_id=r;
 perform pg_temp.settle('{"CS4":["O4",60]}');
 perform pg_temp.eq(jsonb_array_length(public.crm_hall_alerts(current_setting('test.va')::uuid)->'matches')::text,'0','время резерва вышло');
 -- 9. «Отменить» «Пришли» после переезда по кассе не уносит резерв на новый стол.
 perform pg_temp.reset();
 delete from public.reservations where id=r;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,confirmed)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,private.crm_venue_today(current_setting('test.va')::uuid),
   now()-interval '5 minutes',120,2,'call','booked',true)returning id into r;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(current_setting('test.a')::uuid,r,pg_temp.tbl('CS6'),tstzrange(now()-interval '5 minutes',now()+interval '115 minutes'),true);
 res:=public.crm_reservation_command(current_setting('test.va')::uuid,'seat',r,(select revision from public.reservations where id=r),gen_random_uuid(),'{}');
 perform pg_temp.settle('{"CS6":["Q6",2]}');
 perform pg_temp.poll('{"CS1":["Q1",1]}');
 perform pg_temp.eq(pg_temp.hist('Q1','Q6'),'moved','переезд после «Пришли»');
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,%L,%s,gen_random_uuid(),%L)',
  current_setting('test.va'),'revert',r,(select revision from public.reservations where id=r),'{}'),'Отменить можно только');
 raise notice 'OK review rest';
end $$;
-- Опрос с несколькими заказами на столе: [["CS1","A",минут назад],…].
create function pg_temp.poll2(p jsonb) returns jsonb language sql as $f$
 select public.crm_open_orders_save(current_setting('test.a')::uuid,array[current_setting('test.va')::uuid],
  (select jsonb_agg(jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl(e.v->>0),'number',e.v->>1,
    'orderId',(random()*1000000)::int+1,'openedAt',now()-make_interval(mins=>(e.v->>2)::int),'total',100,'guests',2)) from jsonb_array_elements(p)e(v)),true);
$f$;

do $$
declare r uuid;begin
 -- Закрытые компании прошлых случаев столам больше не мешают.
 update public.reservations set voided=true where venue_id=current_setting('test.va')::uuid and state='finished';
 -- 10. Раздельный счёт: первый оплатили, второй остаётся их и переезжает вместе с ними.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS1');
 perform pg_temp.settle('{"CS1":["S1",15]}');
 perform pg_temp.poll2('[["CS1","S1",15],["CS1","S2",10]]');
 perform pg_temp.hist('S2',null);
 perform pg_temp.poll2('[["CS1","S2",10]]');
 perform pg_temp.eq(pg_temp.links(r),'2','второй счёт их');
 perform pg_temp.eq(pg_temp.paid(r),'false','второй открыт');
 perform pg_temp.poll('{"CS2":["S3",0]}');
 perform pg_temp.eq(pg_temp.hist('S3','S2'),'moved','переезд второго счёта');
 perform pg_temp.eq(pg_temp.at_tables(r),'CS2','гости переехали');
 -- 11. Мероприятие на двух столах рассчиталось: чек новых гостей на втором столе не их.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS3');
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  values(current_setting('test.a')::uuid,r,pg_temp.tbl('CS4'),now()-interval '20 minutes',tstzrange(now()-interval '20 minutes',now()+interval '100 minutes'),true);
 perform pg_temp.settle('{"CS3":["V1",15]}');
 perform pg_temp.poll('{}');perform pg_temp.gone('V1');
 perform pg_temp.settle('{"CS4":["V2",1]}');
 perform pg_temp.eq(pg_temp.links(r),'1','чужой чек мероприятию не записан');
 perform pg_temp.eq(pg_temp.paid(r),'true','вопрос у мероприятия');
 -- 12. «Ещё сидят», затем сразу два счёта: оба их, после оплаты спросим снова.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS5');
 perform pg_temp.settle('{"CS5":["K1",15]}');
 perform pg_temp.poll('{}');perform pg_temp.gone('K1');
 perform pg_temp.keep(r);
 perform pg_temp.poll2('[["CS5","K2",3],["CS5","K3",2]]');
 perform pg_temp.hist('K2',null);perform pg_temp.hist('K3',null);
 perform pg_temp.poll2('[["CS5","K2",3],["CS5","K3",2]]');
 perform pg_temp.eq(pg_temp.links(r),'3','оба новых счёта их');
 perform pg_temp.poll('{}');
 perform pg_temp.eq(pg_temp.paid(r),'true','спрашиваем снова');
 raise notice 'OK review split';
end $$;
rollback;
