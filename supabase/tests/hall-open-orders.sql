-- Открытые заказы Quick Resto на столах «Резервов» (миграция 485): нормальный ответ заменяет
-- набор, повтор ничего не пишет, сбой (p_ok=false) строки не трогает и отмечает начало сбоя;
-- кого опрашивать; кто видит строки; crm_hall_day отдаёт заказы только на сегодня.
-- Всё откатывается.
-- psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-open-orders.sql
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.tbl(code text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=$1 $f$;
create function pg_temp.row(code text,oid bigint,opened timestamptz,total numeric,guests integer) returns jsonb language sql as $f$
 select jsonb_build_object('venueId',current_setting('test.va'),'tableId',pg_temp.tbl(code),'orderId',oid,'openedAt',opened,
  'total',total,'guests',guests,'waiter','Лена') $f$;
create function pg_temp.save(rows jsonb,ok boolean) returns integer language sql as $f$
 select (public.crm_open_orders_save(current_setting('test.a')::uuid,array[current_setting('test.va')::uuid],rows,ok)->>'changed')::integer $f$;
create function pg_temp.orders() returns bigint language sql as $f$
 select count(*) from public.venue_table_orders where venue_id=current_setting('test.va')::uuid $f$;
-- Пульс заведения в этой транзакции: сколько ушло и «новая транзакция» (сброс отметки отправки).
create function pg_temp.sent() returns bigint language sql as $f$
 select count(*) from realtime.messages where topic='station:pulse:'||current_setting('test.va') and event='pulse' and payload->>'s'='orders' $f$;
create function pg_temp.new_tx() returns void language sql as $f$
 select set_config('app.pulse_orders_v'||replace(current_setting('test.va'),'-',''),'',true) $f$;

-- Заведение владельца из seed, свой зал, столы OO1…OO4 (OO1–OO3 связаны с Quick Resto, OO4 —
-- нет), архивный OO9 со связью. Подключение Quick Resto. Сотрудник без «Резервов».
do $$
declare u uuid;a uuid;va uuid;h uuid;rv uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)
  values(a,va,'Europe/Moscow',(extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24)
  on conflict(venue_id)do update set timezone=excluded.timezone,day_start_hour=excluded.day_start_hour,provider_retry_at=null;
 insert into public.venue_halls(venue_id,name)values(va,'QA orders hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id)
  select a,va,h,'OO'||n,'QA orders table '||n,1,6,n,case when n<=3 then 990000+n end from generate_series(1,4)n;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order,quickresto_table_id,archived_at)
  values(a,va,h,'OO9','QA archived',1,6,9,990009,now());
 delete from public.integration_connections where account_id=a and provider='quickresto';
 insert into public.integration_connections(account_id,provider,login,password_encrypted,password_iv,password_tag,status,created_by)
  values(a,'quickresto','qa','x','x','x','active',u);
 insert into public.roles(venue_id,name,code)values(va,'QA no hall','qa_orders_nohall')returning id into rv;
 insert into public.role_permissions(role_id,permission_id,granted)select rv,id,true from public.permissions where code='crm.view_guests';
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','orders-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rv,'active');
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Права: пользователю — только чтение строк; функции опроса — только серверу.
do $$begin
 if has_function_privilege('authenticated','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute')
  or has_function_privilege('authenticated','public.crm_open_orders_targets()','execute')
  or has_function_privilege('anon','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute')
  or has_function_privilege('anon','public.crm_open_orders_targets()','execute')
  or not has_function_privilege('service_role','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute')
  or not has_function_privilege('service_role','public.crm_open_orders_targets()','execute') then
  raise exception 'Open orders function grants wrong';end if;
 if has_table_privilege('authenticated','public.venue_table_orders','insert') or has_table_privilege('authenticated','public.venue_table_orders','delete')
  or has_table_privilege('authenticated','public.venue_table_orders','update') or not has_table_privilege('authenticated','public.venue_table_orders','select') then
  raise exception 'venue_table_orders grants wrong';end if;
 raise notice 'PASS: grants';
end $$;

-- Кого опрашивать: связанные живые столы; пауза после 429 — аккаунта нет.
do $$declare t jsonb;v jsonb;begin
 select e into v from jsonb_array_elements(public.crm_open_orders_targets())x(a),jsonb_array_elements(x.a->'venues')e
  where x.a->>'accountId'=current_setting('test.a') and e->>'venueId'=current_setting('test.va');
 if v is null then raise exception 'Venue not in targets';end if;
 t:=v->'tables';
 if t->>'990001'<>pg_temp.tbl('OO1')::text or t->>'990003'<>pg_temp.tbl('OO3')::text then raise exception 'Targets tables wrong: %',t;end if;
 if t ? '990009' then raise exception 'Archived table in targets';end if;
 if exists(select 1 from jsonb_each_text(t)e where e.value=pg_temp.tbl('OO4')::text) then raise exception 'Unlinked table in targets';end if;
 update public.sales_settings set provider_retry_at=now()+interval '5 minutes' where account_id=current_setting('test.a')::uuid;
 if exists(select 1 from jsonb_array_elements(public.crm_open_orders_targets())x where x->>'accountId'=current_setting('test.a')) then
  raise exception 'Paused account in targets';end if;
 update public.sales_settings set provider_retry_at=now()-interval '1 minute' where account_id=current_setting('test.a')::uuid;
 if not exists(select 1 from jsonb_array_elements(public.crm_open_orders_targets())x where x->>'accountId'=current_setting('test.a')) then
  raise exception 'Expired pause still hides the account';end if;
 raise notice 'PASS: targets';
end $$;

-- Нормальный ответ заменяет набор; повтор — ничего не пишет и не шлёт пульс.
do $$declare n integer;t0 timestamptz:=date_trunc('minute',now())-interval '40 minutes';rows jsonb;s0 bigint;u0 timestamptz;begin
 delete from public.venue_table_orders where venue_id=pg_temp.id('va');
 perform pg_temp.new_tx();s0:=pg_temp.sent();
 rows:=jsonb_build_array(pg_temp.row('OO1',11,t0,3690,1),pg_temp.row('OO2',12,t0+interval '5 minutes',1200.5,4),
  -- Чужое заведение и архивный стол — пропускаются.
  jsonb_build_object('venueId',gen_random_uuid(),'tableId',pg_temp.tbl('OO3'),'orderId',13,'openedAt',t0,'total',1,'guests',1),
  jsonb_build_object('venueId',current_setting('test.va'),'tableId',(select id from public.venue_tables where venue_id=pg_temp.id('va') and code='OO9'),'orderId',14,'openedAt',t0,'total',1,'guests',1));
 n:=pg_temp.save(rows,true);
 if n<>2 or pg_temp.orders()<>2 then raise exception 'First save: changed=%, rows=%',n,pg_temp.orders();end if;
 if pg_temp.sent()<>s0+1 then raise exception 'First save sent no pulse';end if;
 select updated_at into u0 from public.venue_table_orders where venue_id=pg_temp.id('va') and order_id=11;
 perform pg_temp.new_tx();s0:=pg_temp.sent();
 n:=pg_temp.save(rows,true);
 if n<>0 then raise exception 'Same set changed % rows',n;end if;
 if pg_temp.sent()<>s0 then raise exception 'Same set sent a pulse';end if;
 if (select updated_at from public.venue_table_orders where venue_id=pg_temp.id('va') and order_id=11)<>u0 then raise exception 'Same set rewrote a row';end if;
 -- Изменилась сумма одного, второй закрыли, открыли третий.
 perform pg_temp.new_tx();
 n:=pg_temp.save(jsonb_build_array(pg_temp.row('OO1',11,t0,4100,2),pg_temp.row('OO3',15,t0+interval '20 minutes',0,0)),true);
 if n<>3 then raise exception 'Replace changed % (expected 3)',n;end if;
 if (select total from public.venue_table_orders where venue_id=pg_temp.id('va') and table_id=pg_temp.tbl('OO1'))<>4100
  or exists(select 1 from public.venue_table_orders where venue_id=pg_temp.id('va') and table_id=pg_temp.tbl('OO2')) then
  raise exception 'Replace result wrong';end if;
 if pg_temp.sent()<1 then raise exception 'Replace sent no pulse';end if;
 raise notice 'PASS: save ok replaces the set, the same set writes nothing';
end $$;

-- Сбой: строки остаются, начало сбоя ставится один раз; нормальный ответ его снимает.
-- Состояние опроса — в private (у postgres прав нет): читаем через crm_hall_day.
create function pg_temp.down() returns text language plpgsql as $f$
declare x text;begin
 perform pg_temp.as_user(current_setting('test.u'));
 x:=public.crm_hall_day(pg_temp.id('va'),null)->>'ordersDownSince';
 return x;
end $f$;
do $$declare n integer;d0 text;s0 bigint;begin
 perform pg_temp.new_tx();s0:=pg_temp.sent();
 n:=pg_temp.save('[]',false);
 if n<>0 or pg_temp.orders()<>2 then raise exception 'Failed save touched rows: changed=%, rows=%',n,pg_temp.orders();end if;
 d0:=pg_temp.down();
 if d0 is null then raise exception 'down_since not set';end if;
 if pg_temp.sent()<>s0+1 then raise exception 'Outage start sent no pulse';end if;
 -- Повторный сбой: пульса нет, начало сбоя то же.
 perform pg_temp.new_tx();s0:=pg_temp.sent();
 perform pg_temp.save(null,false);
 if pg_temp.down() is distinct from d0 then raise exception 'down_since moved on a repeated failure';end if;
 if pg_temp.sent()<>s0 then raise exception 'Repeated failure sent a pulse';end if;
 -- Пустой нормальный ответ (ему поверили) — столы свободны, сбоя нет, пульс.
 perform pg_temp.new_tx();s0:=pg_temp.sent();
 n:=pg_temp.save('[]',true);
 if n<>2 or pg_temp.orders()<>0 then raise exception 'Empty trusted answer: changed=%, rows=%',n,pg_temp.orders();end if;
 if pg_temp.down() is not null then raise exception 'down_since not cleared';end if;
 if pg_temp.sent()<>s0+1 then raise exception 'Outage end sent no pulse';end if;
 raise notice 'PASS: failed save keeps rows and marks the outage';
end $$;


-- Два заказа на одном столе с одним временем открытия — суммы и гости складываются.
do $$declare t0 timestamptz:=date_trunc('minute',now())-interval '20 minutes';n integer;begin
 perform pg_temp.save('[]',true);
 n:=pg_temp.save(jsonb_build_array(pg_temp.row('OO1',31,t0,1000,2),pg_temp.row('OO1',32,t0,500,1)),true);
 if n<>1 or pg_temp.orders()<>1 then raise exception 'Same-second orders: changed=%, rows=%',n,pg_temp.orders();end if;
 if (select total from public.venue_table_orders where venue_id=pg_temp.id('va'))<>1500
  or (select guests from public.venue_table_orders where venue_id=pg_temp.id('va'))<>3 then
  raise exception 'Same-second orders not summed';end if;
 raise notice 'PASS: same-second orders on one table are summed';
end $$;

-- Заказы кассы шлют свой раздел пульса orders, не reservations: «Неделя / Месяц» по ним
-- период не перечитывает.
do $$declare r0 bigint;begin
 select count(*) into r0 from realtime.messages where topic='station:pulse:'||current_setting('test.va') and event='pulse' and payload->>'s'='reservations';
 perform pg_temp.new_tx();
 perform pg_temp.save(jsonb_build_array(pg_temp.row('OO2',41,date_trunc('minute',now())-interval '5 minutes',700,2)),true);
 if pg_temp.sent()<1 then raise exception 'Order change sent no orders pulse';end if;
 if (select count(*) from realtime.messages where topic='station:pulse:'||current_setting('test.va') and event='pulse' and payload->>'s'='reservations')<>r0 then
  raise exception 'Order change sent a reservations pulse';end if;
 raise notice 'PASS: order changes pulse the orders section only';
end $$;

-- Заведение выбыло из опроса: пауза после 429 строки не трогает, выключенное подключение —
-- снимает заказы и состояние (иначе «Занят по кассе» навсегда).
do $$declare x jsonb;begin
 perform pg_temp.save('[]',false);
 update public.sales_settings set provider_retry_at=now()+interval '5 minutes' where account_id=pg_temp.id('a');
 perform public.crm_open_orders_targets();
 if pg_temp.orders()<>1 then raise exception 'Paused account lost its orders';end if;
 update public.integration_connections set status='disabled' where account_id=pg_temp.id('a') and provider='quickresto';
 perform pg_temp.new_tx();
 perform public.crm_open_orders_targets();
 if pg_temp.orders()<>0 then raise exception 'Venue out of the poll kept % orders',pg_temp.orders();end if;
 if pg_temp.down() is not null then raise exception 'Venue out of the poll kept its outage mark';end if;
 if pg_temp.sent()<1 then raise exception 'Clearing orders sent no pulse';end if;
 update public.integration_connections set status='active' where account_id=pg_temp.id('a') and provider='quickresto';
 update public.sales_settings set provider_retry_at=null where account_id=pg_temp.id('a');
 raise notice 'PASS: a venue out of the poll loses its orders, a paused one keeps them';
end $$;

-- Видимость и crm_hall_day.
do $$declare t0 timestamptz:=date_trunc('minute',now())-interval '30 minutes';x jsonb;c bigint;today date;begin
 perform pg_temp.save(jsonb_build_array(pg_temp.row('OO1',21,t0,3690,1)),true);
 perform pg_temp.save('[]',false);
 perform pg_temp.as_user(current_setting('test.u'));
 x:=public.crm_hall_day(pg_temp.id('va'),null);
 if jsonb_array_length(x->'openOrders')<>1 or x->'openOrders'->0->>'tableId'<>pg_temp.tbl('OO1')::text
  or (x->'openOrders'->0->>'total')::numeric<>3690 or (x->'openOrders'->0->>'guests')::integer<>1 or x->'openOrders'->0->>'waiter'<>'Лена' then
  raise exception 'crm_hall_day openOrders wrong: %',x->'openOrders';end if;
 if x->>'ordersDownSince' is null then raise exception 'crm_hall_day ordersDownSince missing';end if;
 today:=(x->>'businessDate')::date;
 x:=public.crm_hall_day(pg_temp.id('va'),today+1);
 if x->'openOrders'<>'[]'::jsonb or x->'ordersDownSince'<>'null'::jsonb then raise exception 'Other day shows orders: %',x->'openOrders';end if;
 -- Владелец видит строки, сотрудник без «Резервов» — нет.
 perform set_config('role','authenticated',true);
 select count(*) into c from public.venue_table_orders where venue_id=pg_temp.id('va');
 if c<>1 then raise exception 'Owner sees % rows',c;end if;
 perform pg_temp.as_user(current_setting('test.m'));
 select count(*) into c from public.venue_table_orders where venue_id=pg_temp.id('va');
 perform set_config('role','postgres',true);
 if c<>0 then raise exception 'User without crm.view_reservations sees % rows',c;end if;
 raise notice 'PASS: visibility and crm_hall_day';
end $$;

rollback;
