-- Автозакрытие столов в конце рабочего дня (миграция 453). Всё откатывается.
-- psql "$DB" -f supabase/tests/hall-autoclose.sql
begin;
create function pg_temp.at(d date,hm text) returns timestamptz language sql as $f$
 select ((d::text||' '||hm)::timestamp at time zone 'Europe/Moscow');
$f$;
-- Сидящие гости без команды резервов: на прошлую дату её не посадить.
create function pg_temp.seated(d date,starts timestamptz,dur integer,arrived timestamptz,tcode text) returns uuid language plpgsql as $f$
declare rid uuid;t uuid;begin
 select id into t from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=tcode and archived_at is null;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,late_min,confirmed)
  values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,d,starts,dur,2,'call','seated',arrived,0,true)returning id into rid;
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  select current_setting('test.a')::uuid,rid,t,null,tstzrange(b.lo,b.hi),true from private.crm_hall_table_bounds('seated',starts,dur,arrived,null,null)b;
 return rid;
end $f$;
create function pg_temp.clock(dsh integer) returns void language sql as $f$
 update public.sales_settings set timezone='Europe/Moscow',day_start_hour=dsh where venue_id=current_setting('test.va')::uuid;
$f$;

-- Заведение владельца из seed: Москва, свои стол и зал; часы работы — до 02:00 каждый день.
do $$
declare u uuid;a uuid;va uuid;h uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 update public.venues set working_hours=(select jsonb_object_agg(k,'{"open":"14:00","close":"02:00","closed":false}'::jsonb)
  from unnest(array['mon','tue','wed','thu','fri','sat','sun'])k) where id=va;
 insert into public.venue_halls(venue_id,name)values(va,'QA autoclose')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values
  (a,va,h,'AC1','QA AC 1',1,4,1),(a,va,h,'AC2','QA AC 2',1,4,2),(a,va,h,'AC3','QA AC 3',1,4,3),
  (a,va,h,'AC4','QA AC 4',1,4,4),(a,va,h,'AC5','QA AC 5',1,4,5);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Прошедшие дни: уход — закрытие заведения; пришли после закрытия — приход; выходной — конец резерва.
do $$
declare va uuid:=current_setting('test.va')::uuid;today date;d0 date;d1 date;r1 uuid;r2 uuid;r3 uuid;res jsonb;x public.reservations;l public.audit_logs;
 key text;begin
 perform pg_temp.clock(9);
 today:=private.crm_business_date(now(),'Europe/Moscow',9);
 d0:=today-2;d1:=today-3;
 -- d1 — выходной: время ухода берётся из конца резерва.
 key:=(array['mon','tue','wed','thu','fri','sat','sun'])[extract(isodow from d1)::integer];
 update public.venues set working_hours=working_hours||jsonb_build_object(key,'{"closed":true}'::jsonb) where id=va;
 r1:=pg_temp.seated(d0,pg_temp.at(d0,'22:30'),180,pg_temp.at(d0,'22:39'),'AC1');
 r2:=pg_temp.seated(d0,pg_temp.at(d0+1,'01:00'),180,pg_temp.at(d0+1,'02:30'),'AC2');
 r3:=pg_temp.seated(d1,pg_temp.at(d1,'20:00'),120,pg_temp.at(d1,'20:05'),'AC3');

 res:=public.crm_hall_autoclose();
 if (res->>'closed')::integer<3 then raise exception 'autoclose closed %, want at least 3',res;end if;

 select * into x from public.reservations where id=r1;
 if x.state<>'finished' or x.finished_at<>pg_temp.at(d0+1,'02:00') or x.auto_finished<>'closing' or x.revision<>2 then
  raise exception 'closing time: got % % % rev %',x.state,x.finished_at,x.auto_finished,x.revision;end if;
 -- Стол свободен с конца резерва (уход позже конца — период не растёт).
 if (select upper(period) from public.reservation_tables where reservation_id=r1)<>pg_temp.at(d0+1,'01:30') then
  raise exception 'table period not closed at reservation end';end if;
 select * into l from public.audit_logs where entity_id=r1 and action_code='crm.reservation.finished';
 if l.user_id is not null or l.details->>'auto'<>'true' or l.details->>'leftBy'<>'closing' or l.details->>'left'<>'02:00'
  or l.details->'tables'<>'["AC1"]' or l.details->>'backdated'<>'true' then raise exception 'audit row wrong: %',to_jsonb(l);end if;

 select * into x from public.reservations where id=r2;
 if x.finished_at<>pg_temp.at(d0+1,'02:30') or x.auto_finished<>'closing' then raise exception 'arrived after closing: got %',x.finished_at;end if;

 select * into x from public.reservations where id=r3;
 if x.finished_at<>pg_temp.at(d1,'22:00') or x.auto_finished<>'reservation_end' then raise exception 'day off: got % %',x.finished_at,x.auto_finished;end if;

 -- Повтор ничего не трогает.
 perform public.crm_hall_autoclose();
 if (select revision from public.reservations where id=r1)<>2
  or (select count(*) from public.audit_logs where entity_id=r1 and action_code='crm.reservation.finished')<>1 then
  raise exception 'second run changed a closed reservation';end if;
 raise notice 'PASS: past days closed at venue closing / arrival / reservation end';
end $$;

-- Текущий день: до конца дня больше часа — сидят дальше; меньше часа — закрываются, уход не позже «сейчас».
do $$
declare h integer:=extract(hour from now() at time zone 'Europe/Moscow')::integer;bd date;r uuid;x public.reservations;begin
 perform pg_temp.clock((h+12)%24);
 bd:=private.crm_business_date(now(),'Europe/Moscow',(h+12)%24);
 r:=pg_temp.seated(bd,now()-interval '1 hour',180,now()-interval '1 hour','AC4');
 perform public.crm_hall_autoclose();
 if (select state from public.reservations where id=r)<>'seated' then raise exception 'closed a table while the day is running';end if;
 delete from public.reservations where id=r;

 -- Следующее (h+1):00 — начало дня, до него меньше часа.
 perform pg_temp.clock((h+1)%24);
 bd:=private.crm_business_date(now(),'Europe/Moscow',(h+1)%24);
 r:=pg_temp.seated(bd,now()-interval '30 minutes',180,now()-interval '30 minutes','AC5');
 perform public.crm_hall_autoclose();
 select * into x from public.reservations where id=r;
 if x.state<>'finished' or x.finished_at>now() or x.finished_at<x.arrived_at or x.auto_finished is null then
  raise exception 'hour before the day start: got % % %',x.state,x.finished_at,x.auto_finished;end if;
 raise notice 'PASS: only the last hour of the business day closes today''s tables';
end $$;

-- Права: только cron (service_role); у экрана — колонка auto_finished и поле autoFinished.
do $$begin
 if has_function_privilege('anon','public.crm_hall_autoclose()','execute')
  or has_function_privilege('authenticated','public.crm_hall_autoclose()','execute')
  or not has_function_privilege('service_role','public.crm_hall_autoclose()','execute') then
  raise exception 'crm_hall_autoclose grants are wrong';end if;
 if position('autoFinished' in pg_get_functiondef('public.crm_hall_day(uuid,date)'::regprocedure))=0 then
  raise exception 'crm_hall_day lost autoFinished';end if;
 raise notice 'PASS: grants';
end $$;
rollback;
