-- Мероприятия: резерв на несколько столов, «Условия», до 500 гостей (миграция 482).
-- Всё откатывается. psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/hall-events.sql
begin;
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
create function pg_temp.tbl(code text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=$1 and archived_at is null;
$f$;
-- Столы по номерам: '["EV1","EV2"]' → массив id.
create function pg_temp.tbls(variadic codes text[]) returns jsonb language sql as $f$
 select jsonb_agg(pg_temp.tbl(c) order by o) from unnest(codes)with ordinality u(c,o);
$f$;
-- Новый резерв на дату D (через неделю), 12:00 + offset часов.
create function pg_temp.book(hm text,dur integer,party integer,tables jsonb,channel text default 'call') returns jsonb language sql as $f$
 select pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Event'),'startsAt',pg_temp.at(current_setting('test.d')::date,hm),
  'durationMin',dur,'partySize',party,'tableIds',tables,'channel',channel));
$f$;

-- Заведение владельца из seed: Москва, день с 09:00; свой зал, 10 столов EV1…EV10, EV9/EV10 — VIP по 1000 ₽/час.
do $$
declare u uuid;a uuid;va uuid;h uuid;d date;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 insert into public.venue_halls(venue_id,name)values(va,'QA events hall')returning id into h;
 d:=((now() at time zone 'Europe/Moscow')-interval '9 hours')::date+7;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order)
  select a,va,h,'EV'||n,'QA event table '||n,1,6,null,n>=9,case when n>=9 then 1000 end,n from generate_series(1,10)n;
 perform set_config('test.u',u::text,true);perform set_config('test.a',a::text,true);
 perform set_config('test.va',va::text,true);perform set_config('test.d',d::text,true);
end $$;

-- Перенос депозита записанных до 482 резервов на 2+ стола в «Условия» (ручная сумма —
-- если её меняли); резерв на один стол и уже заполненные «Условия» не трогаются.
do $$
declare d date:=current_setting('test.d')::date;a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;
 m uuid;c uuid;s uuid;f uuid;rev integer;begin
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,deposit)
  values(a,va,d,pg_temp.at(d,'09:00'),60,4,'call','{"calculated":2000,"final":1500,"reason":"Скидка","changedBy":"QA"}')returning id into m;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,deposit)
  values(a,va,d,pg_temp.at(d,'10:00'),60,4,'call','{"calculated":1000}')returning id into c;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,deposit)
  values(a,va,d,pg_temp.at(d,'11:00'),60,4,'call','{"calculated":1000,"final":1000}')returning id into s;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel,deposit,event_terms)
  values(a,va,d,pg_temp.at(d,'09:00'),60,4,'call','{"calculated":1000,"final":1000}','{"deposit":70000}')returning id into f;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)values
  (a,m,pg_temp.tbl('EV5'),tstzrange(pg_temp.at(d,'09:00'),pg_temp.at(d,'10:00')),true),(a,m,pg_temp.tbl('EV10'),tstzrange(pg_temp.at(d,'09:00'),pg_temp.at(d,'10:00')),true),
  (a,c,pg_temp.tbl('EV5'),tstzrange(pg_temp.at(d,'10:00'),pg_temp.at(d,'11:00')),true),(a,c,pg_temp.tbl('EV10'),tstzrange(pg_temp.at(d,'10:00'),pg_temp.at(d,'11:00')),true),
  (a,s,pg_temp.tbl('EV10'),tstzrange(pg_temp.at(d,'11:00'),pg_temp.at(d,'12:00')),true),
  (a,f,pg_temp.tbl('EV6'),tstzrange(pg_temp.at(d,'09:00'),pg_temp.at(d,'10:00')),true),(a,f,pg_temp.tbl('EV9'),tstzrange(pg_temp.at(d,'09:00'),pg_temp.at(d,'10:00')),true);
 select revision into rev from public.reservations where id=m;
 perform private.crm_reservation_event_deposit_backfill();
 if (select (event_terms->>'deposit')::numeric from public.reservations where id=m) is distinct from 1500 or (select deposit from public.reservations where id=m) is not null
  or (select revision from public.reservations where id=m)<>rev+1 then raise exception 'Manual deposit not moved to terms: %',(select row(event_terms,deposit) from public.reservations where id=m);end if;
 if (select (event_terms->>'deposit')::numeric from public.reservations where id=c) is distinct from 1000 then raise exception 'Calculated deposit not moved';end if;
 if (select event_terms from public.reservations where id=s) is not null or (select deposit from public.reservations where id=s) is null then raise exception 'Single table touched by backfill';end if;
 if (select (event_terms->>'deposit')::numeric from public.reservations where id=f)<>70000 then raise exception 'Existing terms overwritten';end if;
 if private.crm_reservation_event_deposit_backfill()<>0 then raise exception 'Backfill is not idempotent';end if;
 delete from public.reservations where id in(m,c,s,f);
 raise notice 'PASS: deposits of existing multi-table reservations moved to terms';
end $$;

-- Признак мероприятия: 2+ стола и не посадка без резерва.
do $$begin
 if not private.crm_reservation_is_event('call',2) or private.crm_reservation_is_event('walk_in',2) or private.crm_reservation_is_event('call',1) then
  raise exception 'crm_reservation_is_event wrong';end if;
 raise notice 'PASS: event = 2+ tables, not walk-in';
end $$;

-- 9 столов — мероприятие; условия пусты; автодепозит VIP-стола не считается.
do $$
declare v jsonb;rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 v:=pg_temp.book('12:00',180,30,pg_temp.tbls('EV1','EV2','EV3','EV4','EV5','EV6','EV7','EV8','EV9'));
 rid:=(v->>'id')::uuid;
 if (select count(*) from public.reservation_tables where reservation_id=rid and released_at is null)<>9 then raise exception 'Event must hold 9 tables';end if;
 if (select event_terms from public.reservations where id=rid) is not null then raise exception 'New event has terms';end if;
 if (select deposit from public.reservations where id=rid) is not null then raise exception 'Event with a VIP table got an auto deposit: %',(select deposit from public.reservations where id=rid);end if;
 perform set_config('test.ev',rid::text,true);
 raise notice 'PASS: 9 tables, no terms, no VIP auto deposit';
end $$;

-- Число гостей: 60 на один стол, 500 у мероприятия.
do $$
declare v jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.fails(format('select pg_temp.book(%L,120,61,pg_temp.tbls(%L))','15:00','EV1'),'Проверьте число гостей');
 v:=pg_temp.book('16:00',120,200,pg_temp.tbls('EV1','EV2'));
 if (select party_size from public.reservations where id=(v->>'id')::uuid)<>200 then raise exception 'Event party 200 not stored';end if;
 perform set_config('test.big',v->>'id',true);
 perform pg_temp.fails(format('select pg_temp.book(%L,120,501,pg_temp.tbls(%L,%L))','19:00','EV3','EV4'),'Проверьте число гостей');
 -- Посадка без резерва на 2 стола — не мероприятие.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,null,%L)','walk_in',jsonb_build_object('partySize',61,'tableIds',pg_temp.tbls('EV5','EV6'))),'Проверьте число гостей');
 raise notice 'PASS: party size 60 per table, 500 per event, walk-in is not an event';
end $$;

-- «Условия»: записываются у мероприятия, одна строка журнала; у резерва на один стол — нет.
do $$
declare ev uuid:=current_setting('test.ev')::uuid;l jsonb;one uuid;t jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.cmd('terms',ev,'{"deposit":30000,"prepayment":10000,"note":"Банкет"}');
 t:=(select event_terms from public.reservations where id=ev);
 if (t->>'deposit')::numeric<>30000 or (t->>'prepayment')::numeric<>10000 or t->>'note'<>'Банкет' or t->>'changedBy' is null or t->>'changedById' is null or t->>'changedAt' is null then
  raise exception 'Terms not stored: %',t;end if;
 select details into l from public.audit_logs where entity_id=ev and action_code='crm.reservation.updated' order by created_at desc limit 1;
 if l->'fields'<>'["event_terms"]'::jsonb then raise exception 'Terms audit fields: %',l->'fields';end if;
 if (l->'after'->'event_terms'->>'prepayment')::numeric<>10000 then raise exception 'Terms audit after: %',l->'after';end if;
 if (select deposit from public.reservations where id=ev) is not null then raise exception 'Terms turned into a deposit';end if;
 -- Частичная правка сохраняет остальное; null очищает поле.
 perform pg_temp.cmd('terms',ev,'{"prepayment":null}');
 t:=(select event_terms from public.reservations where id=ev);
 if (t->>'deposit')::numeric<>30000 or t->'prepayment'<>'null'::jsonb or t->>'note'<>'Банкет' then raise exception 'Partial terms: %',t;end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,'{"prepayment":-1}'),'Проверьте сумму');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,'{"prepayment":1.005}'),'Проверьте сумму');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,'{"prepayment":"100"}'),'Проверьте сумму');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,'{"other":1}'),'Проверьте поля резерва');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,jsonb_build_object('note',repeat('я',501))),'Комментарий слишком длинный');
 -- Депозит мероприятия — только в «Условиях».
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','deposit',ev,'{"final":0,"reason":"x"}'),'У мероприятия депозит указывается в «Условиях»');
 one:=(pg_temp.book('20:00',120,4,pg_temp.tbls('EV8'))->>'id')::uuid;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',one,'{"prepayment":1000}'),'Условия есть только у мероприятия — резерва на несколько столов');
 raise notice 'PASS: terms stored and audited; deposit and single tables refused';
end $$;

-- «Условия»: пусто или без изменений — без ревизии и журнала; повтор ключа; закрытый резерв; без права.
do $$
declare ev uuid:=current_setting('test.ev')::uuid;rev integer;logs integer;req uuid:=gen_random_uuid();x uuid;q uuid;rm uuid;va uuid:=current_setting('test.va')::uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 select revision into rev from public.reservations where id=ev;
 select count(*) into logs from public.audit_logs where entity_id=ev;
 perform pg_temp.cmd('terms',ev,'{}');
 perform pg_temp.cmd('terms',ev,'{"deposit":30000,"note":"Банкет"}');
 perform pg_temp.cmd('terms',ev,'{"prepayment":null}');
 if (select revision from public.reservations where id=ev)<>rev or (select count(*) from public.audit_logs where entity_id=ev)<>logs then raise exception 'No-op terms bumped revision or logged';end if;
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,'{"note":5}'),'Комментарий должен быть текстом');
 -- Тот же ключ: тот же ввод — прежний ответ; другой ввод — «уже сохранено».
 perform pg_temp.cmd('terms',ev,'{"prepayment":5000}',req);
 rev:=(select revision from public.reservations where id=ev);
 if (public.crm_reservation_command(va,'terms',ev,rev-1,req,'{"prepayment":5000}')->>'revision')::integer<>rev then raise exception 'Same key retry changed the answer';end if;
 if (select revision from public.reservations where id=ev)<>rev then raise exception 'Same key retry applied twice';end if;
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,%L,%s,%L,%L)',va,'terms',ev,rev,req,'{"prepayment":6000}'),'Изменение уже сохранено');
 -- Отменённое мероприятие: условия не правятся.
 x:=(pg_temp.book('09:00',60,10,pg_temp.tbls('EV7','EV8'))->>'id')::uuid;
 perform pg_temp.cmd('cancel',x,'{}');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',x,'{"prepayment":1000}'),'Резерв уже закрыт');
 -- Без права менять резервы.
 insert into public.roles(venue_id,name,code)values(va,'QA hall view','qa_hall_view_events')returning id into rm;
 insert into public.role_permissions(role_id,permission_id,granted)select rm,id,true from public.permissions where code='crm.view_reservations';
 q:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(q,'authenticated','authenticated','hall-ev-'||q||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(q,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(q,va,rm,'active');
 perform pg_temp.as_user(q::text);
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','terms',ev,'{"prepayment":1}'),'Нет права менять');
 perform pg_temp.as_user(current_setting('test.u'));
 raise notice 'PASS: no-op terms, same request key, closed reservation, no right';
end $$;

-- Пересадка: 200 гостей на один стол — нельзя; мероприятие на 4 гостя на один VIP-стол — снова автодепозит.
do $$
declare big uuid:=current_setting('test.big')::uuid;rid uuid;dep jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','move',big,jsonb_build_object('tableIds',pg_temp.tbls('EV3'))),'Для одного стола — не больше 60 гостей');
 if (select party_size from public.reservations where id=big)<>200 then raise exception 'Rejected move changed the event';end if;
 rid:=(pg_temp.book('22:00',120,4,pg_temp.tbls('EV9','EV10'))->>'id')::uuid;
 if (select deposit from public.reservations where id=rid) is not null then raise exception 'VIP event got an auto deposit';end if;
 perform pg_temp.cmd('terms',rid,'{"deposit":50000}');
 perform pg_temp.cmd('move',rid,jsonb_build_object('tableIds',pg_temp.tbls('EV10')));
 dep:=(select deposit from public.reservations where id=rid);
 if (dep->>'calculated')::numeric<>2000 or (dep->>'final')::numeric<>2000 or dep->>'reason' is not null then raise exception 'Single VIP after event: %',dep;end if;
 -- Обратно в мероприятие: автодепозит снова не считается.
 perform pg_temp.cmd('move',rid,jsonb_build_object('tableIds',pg_temp.tbls('EV9','EV10')));
 if (select deposit from public.reservations where id=rid) is not null then raise exception 'Deposit kept after moving back to an event';end if;
 -- Правка одиночного резерва: число гостей больше 60 — отказ.
 perform pg_temp.cmd('move',rid,jsonb_build_object('tableIds',pg_temp.tbls('EV10')));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L,%L)','update',rid,'{"partySize":61}'),'Проверьте число гостей');
 -- Правка мероприятия одной командой: два стола и 120 гостей.
 perform pg_temp.cmd('update',rid,jsonb_build_object('tableIds',pg_temp.tbls('EV9','EV10'),'partySize',120));
 if (select party_size from public.reservations where id=rid)<>120 then raise exception 'Event update to 120 guests failed';end if;
 raise notice 'PASS: move between event and single table; deposit follows';
end $$;

-- «Резервы» отдают условия без id автора.
do $$
declare day jsonb;x jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 day:=public.crm_hall_day(current_setting('test.va')::uuid,current_setting('test.d')::date);
 select e into x from jsonb_array_elements(day->'reservations')e where e->>'id'=current_setting('test.ev');
 if x is null or (x->'eventTerms'->>'deposit')::numeric<>30000 or x->'eventTerms'?'changedById' or not x->'eventTerms'?'changedBy' then
  raise exception 'Hall day eventTerms: %',x->'eventTerms';end if;
 select e into x from jsonb_array_elements(day->'reservations')e where e->>'id'=current_setting('test.big');
 if x->'eventTerms'<>'null'::jsonb then raise exception 'Event without terms: %',x->'eventTerms';end if;
 raise notice 'PASS: hall day returns eventTerms';
end $$;

-- «Отменить» посадку после правки «Условий»: правка условий не считается последним действием.
-- Рабочий день начался ~12 часов назад: «сейчас ± 4 часа» не пересекает его границу.
do $$
declare rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 update public.sales_settings set day_start_hour=(extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24 where venue_id=current_setting('test.va')::uuid;
 rid:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','QA Seat event'),'startsAt',now()-interval '5 minutes','durationMin',120,
  'partySize',10,'tableIds',pg_temp.tbls('EV3','EV4'),'channel','call'))->>'id')::uuid;
 perform pg_temp.cmd('seat',rid,'{}');
 perform pg_temp.cmd('terms',rid,'{"prepayment":3000}');
 perform pg_temp.cmd('revert',rid,'{}');
 if (select state from public.reservations where id=rid)<>'booked' then raise exception 'Seat not reverted after terms';end if;
 if (select (event_terms->>'prepayment')::numeric from public.reservations where id=rid)<>3000 then raise exception 'Revert dropped terms';end if;
 raise notice 'PASS: revert seat after a terms edit';
end $$;

-- Права и колонка.
do $$begin
 if not has_column_privilege('authenticated','public.reservations','event_terms','select') then raise exception 'event_terms not readable';end if;
 if has_function_privilege('authenticated','private.crm_reservation_is_event(text,integer)','execute') then raise exception 'crm_reservation_is_event exposed';end if;
 if has_function_privilege('authenticated','private.crm_reservation_event_deposit_backfill()','execute') then raise exception 'backfill exposed';end if;
 if (select proowner from pg_proc where oid='private.crm_reservation_is_event(text,integer)'::regprocedure)
  <>(select proowner from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure) then raise exception 'is_event owner differs';end if;
 if has_function_privilege('anon','public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)','execute') then raise exception 'anon can execute command';end if;
 raise notice 'PASS: grants';
end $$;

-- «Неделя / Месяц» (483): дни с резервами за период — число резервов и гостей, мероприятия,
-- первые три по началу. Отменённый не считается; период до 42 дней; без права — отказ.
create function pg_temp.book_on(d date,name text,hm text,party integer,tables jsonb) returns jsonb language sql as $f$
 select pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name',name),'startsAt',pg_temp.at(d,hm),
  'durationMin',60,'partySize',party,'tableIds',tables,'channel','call'));
$f$;
do $$
declare va uuid:=current_setting('test.va')::uuid;d2 date:=current_setting('test.d')::date+1;r jsonb;x jsonb;w uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.book_on(d2,'QA Range Event','18:00',10,pg_temp.tbls('EV1','EV2'));
 perform pg_temp.book_on(d2,'QA Range A','19:00',2,pg_temp.tbls('EV3'));
 perform pg_temp.book_on(d2,'QA Range B','20:00',3,pg_temp.tbls('EV4'));
 perform pg_temp.book_on(d2,'QA Range C','21:00',4,pg_temp.tbls('EV5'));
 r:=pg_temp.book_on(d2,'QA Range Gone','18:30',6,pg_temp.tbls('EV6'));
 perform pg_temp.cmd('cancel',(r->>'id')::uuid,'{"reason":"Передумали"}');
 r:=public.crm_hall_range(va,d2-3,d2+3);
 select e into x from jsonb_array_elements(r)e where e->>'date'=d2::text;
 if x is null then raise exception 'Range: day missing: %',r;end if;
 if (x->>'count')::integer<>4 or (x->>'guests')::integer<>19 or (x->>'events')::integer<>1 then raise exception 'Range counts: %',x;end if;
 if jsonb_array_length(x->'first')<>3 or x->'first'->0->>'time'<>'18:00' or x->'first'->0->>'name'<>'QA Range Event'
  or not (x->'first'->0->>'event')::boolean or (x->'first'->1->>'event')::boolean or x->'first'->2->>'time'<>'20:00' then
  raise exception 'Range first: %',x->'first';end if;
 -- Только дни с резервами.
 if exists(select 1 from jsonb_array_elements(r)e where (e->>'count')::integer=0) then raise exception 'Range returns empty days';end if;
 perform pg_temp.fails(format('select public.crm_hall_range(%L,%L,%L)',va,d2,d2+42),'Проверьте период');
 perform pg_temp.fails(format('select public.crm_hall_range(%L,%L,%L)',va,d2,d2-1),'Проверьте период');
 perform pg_temp.fails(format('select public.crm_hall_range(%L,null,%L)',va,d2),'Проверьте период');
 if jsonb_typeof(public.crm_hall_range(va,d2,d2+41))<>'array' then raise exception 'Range of 42 days rejected';end if;
 -- Официант из seed: без crm.view_reservations.
 select id into w from auth.users where email='waiter@test.com';
 if w is null then raise exception 'Seed user waiter@test.com missing';end if;
 perform pg_temp.as_user(w::text);
 perform pg_temp.fails(format('select public.crm_hall_range(%L,%L,%L)',va,d2,d2+6),'Нет доступа к залу');
 raise notice 'PASS: week / month range';
end $$;
do $$begin
 if has_function_privilege('anon','public.crm_hall_range(uuid,date,date)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_range(uuid,date,date)','execute') then raise exception 'crm_hall_range grants';end if;
 raise notice 'PASS: crm_hall_range grants';
end $$;
rollback;
