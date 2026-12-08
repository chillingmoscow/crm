-- Переезд гостей вместе с чеком (миграция 509): автопривязка, перенос, случаи «не двигаем».
-- Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-cash-transfer.sql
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

do $$
declare r1 uuid;r2 uuid;res jsonb;begin
 r1:=pg_temp.sit('CS1');
 res:=pg_temp.poll('{"CS1":["A1",10]}');
 perform pg_temp.eq(jsonb_array_length(res->'pending')::text,'1','новый номер ждёт истории');
 -- 512: новый для опроса чек ждёт историю, даже если открыт давно (мог переехать).
 perform pg_temp.eq((select count(*)::text from private.crm_reservation_orders where reservation_id=r1),'0','ждёт историю');
 perform pg_temp.eq(pg_temp.hist('A1',null),'none','обычный заказ');
 perform pg_temp.poll('{"CS1":["A1",10]}');
 perform pg_temp.eq((select count(*)::text from private.crm_reservation_orders where reservation_id=r1),'1','автопривязка');
 -- Перенос на занятый стол: переехавшие рядом, чужой чек им не достаётся.
 r2:=pg_temp.sit('CS2');
 perform pg_temp.poll('{"CS2":["B2",1]}');
 perform pg_temp.eq(pg_temp.hist('B2','A1'),'moved','перенос');
 perform pg_temp.eq(pg_temp.at_tables(r1),'CS2','гости переехали');
 perform pg_temp.eq(pg_temp.at_tables(r2),'CS2','прежние на месте');
 perform pg_temp.eq((select details->>'fromCash' from public.audit_logs where entity_id=r1 and action_code='crm.reservation.moved'),'true','журнал');
 perform pg_temp.eq(pg_temp.hist('B2','A1'),'skip','повтор не двигает');
 -- Часть гостей: прежний заказ открыт.
 perform pg_temp.poll('{"CS2":["B2",1],"CS3":["C3",1]}');
 perform pg_temp.eq(pg_temp.hist('C3','B2'),'partial','часть гостей');
 perform pg_temp.eq(pg_temp.at_tables(r1),'CS2','остались');
 -- Сбой чтения: повторяем, на пятом сдаёмся.
 perform pg_temp.poll('{"CS2":["B2",1],"CS4":["D4",1]}');
 for i in 1..5 loop perform pg_temp.eq(pg_temp.hist('D4',null,false),'retry','повтор');end loop;
 res:=pg_temp.poll('{"CS2":["B2",1],"CS4":["D4",1]}');
 perform pg_temp.eq(jsonb_array_length(res->'pending')::text,'0','после пяти не читаем');
 -- Компанию пересадили в приложении — остаётся там.
 update public.reservation_tables set table_id=pg_temp.tbl('CS5') where reservation_id=r1 and released_at is null;
 perform pg_temp.poll('{"CS6":["E6",1]}');
 perform pg_temp.eq(pg_temp.hist('E6','B2'),'kept','пересажены в приложении');
 perform pg_temp.eq(pg_temp.at_tables(r1),'CS5','на месте');
 perform pg_temp.eq((select count(*)::text from private.crm_reservation_orders where reservation_id=r1 and table_id=pg_temp.tbl('CS6')),'1','чек за ними');
 -- Неизвестный прежний номер.
 perform pg_temp.poll('{"CS6":["E6",1],"CS3":["F3",1]}');
 perform pg_temp.eq(pg_temp.hist('F3','ZZZ'),'none','два переноса подряд');
 raise notice 'OK hall-cash-transfer';
end $$;

create function pg_temp.links(rid uuid) returns text language sql as $f$
 select count(*)::text from private.crm_reservation_orders where reservation_id=rid;
$f$;
create function pg_temp.reset() returns void language plpgsql as $f$
begin
 delete from public.venue_table_orders where venue_id=current_setting('test.va')::uuid;
 delete from private.crm_order_numbers where venue_id=current_setting('test.va')::uuid;
 update public.reservations set voided=true where venue_id=current_setting('test.va')::uuid and state='seated';
end $f$;

do $$
declare r uuid;r2 uuid;begin
 -- На «Это он?» ответили «Нет» — этот чек резерву сам не достаётся.
 perform pg_temp.reset();
 perform pg_temp.poll('{"CS1":["N1",10]}');perform pg_temp.hist('N1',null);
 r:=pg_temp.sit('CS1');
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id)
  select account_id,venue_id,r,'order_match',order_id from public.venue_table_orders where table_id=pg_temp.tbl('CS1');
 perform pg_temp.poll('{"CS1":["N1",10]}');
 perform pg_temp.eq(pg_temp.links(r),'0','после «Нет»');
 -- Одна из двух компаний ушла — её чек не достаётся оставшейся.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS2');r2:=pg_temp.sit('CS2');
 perform pg_temp.poll('{"CS2":["T2",5]}');perform pg_temp.hist('T2',null);
 update public.reservations set state='finished',finished_at=now() where id=r;
 perform pg_temp.poll('{"CS2":["T2",5]}');
 perform pg_temp.eq(pg_temp.links(r2),'0','чек ушедших');
 -- 512: перенесённая часть гостей села к тем, кто на новом столе, — все чеки стола одна компания.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS3');
 perform pg_temp.poll('{"CS1":["P1",5],"CS3":["P3",1]}');
 perform pg_temp.eq(pg_temp.hist('P3','P1'),'partial','часть гостей на занятый стол');
 perform pg_temp.poll('{"CS1":["P1",5],"CS3":["P3",1]}');
 perform pg_temp.eq(pg_temp.links(r),'1','перенесённый чек');
 -- Историю так и не прочитали — тоже не привязываем.
 perform pg_temp.reset();
 r:=pg_temp.sit('CS4');
 perform pg_temp.poll('{"CS4":["U4",1]}');
 for i in 1..5 loop perform pg_temp.hist('U4',null,false);end loop;
 perform pg_temp.poll('{"CS4":["U4",1]}');
 perform pg_temp.eq(pg_temp.links(r),'0','без истории');
 raise notice 'OK doubts';
end $$;
rollback;
