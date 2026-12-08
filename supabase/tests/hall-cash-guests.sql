-- Гости из кассы в посадке (миграция 515). Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-cash-guests.sql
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
 -- Начало дня — три часа назад по Москве: чеки «минуты назад» всегда в сегодняшнем дне.
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)
  values(a,va,'Europe/Moscow',(extract(hour from now() at time zone 'Europe/Moscow')::integer+21)%24)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=excluded.day_start_hour;
 delete from public.venue_table_orders where venue_id=va;
 update public.reservations set voided=true where venue_id=va and state in('booked','seated');
 insert into public.venue_halls(venue_id,name)values(va,'QA cash guests')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id)
  select a,va,h,'K'||n,'QA cash guests '||n,1,6,n,993000+n from generate_series(1,40)n;
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Касса пишет без пользователя: так же и тест (иначе «убрал человек» сработает на неё).
create function pg_temp.cash() returns void language sql as $f$
 select set_config('test.user',coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),current_setting('test.user',true)),true);
 select pg_temp.as_user('');
$f$;
create function pg_temp.person() returns void language sql as $f$ select pg_temp.as_user(current_setting('test.user')) $f$;
-- Один опрос кассы: p = {"K1":[["N1", минут назад, гостей], …]}.
create function pg_temp.poll(p jsonb) returns jsonb language plpgsql as $f$
declare res jsonb;begin
 perform pg_temp.cash();
 res:=public.crm_open_orders_save(current_setting('test.a')::uuid,array[current_setting('test.va')::uuid],
  coalesce((select jsonb_agg(jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl(e.key),'number',c.value->>0,
    'orderId',(hashtext(c.value->>0)::bigint&1000000)+1,'openedAt',date_trunc('minute',now())-make_interval(mins=>(c.value->>1)::int),
    'total',100,'guests',coalesce((c.value->>2)::int,2)))
   from jsonb_each(p)e cross join lateral jsonb_array_elements(e.value)c),'[]'),true);
 perform pg_temp.person();
 return res;
end $f$;
create function pg_temp.read(num text,variadic clients text[] default '{}') returns void language plpgsql as $f$
begin
 perform pg_temp.cash();
 perform public.crm_open_orders_history(current_setting('test.a')::uuid,current_setting('test.va')::uuid,num,null,true,to_jsonb(clients));
 perform pg_temp.person();
end $f$;
-- Карточка клиента Quick Resto.
create function pg_temp.card(name text,grp text,qr bigint) returns uuid language plpgsql as $f$
declare g uuid:=pg_temp.guest(name,qr);begin
 update private.crm_guest_links set source_data=jsonb_build_object('name',name,'groupTitle',grp) where venue_id=current_setting('test.va')::uuid and qr_id=qr;
 return g;
end $f$;
-- Оплаченный чек заказа стола, открытого `mins` минут назад.
create function pg_temp.paid(oid bigint,tcode text,mins integer,qr bigint,is_staff boolean default false) returns void language sql as $f$
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,opened_at,closed_at,qr_table_id,qr_id,total,staff,times_read_at)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,oid,pg_temp.d(0),date_trunc('minute',now())-make_interval(mins=>mins),now(),
  (select quickresto_table_id from public.venue_tables where id=pg_temp.tbl(tcode)),qr,1000,is_staff,now());
$f$;
-- Сидящая компания стола.
create function pg_temp.sit(tcode text) returns public.reservations language sql as $f$
 select r from public.reservations r join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null
  where x.table_id=pg_temp.tbl(tcode) and r.state='seated' and not r.voided;
$f$;
create function pg_temp.list(rid uuid) returns uuid[] language sql as $f$
 select array(select guest_id from public.reservations where id=rid and guest_id is not null)
  ||array(select guest_id from private.crm_reservation_companions where reservation_id=rid order by position);
$f$;
create function pg_temp.eq(got anyelement,want anyelement,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL %: % (ждали %)',what,got,want;end if;end $f$;

do $$
declare anna uuid;boris uuid;vera uuid;twin uuid;staff uuid;manual uuid;r public.reservations;r2 public.reservations;rid uuid;
 res jsonb;p jsonb;n integer;begin
 perform set_config('test.user',current_setting('request.jwt.claim.sub',true),true);
 anna:=pg_temp.card('Кассова Анна','Steel',99001);boris:=pg_temp.card('Кассов Борис','Heritage (20%)',99002);
 vera:=pg_temp.card('Кассова Вера','Gold',99003);

 -- 1. Авторизовали одного — он главный; число гостей не меняется, посадка остаётся «кассовой».
 p:='{"K1":[["G1",5,3]]}';
 perform pg_temp.poll(p);perform pg_temp.read('G1');
 r:=pg_temp.sit('K1');perform pg_temp.eq(r.guest_id,null::uuid,'1: пока никого');
 perform pg_temp.read('G1','Кассова Анна  (Steel 2%)');
 r2:=pg_temp.sit('K1');
 perform pg_temp.eq(r2.guest_id,anna,'1: главный');
 perform pg_temp.eq(r2.party_size,r.party_size,'1: число гостей прежнее');
 perform pg_temp.eq(r2.revision,r.revision+1,'1: ревизия');
 perform pg_temp.eq((select revision from private.crm_cash_records where reservation_id=r.id),r2.revision,'1: посадка кассы не тронута человеком');
 perform pg_temp.eq(exists(select 1 from public.audit_logs where entity_id=r.id and details->>'action'='companions' and (details->>'fromCash')::boolean and user_id is null),true,'1: журнал');
 -- Повторное чтение ничего не меняет.
 perform pg_temp.read('G1','Кассова Анна  (Steel 2%)');
 perform pg_temp.eq((pg_temp.sit('K1')).revision,r2.revision,'1: без повтора');

 -- 2. Второй — в список; группа со скобками в названии находится.
 perform pg_temp.read('G1','Кассова Анна (Steel 2%)','Кассов Борис (Heritage (20%) 7%)');
 perform pg_temp.eq(pg_temp.list(r.id),array[anna,boris],'2: двое');

 -- 3. Двое с одним именем и группой, сотрудник, незнакомый, другая группа — никого.
 twin:=pg_temp.card('Двойнов Пётр','Steel',99004);perform pg_temp.card('Двойнов Пётр','Steel',99005);
 staff:=pg_temp.card('Служебный Сэм','Staff',99006);
 perform pg_temp.poll('{"K1":[["G1",5,3]],"K2":[["G2",5,2]]}');
 perform pg_temp.read('G2','Двойнов Пётр (Steel 2%)','Служебный Сэм (Staff 35%)','Неизвестный Нил (Steel 2%)','Кассова Вера (Steel 2%)');
 perform pg_temp.eq((pg_temp.sit('K2')).guest_id,null::uuid,'3: никого');

 -- 4. Убрал человек — касса не возвращает: ни из списка, ни главного.
 r:=pg_temp.sit('K1');
 perform public.crm_reservation_companions_set(current_setting('test.va')::uuid,r.id,r.revision,gen_random_uuid(),'[]');
 perform pg_temp.read('G1','Кассова Анна (Steel 2%)','Кассов Борис (Heritage (20%) 7%)');
 perform pg_temp.eq(pg_temp.list(r.id),array[anna],'4: убранный не вернулся');
 r:=pg_temp.sit('K1');
 perform public.crm_reservation_command(current_setting('test.va')::uuid,'update',r.id,r.revision,gen_random_uuid(),'{"guest":null}');
 perform pg_temp.read('G1','Кассова Анна (Steel 2%)');
 perform pg_temp.eq(pg_temp.list(r.id),'{}'::uuid[],'4: убранный главный не вернулся');
 -- Добавил человек обратно — это снова обычный гость.
 r:=pg_temp.sit('K1');
 perform public.crm_reservation_command(current_setting('test.va')::uuid,'update',r.id,r.revision,gen_random_uuid(),jsonb_build_object('guest',jsonb_build_object('id',anna)));
 perform pg_temp.eq((select count(*) from private.crm_reservation_removed_guests where reservation_id=r.id and guest_id=anna),0::bigint,'4: метка снята');

 -- 5. После расчёта — тот, чьей картой платили, даже если стол уже закрыт. Убранного и
 -- сотрудника чек не добавляет.
 perform pg_temp.paid(880001,'K1',5,99003);perform pg_temp.paid(880002,'K1',5,99002);perform pg_temp.paid(880003,'K1',5,99006,true);
 update public.reservations set state='finished',finished_at=now() where id=r.id;
 perform pg_temp.poll('{}');
 perform pg_temp.eq(pg_temp.list(r.id),array[anna,vera],'5: плательщик');

 -- 6. Тёзка, подвязанный по имени, заменяется на плательщика и больше не возвращается.
 perform pg_temp.card('Тёзкин Тим','Steel',99010);
 perform pg_temp.poll('{"K3":[["G3",6,2]]}');perform pg_temp.read('G3','Тёзкин Тим (Steel 2%)');
 r:=pg_temp.sit('K3');
 manual:=pg_temp.card('Тёзкин Тим','Gold',99011);
 perform pg_temp.paid(880010,'K3',6,99011);
 perform pg_temp.poll('{"K3":[["G3",6,2]]}');
 perform pg_temp.eq(pg_temp.list(r.id),array[manual],'6: заменён плательщиком');
 perform pg_temp.read('G3','Тёзкин Тим (Steel 2%)');
 perform pg_temp.eq(pg_temp.list(r.id),array[manual],'6: тёзка не вернулся');

 -- 7. В посадке уже карточка без Quick Resto с тем же именем — это тот же человек.
 manual:=pg_temp.guest('Ручная Рита');perform pg_temp.card('Ручная Рита','Steel',99012);
 rid:=pg_temp.res(0,to_char(now() at time zone 'Europe/Moscow','HH24:MI'),'K4',manual);
 perform pg_temp.poll('{"K4":[["G4",2,2]]}');
 perform pg_temp.read('G4','Ручная Рита (Steel 2%)','Кассова Анна (Steel 2%)');
 -- 8. Приход по резерву: главный остаётся, авторизованный — в список.
 perform pg_temp.eq(pg_temp.list(rid),array[manual,anna],'7-8: главный из резерва, без двойника');

 -- 9. Историю открытого заказа перечитывают: свежую — нет, давнюю — да, новый номер — первым.
 update private.crm_order_numbers set read_at=now() where venue_id=current_setting('test.va')::uuid;
 res:=pg_temp.poll('{"K4":[["G4",2,2]]}');
 perform pg_temp.eq(jsonb_array_length(res->'pending'),0,'9: только что читали');
 update private.crm_order_numbers set read_at=now()-interval '6 minutes' where venue_id=current_setting('test.va')::uuid and number='G4';
 res:=pg_temp.poll('{"K4":[["G4",2,2]],"K5":[["G5",1,2]]}');
 perform pg_temp.eq((select array_agg(e->>'number' order by o) from jsonb_array_elements(res->'pending')with ordinality x(e,o)),array['G5','G4'],'9: новый первым');
 -- Не прочиталась — ждём следующего срока, записанное не теряется.
 perform pg_temp.cash();
 perform public.crm_open_orders_history(current_setting('test.a')::uuid,current_setting('test.va')::uuid,'G4',null,false);
 perform pg_temp.person();
 perform pg_temp.eq((select cardinality(clients)>0 and read_at>now()-interval '1 second' from private.crm_order_numbers where venue_id=current_setting('test.va')::uuid and number='G4'),true,'9: сбой чтения');

 -- 10. Права.
 perform pg_temp.eq(has_function_privilege('service_role','public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb)','execute'),true,'10: сервер');
 perform pg_temp.eq(has_function_privilege('authenticated','public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb)','execute'),false,'10: не пользователь');
 perform pg_temp.eq(has_table_privilege('authenticated','private.crm_reservation_removed_guests','select'),false,'10: таблица');
 perform pg_temp.eq(has_table_privilege('authenticated','private.crm_reservation_cash_names','select'),false,'10: таблица по имени');
end $$;
rollback;
