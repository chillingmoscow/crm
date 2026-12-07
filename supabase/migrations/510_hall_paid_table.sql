-- 510. «Резервы»: «Стол рассчитан. Закрыть?».
--
-- Стол рассчитан, когда за сидящей сегодня компанией записан чек, ни один её чек на кассе не
-- открыт и на её столах нет ничьего открытого заказа. Пока открыт заказ новее чека с непрочитанной
-- историей, это может быть переезд — не спрашиваем. Стол приложение само не закрывает.
-- «Ещё сидят» — подтверждение вида paid с временем открытия последнего чека: новый чек —
-- новый вопрос.
--
-- Пересозданы: public.crm_hall_day и public.crm_hall_alerts (тела 505),
-- public.crm_hall_alert_ack (тело 485).
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение.

set local lock_timeout='5s';

alter table private.crm_hall_alert_acks
 drop constraint crm_hall_alert_acks_kind_check,
 drop constraint crm_hall_alert_acks_check,
 drop constraint crm_hall_alert_acks_check1;
alter table private.crm_hall_alert_acks
 add constraint crm_hall_alert_acks_kind_check check(kind in('hookah','order_match','paid')),
 add constraint crm_hall_alert_acks_check check((kind in('hookah','paid'))=(order_id is null)),
 add constraint crm_hall_alert_acks_check1 check(kind='order_match' or starts_at is not null);

-- mark — время открытия последнего чека компании.
create function private.crm_hall_paid(p_account uuid,p_venue uuid) returns table(reservation_id uuid,mark timestamptz)
language sql stable security definer set search_path=public,pg_catalog as $$
 select r.id,max(l.opened_at)
 from public.reservations r join private.crm_reservation_orders l on l.reservation_id=r.id
 where r.account_id=p_account and r.venue_id=p_venue and r.state='seated' and not r.voided
  and r.business_date=private.crm_venue_today(p_venue)
  and not exists(select 1 from private.crm_reservation_orders z join public.venue_table_orders o
    on o.venue_id=z.venue_id and o.table_id=z.table_id and o.opened_at=z.opened_at where z.reservation_id=r.id)
  and not exists(select 1 from public.reservation_tables x join public.venue_table_orders o
     on o.venue_id=p_venue and o.table_id=x.table_id
   where x.reservation_id=r.id and x.released_at is null and not exists(select 1 from private.crm_reservation_orders z
     where z.venue_id=o.venue_id and z.table_id=o.table_id and z.opened_at=o.opened_at))
  -- Опрос выключен — заказы и состояние удалены (486): пустота не значит «оплачено».
  and exists(select 1 from private.crm_open_orders_state s where s.venue_id=p_venue and s.ok_at is not null)
 group by r.id
 having not exists(select 1 from private.crm_hall_alert_acks a
   where a.reservation_id=r.id and a.kind='paid' and a.starts_at>=max(l.opened_at))
  -- Заказ новее чека с непрочитанной историей может быть этим же чеком после переезда.
  and not exists(select 1 from private.crm_order_numbers k join public.venue_table_orders o
     on o.venue_id=k.venue_id and o.table_id=k.table_id and o.opened_at=k.opened_at
   where k.venue_id=p_venue and not k.checked and k.opened_at>max(l.opened_at))
$$;
revoke all on function private.crm_hall_paid(uuid,uuid) from public,anon,authenticated,service_role;

-- История дочитана — вопрос мог стать возможным: трогаем строку заказа, чтобы экраны перечитали.
create function private.crm_order_numbers_touch() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 update public.venue_table_orders set updated_at=now()
  where venue_id=new.venue_id and table_id=new.table_id and opened_at=new.opened_at;
 return null;
end $$;
revoke all on function private.crm_order_numbers_touch() from public,anon,authenticated,service_role;
create trigger crm_order_numbers_touch after update of checked on private.crm_order_numbers
 for each row when(new.checked and not old.checked)
 execute function private.crm_order_numbers_touch();

create or replace function public.crm_hall_day(p_venue uuid,p_date date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;dsh integer;d date;details boolean:=public.has_permission('crm.view_guest_details');
 device boolean:=private.crm_hall_device_allowed(p_venue);rows jsonb;carry jsonb;tbls jsonb;halls jsonb;today date;unclosed jsonb;
 orders jsonb:='[]';down timestamptz;paid uuid[]:='{}';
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
 -- 486: открытые заказы Quick Resto («Занят по кассе») и начало сбоя опроса — только
 -- на сегодняшнем экране.
 if d=today then
  select coalesce(jsonb_agg(jsonb_build_object('tableId',o.table_id,'orderId',o.order_id,'openedAt',o.opened_at,
    'total',trim_scale(o.total),'guests',o.guests,'waiter',o.waiter,
    -- 505: чек уже записан в посадку — или открыт при компании, стол которой уже закрыли.
    'reservationId',coalesce(
     (select l.reservation_id from private.crm_reservation_orders l join public.reservations lr on lr.id=l.reservation_id
       where l.venue_id=p_venue and l.table_id=o.table_id and l.opened_at=o.opened_at and not lr.voided),
     (select f.id from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
       where fx.table_id=o.table_id and f.business_date=today and f.state='finished' and not f.voided
        and(fx.released_at is null or o.opened_at<=fx.released_at)
        and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at limit 1))) order by o.opened_at,o.table_id),'[]') into orders
  from public.venue_table_orders o where o.account_id=a and o.venue_id=p_venue;
  -- Опрос давно не приходил (обработчик стоит, пауза после 429) — тоже сбой: с последнего
  -- ответа, которому поверили.
  select coalesce(s.down_since,case when s.ok_at<now()-interval '5 minutes' then s.ok_at end) into down
  from private.crm_open_orders_state s where s.venue_id=p_venue;
 end if;
 -- 510: компании, чьи чеки на кассе все оплачены, — вопрос «Стол рассчитан. Закрыть?».
 if d=today then paid:=array(select p.reservation_id from private.crm_hall_paid(a,p_venue)p);end if;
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
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'autoFinished',rs.auto_finished,'cashResolved',rs.cash_resolved,
   'fromCash',exists(select 1 from private.crm_reservation_orders l where l.reservation_id=rs.id),'channel',rs.channel,
   'paid',rs.id=any(paid),
   'wishes',rs.wishes,'wants',rs.wants,'cars',case when details then to_jsonb(rs.cars) else '[]' end,
   -- «Кальян к приходу» + handed: мастер отметил «Передал(а)» (485) к нынешнему началу резерва —
   -- отметка на карточке стола гаснет; перенос резерва — снова не передан.
   'hookah',case when jsonb_typeof(rs.hookah)='object' then rs.hookah||jsonb_build_object('handed',exists(select 1 from private.crm_hall_alert_acks k
    where k.reservation_id=rs.id and k.kind='hookah' and k.starts_at=rs.starts_at)) end,
   'rulesAck',rs.rules_ack,
   'deposit',rs.deposit-'changedById','createdAt',rs.created_at,
   -- 482: «Условия» мероприятия (без id автора).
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

create or replace function public.crm_hall_alerts(p_venue uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;d date;hookah jsonb;matches jsonb;paid jsonb;begin
 select c.tz into tz from private.crm_hall_clock(p_venue)c;
 d:=private.crm_venue_today(p_venue);
 select coalesce(jsonb_agg(jsonb_build_object(
   'reservationId',r.id,
   'time',to_char(r.starts_at at time zone tz,'HH24:MI'),
   'guest',(select nullif(trim(private.crm_guest_data(g,p_venue)->>'name'),'') from private.crm_guests g where g.id=r.guest_id),
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null),
   'mix',nullif(trim(r.hookah->>'mix'),''))
  order by r.starts_at,r.id),'[]') into hookah
 from public.reservations r
 where r.account_id=a and r.venue_id=p_venue and r.business_date between d-1 and d+1 and r.state='booked' and not r.voided
  and r.hookah->>'prepare'='true'
  and now()>=r.starts_at-interval '15 minutes' and now()<r.starts_at+make_interval(mins=>r.duration_min)
  and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=r.id and k.kind='hookah' and k.starts_at=r.starts_at);

 -- 487: «это резерв?» — пары «заказ на текущем столе резерва — резерв» в окне, без «Нет».
 with pairs as(
  select r.id rid,r.revision,r.starts_at,r.guest_id,o.order_id,o.opened_at,t.code table_code
  from public.reservations r
  join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null
  join public.venue_table_orders o on o.account_id=a and o.venue_id=p_venue and o.table_id=x.table_id
  join public.venue_tables t on t.id=o.table_id
  where r.account_id=a and r.venue_id=p_venue and r.business_date between d-1 and d+1 and r.state='booked' and not r.voided
   and o.opened_at>=r.starts_at-interval '30 minutes' and o.opened_at<r.starts_at+make_interval(mins=>r.duration_min)
   and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=r.id and k.kind='order_match' and k.order_id=o.order_id)
   -- 505: чек, уже записанный в посадку, резерву не предлагается.
   and not exists(select 1 from private.crm_reservation_orders l join public.reservations lr on lr.id=l.reservation_id
     where l.venue_id=p_venue and l.table_id=o.table_id and l.opened_at=o.opened_at and not lr.voided)
   -- 505: чек компании, стол которой уже закрыли, — тоже не резерву (как в crm_hall_day).
   and not exists(select 1 from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
     where fx.table_id=o.table_id and f.id<>r.id and f.business_date=d and f.state='finished' and not f.voided
      and(fx.released_at is null or o.opened_at<=fx.released_at)
      and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at)
   -- 499: за столом уже сидят — заказ, открытый при них (или за 15 минут до отметки), их, а не
   -- резерва. Только сегодняшние: забытые вчерашние посадки подсказку не глушат.
   and not exists(select 1 from public.reservation_tables sx join public.reservations s on s.id=sx.reservation_id
     where sx.table_id=o.table_id and sx.released_at is null and sx.active and s.state='seated' and not s.voided
      and s.business_date=d and o.opened_at>=s.arrived_at-interval '15 minutes')),
 -- Один заказ — ближайшему по началу резерву.
 by_order as(
  select distinct on(order_id) * from pairs
  order by order_id,abs(extract(epoch from opened_at-starts_at)),starts_at,rid),
 -- Одна подсказка на резерв — по самому раннему заказу.
 by_res as(
  select distinct on(rid) * from by_order order by rid,opened_at,order_id)
 select coalesce(jsonb_agg(jsonb_build_object(
   'reservationId',m.rid,
   'revision',m.revision,
   'orderId',m.order_id,
   'guest',nullif(trim(gd->>'name'),''),
   'gender',case lower(trim(gd->>'gender')) when 'мужской' then 'male' when 'женский' then 'female' end,
   'time',to_char(m.starts_at at time zone tz,'HH24:MI'),
   'startsAt',m.starts_at,
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=m.rid and x.released_at is null),
   'tableCode',m.table_code)
  order by m.opened_at,m.rid),'[]') into matches
 from by_res m
 left join lateral(select private.crm_guest_data(g,p_venue) gd from private.crm_guests g where g.id=m.guest_id) g on true;

 -- 510: «стол рассчитан».
 select coalesce(jsonb_agg(jsonb_build_object(
   'reservationId',r.id,
   'revision',r.revision,
   'guest',(select nullif(trim(private.crm_guest_data(g,p_venue)->>'name'),'') from private.crm_guests g where g.id=r.guest_id),
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null))
  order by r.arrived_at,r.id),'[]') into paid
 from private.crm_hall_paid(a,p_venue)p join public.reservations r on r.id=p.reservation_id;

 -- now — «сейчас» базы: вопрос об опоздании на станции считается по нему, не по часам устройства.
 return jsonb_build_object('hookah',hookah,'matches',matches,'paid',paid,'now',now());
end $$;

create or replace function public.crm_hall_alert_ack(p_venue uuid,p_reservation uuid,p_kind text,p_order bigint default null) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.manage_reservations');st timestamptz;r record;begin
 if p_kind is null or p_kind not in('hookah','order_match','paid') or (p_kind in('hookah','paid'))<>(p_order is null) then
  raise exception 'Неизвестное напоминание';end if;
 select starts_at,state,voided,hookah into r from public.reservations where id=p_reservation and account_id=a and venue_id=p_venue;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 st:=r.starts_at;
 -- Устаревшая вкладка: резерв отменили или кальян выключили — отметке не к чему относиться.
 if r.state='cancelled' or r.voided then raise exception 'Резерв отменён. Обновите зал';end if;
 if p_kind='hookah' and coalesce(r.hookah->>'prepare','')<>'true' then raise exception 'В резерве нет кальяна к приходу. Обновите зал';end if;
 if p_kind='paid' then
  if r.state<>'seated' then raise exception 'Стол уже закрыт. Обновите зал';end if;
  select max(l.opened_at) into st from private.crm_reservation_orders l where l.reservation_id=p_reservation;
  if st is null then raise exception 'За столом нет чека. Обновите зал';end if;
 end if;
 -- Повтор на то же начало — без изменений; после переноса (или нового чека) — новое подтверждение.
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id,starts_at,acked_by)
  values(a,p_venue,p_reservation,p_kind,p_order,case when p_kind<>'order_match' then st end,auth.uid())
  on conflict(reservation_id,kind,coalesce(order_id,0)) do update
   set starts_at=excluded.starts_at,acked_by=excluded.acked_by,acked_at=now()
   where crm_hall_alert_acks.starts_at is distinct from excluded.starts_at;
 perform private.station_pulse_send(p_venue,'reservations');
end $$;

do $$declare o text:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure);f text;begin
 execute format('alter function private.crm_hall_paid(uuid,uuid) owner to %I',o);
 execute format('alter function private.crm_order_numbers_touch() owner to %I',o);
 foreach f in array array['public.crm_hall_day(uuid,date)','public.crm_hall_alerts(uuid)','public.crm_hall_alert_ack(uuid,uuid,text,bigint)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
 if has_function_privilege('authenticated','private.crm_hall_paid(uuid,uuid)','execute') then raise exception 'crm_hall_paid открыта снаружи';end if;
 if not has_table_privilege(o,'private.crm_order_numbers','select') or not has_table_privilege(o,'public.venue_table_orders','update') then
  raise exception 'Владельцу функций резервов (%) не хватает прав на таблицы',o;end if;
end $$;

notify pgrst,'reload schema';
