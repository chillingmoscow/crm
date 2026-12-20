-- Полная синхронизация «Резервов» с кассой (миграция 512). Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-cash-auto.sql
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
create function pg_temp.day() returns jsonb language sql as $f$ select public.crm_hall_day(current_setting('test.va')::uuid,private.crm_venue_today(current_setting('test.va')::uuid)) $f$;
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
 insert into public.venue_halls(venue_id,name)values(va,'QA auto')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id)
  select a,va,h,'A'||n,'QA auto '||n,1,6,n,992000+n from generate_series(1,40)n;
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Один опрос кассы: p = {"A1":[["N1", минут назад, гостей], …]}.
create function pg_temp.poll(p jsonb,ok boolean default true) returns jsonb language sql as $f$
 select public.crm_open_orders_save(current_setting('test.a')::uuid,array[current_setting('test.va')::uuid],
  coalesce((select jsonb_agg(jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl(e.key),'number',c.value->>0,
    'orderId',(hashtext(c.value->>0)::bigint&1000000)+1,'openedAt',date_trunc('minute',now())-make_interval(mins=>(c.value->>1)::int),
    'total',100,'guests',coalesce((c.value->>2)::int,2)))
   from jsonb_each(p)e cross join lateral jsonb_array_elements(e.value)c),'[]'),ok);
$f$;
create function pg_temp.hist(num text,frm text) returns text language sql as $f$
 select public.crm_open_orders_history(current_setting('test.a')::uuid,current_setting('test.va')::uuid,num,frm,true);
$f$;
-- Опрос и чтение истории всех новых заказов (не переносы).
create function pg_temp.run(p jsonb) returns void language plpgsql as $f$
declare x record;res jsonb;begin
 res:=pg_temp.poll(p);
 for x in select e->>'number' n from jsonb_array_elements(res->'pending')e loop perform pg_temp.hist(x.n,null);end loop;
end $f$;
-- Заказ последний раз видели 10 минут назад: в одной транзакции время не идёт.
create function pg_temp.gone(variadic nums text[]) returns void language sql as $f$
 update private.crm_order_numbers set seen_at=now()-interval '10 minutes' where venue_id=current_setting('test.va')::uuid and number=any(nums);
$f$;
create function pg_temp.reset() returns void language plpgsql as $f$
declare v uuid:=current_setting('test.va')::uuid;begin
 delete from public.venue_table_orders where venue_id=v;
 delete from private.crm_order_numbers where venue_id=v;
 update public.reservations set voided=true where venue_id=v and state in('booked','seated','finished');
 update public.reservation_tables x set active=false from public.reservations s where s.id=x.reservation_id and s.venue_id=v and s.voided;
end $f$;
create function pg_temp.at_table(tcode text,st text default 'seated') returns uuid[] language sql as $f$
 select coalesce(array_agg(r.id order by r.created_at,r.arrived_at),'{}') from public.reservations r join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null
 where x.table_id=pg_temp.tbl(tcode) and r.state=st and not r.voided;
$f$;
create function pg_temp.one(tcode text,st text default 'seated') returns uuid language plpgsql as $f$
declare ids uuid[]:=pg_temp.at_table(tcode,st);begin
 if cardinality(ids)<>1 then raise exception 'FAIL: за столом % в состоянии % — % записей',tcode,st,cardinality(ids);end if;
 return ids[1];
end $f$;
create function pg_temp.res_row(rid uuid) returns public.reservations language sql as $f$ select * from public.reservations where id=rid $f$;
create function pg_temp.links(rid uuid) returns integer language sql as $f$
 select count(*)::integer from private.crm_reservation_orders where reservation_id=rid;
$f$;
create function pg_temp.book(tcode text,mins integer) returns uuid language plpgsql as $f$
declare rid uuid;s timestamptz:=date_trunc('minute',now())+make_interval(mins=>mins);a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.va')::uuid;begin
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,confirmed)
  values(a,v,private.crm_venue_today(v),s,120,4,'call','booked',true)returning id into rid;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(a,rid,pg_temp.tbl(tcode),tstzrange(s,s+interval '120 minutes'),true);
 return rid;
end $f$;
-- Компания, которую посадил сотрудник mins минут назад; чеков у неё нет.
create function pg_temp.sat(tcode text,mins integer) returns uuid language plpgsql as $f$
declare rid uuid;s timestamptz:=date_trunc('minute',now())-make_interval(mins=>mins);a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.va')::uuid;begin
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,confirmed)
  values(a,v,private.crm_venue_today(v),s,180,2,'call','seated',s,true)returning id into rid;
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  values(a,rid,pg_temp.tbl(tcode),s,tstzrange(s,s+interval '180 minutes'),true);
 return rid;
end $f$;
create function pg_temp.cmd(act text,rid uuid,input jsonb default '{}') returns jsonb language sql as $f$
 select public.crm_reservation_command(current_setting('test.va')::uuid,act,rid,
  coalesce((select revision from public.reservations where id=rid),0),gen_random_uuid(),input);
$f$;
create function pg_temp.dayres(rid uuid) returns jsonb language sql as $f$
 select x from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,private.crm_venue_today(current_setting('test.va')::uuid))->'reservations')x where x->>'id'=rid::text;
$f$;
create function pg_temp.eq(got anyelement,want anyelement,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL %: % (ждали %)',what,got,want;end if;end $f$;

do $$
declare r uuid;r2 uuid;w uuid;x public.reservations;res jsonb;n integer;begin
 -- 1. Открыли заказ на свободном столе: посадка записана сама, после прочтения истории.
 perform pg_temp.poll('{"A1":[["N1",1,3]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A1')),0,'1: пока история не прочитана — не пишем');
 perform pg_temp.hist('N1',null);
 r:=pg_temp.one('A1');x:=pg_temp.res_row(r);
 perform pg_temp.eq(x.channel,'walk_in','1: без резерва');
 perform pg_temp.eq(x.party_size,3,'1: гости с кассы');
 perform pg_temp.eq(x.guest_id is null,true,'1: гость не указан');
 perform pg_temp.eq(pg_temp.links(r),1,'1: чек записан');
 perform pg_temp.eq(pg_temp.dayres(r)->'cash'->>'kind','walk_in','1: пометка кассы');
 perform pg_temp.run('{"A1":[["N1",1,3]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A1')),1,'1: повторный опрос не задваивает');

 -- 2. Раздельный счёт: второй чек — той же компании; рассчитали один — сидят, оба — закрыто.
 perform pg_temp.reset();
 perform pg_temp.run('{"A2":[["B1",40]]}');
 perform pg_temp.run('{"A2":[["B1",40],["B2",20]]}');
 r:=pg_temp.one('A2');
 perform pg_temp.eq(pg_temp.links(r),2,'2: два чека');
 perform pg_temp.run('{"A2":[["B2",20]]}');perform pg_temp.run('{"A2":[["B2",20]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','2: один чек открыт');
 perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','2: одной проверки мало');
 perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','2: стол закрыт');

 -- 3. Заказ мигнул и вернулся; сбой кассы: ничего не закрываем.
 perform pg_temp.reset();
 perform pg_temp.run('{"A3":[["C1",40]]}');r:=pg_temp.one('A3');
 perform pg_temp.run('{}');perform pg_temp.run('{"A3":[["C1",40]]}');perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','3: счётчик сброшен');
 perform pg_temp.poll('{}',false);perform pg_temp.poll('{}',false);
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','3: сбой не закрывает');

 -- 4. Открыли по ошибке и удалили за 10 минут: посадки не было.
 perform pg_temp.reset();
 perform pg_temp.run('{"A4":[["D1",3]]}');r:=pg_temp.one('A4');
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq(exists(select 1 from public.reservations where id=r),false,'4: убрана из истории');

 -- 5. Резерв ждёт: отмечаем приход сами, без опоздания; ошибочный чек возвращает в «Ждём».
 perform pg_temp.reset();
 r:=pg_temp.book('A5',-20);
 perform pg_temp.run('{"A5":[["E1",3]]}');
 x:=pg_temp.res_row(r);
 perform pg_temp.eq(x.state,'seated','5: пришли');
 perform pg_temp.eq(x.late_min is null,true,'5: без опоздания');
 perform pg_temp.eq(pg_temp.dayres(r)->'cash'->>'kind','arrival','5: пометка');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A5')),1,'5: без второй посадки');
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'booked','5: ошибочный чек — снова «Ждём»');

 -- 6. Рассчитались, новые открыли заказ раньше, чем стол закрылся: старым он не достаётся.
 perform pg_temp.reset();
 perform pg_temp.run('{"A6":[["F1",40]]}');r:=pg_temp.one('A6');
 perform pg_temp.run('{}');perform pg_temp.gone('F1');
 perform pg_temp.run('{"A6":[["F2",0]]}');perform pg_temp.run('{"A6":[["F2",0]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','6: прежние закрыты');
 perform pg_temp.eq(pg_temp.links(r),1,'6: чужой чек не их');
 perform pg_temp.eq(pg_temp.one('A6')<>r,true,'6: новая посадка');

 -- 7. Перенесли весь заказ: до чтения истории ни новой посадки, ни закрытия.
 perform pg_temp.reset();
 perform pg_temp.run('{"A7":[["G1",40]]}');r:=pg_temp.one('A7');
 perform pg_temp.poll('{"A8":[["G2",0]]}');perform pg_temp.poll('{"A8":[["G2",0]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','7: ждём историю');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A8')),0,'7: новой посадки нет');
 perform pg_temp.eq(pg_temp.hist('G2','G1'),'moved','7: переезд');
 perform pg_temp.eq(pg_temp.one('A8'),r,'7: те же гости');

 -- 8. Два чека, перенесли ПЕРВЫЙ: компания остаётся, перенесённый — своя посадка.
 perform pg_temp.reset();
 perform pg_temp.run('{"A9":[["H1",40]]}');
 perform pg_temp.run('{"A9":[["H1",40],["H2",20]]}');r:=pg_temp.one('A9');
 perform pg_temp.poll('{"A9":[["H2",20]],"A10":[["H3",0]]}');
 perform pg_temp.eq(pg_temp.hist('H3','H1'),'split','8: раздельный счёт');
 perform pg_temp.eq(pg_temp.one('A9'),r,'8: гости остались');
 perform pg_temp.eq(pg_temp.one('A10')<>r,true,'8: на новом столе своя посадка');

 -- 9. Удалили посадку при открытом чеке — заново не появляется.
 perform pg_temp.reset();
 perform pg_temp.run('{"A11":[["I1",40]]}');r:=pg_temp.one('A11');
 perform public.crm_reservation_delete(current_setting('test.va')::uuid,r,(pg_temp.res_row(r)).revision,false,'проверка');
 perform pg_temp.run('{"A11":[["I1",40]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A11')),0,'9: не создана заново');

 -- 10. Закрыли стол руками при открытом чеке — тоже не появляется.
 perform pg_temp.reset();
 perform pg_temp.run('{"A12":[["J1",40]]}');r:=pg_temp.one('A12');
 perform pg_temp.cmd('finish',r);
 perform pg_temp.run('{"A12":[["J1",40]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A12')),0,'10: не создана заново');

 -- 11. «Отменить» своё «Пришли»: этот резерв по тому же чеку не отмечается снова.
 perform pg_temp.reset();
 r:=pg_temp.book('A13',60);
 perform pg_temp.cmd('seat',r);
 perform pg_temp.run('{"A13":[["K1",1]]}');
 update public.reservations set starts_at=date_trunc('minute',now()) where id=r;
 perform public.crm_reservation_command(current_setting('test.va')::uuid,'revert',r,(pg_temp.res_row(r)).revision,gen_random_uuid(),'{}');
 perform pg_temp.run('{"A13":[["K1",1]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'booked','11: не отмечен снова');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A13')),1,'11: чек — отдельная посадка');

 -- 12. «Это другие гости» у отмеченного кассой резерва.
 perform pg_temp.reset();
 r:=pg_temp.book('A14',10);
 perform pg_temp.run('{"A14":[["L1",3]]}');
 perform public.crm_hall_cash_split(current_setting('test.va')::uuid,r,(pg_temp.res_row(r)).revision);
 perform pg_temp.eq((pg_temp.res_row(r)).state,'booked','12: резерв ждёт');
 w:=pg_temp.one('A14');
 perform pg_temp.eq(pg_temp.links(w),1,'12: чек у новой посадки');
 perform pg_temp.run('{"A14":[["L1",3]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'booked','12: по этому чеку не отмечается');

 -- 13. «Это они же?»: приход по резерву забирает нетронутую посадку кассы.
 perform pg_temp.reset();
 r:=pg_temp.book('A15',90);
 perform pg_temp.run('{"A15":[["M1",5]]}');w:=pg_temp.one('A15');
 perform pg_temp.cmd('seat',r);
 perform public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w);
 perform pg_temp.eq(pg_temp.one('A15'),r,'13: одна компания');
 perform pg_temp.eq(pg_temp.links(r),1,'13: чек переехал');
 perform pg_temp.eq((pg_temp.res_row(r)).arrived_at<now()-interval '3 minutes',true,'13: приход по кассе');
 perform pg_temp.run('{"A15":[["M1",5]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A15')),1,'13: заново не создаётся');

 -- 14. Отделить один чек из двух; всё отделить нельзя.
 perform pg_temp.reset();
 perform pg_temp.run('{"A16":[["P1",40],["P2",20]]}');r:=pg_temp.one('A16');
 perform pg_temp.eq(pg_temp.links(r),2,'14: оба чека одной компании');
 perform pg_temp.fails(format($q$select pg_temp.seat(gen_random_uuid(),'A16',array(select to_jsonb(opened_at)#>>'{}' from public.venue_table_orders where table_id=pg_temp.tbl('A16')))$q$),'хотя бы один чек');
 perform pg_temp.seat(gen_random_uuid(),'A16',array(select to_jsonb(opened_at)#>>'{}' from public.venue_table_orders where table_id=pg_temp.tbl('A16') order by opened_at desc limit 1));
 perform pg_temp.eq(cardinality(pg_temp.at_table('A16')),2,'14: две компании');
 perform pg_temp.eq(pg_temp.links(r),1,'14: у прежних один чек');

 -- 15. Две компании за столом: новый чек ничей, пока сидят обе.
 perform pg_temp.run('{"A16":[["P1",40],["P2",20],["P3",0]]}');
 perform pg_temp.eq((select count(*)::integer from private.crm_reservation_orders where table_id=pg_temp.tbl('A16')),2,'15: третий чек ничей');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A16')),2,'15: без новой посадки');

 -- 16. Число гостей повторяет кассу, пока посадку не трогали.
 perform pg_temp.reset();
 perform pg_temp.run('{"A17":[["Q1",20,0]]}');r:=pg_temp.one('A17');
 perform pg_temp.eq(pg_temp.dayres(r)->'cash'->>'guestsUnknown','true','16: гостей не указано');
 perform pg_temp.run('{"A17":[["Q1",20,4]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).party_size,4,'16: с кассы');
 perform pg_temp.cmd('update',r,'{"partySize":6}');
 perform pg_temp.run('{"A17":[["Q1",20,2]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).party_size,6,'16: поправил человек');

 -- 17. Подсказок «Это он?» и «Стол рассчитан» больше нет.
 res:=public.crm_hall_alerts(current_setting('test.va')::uuid);
 perform pg_temp.eq(jsonb_array_length(res->'matches')+jsonb_array_length(res->'paid'),0,'17: без вопросов');
end $$;

do $$
declare r uuid;r2 uuid;res jsonb;a uuid:=current_setting('test.a')::uuid;begin
 -- 18. Мероприятие на двух столах: приход по чеку на втором; чужой чек после расчёта не их.
 perform pg_temp.reset();
 r:=pg_temp.book('A18',-5);
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  select a,r,pg_temp.tbl('A19'),period,true from public.reservation_tables where reservation_id=r;
 perform pg_temp.run('{"A19":[["V1",12]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','18: приход по второму столу');
 perform pg_temp.run('{}');perform pg_temp.gone('V1');
 perform pg_temp.run('{"A18":[["V2",0]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','18: мероприятие закрыто');
 perform pg_temp.eq(pg_temp.links(r),1,'18: чужой чек не записан');

 -- 19. Два резерва на стол: чек — ближайшему по началу.
 perform pg_temp.reset();
 r:=pg_temp.book('A20',-10);
 update public.reservations set duration_min=30 where id=r;
 update public.reservation_tables set period=tstzrange(lower(period),lower(period)+interval '30 minutes') where reservation_id=r;
 r2:=pg_temp.book('A20',25);
 perform pg_temp.run('{"A20":[["W1",4]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','19: ближайший');
 perform pg_temp.eq((pg_temp.res_row(r2)).state,'booked','19: следующий ждёт');

 -- 20. Часть гостей перенесли: компания на месте, на новом столе своя посадка.
 perform pg_temp.reset();
 perform pg_temp.run('{"A1":[["X1",40]]}');r:=pg_temp.one('A1');
 perform pg_temp.poll('{"A1":[["X1",40]],"A2":[["X2",0]]}');
 perform pg_temp.eq(pg_temp.hist('X2','X1'),'partial','20: часть');
 perform pg_temp.eq(pg_temp.one('A1'),r,'20: на месте');
 perform pg_temp.eq(pg_temp.one('A2')<>r,true,'20: новая посадка');

 -- 21. Перенесённый чек удалённой посадки заново не записывается.
 perform pg_temp.reset();
 perform pg_temp.run('{"A3":[["Y1",40]]}');r:=pg_temp.one('A3');
 perform public.crm_reservation_delete(current_setting('test.va')::uuid,r,(pg_temp.res_row(r)).revision,false,'проверка');
 perform pg_temp.poll('{"A4":[["Y2",0]]}');
 perform pg_temp.hist('Y2','Y1');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A4')),0,'21: не записан');

 -- 22. Пересадили на кассе после «Пришли»: «Отменить» не уносит резерв на новый стол.
 perform pg_temp.reset();
 r:=pg_temp.book('A5',-5);
 perform pg_temp.cmd('seat',r);
 perform pg_temp.run('{"A5":[["Z1",2]]}');
 perform pg_temp.poll('{"A6":[["Z2",0]]}');
 perform pg_temp.eq(pg_temp.hist('Z2','Z1'),'moved','22: переезд');
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,%L,%s,gen_random_uuid(),%L)',
  current_setting('test.va'),'revert',r,(pg_temp.res_row(r)).revision,'{}'),'Отменить можно только');

 -- 23. История не читается: после трёх минут записываем как обычный заказ; повтор чтения жив.
 perform pg_temp.reset();
 perform pg_temp.poll('{"A7":[["H1",1]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A7')),0,'23: ждём');
 for i in 1..5 loop perform public.crm_open_orders_history(a,current_setting('test.va')::uuid,'H1',null,false);end loop;
 update public.venue_table_orders set first_seen=now()-interval '4 minutes' where table_id=pg_temp.tbl('A7');
 res:=pg_temp.poll('{"A7":[["H1",1]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A7')),1,'23: записан');
 update private.crm_order_numbers set tried_at=now()-interval '6 minutes' where venue_id=current_setting('test.va')::uuid and number='H1';
 res:=pg_temp.poll('{"A7":[["H1",1]]}');
 perform pg_temp.eq(jsonb_array_length(res->'pending'),1,'23: читаем снова');

 -- 24. Переезд посадки кассы не мешает ей остаться «нетронутой» (число гостей, «Это они же?»).
 perform pg_temp.reset();
 perform pg_temp.run('{"A8":[["T1",40]]}');r:=pg_temp.one('A8');
 perform pg_temp.poll('{"A9":[["T2",0]]}');
 perform pg_temp.hist('T2','T1');
 perform pg_temp.eq(pg_temp.dayres(r)->'cash'->>'untouched','true','24: нетронута');
end $$;
do $$
declare r uuid;r2 uuid;x public.reservations;n integer;va uuid:=current_setting('test.va')::uuid;begin
 -- 25. Новые гости открыли заказ в тот же опрос, в который ушёл чек прежних.
 perform pg_temp.reset();
 perform pg_temp.run('{"A21":[["AA1",40]]}');r:=pg_temp.one('A21');
 perform pg_temp.run('{"A21":[["AA2",0]]}');perform pg_temp.run('{"A21":[["AA2",0]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','25: прежние закрыты');
 perform pg_temp.eq(pg_temp.links(r),1,'25: чужой чек не их');
 perform pg_temp.eq(pg_temp.one('A21')<>r,true,'25: новые посажены');

 -- 26. Чек новых открыт за минуту до того, как касса показала прежних ушедшими.
 perform pg_temp.reset();
 perform pg_temp.run('{"A22":[["AB1",40]]}');r:=pg_temp.one('A22');
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.run('{"A22":[["AB2",1]]}');
 perform pg_temp.eq(pg_temp.one('A22')<>r,true,'26: новые не потерялись');

 -- 27. Перенос впервые увидели через 5 минут после открытия (касса не отвечала).
 perform pg_temp.reset();
 perform pg_temp.run('{"A23":[["AC1",40]]}');r:=pg_temp.one('A23');
 perform pg_temp.poll('{"A24":[["AC2",5]]}');perform pg_temp.poll('{"A24":[["AC2",5]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A24')),0,'27: без дубля');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','27: прежних не закрыли');
 perform pg_temp.eq(pg_temp.hist('AC2','AC1'),'moved','27: переезд');

 -- 28. Счётчик отсутствия чека не растёт после двух проверок (иначе вся история переписывается).
 perform pg_temp.run('{}');perform pg_temp.run('{}');perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq((select max(missed) from private.crm_reservation_orders where venue_id=va),2,'28: не больше двух');

 -- 29. Закрыли после расчёта и «Отменить»: касса не закрывает снова, новый чек — их.
 perform pg_temp.reset();
 perform pg_temp.run('{"A25":[["AD1",40]]}');r:=pg_temp.one('A25');
 perform pg_temp.run('{}');
 perform pg_temp.cmd('finish',r);perform pg_temp.cmd('revert',r);
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','29: остаются за столом');
 perform pg_temp.run('{"A25":[["AD2",0]]}');
 perform pg_temp.eq(pg_temp.one('A25'),r,'29: новый чек их');

 -- 30. Касса закрыла по ошибке (чек пропал и вернулся): стол открывается снова.
 perform pg_temp.reset();
 perform pg_temp.run('{"A26":[["AE1",40]]}');r:=pg_temp.one('A26');
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','30: закрыт');
 perform pg_temp.run('{"A26":[["AE1",40]]}');
 perform pg_temp.eq(pg_temp.one('A26'),r,'30: те же гости снова за столом');
 perform pg_temp.eq(pg_temp.dayres(r)->'cash'->>'untouched','true','30: всё ещё нетронута');
 perform pg_temp.eq((select count(*)::integer from public.audit_logs where entity_id=r and action_code='crm.reservation.reverted' and details->>'reverted'='finish'),1,'30: журнал');

 -- 31. Касса поменяла число гостей: ревизия не растёт, действия хостес не отклоняются.
 perform pg_temp.reset();
 perform pg_temp.run('{"A27":[["AF1",20,2]]}');r:=pg_temp.one('A27');n:=(pg_temp.res_row(r)).revision;
 perform pg_temp.run('{"A27":[["AF1",20,4]]}');x:=pg_temp.res_row(r);
 perform pg_temp.eq(x.party_size,4,'31: с кассы');
 perform pg_temp.eq(x.revision,n,'31: ревизия');

 -- 32. «Это другие гости» у мероприятия с чеками одной минуты: «Нет» по обоим.
 perform pg_temp.reset();
 r:=pg_temp.book('A28',-5);
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  select current_setting('test.a')::uuid,r,pg_temp.tbl('A29'),period,true from public.reservation_tables where reservation_id=r;
 perform pg_temp.run('{"A28":[["AG1",3]],"A29":[["AG2",3]]}');
 perform pg_temp.eq(pg_temp.links(r),2,'32: оба чека');
 -- Рассчитались: чеков на кассе нет, «Нет» остаётся только то, что пишет само действие.
 update public.reservations set arrived_at=now()-interval '40 minutes' where id=r;
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','32: закрыт');
 perform public.crm_hall_cash_split(va,r,(pg_temp.res_row(r)).revision);
 perform pg_temp.eq((select count(*)::integer from private.crm_hall_alert_acks where reservation_id=r and kind='order_match'),2,'32: два «Нет»');

 -- 33. Опрос не заставляет действие хостес ждать и не становится причиной взаимоблокировки.
 perform pg_temp.eq((select 'lock_timeout=300ms'=any(proconfig) from pg_proc where oid='private.crm_hall_cash_sync(uuid,uuid)'::regprocedure),true,'33: короткое ожидание');
 -- Старого правила «ушли ли чеки» в базе не осталось.
 perform pg_temp.eq((select count(*)::integer from pg_proc where prosrc like '%crm_hall_checks_gone%'),0,'33: старый помощник');
end $$;
-- «Вернуть за стол» (513): стол закрыли человеком, а чек на кассе открыт.
create function pg_temp.back(rid uuid,rev integer default null) returns jsonb language sql as $f$
 select public.crm_hall_cash_return(current_setting('test.va')::uuid,rid,coalesce(rev,(select revision from public.reservations where id=rid)));
$f$;
do $$
declare r uuid;r2 uuid;w uuid;x public.reservations;n integer;begin
 -- 34. Вернули тех же гостей; повтор не меняет ничего; расчёт на кассе снова закрывает стол сам.
 perform pg_temp.reset();
 r:=pg_temp.book('A30',-5);
 perform pg_temp.run('{"A30":[["BA1",3]]}');
 perform pg_temp.cmd('finish',r);
 n:=(pg_temp.res_row(r)).revision;
 perform pg_temp.eq(pg_temp.order_res('A30'),r::text,'34: чек числится за закрытыми');
 perform pg_temp.run('{"A30":[["BA1",3]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','34: касса сама не открывает закрытое человеком');
 perform pg_temp.back(r);x:=pg_temp.res_row(r);
 perform pg_temp.eq(x.state,'seated','34: снова за столом');
 perform pg_temp.eq(x.finished_at is null,true,'34: без времени ухода');
 perform pg_temp.eq(x.revision,n+1,'34: ревизия');
 perform pg_temp.eq(pg_temp.links(r),1,'34: чек их');
 perform pg_temp.eq((select count(*)::integer from public.audit_logs where entity_id=r and action_code='crm.reservation.reverted'
   and details->>'reverted'='finish' and details->>'fromCash'='false' and user_id is not null),1,'34: журнал от человека');
 perform pg_temp.back(r,n);
 perform pg_temp.eq((pg_temp.res_row(r)).revision,n+1,'34: повтор после потерянного ответа');
 perform pg_temp.run('{"A30":[["BA1",3]]}');
 perform pg_temp.eq(pg_temp.one('A30'),r,'34: опрос оставляет за столом');
 perform pg_temp.run('{}');perform pg_temp.run('{}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','34: расчёт закрывает');

 -- 35. Чек уже ушёл с кассы — возвращать некого; чужая версия и ждущий резерв — отказ.
 perform pg_temp.fails(format('select pg_temp.back(%L)',r),'Чек на кассе уже закрыт');
 perform pg_temp.fails(format('select pg_temp.back(%L,1)',r),'Резерв уже изменился');
 r2:=pg_temp.book('A31',60);
 perform pg_temp.fails(format('select pg_temp.back(%L)',r2),'Стол этим гостям не закрывали');

 -- 36. Чек открыт при компании, но в посадку не записан: возврат забирает и его.
 perform pg_temp.reset();
 r:=pg_temp.book('A32',-5);
 perform pg_temp.run('{"A32":[["BB1",3]]}');
 delete from private.crm_reservation_orders where reservation_id=r;
 perform pg_temp.cmd('finish',r);
 perform pg_temp.eq(pg_temp.order_res('A32'),r::text,'36: зал показывает их');
 perform pg_temp.back(r);
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','36: вернулись');
 perform pg_temp.eq(pg_temp.links(r),1,'36: чек записан');

 -- 37. Права: только вошедший в приложение.
 perform pg_temp.eq(has_function_privilege('authenticated','public.crm_hall_cash_return(uuid,uuid,integer)','execute'),true,'37: authenticated');
 perform pg_temp.eq(has_function_privilege('anon','public.crm_hall_cash_return(uuid,uuid,integer)','execute'),false,'37: anon');
 perform pg_temp.eq(has_function_privilege('service_role','public.crm_hall_cash_return(uuid,uuid,integer)','execute'),false,'37: service_role');

 -- 38. Чужой новый заказ с непрочитанной историей, появившийся не рядом с уходом, не держит стол.
 perform pg_temp.reset();
 perform pg_temp.run('{"A33":[["CC1",40]]}');r:=pg_temp.one('A33');
 perform pg_temp.poll('{"A33":[["CC1",40]],"A34":[["XX1",6]]}');
 update public.venue_table_orders set first_seen=now()-interval '5 minutes' where table_id=pg_temp.tbl('A34');
 perform pg_temp.poll('{"A34":[["XX1",6]]}');
 perform pg_temp.poll('{"A34":[["XX1",6]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','38: стол закрылся');
 -- 39. Компания час без заказа: следующий чек — отдельной компании, и второй тоже ей.
 perform pg_temp.reset();
 r:=pg_temp.sat('A35',90);
 perform pg_temp.run('{"A35":[["Y1",2]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A35')),2,'39: отдельная компания');
 perform pg_temp.eq(pg_temp.links(r),0,'39: прежним чек не достался');
 perform pg_temp.run('{"A35":[["Y1",2],["Y2",1]]}');
 w:=(pg_temp.at_table('A35'))[2];
 perform pg_temp.eq(pg_temp.links(w),2,'39: второй чек тоже новым');

 -- 40. Заказ в пределах часа — их.
 perform pg_temp.reset();
 r:=pg_temp.sat('A36',50);
 perform pg_temp.run('{"A36":[["Y3",2]]}');
 perform pg_temp.eq(pg_temp.one('A36'),r,'40: одна компания');
 perform pg_temp.eq(pg_temp.links(r),1,'40: чек их');

 -- 41. Прежнюю запись закрыли, пока читали историю нового заказа: новые всё равно записаны.
 perform pg_temp.reset();
 r:=pg_temp.sat('A37',90);
 perform pg_temp.poll('{"A37":[["Y4",2]]}');
 perform pg_temp.cmd('finish',r);
 perform pg_temp.hist('Y4',null);
 w:=pg_temp.one('A37');
 perform pg_temp.eq(w<>r,true,'41: новая посадка');
 perform pg_temp.eq(pg_temp.links(w),1,'41: чек новых');

 -- 42. «Ничей» чек: оплатившая всё компания закрывается, чек — оставшейся.
 perform pg_temp.reset();
 perform pg_temp.run('{"A38":[["Z1",40]]}');r:=pg_temp.one('A38');
 r2:=pg_temp.sat('A38',30);
 perform pg_temp.run('{"A38":[["Z1",40],["Z2",20]]}');
 perform pg_temp.eq(pg_temp.links(r)+pg_temp.links(r2),1,'42: пока сидят обе — ничей');
 perform pg_temp.run('{"A38":[["Z2",20]]}');perform pg_temp.run('{"A38":[["Z2",20]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'finished','42: оплатившие закрыты');
 perform pg_temp.eq(pg_temp.one('A38'),r2,'42: без новой посадки');
 perform pg_temp.eq(pg_temp.links(r2),1,'42: чек оставшейся');

 -- 43. Обе оплатили разом, а «ничей» чек открыт: это новая посадка.
 perform pg_temp.reset();
 perform pg_temp.run('{"A39":[["U1",40],["U2",30]]}');r:=pg_temp.one('A39');
 perform pg_temp.seat(gen_random_uuid(),'A39',array(select to_jsonb(opened_at)#>>'{}' from public.venue_table_orders where table_id=pg_temp.tbl('A39') order by opened_at desc limit 1));
 r2:=(pg_temp.at_table('A39'))[2];
 perform pg_temp.run('{"A39":[["U1",40],["U2",30],["U3",5]]}');
 -- Появился при обеих: в одной транзакции время стоит, поэтому отодвигаем.
 update public.venue_table_orders set first_seen=now()-interval '5 minutes' where table_id=pg_temp.tbl('A39') and opened_at=date_trunc('minute',now())-interval '5 minutes';
 perform pg_temp.run('{"A39":[["U3",5]]}');perform pg_temp.run('{"A39":[["U3",5]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state||(pg_temp.res_row(r2)).state,'finishedfinished','43: обе закрыты');
 w:=pg_temp.one('A39');
 perform pg_temp.eq(pg_temp.links(w),1,'43: чек записан новой посадкой');

 -- 44. Обе закрыли руками при «ничьём» чеке: стол остаётся закрытым.
 perform pg_temp.reset();
 perform pg_temp.run('{"A40":[["V1",40],["V2",30]]}');r:=pg_temp.one('A40');
 perform pg_temp.seat(gen_random_uuid(),'A40',array(select to_jsonb(opened_at)#>>'{}' from public.venue_table_orders where table_id=pg_temp.tbl('A40') order by opened_at desc limit 1));
 r2:=(pg_temp.at_table('A40'))[2];
 perform pg_temp.run('{"A40":[["V1",40],["V2",30],["V3",5]]}');
 -- Появился при обеих: в одной транзакции время стоит, поэтому отодвигаем.
 update public.venue_table_orders set first_seen=now()-interval '5 minutes' where table_id=pg_temp.tbl('A40') and opened_at=date_trunc('minute',now())-interval '5 minutes';
 perform pg_temp.cmd('finish',r);perform pg_temp.cmd('finish',r2);
 update public.reservations set finished_at=now()-interval '1 minute' where id in(r,r2);
 perform pg_temp.run('{"A40":[["V1",40],["V2",30],["V3",5]]}');
 perform pg_temp.run('{"A40":[["V3",5]]}');perform pg_temp.run('{"A40":[["V3",5]]}');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A40')),0,'44: не открывается снова');

 -- 45. Оплатившую всё компанию закрыли руками раньше кассы: «ничей» чек — оставшейся.
 perform pg_temp.reset();
 perform pg_temp.run('{"A1":[["W1",40]]}');r:=pg_temp.one('A1');
 r2:=pg_temp.sat('A1',30);
 perform pg_temp.run('{"A1":[["W1",40],["W2",20]]}');
 perform pg_temp.run('{"A1":[["W2",20]]}');
 perform pg_temp.cmd('finish',r);
 perform pg_temp.run('{"A1":[["W2",20]]}');
 perform pg_temp.eq(pg_temp.links(r2),1,'45: чек оставшейся');

 -- 46. (527) В посадке по кассе указали гостя и нажали «Пришли»: посадка уже правлена, а всё
 -- равно входит в резерв — с гостем, числом, пожеланиями и чеком.
 perform pg_temp.reset();
 r:=pg_temp.book('A17',90);
 perform pg_temp.run('{"A17":[["G1",40]]}');w:=pg_temp.one('A17');
 update public.reservations set guest_id=pg_temp.guest('QA двойной'),party_size=6,wishes='у окна',revision=revision+1 where id=w;
 update public.reservations set guest_id=(select guest_id from public.reservations where id=w) where id=r;
 perform pg_temp.cmd('seat',r);
 perform public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w);
 perform pg_temp.eq(pg_temp.one('A17'),r,'46: одна запись');
 x:=pg_temp.res_row(r);
 perform pg_temp.eq(pg_temp.links(r),1,'46: чек переехал');
 perform pg_temp.eq(x.party_size,6,'46: большее число гостей');
 perform pg_temp.eq(x.wishes,'у окна','46: пожелания не пропали');
 perform pg_temp.eq((select count(*)::integer from private.crm_reservation_companions c where c.reservation_id=r),0,'46: гость не записан дважды');
 -- Повтор после потерянного ответа.
 perform pg_temp.eq(public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w)->>'merged','false','46: повтор');

 -- 47. Уже задвоились, гости разные: посадка без резерва (записал человек) входит в резерв,
 -- её гость остаётся за столом.
 perform pg_temp.reset();
 r:=pg_temp.res(0,to_char((now()-interval '20 minutes') at time zone 'Europe/Moscow','HH24:MI'),'A18',pg_temp.guest('QA главный'));
 perform pg_temp.cmd('seat',r);
 perform pg_temp.run('{"A19":[["G2",30]]}');w:=pg_temp.one('A19');
 update public.reservations set guest_id=pg_temp.guest('QA второй') where id=w;
 perform pg_temp.fails(format('select public.crm_hall_cash_merge(%L,%L,%L)',current_setting('test.va'),r,w),'проверьте стол');
 perform pg_temp.cmd('move',w,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('A18'))));
 perform public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w);
 perform pg_temp.eq(pg_temp.one('A18'),r,'47: одна запись');
 perform pg_temp.eq((select count(*)::integer from private.crm_reservation_companions c where c.reservation_id=r),1,'47: второй гость за столом');
 perform pg_temp.eq(pg_temp.links(r),1,'47: чек переехал');
 -- Резерв в посадку не объединяется.
 perform pg_temp.reset();
 r:=pg_temp.book('A20',90);perform pg_temp.cmd('seat',r);
 r2:=pg_temp.book('A20',200);
 perform pg_temp.fails(format('select public.crm_hall_cash_merge(%L,%L,%L)',current_setting('test.va'),r,r2),'проверьте стол');

 -- 48. Разделили «Это другие гости» — само («Пришли») назад не склеивается, руками — можно.
 perform pg_temp.reset();
 r:=pg_temp.book('A21',10);
 perform pg_temp.run('{"A21":[["H1",5]]}');
 perform pg_temp.eq((pg_temp.res_row(r)).state,'seated','48: приход по кассе');
 w:=(public.crm_hall_cash_split(current_setting('test.va')::uuid,r,(pg_temp.res_row(r)).revision)->>'walkInId')::uuid;
 perform pg_temp.cmd('seat',r);
 perform pg_temp.eq(public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w,true)->>'separate','true','48: само не берёт');
 perform pg_temp.eq(cardinality(pg_temp.at_table('A21')),2,'48: две записи');
 perform pg_temp.eq(public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w)->>'merged','true','48: руками объединяются');

 -- 49. В посадке записаны двое — оба переходят в резерв.
 perform pg_temp.reset();
 r:=pg_temp.book('A22',90);
 update public.reservations set guest_id=pg_temp.guest('QA бронь') where id=r;
 perform pg_temp.run('{"A22":[["J1",5]]}');w:=pg_temp.one('A22');
 update public.reservations set guest_id=pg_temp.guest('QA первый') where id=w;
 insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position)
  values(current_setting('test.a')::uuid,w,pg_temp.guest('QA спутник'),1);
 perform pg_temp.cmd('seat',r);
 perform public.crm_hall_cash_merge(current_setting('test.va')::uuid,r,w,true);
 perform pg_temp.eq(pg_temp.one('A22'),r,'49: одна запись');
 perform pg_temp.eq((select count(*)::integer from private.crm_reservation_companions c where c.reservation_id=r),2,'49: оба за столом');
end $$;
rollback;
