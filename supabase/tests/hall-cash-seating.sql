-- «Стол по кассе — обычная посадка» (миграция 505): сохранение посадки из открытого чека,
-- повтор, занятость чека, поля дня и подсказка «Это он?». Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-cash-seating.sql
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

do $$
declare va uuid:=current_setting('test.va')::uuid;o1 text;o2 text;o3 text;rq uuid:=gen_random_uuid();res jsonb;again jsonb;x public.reservations;rid uuid;w uuid;begin
 o1:=pg_temp.ord('CS1',50,9910001);o2:=pg_temp.ord('CS1',40,9910002);
 -- Ждущий резерв на этом столе сохранению не мешает.
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,confirmed)
  values(current_setting('test.a')::uuid,va,(pg_temp.day()->>'businessDate')::date,now()+interval '30 minutes',60,2,'call','booked',true)returning id into w;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(current_setting('test.a')::uuid,w,pg_temp.tbl('CS1'),tstzrange(now()+interval '30 minutes',now()+interval '90 minutes'),true);
 res:=pg_temp.seat(rq,'CS1',array[o1,o2]);rid:=(res->>'id')::uuid;
 select * into x from public.reservations where id=rid;
 if x.state<>'seated' or x.channel<>'walk_in' or x.party_size<>3 or x.duration_min<>120 or x.arrived_at<>o1::timestamptz or x.starts_at<>o1::timestamptz
  then raise exception 'FAIL seating row: %',to_jsonb(x);end if;
 if (select lower(period) from public.reservation_tables where reservation_id=rid)<>o1::timestamptz then raise exception 'FAIL table period';end if;
 again:=pg_temp.seat(rq,'CS1',array[o1,o2]);
 if again->>'id'<>res->>'id' then raise exception 'FAIL repeat: %',again;end if;
 again:=pg_temp.seat(rq,'CS1',array[o1,o2],'{"partySize":5}');
 if not coalesce((again->>'repeated')::boolean,false) or again->>'id'<>res->>'id' then raise exception 'FAIL changed repeat: %',again;end if;
 perform pg_temp.fails(format('select pg_temp.seat(gen_random_uuid(),''CS1'',array[%L,%L])',o1,o2),'хотя бы один чек');
 perform pg_temp.fails(format('select pg_temp.seat(gen_random_uuid(),''CS2'',array[%L])',o1),'Чек на кассе уже закрыт');
 if pg_temp.order_res('CS1')<>rid::text then raise exception 'FAIL order is not linked in the day';end if;
 if not exists(select 1 from jsonb_array_elements(pg_temp.day()->'reservations')r where r->>'id'=rid::text and(r->>'fromCash')::boolean) then raise exception 'FAIL fromCash';end if;
 if not exists(select 1 from public.audit_logs where entity_id=rid and action_code='crm.reservation.seated' and(details->>'fromCash')::boolean
   and details->>'start'=to_char(o1::timestamptz at time zone 'Europe/Moscow','HH24:MI')) then raise exception 'FAIL journal';end if;
 -- Подсказка «Это он?» по записанному чеку не появляется, даже после закрытия стола.
 perform public.crm_reservation_command(va,'finish',rid,x.revision,gen_random_uuid(),'{}');
 if exists(select 1 from jsonb_array_elements(public.crm_hall_alerts(va)->'matches')m where m->>'reservationId'=w::text) then raise exception 'FAIL hint for a used check';end if;
 if pg_temp.order_res('CS1') is null then raise exception 'FAIL closed seating shows the check again';end if;
 -- Удалили посадку, а чек открыт — стол снова по кассе.
 delete from public.reservations where id=rid;
 if pg_temp.order_res('CS1') is not null then raise exception 'FAIL link survives deletion';end if;
 -- Посадку отметили и закрыли вручную: открытый при ней чек второй посадкой не показывается.
 o3:=pg_temp.ord('CS3',5,9910003);
 res:=public.crm_reservation_command(va,'walk_in',null,0,gen_random_uuid(),jsonb_build_object('partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('CS3'))));
 update public.reservations set arrived_at=now()-interval '6 minutes' where id=(res->>'id')::uuid;
 if pg_temp.order_res('CS3') is not null then raise exception 'FAIL seated manual company hides «other guests»';end if;
 perform public.crm_reservation_command(va,'finish',(res->>'id')::uuid,1,gen_random_uuid(),'{}');
 if pg_temp.order_res('CS3') is distinct from res->>'id' then raise exception 'FAIL check of a closed seating';end if;
 -- Компанию пересадили: чек, открытый на прежнем столе после этого, — не их.
 update public.reservation_tables set released_at=now()-interval '5 minutes 30 seconds' where reservation_id=(res->>'id')::uuid;
 if pg_temp.order_res('CS3') is not null then raise exception 'FAIL check opened after the move';end if;
 raise notice 'PASS: seating from the cash register';
end $$;

do $$
declare m uuid:=gen_random_uuid();rm uuid;va uuid:=current_setting('test.va')::uuid;o text;begin
 if has_function_privilege('anon','public.crm_hall_cash_seat(uuid,uuid,jsonb)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_cash_seat(uuid,uuid,jsonb)','execute') then raise exception 'FAIL grants';end if;
 o:=pg_temp.ord('CS4',10,9910004);
 insert into public.roles(venue_id,name,code)values(va,'QA cash viewer','qa_cash_view')returning id into rm;
 insert into public.role_permissions(role_id,permission_id,granted)select rm,id,true from public.permissions where code='crm.view_reservations';
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','cash-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rm,'active');
 perform pg_temp.as_user(m::text);
 perform pg_temp.fails(format('select pg_temp.seat(gen_random_uuid(),''CS4'',array[%L])',o),'Нет права');
 raise notice 'PASS: grants and permission';
end $$;
rollback;
