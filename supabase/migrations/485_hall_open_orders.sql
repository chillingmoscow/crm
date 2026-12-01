-- 485. Открытые заказы Quick Resto на столах «Резервов»: «Занят по кассе · 3 690 ₽ · 1 гость
-- · с 17:42». crm_hall_day — тело из 481 (+ openOrders, ordersDownSince, hookah.handed из
-- private.crm_hall_alert_acks 484 — применять после 484); остальное новое.
--
-- Источник — публичный API Quick Resto `list?moduleName=front.openorders`. Опрашивает его
-- фоновый обработчик /api/cron/sales-shifts отдельным шагом каждого минутного тика (не полосой
-- ротации; src/lib/hall/open-orders-sync.ts): список заведений и столов —
-- public.crm_open_orders_targets(), итог опроса — public.crm_open_orders_save().
--
-- Сбой не освобождает столы. Ответ, которому не верим (медленный, пустой после долгого
-- ожидания, непонятный, ошибка сети), сохраняется как p_ok=false: строки заказов не трогаются,
-- у заведения отмечается начало сбоя (down_since); экран через 3 минуты сбоя пишет «касса не
-- отвечает с HH:MM». Стол освобождается только нормальным ответом, где его заказа нет.
--
-- Заказ — строка public.venue_table_orders. Ключ — (заведение, стол, время открытия): `id`
-- Quick Resto у разных API разный, поэтому order_id хранится для справки (и как ключ
-- подтверждений станции у того же API), но заказ узнаётся по столу и времени открытия.
-- Заказ без стола (с собой), на удалённом в Quick Resto столе, на столе без связи с Quick
-- Resto или на архивном столе сюда не попадает. Повтор того же набора ничего не пишет: ни
-- строк, ни живых событий.
--
-- Живое обновление: таблица в публикации supabase_realtime (экран «Резервов» подписан на
-- свои строки, RLS режет чужие) и пульс своего раздела orders (раздел добавлен к 477 здесь) —
-- удаление строки Realtime по фильтру не присылает, его доносит пульс. Начало и конец сбоя —
-- тоже пульсом. Раздел отдельный, а не reservations: «Неделя / Месяц» перечитывает период по
-- пульсу резервов, и пульсы кассы (до двух в минуту) не должны его дёргать.
--
-- Прод: под supabase_admin (владелец crm_hall_day и private.station_pulse_send):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 485_hall_open_orders.sql

create table public.venue_table_orders (
 account_id uuid not null,
 venue_id uuid not null,
 table_id uuid not null,
 -- `id` заказа в front.openorders — для справки; между API Quick Resto он не совпадает.
 order_id bigint not null,
 opened_at timestamptz not null,
 -- Неоплаченный остаток заказа (tableOrderTotalMinusPayment), ₽.
 total numeric(12,2) not null default 0,
 guests integer not null default 0 check(guests between 0 and 500),
 waiter text check(length(waiter)<=120),
 updated_at timestamptz not null default now(),
 primary key(venue_id,table_id,opened_at),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,table_id) references public.venue_tables(account_id,id) on delete cascade
);
-- Композитные FK — композитные индексы (каскад при удалении стола и заведения).
create index venue_table_orders_table on public.venue_table_orders(account_id,table_id);
create index venue_table_orders_venue on public.venue_table_orders(account_id,venue_id);

alter table public.venue_table_orders enable row level security;
revoke all on table public.venue_table_orders from public,anon,authenticated;
-- Пишет только база (crm_open_orders_save); пользователю — только чтение.
grant select on table public.venue_table_orders to authenticated;
create policy venue_table_orders_select on public.venue_table_orders for select to authenticated using(
 account_id=(select public.get_active_account_id())
 and(select public.has_venue_permission(venue_id,'crm.view_reservations')));

-- Последний опрос заведения: ok_at — последний ответ, которому поверили; down_since — с
-- какого момента ответы не принимаются (null — касса отвечает).
create table private.crm_open_orders_state (
 venue_id uuid primary key references public.venues(id) on delete cascade,
 account_id uuid not null,
 ok_at timestamptz,
 down_since timestamptz
);
alter table private.crm_open_orders_state enable row level security;
revoke all on table private.crm_open_orders_state from public,anon,authenticated;

-- Раздел пульса orders: тело private.station_pulse_send из 477 (+ 'orders'). Другие
-- миграции функцию не пересоздают.
create or replace function private.station_pulse_send(p_venue uuid, p_section text) returns void
 language plpgsql security definer set search_path = public, pg_catalog as $$
declare k text;begin
 if p_section not in ('reservations','tasks','marks','attendance','shifts','payouts','sales','orders') then
  raise exception 'Неизвестный раздел пульса: %', p_section;
 end if;
 if p_venue is null then return;end if;
 k := 'app.pulse_' || p_section || '_v' || replace(p_venue::text, '-', '');
 if current_setting(k, true) = '1' then return;end if;
 perform set_config(k, '1', true);
 perform realtime.send(jsonb_build_object('s', p_section), 'pulse', 'station:pulse:' || p_venue, true);
end $$;
revoke all on function private.station_pulse_send(uuid, text) from public, anon, authenticated, service_role;

-- Пульс раздела orders при любой правке заказов (функция триггера — из 477).
drop trigger if exists station_pulse_ins on public.venue_table_orders;
drop trigger if exists station_pulse_upd on public.venue_table_orders;
drop trigger if exists station_pulse_del on public.venue_table_orders;
create trigger station_pulse_ins after insert on public.venue_table_orders referencing new table as pulse_new
 for each statement execute function private.station_pulse_bump('orders');
create trigger station_pulse_upd after update on public.venue_table_orders referencing old table as pulse_old new table as pulse_new
 for each statement execute function private.station_pulse_bump('orders');
create trigger station_pulse_del after delete on public.venue_table_orders referencing old table as pulse_old
 for each statement execute function private.station_pulse_bump('orders');

-- Живое обновление «Резервов»: экран подписан на заказы своего заведения.
do $$begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime')
   and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='venue_table_orders') then
  alter publication supabase_realtime add table public.venue_table_orders;
 end if;
end $$;

-- Заведение в опросе (без учёта паузы после 429): живое, подключение Quick Resto действует,
-- есть живой стол со связью.
create or replace function private.crm_open_orders_polled(p_venue uuid) returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from public.venues v where v.id=p_venue and v.archived_at is null
  and exists(select 1 from public.integration_connections c where c.account_id=v.account_id and c.provider='quickresto' and c.status='active')
  and exists(select 1 from public.venue_tables t where t.account_id=v.account_id and t.venue_id=v.id and t.archived_at is null and t.quickresto_table_id is not null))
$$;
revoke all on function private.crm_open_orders_polled(uuid) from public,anon,authenticated,service_role;

-- Кого опрашивать: аккаунты с действующим подключением Quick Resto без паузы после 429
-- (sales_settings.provider_retry_at), их живые заведения со связанными живыми столами.
-- [{accountId, venues: [{venueId, tables: {"<id стола Quick Resto>": "<id стола>"}}]}]
-- Заведение, которое выбыло из опроса насовсем (подключение выключено, заведение в архиве,
-- ни одного связанного стола), теряет свои заказы и состояние опроса — иначе его столы
-- навсегда остались бы «Занят по кассе». Пауза после 429 заведение не выбывшим не делает.
create or replace function public.crm_open_orders_targets() returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare r jsonb;begin
 delete from public.venue_table_orders o where not private.crm_open_orders_polled(o.venue_id);
 delete from private.crm_open_orders_state s where not private.crm_open_orders_polled(s.venue_id);
 select coalesce(jsonb_agg(jsonb_build_object('accountId',x.account_id,'venues',x.venues) order by x.account_id),'[]') into r
 from(
  select v.account_id,jsonb_agg(jsonb_build_object('venueId',v.id,'tables',tb.tables) order by v.id) venues
  from public.venues v
  cross join lateral(
   select jsonb_object_agg(t.quickresto_table_id::text,t.id) tables from public.venue_tables t
   where t.account_id=v.account_id and t.venue_id=v.id and t.archived_at is null and t.quickresto_table_id is not null) tb
  where tb.tables is not null and private.crm_open_orders_polled(v.id)
   and not exists(select 1 from public.sales_settings s where s.account_id=v.account_id and s.provider_retry_at>now())
  group by v.account_id) x;
 return r;
end $$;

-- Итог опроса аккаунта. p_ok — ответу верим: заказы этих заведений становятся ровно p_rows
-- ([{venueId, tableId, orderId, openedAt, total, guests, waiter}]; пишутся только новые и
-- изменившиеся, пропавшие удаляются; строки чужих заведений и столов, архивных столов —
-- пропускаются), сбой снимается. not p_ok — строки не трогаются, отмечается начало сбоя.
-- Ответ {changed} — сколько строк заказов добавлено, изменено и удалено.
create or replace function public.crm_open_orders_save(p_account uuid,p_venues uuid[],p_rows jsonb,p_ok boolean) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare vs uuid[];n integer:=0;v uuid;begin
 if p_account is null or p_ok is null then raise exception 'Не указан аккаунт или итог опроса';end if;
 select coalesce(array_agg(x.id order by x.id),'{}') into vs from public.venues x
  where x.account_id=p_account and x.id=any(coalesce(p_venues,'{}'::uuid[]));
 if cardinality(vs)=0 then return jsonb_build_object('changed',0);end if;
 -- Два опроса одного аккаунта (наложившиеся тики) пишут по очереди.
 perform pg_advisory_xact_lock(hashtextextended('crm_open_orders:'||p_account::text,0));
 if not p_ok then
  -- Начало сбоя — пульс: экран узнаёт о нём без опроса.
  for v in select u from unnest(vs)u where not exists(
    select 1 from private.crm_open_orders_state s where s.venue_id=u and s.down_since is not null) loop
   perform private.station_pulse_send(v,'orders');
  end loop;
  insert into private.crm_open_orders_state(venue_id,account_id,ok_at,down_since)
   select u,p_account,null,now() from unnest(vs)u
  on conflict(venue_id) do update set down_since=coalesce(crm_open_orders_state.down_since,now()),account_id=excluded.account_id;
  return jsonb_build_object('changed',0);
 end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'Заказы — массив';end if;
 with src as(
  -- Два заказа на одном столе с одним временем открытия — один заказ экрана: суммы и гости
  -- складываются, а не теряются.
  select t.account_id,t.venue_id,t.id table_id,max(r."orderId") order_id,r."openedAt" opened_at,
   round(greatest(least(sum(coalesce(r.total,0)),9999999999),-9999999999),2) total,
   greatest(0,least(sum(coalesce(r.guests,0)),500))::integer guests,
   left(min(nullif(trim(r.waiter),'')),120) waiter
  from jsonb_to_recordset(p_rows) r("venueId" uuid,"tableId" uuid,"orderId" bigint,"openedAt" timestamptz,total numeric,guests integer,waiter text)
  join public.venue_tables t on t.id=r."tableId" and t.venue_id=r."venueId" and t.account_id=p_account and t.archived_at is null
  where r."venueId"=any(vs) and r."orderId" is not null and r."openedAt" is not null
  group by t.account_id,t.venue_id,t.id,r."openedAt"
 ),del as(
  delete from public.venue_table_orders o where o.account_id=p_account and o.venue_id=any(vs)
   and not exists(select 1 from src s where s.venue_id=o.venue_id and s.table_id=o.table_id and s.opened_at=o.opened_at)
  returning 1
 ),ins as(
  insert into public.venue_table_orders as o(account_id,venue_id,table_id,order_id,opened_at,total,guests,waiter)
  select account_id,venue_id,table_id,order_id,opened_at,total,guests,waiter from src
  on conflict(venue_id,table_id,opened_at) do update set order_id=excluded.order_id,total=excluded.total,guests=excluded.guests,
   waiter=excluded.waiter,account_id=excluded.account_id,updated_at=now()
  where(o.order_id,o.total,o.guests,o.waiter,o.account_id) is distinct from(excluded.order_id,excluded.total,excluded.guests,excluded.waiter,excluded.account_id)
  returning 1
 )
 select(select count(*) from del)+(select count(*) from ins) into n;
 -- Конец сбоя — пульс (пометка «касса не отвечает» уходит с экрана).
 for v in select s.venue_id from private.crm_open_orders_state s where s.venue_id=any(vs) and s.down_since is not null loop
  perform private.station_pulse_send(v,'orders');
 end loop;
 insert into private.crm_open_orders_state(venue_id,account_id,ok_at,down_since)
  select u,p_account,now(),null from unnest(vs)u
 on conflict(venue_id) do update set ok_at=now(),down_since=null,account_id=excluded.account_id;
 return jsonb_build_object('changed',n);
end $$;

revoke all on function public.crm_open_orders_targets() from public,anon,authenticated;
revoke all on function public.crm_open_orders_save(uuid,uuid[],jsonb,boolean) from public,anon,authenticated;
grant execute on function public.crm_open_orders_targets() to service_role;
grant execute on function public.crm_open_orders_save(uuid,uuid[],jsonb,boolean) to service_role;

create or replace function public.crm_hall_day(p_venue uuid,p_date date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;dsh integer;d date;details boolean:=public.has_permission('crm.view_guest_details');
 device boolean:=private.crm_hall_device_allowed(p_venue);rows jsonb;carry jsonb;tbls jsonb;halls jsonb;today date;unclosed jsonb;
 orders jsonb:='[]';down timestamptz;
 can_manage boolean:=public.has_permission('crm.manage_reservations');can_cancel boolean:=public.has_permission('crm.cancel_reservation');begin
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 d:=coalesce(p_date,today);
 -- Незакрытое с прошлых дней — строка на сегодняшнем экране: брони «ждём» за 7 рабочих
 -- дней (закрыть — право отмены) и гости, которые ещё сидят с любого прошлого дня
 -- (crm_hall_open_seats; закрыть стол — право менять брони). Только тем, кто может их
 -- закрыть; переход — на самый ранний такой день.
 if d=today and device and(can_manage or can_cancel) then
  select case when count(*)>0 then jsonb_build_object('count',count(*),'firstDate',min(r.business_date)) end into unclosed
  from public.reservations r where r.account_id=a and r.venue_id=p_venue and r.business_date<d and not r.voided
   and((r.state='booked' and can_cancel and r.business_date>=d-7)
    or(can_manage and r.id in(select o.reservation_id from private.crm_hall_open_seats(a,p_venue)o)));
 end if;
 -- 485: открытые заказы Quick Resto («Занят по кассе») и начало сбоя опроса — только
 -- на сегодняшнем экране.
 if d=today then
  select coalesce(jsonb_agg(jsonb_build_object('tableId',o.table_id,'orderId',o.order_id,'openedAt',o.opened_at,
    'total',trim_scale(o.total),'guests',o.guests,'waiter',o.waiter) order by o.opened_at,o.table_id),'[]') into orders
  from public.venue_table_orders o where o.account_id=a and o.venue_id=p_venue;
  -- Опрос давно не приходил (обработчик стоит, пауза после 429) — тоже сбой: с последнего
  -- ответа, которому поверили.
  select coalesce(s.down_since,case when s.ok_at<now()-interval '5 minutes' then s.ok_at end) into down
  from private.crm_open_orders_state s where s.venue_id=p_venue;
 end if;
 -- Брони дня (carry=false) и, на сегодняшнем экране, гости прошлых дней, которые ещё
 -- сидят (carry=true, crm_hall_open_seats, без ограничения давности): их стол занят и
 -- сегодня. Отдаются отдельным массивом carryOver — в брони дня они не входят.
 with rs as(
  select r.*,false carry from public.reservations r where r.account_id=a and r.venue_id=p_venue and r.business_date=d and not r.voided
  union all
  select r.*,true from public.reservations r where d=today and r.account_id=a and r.venue_id=p_venue and r.business_date<d
   and r.id in(select o.reservation_id from private.crm_hall_open_seats(a,p_venue)o)
 ),tabs as(
  -- Текущие столы брони: строки, закрытые пересадкой, — история, не стол гостей.
  -- stints — занятость столов, как её держит ограничение базы (сидят — с прихода,
  -- ушли — до ухода, прежний стол — до пересадки): клиент проверяет столы по ним.
  -- Текущий стол — по тому же правилу (crm_hall_table_bounds); сидящие держат его и
  -- после конца брони — до «сейчас» (как «ещё занят», crm_hall_occupied), такой отрезок
  -- помечен overstay: клиент не выводит его из своих часов. tableSince — с какого
  -- момента бронь держит каждый текущий стол (и с пустым периодом): «Изменить»
  -- считает оставшиеся столы от него, как база (crm_hall_table_periods).
  select x.reservation_id,
   coalesce(jsonb_agg(x.table_id order by t.sort_order,t.code)filter(where x.released_at is null),'[]') ids,
   coalesce(jsonb_object_agg(x.table_id,x.since)filter(where x.released_at is null),'{}') since,
   coalesce(jsonb_agg(jsonb_build_object('tableId',x.table_id,'from',s.lo,'to',s.hi,'current',x.released_at is null,'overstay',s.overstay) order by s.lo)
    filter(where x.active and(s.lo<s.hi or s.overstay)),'[]') stints
  from public.reservation_tables x join public.venue_tables t on t.id=x.table_id join rs on rs.id=x.reservation_id
  cross join lateral private.crm_hall_table_bounds(rs.state,rs.starts_at,rs.duration_min,rs.arrived_at,rs.finished_at,x.since)b
  cross join lateral(select x.released_at is null and rs.state='seated' and b.hi<=now() overstay)o
  cross join lateral(select case when x.released_at is null then b.lo else lower(x.period) end lo,
   case when x.released_at is not null then upper(x.period) when o.overstay then now() else b.hi end hi,o.overstay)s
  group by x.reservation_id
 ),gs as(
  select g.id,g.phone_key,g.face_id,g.cars,g.rules_ack_at,private.crm_guest_data(g,p_venue) data from private.crm_guests g
  where g.account_id=a and g.id in(select guest_id from rs)
 ),st as(
  select * from private.crm_guest_stats_many(a,array(select distinct guest_id from rs where guest_id is not null))
 ),fav as(
  select * from private.crm_guest_fav_tables(a,p_venue,array(select distinct guest_id from rs where guest_id is not null))
 )
 select coalesce(jsonb_agg(o.j order by o.s,o.id)filter(where not o.carry),'[]'),coalesce(jsonb_agg(o.j order by o.s,o.id)filter(where o.carry),'[]') into rows,carry
 from(select rs.carry,rs.starts_at s,rs.id,jsonb_build_object(
   'id',rs.id,'revision',rs.revision,'tableIds',coalesce(tabs.ids,'[]'),'stints',coalesce(tabs.stints,'[]'),'tableSince',coalesce(tabs.since,'{}'),'guestId',rs.guest_id,'startsAt',rs.starts_at,'durationMin',rs.duration_min,
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'autoFinished',rs.auto_finished,'channel',rs.channel,
   'wishes',rs.wishes,'wants',rs.wants,'cars',case when details then to_jsonb(rs.cars) else '[]' end,
   -- «Кальян к приходу» + handed: мастер отметил «Передал(а)» (484) к нынешнему началу резерва —
   -- отметка на карточке стола гаснет; перенос резерва — снова не передан.
   'hookah',case when jsonb_typeof(rs.hookah)='object' then rs.hookah||jsonb_build_object('handed',exists(select 1 from private.crm_hall_alert_acks k
    where k.reservation_id=rs.id and k.kind='hookah' and k.starts_at=rs.starts_at)) end,
   'rulesAck',rs.rules_ack,
   'deposit',rs.deposit-'changedById','createdAt',rs.created_at,
   -- 481: «Условия» мероприятия (без id автора).
   'eventTerms',rs.event_terms-'changedById',
   -- Пропуск на парковку: в резерве записан автомобиль (сами номера — с правом на
   -- подробности); отметка «Пропуск заказан» — кто и когда.
   'needsPass',cardinality(rs.cars)>0,
   'pass',case when rs.pass_ordered_at is not null then jsonb_build_object('orderedAt',rs.pass_ordered_at,
    'by',(select coalesce(nullif(trim(concat_ws(' ',p.first_name,p.last_name)),''),'Пользователь') from public.profiles p where p.id=rs.pass_ordered_by)) end,
   'guest',case when gs.id is not null then jsonb_build_object(
    'id',gs.id,'name',coalesce(nullif(trim(gs.data->>'name'),''),'без имени'),
    'phone',case when details and gs.phone_key is not null then '+7'||gs.phone_key end,
    'flags',jsonb_build_object('regular',coalesce((gs.data->>'regular')::boolean,false),'faceId',gs.face_id,
     'birthdayToday',coalesce((gs.data->>'day')::integer=extract(day from d)::integer and(gs.data->>'month')::integer=extract(month from d)::integer,false),
     'rulesAck',gs.rules_ack_at is not null),
    'stats',coalesce(st.stats,'{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'),
    'note',case when details then nullif(trim(gs.data->>'note'),'') end,
    -- Анкета по группам (характер, увлечения, напитки, перемещения) — метки «Что важно знать».
    'prefs',case when details then(select coalesce(jsonb_agg(jsonb_build_object('kind',q.k,'values',q.vals) order by q.src),'[]') from(
      select p.src,p.k,jsonb_agg(trim(p.v) order by p.o) vals from(
       select 1 src,'personality' k,e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(gs.data->'personality')='array' then gs.data->'personality' else '[]' end)with ordinality e(v,o)
       union all select 2,'hobbies',e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(gs.data->'hobbies')='array' then gs.data->'hobbies' else '[]' end)with ordinality e(v,o)
       union all select 3,'alcohol',1,gs.data->>'alcohol' union all select 4,'mobility',1,gs.data->>'mobility')p
      where nullif(trim(p.v),'') is not null group by p.src,p.k)q) else '[]' end,
    'group',gs.data->>'groupTitle','discount',gs.data->'discountPercent',
    'favTables',coalesce(fav.ids,'[]'),
    'cars',case when details then to_jsonb(gs.cars) else '[]' end) end)
   -- Гость с прошлого дня: его рабочая дата — экран открывает бронь в том дне.
   ||case when rs.carry then jsonb_build_object('businessDate',rs.business_date) else '{}' end j
  from rs left join tabs on tabs.reservation_id=rs.id left join gs on gs.id=rs.guest_id left join st on st.guest_id=rs.guest_id left join fav on fav.guest_id=rs.guest_id)o;
 -- Столы: живые и архивные, на которых есть брони этого дня (и гости с прошлых дней).
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'hallId',t.hall_id,'code',t.code,'name',t.name,'minGuests',t.min_guests,'maxGuests',t.max_guests,
   'comfortGuests',coalesce(t.comfort_guests,t.max_guests),'seatingNote',t.seating_note,'description',t.description,
   'console',t.console,'isVip',t.is_vip,'vipHourPrice',trim_scale(t.vip_hour_price),'sortOrder',t.sort_order,'closedOn',t.closed_on,
   'closedToday',t.closed_on is not distinct from d,'closedReason',case when t.closed_on is not distinct from d then t.closed_reason end,'archived',t.archived_at is not null) order by h.sort_order,h.created_at,t.sort_order,t.code),'[]') into tbls
 from public.venue_tables t join public.venue_halls h on h.id=t.hall_id
 where t.account_id=a and t.venue_id=p_venue and(t.archived_at is null or t.id in(
  select x.table_id from public.reservation_tables x join public.reservations r on r.id=x.reservation_id where r.account_id=a and r.venue_id=p_venue and r.business_date=d and not r.voided)
  or(d=today and t.id in(select o.table_id from private.crm_hall_open_seats(a,p_venue)o)));
 select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'sortOrder',h.sort_order) order by h.sort_order,h.created_at),'[]') into halls from public.venue_halls h where h.venue_id=p_venue;
 return jsonb_build_object('venueId',p_venue,'now',now(),'businessDate',d,'timezone',tz,'dayStartHour',dsh,'halls',halls,'tables',tbls,'reservations',rows,'carryOver',carry,
  'canManage',device and can_manage,'canCancel',device and can_cancel,'canSeeDetails',details,'unclosed',unclosed,
  'openOrders',orders,'ordersDownSince',down);
end $$;
revoke all on function public.crm_hall_day(uuid,date) from public,anon,service_role;
grant execute on function public.crm_hall_day(uuid,date) to authenticated;

-- Проверки: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$declare f text;o name;begin
 foreach f in array array['public.crm_open_orders_targets()','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
    or not has_function_privilege('service_role',f,'execute') then
   raise exception '%: права не применились',f;end if;
 end loop;
 if has_function_privilege('anon','public.crm_hall_day(uuid,date)','execute')
   or not has_function_privilege('authenticated','public.crm_hall_day(uuid,date)','execute') then
  raise exception 'Права на crm_hall_day не применились';end if;
 if not has_table_privilege('authenticated','public.venue_table_orders','select')
   or has_table_privilege('authenticated','public.venue_table_orders','insert')
   or has_table_privilege('authenticated','public.venue_table_orders','update')
   or has_table_privilege('authenticated','public.venue_table_orders','delete')
   or has_table_privilege('anon','public.venue_table_orders','select') then
  raise exception 'Права на venue_table_orders не применились';end if;
 if has_function_privilege('authenticated','private.crm_open_orders_polled(uuid)','execute')
   or has_function_privilege('anon','private.crm_open_orders_polled(uuid)','execute') then
  raise exception 'Внутренняя функция опроса касс доступна пользователям';end if;
 if has_table_privilege('authenticated','private.crm_open_orders_state','select') then
  raise exception 'Состояние опроса касс доступно пользователям';end if;
 -- «Передан ли кальян» (484) crm_hall_day читает от имени своего владельца.
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure;
 if not has_table_privilege(o,'private.crm_hall_alert_acks','select') then
  raise exception 'Владелец crm_hall_day (%) не читает private.crm_hall_alert_acks: применяйте 485 под supabase_admin после 484',o;end if;
 -- Сохранение шлёт пульс от имени своего владельца (у ролей права на функцию пульса сняты).
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)'::regprocedure;
 if not has_function_privilege(o,'private.station_pulse_send(uuid,text)','execute') then
  raise exception 'Владелец crm_open_orders_save (%) не может слать пульс: применяйте 485 под supabase_admin',o;end if;
 if exists(select 1 from pg_publication where pubname='supabase_realtime')
   and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='venue_table_orders') then
  raise exception 'Заказы не попали в публикацию живых изменений';end if;
 if has_function_privilege('authenticated','private.station_pulse_send(uuid,text)','execute')
   or has_function_privilege('anon','private.station_pulse_send(uuid,text)','execute') then
  raise exception 'Функция пульса доступна пользователям';end if;
 if (select count(*) from pg_trigger where tgrelid='public.venue_table_orders'::regclass and tgname in('station_pulse_ins','station_pulse_upd','station_pulse_del'))<>3 then
  raise exception 'Триггеры пульса на venue_table_orders не созданы';end if;
 if exists(select 1 from pg_proc where oid in('public.crm_hall_day(uuid,date)'::regprocedure,'public.crm_open_orders_targets()'::regprocedure,
   'public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)'::regprocedure,'private.crm_open_orders_polled(uuid)'::regprocedure)
   and not coalesce(proconfig @> array['search_path=public, pg_catalog'],false)) then raise exception 'Функции открытых заказов без search_path';end if;
end $$;
