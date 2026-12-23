-- Напоминание «Кальян к приходу» на станции (миграция 485): за 15 минут до начала резерва
-- с кальяном, созданный позже — сразу; гость пришёл, резерв отменён или перенесён на другой
-- день, «Передал(а)» — напоминания нет. Подсказка «это резерв?» (487): заказ Quick Resto на
-- столе резерва в окне [начало − 30 мин, конец). Всё откатывается.
-- psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/station-hall-alerts.sql
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.cmd(act text,rid uuid,input jsonb) returns jsonb language plpgsql as $f$
declare rev integer;begin
 if rid is not null then select revision into rev from public.reservations where id=rid;end if;
 return public.crm_reservation_command(current_setting('test.va')::uuid,act,rid,rev,gen_random_uuid(),input);
end $f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
-- Резерв на «через N минут» на стол code; hookah — с кальяном к приходу.
create function pg_temp.book(mins integer,tcode text,hookah jsonb default '{"prepare":true,"mix":"двойное яблоко"}') returns uuid language plpgsql as $f$
declare rid uuid;begin
 rid:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name','Анастасия Петрова'),
  'startsAt',date_trunc('minute',now())+make_interval(mins=>mins),'durationMin',90,'partySize',2,
  'tableIds',jsonb_build_array((select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=tcode)),'channel','call'))->>'id')::uuid;
 if hookah is not null then perform pg_temp.cmd('details',rid,jsonb_build_object('hookah',hookah));end if;
 return rid;
end $f$;
create function pg_temp.hookah_ids() returns uuid[] language sql as $f$
 select coalesce(array_agg((x->>'reservationId')::uuid),'{}') from jsonb_array_elements(public.crm_hall_alerts(current_setting('test.va')::uuid)->'hookah')x;
$f$;
create function pg_temp.shown(rid uuid) returns boolean language sql as $f$ select rid=any(pg_temp.hookah_ids()) $f$;
-- «Кальян передан» в дне «Резервов» (486: hookah.handed) — отметка на карточке стола.
create function pg_temp.handed(rid uuid) returns jsonb language sql as $f$
 select e->'hookah'->'handed' from jsonb_array_elements(public.crm_hall_day(current_setting('test.va')::uuid,
  private.crm_venue_today(current_setting('test.va')::uuid))->'reservations')e where e->>'id'=rid::text;
$f$;

-- Заведение владельца из seed. Начало рабочего дня — за 12 часов от текущего часа: «через
-- 10 минут» и «через 20 минут» всегда в сегодняшнем рабочем дне. Свой зал, столы HK1…HK12.
-- Сотрудник только с просмотром резервов.
do $$
declare u uuid;a uuid;va uuid;h uuid;rv uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)
  values(a,va,'Europe/Moscow',(extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24)
  on conflict(venue_id)do update set timezone=excluded.timezone,day_start_hour=excluded.day_start_hour;
 insert into public.venue_halls(venue_id,name)values(va,'QA hookah hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order)
  select a,va,h,'HK'||n,'QA hookah table '||n,1,6,null,false,null,n from generate_series(1,24)n;
 insert into public.roles(venue_id,name,code)values(va,'QA hall viewer','qa_hall_alert_viewer')returning id into rv;
 insert into public.role_permissions(role_id,permission_id,granted)select rv,id,true from public.permissions where code='crm.view_reservations';
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','hall-alert-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rv,'active');
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Права: anon не вызывает; authenticated — да.
do $$begin
 if has_function_privilege('anon','public.crm_hall_alerts(uuid)','execute')
  or has_function_privilege('anon','public.crm_hall_alert_ack(uuid,uuid,text,bigint)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_alerts(uuid)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_alert_ack(uuid,uuid,text,bigint)','execute')
  or has_function_privilege('anon','public.crm_hall_hookah_handed(uuid,uuid,boolean)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_hookah_handed(uuid,uuid,boolean)','execute') then
  raise exception 'Hall alert grants wrong';end if;
 raise notice 'PASS: anon cannot call hall alerts';
end $$;

do $$
declare va uuid:=current_setting('test.va')::uuid;r10 uuid;r20 uuid;r5 uuid;rs uuid;rc uuid;rm uuid;ra uuid;rn uuid;rp uuid;rt uuid;rd uuid;ro uuid;
 x jsonb;n integer;begin
 perform pg_temp.as_user(current_setting('test.u'));
 r10:=pg_temp.book(10,'HK1');
 r20:=pg_temp.book(20,'HK2');
 r5:=pg_temp.book(5,'HK3','{"prepare":true}');
 rs:=pg_temp.book(10,'HK4');
 rc:=pg_temp.book(10,'HK5');
 rm:=pg_temp.book(10,'HK6');
 ra:=pg_temp.book(10,'HK7');
 rn:=pg_temp.book(10,'HK8',null);
 rp:=pg_temp.book(10,'HK9','{"prepare":false}');
 rd:=pg_temp.book(10,'HK10');
 ro:=pg_temp.book(-100,'HK11');

 -- Через 10 минут — есть, поля как в тексте плашки.
 select e into x from jsonb_array_elements(public.crm_hall_alerts(va)->'hookah')e where e->>'reservationId'=r10::text;
 if x is null then raise exception 'Reservation in 10 min not shown';end if;
 if x->>'guest'<>'Анастасия Петрова' or x->'tables'<>'["HK1"]'::jsonb or x->>'mix'<>'двойное яблоко'
  or x->>'time'<>to_char((date_trunc('minute',now())+interval '10 minutes') at time zone 'Europe/Moscow','HH24:MI') then
  raise exception 'Alert fields wrong: %',x;end if;
 if exists(select 1 from jsonb_array_elements(public.crm_hall_alerts(va)->'matches')e where e->>'reservationId'=r10::text) then
  raise exception 'Reservation without an order matched';end if;
 -- Через 20 минут — ещё рано.
 if pg_temp.shown(r20) then raise exception 'Reservation in 20 min shown too early';end if;
 -- Создан за 5 минут до начала — сразу; без «что приготовить» — mix null.
 select e into x from jsonb_array_elements(public.crm_hall_alerts(va)->'hookah')e where e->>'reservationId'=r5::text;
 if x is null or x->'mix'<>'null'::jsonb then raise exception 'Reservation in 5 min: %',x;end if;
 -- Время резерва уже кончилось (начало 100 минут назад, 90 минут) — нет.
 if pg_temp.shown(ro) then raise exception 'Reservation past its end shown';end if;
 -- Резерв следующего рабочего дня (первые 15 минут нового дня) — есть: смотрим на время, не на рабочую дату.
 update public.reservations set business_date=business_date+1 where id=rd;
 if not pg_temp.shown(rd) then raise exception 'Reservation of the next business day not shown 15 min ahead';end if;
 -- Без кальяна и с выключенным — нет.
 if pg_temp.shown(rn) or pg_temp.shown(rp) then raise exception 'Reservation without hookah shown';end if;
 -- Гость пришёл — нет.
 perform pg_temp.cmd('seat',rs,'{}');
 if pg_temp.shown(rs) then raise exception 'Seated reservation shown';end if;
 -- В дне «Резервов» у севших отметка остаётся: кальян ещё не передан.
 if pg_temp.handed(rs) is distinct from 'false'::jsonb then raise exception 'Seated reservation hookah handed: %',pg_temp.handed(rs);end if;
 if pg_temp.handed(rn) is not null then raise exception 'Reservation without hookah has handed: %',pg_temp.handed(rn);end if;
 -- Отменён — нет.
 perform pg_temp.cmd('cancel',rc,'{}');
 if pg_temp.shown(rc) then raise exception 'Cancelled reservation shown';end if;
 -- Перенесён на завтра — нет.
 perform pg_temp.cmd('update',rm,jsonb_build_object('startsAt',date_trunc('minute',now())+interval '1 day 10 minutes'));
 if pg_temp.shown(rm) then raise exception 'Moved reservation shown';end if;

 -- Сотрудник только с просмотром: видит, «Передал(а)» — отказ.
 perform pg_temp.as_user(current_setting('test.m'));
 if not pg_temp.shown(ra) then raise exception 'Viewer does not see the alert';end if;
 perform pg_temp.fails(format('select public.crm_hall_alert_ack(%L,%L,%L)',va,ra,'hookah'),'Нет права менять резервы');
 perform pg_temp.fails(format('select public.crm_hall_hookah_handed(%L,%L,true)',va,ra),'Нет права менять резервы');

 -- «Передал(а)» — пропадает; повтор не ошибка; одна строка подтверждения.
 perform pg_temp.as_user(current_setting('test.u'));
 if pg_temp.handed(ra) is distinct from 'false'::jsonb then raise exception 'Hookah handed before ack';end if;
 perform public.crm_hall_alert_ack(va,ra,'hookah');
 perform public.crm_hall_alert_ack(va,ra,'hookah');
 if pg_temp.shown(ra) then raise exception 'Acked reservation still shown';end if;
 if pg_temp.handed(ra) is distinct from 'true'::jsonb then raise exception 'Hall day: hookah not handed after ack';end if;
 select count(*) into n from private.crm_hall_alert_acks where reservation_id=ra;
 if n<>1 then raise exception 'Expected one ack row, got %',n;end if;
 if not pg_temp.shown(r10) then raise exception 'Ack hid another reservation';end if;
 -- Перенесли на другое время после «Передал(а)» — напоминание снова; новое «Передал(а)» — строка та же.
 perform pg_temp.cmd('update',ra,jsonb_build_object('startsAt',date_trunc('minute',now())+interval '12 minutes'));
 if not pg_temp.shown(ra) then raise exception 'Moved acked reservation has no new reminder';end if;
 if pg_temp.handed(ra) is distinct from 'false'::jsonb then raise exception 'Hall day: moved reservation still handed';end if;
 perform public.crm_hall_alert_ack(va,ra,'hookah');
 if pg_temp.shown(ra) then raise exception 'Re-acked reservation still shown';end if;
 select count(*) into n from private.crm_hall_alert_acks where reservation_id=ra;
 if n<>1 then raise exception 'Expected one ack row after re-ack, got %',n;end if;
 -- Галочка на столе (crm_hall_hookah_handed): снять — напоминание вернулось, поставить — ушло.
 x:=public.crm_hall_hookah_handed(va,ra,false);
 if x->>'handed'<>'false' or not pg_temp.shown(ra) or pg_temp.handed(ra) is distinct from 'false'::jsonb then
  raise exception 'Unticked hookah not back: %',x;end if;
 perform public.crm_hall_hookah_handed(va,ra,false);
 perform public.crm_hall_hookah_handed(va,ra,true);
 perform public.crm_hall_hookah_handed(va,ra,true);
 if pg_temp.shown(ra) or pg_temp.handed(ra) is distinct from 'true'::jsonb then raise exception 'Ticked hookah still shown';end if;
 select count(*) into n from private.crm_hall_alert_acks where reservation_id=ra;
 if n<>1 then raise exception 'Expected one ack row after tick, got %',n;end if;
 -- Отменённый резерв и резерв без кальяна — отказ (устаревшая вкладка).
 perform pg_temp.fails(format('select public.crm_hall_alert_ack(%L,%L,%L)',va,rc,'hookah'),'Резерв отменён');
 perform pg_temp.fails(format('select public.crm_hall_hookah_handed(%L,%L,true)',va,rc),'Резерв отменён');
 perform pg_temp.fails(format('select public.crm_hall_alert_ack(%L,%L,%L)',va,rp,'hookah'),'нет кальяна к приходу');
 perform pg_temp.fails(format('select public.crm_hall_hookah_handed(%L,%L,true)',va,rn),'нет кальяна к приходу');
 update public.reservations set voided=true where id=r20;
 perform pg_temp.fails(format('select public.crm_hall_hookah_handed(%L,%L,false)',va,r20),'Резерв отменён');
 update public.reservations set voided=false where id=r20;
 -- Неверные вызовы.
 perform pg_temp.fails(format('select public.crm_hall_alert_ack(%L,%L,%L)',va,ra,'nope'),'Неизвестное напоминание');
 perform pg_temp.fails(format('select public.crm_hall_alert_ack(%L,%L,%L,%s)',va,ra,'hookah',7),'Неизвестное напоминание');
 perform pg_temp.fails(format('select public.crm_hall_alert_ack(%L,%L,%L)',va,gen_random_uuid(),'hookah'),'Резерв недоступен');
 -- Удалённый резерв уносит подтверждение.
 delete from public.reservations where id=ra;
 if exists(select 1 from private.crm_hall_alert_acks where reservation_id=ra) then raise exception 'Ack survived reservation delete';end if;
 raise notice 'PASS: hookah alert window (also past end, next business day), seated/cancelled/moved hidden, ack per start time, needs manage right, hall day handed, table tick toggles, cancelled/no hookah refused';
end $$;

-- «Это резерв?» (487) отменено в 512: приход отмечает касса, проверки — hall-cash-auto.sql.

rollback;
