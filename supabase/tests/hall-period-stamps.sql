-- Отметки дат «Списка» за период (миграция 520). Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-period-stamps.sql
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
 select private.crm_venue_today(current_setting('test.va')::uuid)-back;
$f$;
create function pg_temp.at(back integer,hm text) returns timestamptz language sql as $f$
 select case when hm='now' then date_trunc('minute',now()) else((pg_temp.d(back)::text||' '||hm)::timestamp at time zone 'Europe/Moscow')end;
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

create function pg_temp.eq(got anyelement,want anyelement,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL %: % (ждали %)',what,got,want;end if;end $f$;
-- Отметки периода «завтра … через неделю».
create function pg_temp.stamps() returns jsonb language sql as $f$
 select public.crm_hall_period_stamps(current_setting('test.va')::uuid,pg_temp.d(-1),pg_temp.d(-7));
$f$;
-- Какие даты разошлись (дней вперёд).
create function pg_temp.changed(was jsonb) returns integer[] language sql as $f$
 with now as(select pg_temp.stamps() j)
 select coalesce(array_agg(k.d::date-pg_temp.d(0) order by 1),'{}') from now,
  lateral(select jsonb_object_keys(was) d union select jsonb_object_keys(now.j))k
 where was->>k.d is distinct from now.j->>k.d;
$f$;

do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;g uuid;g2 uuid;r1 uuid;r2 uuid;was jsonb;begin
 g:=pg_temp.guest('Периодова Полина');g2:=pg_temp.guest('Периодов Павел');
 r1:=pg_temp.res(-1,'20:00','K1',g);r2:=pg_temp.res(-3,'20:00','K2');
 was:=pg_temp.stamps();
 perform pg_temp.eq((select count(*) from jsonb_object_keys(was)),2::bigint,'1: только даты с резервами');
 perform pg_temp.eq(pg_temp.changed(was),'{}'::integer[],'1: без изменений — те же');

 update public.reservations set party_size=party_size+1 where id=r1;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'2: изменили резерв');
 was:=pg_temp.stamps();
 update public.reservation_tables set table_id=pg_temp.tbl('K3') where reservation_id=r2;
 perform pg_temp.eq(pg_temp.changed(was),array[3],'3: другой стол');
 was:=pg_temp.stamps();
 insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position) values(a,r2,g2,1);
 perform pg_temp.eq(pg_temp.changed(was),array[3],'4: добавили гостя в список');
 was:=pg_temp.stamps();
 update private.crm_guests set local_data=jsonb_build_object('name','Периодова Пелагея') where id=g;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'5: переименовали гостя');
 was:=pg_temp.stamps();
 update private.crm_guests set local_data=jsonb_build_object('name','Периодов Пётр') where id=g2;
 perform pg_temp.eq(pg_temp.changed(was),array[3],'5: и спутника');
 was:=pg_temp.stamps();
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,starts_at)
  select a,va,id,'hookah',starts_at from public.reservations where id=r1;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'6: передали кальян');
 was:=pg_temp.stamps();
 update public.reservations set business_date=pg_temp.d(-5) where id=r2;
 perform pg_temp.eq(pg_temp.changed(was),array[3,5],'7: перенесли на другую дату');
 was:=pg_temp.stamps();
 update public.reservations set voided=true where id=r1;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'8: удалили последний резерв даты');

 r1:=pg_temp.res(-1,'20:00','K4',g);
 was:=pg_temp.stamps();
 insert into private.crm_cash_records(account_id,venue_id,reservation_id,kind,revision,guests_unknown)
  select a,va,id,'walk_in',revision,true from public.reservations where id=r1;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'9: посадку записала касса');
 was:=pg_temp.stamps();
 update private.crm_cash_records set guests_unknown=false where reservation_id=r1;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'9: уточнили число гостей');
 -- Визит гостя вне периода меняет «N визитов» в его строке.
 was:=pg_temp.stamps();
 r2:=pg_temp.res(3,'20:00','K5',g);
 update public.reservations set state='finished',arrived_at=starts_at,finished_at=starts_at+interval '2 hours' where id=r2;
 perform pg_temp.eq(pg_temp.changed(was),array[1],'10: у гостя прибавился визит');
 was:=pg_temp.stamps();
 update public.venue_tables set code='К4а' where id=pg_temp.tbl('K4');
 perform pg_temp.eq(pg_temp.changed(was),array[1],'11: переименовали стол');

 perform pg_temp.fails(format('select public.crm_hall_period_stamps(%L,%L,%L)',va,pg_temp.d(0),pg_temp.d(-62)),'не больше 62 дней');
 perform pg_temp.eq(has_function_privilege('authenticated','public.crm_hall_period_stamps(uuid,date,date)','execute'),true,'9: пользователь');
 perform pg_temp.eq(has_function_privilege('anon','public.crm_hall_period_stamps(uuid,date,date)','execute'),false,'9: аноним');
 perform pg_temp.as_user(gen_random_uuid()::text);
 perform pg_temp.fails(format('select public.crm_hall_period_stamps(%L,current_date,current_date)',va),'Нет доступа');
end $$;
rollback;
