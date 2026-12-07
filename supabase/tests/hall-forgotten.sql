-- Забытые «Ждём» по кассе (миграция 504): разбор после конца рабочего дня по чекам, пометка
-- cash_resolved, авто-неявка вне счётчика гостя, исправление человеком. Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-forgotten.sql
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
create function pg_temp.r(rid uuid) returns public.reservations language sql as $f$ select * from public.reservations where id=rid $f$;
create function pg_temp.on_table(rid uuid) returns text language sql as $f$
 select string_agg(t.code,',' order by t.code) from public.reservation_tables x join public.venue_tables t on t.id=x.table_id
 where x.reservation_id=rid and x.released_at is null;
$f$;
create function pg_temp.expect(rid uuid,st text,label text,auto boolean default true) returns void language plpgsql as $f$
declare x public.reservations:=pg_temp.r(rid);begin
 if x.state<>st or x.cash_resolved is distinct from (auto and st<>'booked') then
  raise exception 'FAIL %: state % cash_resolved %, want %',label,x.state,x.cash_resolved,st;end if;
end $f$;
create function pg_temp.noshow(g uuid) returns integer language sql as $f$
 select (stats->>'noshow')::integer from private.crm_guest_stats_many(current_setting('test.a')::uuid,array[g]);
$f$;
create function pg_temp.fix(rid uuid,came boolean,input jsonb default '{}') returns jsonb language sql as $f$
 select public.crm_reservation_correct(current_setting('test.va')::uuid,rid,(pg_temp.r(rid)).revision,came,input);
$f$;

do $$
declare u uuid;a uuid;va uuid;h uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 -- Чужие данные общей локальной базы за эти дни не должны решать за тест.
 delete from public.sales_sync_jobs where venue_id=va and business_date>=current_date-12;
 delete from private.crm_guest_checks where venue_id=va and business_date>=current_date-12;
 insert into public.venue_halls(venue_id,name)values(va,'QA forgotten')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id)
  select a,va,h,'FG'||n,'QA forgotten '||n,1,6,n,990000+n from generate_series(1,14)n;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  values(a,va,h,'FG0','QA forgotten 0',1,6,0);
 perform set_config('test.u',u::text,true);perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

do $$
declare g1 uuid;g2 uuid;g3 uuid;dup uuid;card uuid;tb uuid;split uuid;two uuid;no uuid;taken uuid;other uuid;unlinked uuid;old uuid;nojob uuid;unread uuid;today uuid;near uuid;far uuid;
 res jsonb;x public.reservations;l public.audit_logs;begin
 g1:=pg_temp.guest('QA FG dup');g2:=pg_temp.guest('QA FG card',960001);g3:=pg_temp.guest('QA FG absent');
 perform pg_temp.job(2);
 perform pg_temp.res(2,'15:00','FG1',g1,'finished');
 dup:=pg_temp.res(2,'19:00','FG2',g1);
 card:=pg_temp.res(2,'19:00','FG3',g2);perform pg_temp.chk(9900001,2,'FG4','19:10','21:00',960001);
 tb:=pg_temp.res(2,'19:00','FG5',g3);perform pg_temp.chk(9900002,2,'FG5','18:45','20:30');
 split:=pg_temp.res(2,'19:00','FG6');perform pg_temp.chk(9900003,2,'FG6','19:05','20:00');perform pg_temp.chk(9900004,2,'FG6','19:20','21:10');
 two:=pg_temp.res(2,'19:00','FG7',g3,'booked',240);perform pg_temp.chk(9900005,2,'FG7','19:00','19:40');perform pg_temp.chk(9900006,2,'FG7','21:00','22:00');
 no:=pg_temp.res(2,'19:00','FG8');perform pg_temp.chk(9900007,2,'FG8','19:00','20:00');
 -- «Нет» помнит стол и время: номер открытого заказа у кассы другой, чем у чека (511).
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id,table_id,opened_at)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,no,'order_match',555,pg_temp.tbl('FG8'),pg_temp.at(2,'19:01'));
 other:=pg_temp.res(2,'12:00','FG9',null,'finished');taken:=pg_temp.res(2,'19:00','FG9');perform pg_temp.chk(9900008,2,'FG9','19:00','20:00');
 update private.crm_guest_checks set reservation_id=other where venue_id=current_setting('test.va')::uuid and order_id=9900008;
 unlinked:=pg_temp.res(2,'19:00','FG0');
 near:=pg_temp.res(2,'20:00','FG10');far:=pg_temp.res(2,'18:00','FG10',null,'booked',90);
 -- far (18:00–19:30) не пересекает near (20:00); чек в 19:25 — в окне обоих, ближе к near.
 update public.reservations set duration_min=90 where id=far;
 perform pg_temp.chk(9900009,2,'FG10','19:40','21:00');
 old:=pg_temp.res(8,'19:00','FG11');perform pg_temp.job(8);
 nojob:=pg_temp.res(3,'19:00','FG11');
 unread:=pg_temp.res(4,'19:00','FG12');perform pg_temp.job(4);
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,total)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,9900010,pg_temp.d(4),500);
 today:=pg_temp.res(0,'19:00','FG13');

 if not 9900010=any(public.crm_guest_check_times_next(current_setting('test.va')::uuid,200)) then
  raise exception 'FAIL queue: day with only waiting reservations is not read';end if;

 res:=public.crm_hall_resolve_forgotten();

 perform pg_temp.expect(dup,'no_show','duplicate');
 perform pg_temp.expect(card,'finished','card on another table');
 x:=pg_temp.r(card);
 if pg_temp.on_table(card)<>'FG4' or x.arrived_at<>pg_temp.at(2,'19:10') or x.finished_at<>pg_temp.at(2,'21:00') or x.late_min is not null then
  raise exception 'FAIL card: table % arrived % left % late %',pg_temp.on_table(card),x.arrived_at,x.finished_at,x.late_min;end if;
 perform pg_temp.expect(tb,'finished','no-card check on the table');
 if (select reservation_id from private.crm_guest_checks where venue_id=current_setting('test.va')::uuid and order_id=9900002) is distinct from tb then
  raise exception 'FAIL: table check not linked';end if;
 perform pg_temp.expect(split,'finished','split bill');
 x:=pg_temp.r(split);
 if x.arrived_at<>pg_temp.at(2,'19:05') or x.finished_at<>pg_temp.at(2,'21:10') then raise exception 'FAIL split: % %',x.arrived_at,x.finished_at;end if;
 perform pg_temp.expect(two,'no_show','two companies');
 perform pg_temp.expect(no,'no_show','answered No');
 perform pg_temp.expect(taken,'no_show','claimed check');
 perform pg_temp.expect(near,'finished','closest reservation takes the check');
 perform pg_temp.expect(far,'no_show','farther reservation');
 perform pg_temp.expect(unlinked,'booked','unlinked table');
 perform pg_temp.expect(old,'booked','older than 7 days');
 perform pg_temp.expect(nojob,'booked','no sales job');
 perform pg_temp.expect(unread,'booked','unread check');
 perform pg_temp.expect(today,'booked','today');
 if (res->>'came')::integer<4 or (res->>'absent')::integer<5 or (res->>'waiting')::integer<3 then raise exception 'FAIL counts %',res;end if;
 select * into l from public.audit_logs where entity_id=card and action_code='crm.reservation.cash_came';
 if l.id is null or l.user_id is not null or l.details->'tables'<>'["FG4"]' then raise exception 'FAIL audit came %',to_jsonb(l);end if;
 if not exists(select 1 from public.audit_logs where entity_id=dup and action_code='crm.reservation.cash_absent' and user_id is null) then
  raise exception 'FAIL audit absent';end if;
 if pg_temp.noshow(g3)<>0 then raise exception 'FAIL: automatic no-show counted';end if;

 -- Повтор ничего не меняет; пустой чек после всех повторов не ждём.
 res:=public.crm_hall_resolve_forgotten();
 if (res->>'came')::integer<>0 or (res->>'absent')::integer<>0 then raise exception 'FAIL repeat %',res;end if;
 update private.crm_guest_checks set times_read_at=now()-interval '2 hours',times_attempts=1 where venue_id=current_setting('test.va')::uuid and order_id=9900010;
 if not 9900010=any(public.crm_guest_check_times_next(current_setting('test.va')::uuid,200)) then raise exception 'FAIL: empty check of a waiting day is not retried';end if;
 perform public.crm_hall_resolve_forgotten();
 perform pg_temp.expect(unread,'booked','empty check with retries left');
 update private.crm_guest_checks set times_attempts=3 where venue_id=current_setting('test.va')::uuid and order_id=9900010;
 perform public.crm_hall_resolve_forgotten();
 perform pg_temp.expect(unread,'no_show','empty after all retries');
 raise notice 'PASS: forgotten reservations are resolved by the cash register';

 if public.crm_hall_day(current_setting('test.va')::uuid,pg_temp.d(2))->'reservations' @> jsonb_build_array(jsonb_build_object('id',card,'cashResolved',true)) is not true then
  raise exception 'FAIL: crm_hall_day has no cashResolved';end if;

 -- Исправление человеком.
 perform pg_temp.fix(tb,false);
 perform pg_temp.expect(tb,'no_show','corrected: did not come',false);
 if pg_temp.noshow(g3)<>1 then raise exception 'FAIL: manual no-show not counted';end if;
 if exists(select 1 from private.crm_guest_checks where reservation_id=tb) then raise exception 'FAIL: check still linked';end if;
 perform pg_temp.fix(two,true,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('FG14')),
  'arrivedAt',pg_temp.at(2,'19:15'),'finishedAt',pg_temp.at(2,'21:30')));
 perform pg_temp.expect(two,'finished','corrected: came',false);
 if pg_temp.on_table(two)<>'FG14' or (pg_temp.r(two)).late_min is not null then raise exception 'FAIL corrected table %',pg_temp.on_table(two);end if;
 if not exists(select 1 from public.audit_logs where entity_id=two and action_code='crm.reservation.corrected' and user_id=current_setting('test.u')::uuid) then
  raise exception 'FAIL audit corrected';end if;
 perform public.crm_hall_resolve_forgotten();
 perform pg_temp.expect(tb,'no_show','corrected stays',false);
 perform pg_temp.fails(format('select pg_temp.fix(%L,true,%L)',dup,jsonb_build_object('tableIds',jsonb_build_array(pg_temp.tbl('FG2')),
  'arrivedAt',pg_temp.at(2,'21:00'),'finishedAt',pg_temp.at(2,'20:00'))),'уход');
 perform pg_temp.fails(format('select pg_temp.fix(%L,false)',tb),'заполнен');
 update public.reservations set business_date=pg_temp.d(8) where id=dup;
 perform pg_temp.fails(format('select pg_temp.fix(%L,true)',dup),'7');
 raise notice 'PASS: correction by a person';
end $$;

-- Замечания ревью: чеки задачи не записаны; мероприятие; второй резерв гостя; плановый стол;
-- страница гостя; очередь пустых чеков.
do $$
declare va uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;j uuid;g uuid;lost uuid;ev uuid;one uuid;two uuid;moved uuid;v jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 -- Задача продаж дня успешна, а её чеки в гостевые не записались: ждём, а не «не пришли».
 lost:=pg_temp.res(5,'19:00','FG1');
 insert into public.sales_sync_jobs(account_id,venue_id,business_date,status,phase,payload,finished_at)
  values(a,va,pg_temp.d(5),'success','commit','{}',now())returning id into j;
 insert into public.sales_sync_receipts(job_id,order_id,order_data,detail_data)values(j,9900100,
  '{"id":9900100,"gross":500,"returned":false,"deleted":false,"status":"CLOSED"}','{"id":9900100,"lines":[]}');
 perform public.crm_hall_resolve_forgotten();
 perform pg_temp.expect(lost,'booked','checks of the job are not stored yet');
 -- Мероприятие: чеки разных столов в разное время — одна компания.
 perform pg_temp.job(6);
 ev:=pg_temp.res(6,'19:00','FG2',null,'booked',240);
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(a,ev,pg_temp.tbl('FG3'),tstzrange(pg_temp.at(6,'19:00'),pg_temp.at(6,'23:00')),true);
 perform pg_temp.chk(9900101,6,'FG2','19:00','20:00');perform pg_temp.chk(9900102,6,'FG3','20:30','22:30');
 -- Два «ждём» одного гостя, на обоих столах чеки: визит один.
 g:=pg_temp.guest('QA FG twice');
 one:=pg_temp.res(6,'13:00','FG4',g);two:=pg_temp.res(6,'19:00','FG5',g);
 perform pg_temp.chk(9900103,6,'FG4','13:00','14:00');perform pg_temp.chk(9900104,6,'FG5','19:00','20:00');
 moved:=pg_temp.res(6,'16:00','FG6',pg_temp.guest('QA FG moved',960002));
 perform pg_temp.chk(9900105,6,'FG7','16:00','17:00',960002);
 perform public.crm_hall_resolve_forgotten();
 perform pg_temp.expect(ev,'finished','event');
 perform pg_temp.expect(one,'finished','first visit of the guest');
 perform pg_temp.expect(two,'no_show','second visit of the same day');
 if pg_temp.on_table(moved)<>'FG7' then raise exception 'FAIL: not moved';end if;
 perform pg_temp.fix(moved,false);
 if pg_temp.on_table(moved)<>'FG6' then raise exception 'FAIL: planned table not restored: %',pg_temp.on_table(moved);end if;
 v:=public.crm_guest_visits(va,g);
 if not(v->'visits' @> jsonb_build_array(jsonb_build_object('id',two,'cashResolved',true))) then raise exception 'FAIL: guest visits %',v;end if;
 -- Пустой чек сегодняшнего дня не перечитывается каждый час.
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,total,times_read_at,times_attempts)
  values(a,va,9900106,pg_temp.d(0),500,now()-interval '2 hours',1);
 perform pg_temp.res(0,'20:00','FG8');
 if 9900106=any(public.crm_guest_check_times_next(va,200)) then raise exception 'FAIL: today empty check retried hourly';end if;
 raise notice 'PASS: review findings';
end $$;

-- Права: разбор — только cron; исправление — с правом менять резервы.
do $$
declare m uuid:=gen_random_uuid();rm uuid;va uuid:=current_setting('test.va')::uuid;rid uuid;begin
 if has_function_privilege('authenticated','public.crm_hall_resolve_forgotten()','execute')
  or has_function_privilege('anon','public.crm_hall_resolve_forgotten()','execute')
  or not has_function_privilege('service_role','public.crm_hall_resolve_forgotten()','execute')
  or has_function_privilege('anon','public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb)','execute')
  or not has_column_privilege('authenticated','public.reservations','cash_resolved','select') then raise exception 'FAIL grants';end if;
 select id into rid from public.reservations where venue_id=va and cash_resolved and business_date=pg_temp.d(2) limit 1;
 insert into public.roles(venue_id,name,code)values(va,'QA forgotten viewer','qa_forgotten_view')returning id into rm;
 insert into public.role_permissions(role_id,permission_id,granted)select rm,id,true from public.permissions where code='crm.view_reservations';
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','forgotten-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rm,'active');
 perform pg_temp.as_user(m::text);
 perform pg_temp.fails(format('select pg_temp.fix(%L,false)',rid),'Нет права');
 raise notice 'PASS: grants and permission';
end $$;
rollback;
