-- Открытые заказы (485): опрос, который не приходил дольше 5 минут, — тоже сбой. crm_hall_day
-- отдаёт ordersDownSince = время последнего ответа, которому поверили (ok_at), если ok_at старше
-- 5 минут и отмеченного начала сбоя нет; свежий ok_at — null. Состояние опроса лежит в private,
-- у postgres прав на него нет, поэтому тест — под supabase_admin. Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-open-orders-stale.sql
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true);
$f$;

-- Заведение владельца из seed, стол со связью Quick Resto, подключение; один удачный опрос.
do $$
declare u uuid;a uuid;va uuid;h uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)
  values(a,va,'Europe/Moscow',(extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24)
  on conflict(venue_id)do update set timezone=excluded.timezone,day_start_hour=excluded.day_start_hour,provider_retry_at=null;
 insert into public.venue_halls(venue_id,name)values(va,'QA stale hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id)
  values(a,va,h,'OS1','QA stale table',1,6,1,991001);
 delete from public.integration_connections where account_id=a and provider='quickresto';
 insert into public.integration_connections(account_id,provider,login,password_encrypted,password_iv,password_tag,status,created_by)
  values(a,'quickresto','qa','x','x','x','active',u);
 perform public.crm_open_orders_save(a,array[va],'[]'::jsonb,true);
 perform set_config('test.u',u::text,true);perform set_config('test.va',va::text,true);
end $$;

create function pg_temp.down() returns text language plpgsql as $f$
begin
 perform pg_temp.as_user(current_setting('test.u'));
 return public.crm_hall_day(current_setting('test.va')::uuid,null)->>'ordersDownSince';
end $f$;

do $$declare ok timestamptz;x text;begin
 -- Свежий удачный опрос — сбоя нет.
 if pg_temp.down() is not null then raise exception 'Fresh ok_at reported as outage: %',pg_temp.down();end if;
 -- Последний удачный опрос 4 минуты назад — ещё не сбой.
 update private.crm_open_orders_state set ok_at=now()-interval '4 minutes',down_since=null
  where venue_id=current_setting('test.va')::uuid;
 if pg_temp.down() is not null then raise exception '4-minute-old ok_at reported as outage';end if;
 -- 6 минут назад — сбой с момента последнего удачного опроса.
 ok:=now()-interval '6 minutes';
 update private.crm_open_orders_state set ok_at=ok,down_since=null where venue_id=current_setting('test.va')::uuid;
 x:=pg_temp.down();
 if x is null or x::timestamptz<>ok then raise exception 'Stale ok_at: ordersDownSince=%, expected %',x,ok;end if;
 -- Отмеченное начало сбоя важнее старого ok_at.
 update private.crm_open_orders_state set down_since=now()-interval '2 minutes' where venue_id=current_setting('test.va')::uuid;
 if pg_temp.down()::timestamptz<>now()-interval '2 minutes' then raise exception 'down_since not preferred over stale ok_at';end if;
 raise notice 'PASS: ok_at older than 5 minutes is an outage';
end $$;

rollback;
