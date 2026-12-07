-- 505. «Резервы»: стол по кассе — обычная посадка (часть 6; дизайн
-- 2026-12-03-hall-cashier-seating-design.md, §2).
--
-- Пока посадку по кассе никто не менял, в базе её нет. Первое сохранение —
-- crm_hall_cash_seat: обычная посадка без резерва (через crm_reservation_command), приход —
-- открытие чека, и связь «посадка — чек» (private.crm_reservation_orders). Чек узнаётся по
-- столу и времени открытия.
--
-- Пересозданы: public.crm_hall_day (тело 504 + openOrders[].reservationId и
-- reservations[].fromCash), public.crm_hall_alerts (тело 499: записанный чек не предлагается).
--
-- Прод: под supabase_admin, файл целиком в одной транзакции, затем строка в реестр:
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 505_hall_cash_seating.sql
--   insert into supabase_migrations.schema_migrations(version,name) values('505','hall_cash_seating');
-- Сначала миграция, потом приложение: прежнее приложение новых полей не читает.

set local lock_timeout='5s';

create table private.crm_reservation_orders(
 account_id uuid not null,
 venue_id uuid not null,
 reservation_id uuid not null references public.reservations(id) on delete cascade,
 table_id uuid not null,
 opened_at timestamptz not null,
 primary key(venue_id,opened_at,table_id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,table_id) references public.venue_tables(account_id,id) on delete cascade
);
create index crm_reservation_orders_reservation on private.crm_reservation_orders(reservation_id);
create index crm_reservation_orders_venue on private.crm_reservation_orders(account_id,venue_id);
create index crm_reservation_orders_table on private.crm_reservation_orders(account_id,table_id);
alter table private.crm_reservation_orders enable row level security;
revoke all on table private.crm_reservation_orders from public,anon,authenticated,service_role;

create function public.crm_hall_cash_seat(p_venue uuid,p_request uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare i jsonb:=coalesce(p_input,'{}');a uuid;prior private.crm_reservation_requests;tid uuid;opened timestamptz[];first timestamptz;
 tz text;dsh integer;today date;dur integer;result jsonb;r public.reservations;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 if p_request is null or jsonb_typeof(i)<>'object' or i-array['tableId','openedAt','partySize','durationMin','guest']<>'{}' then
  raise exception 'Проверьте посадку по кассе';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-reservation-request:'||p_request,0));
 -- Повтор (ответ потерялся): посадка уже есть, второй не создаём.
 select * into prior from private.crm_reservation_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from auth.uid() or prior.action<>'walk_in' then
   raise exception 'Запрос уже использован для другого изменения';end if;
  -- Ввод успели поправить — говорим, что записано прежнее (правило 479).
  select * into r from public.reservations where id=(prior.result->>'id')::uuid;
  if found and(r.party_size::text is distinct from i->>'partySize' or r.duration_min::text is distinct from i->>'durationMin'
    or r.guest_id::text is distinct from i#>>'{guest,id}') then
   return prior.result||jsonb_build_object('repeated',true);end if;
  return prior.result;
 end if;
 begin
  tid:=(i->>'tableId')::uuid;
  opened:=array(select distinct e::timestamptz from jsonb_array_elements_text(i->'openedAt')e);
 exception when others then raise exception 'Проверьте посадку по кассе';end;
 if tid is null or coalesce(cardinality(opened),0) not between 1 and 20 then raise exception 'Проверьте посадку по кассе';end if;
 dur:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность резерва');
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 -- Два устройства с одним чеком ждут друг друга здесь.
 perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||tid::text,0));
 if exists(select 1 from private.crm_reservation_orders l join public.reservations lr on lr.id=l.reservation_id
   where l.venue_id=p_venue and l.table_id=tid and l.opened_at=any(opened) and not lr.voided) then
  raise exception 'Этот чек уже записан — обновите зал';end if;
 if(select count(*) from public.venue_table_orders o where o.account_id=a and o.venue_id=p_venue and o.table_id=tid
   and o.opened_at=any(opened) and private.crm_business_date(o.opened_at,tz,dsh)=today)<>cardinality(opened) then
  raise exception 'Чек на кассе уже закрыт. Обновите зал';end if;
 first:=(select min(e) from unnest(opened)e);
 result:=public.crm_reservation_command(p_venue,'walk_in',null,0,p_request,
  jsonb_build_object('partySize',i->'partySize','tableIds',jsonb_build_array(tid))
  ||case when jsonb_typeof(i->'guest')='object' then jsonb_build_object('guest',i->'guest') else '{}' end);
 -- Команда записала посадку «с этой минуты» — переносим на открытие чека.
 update public.reservations set starts_at=first,arrived_at=first,duration_min=dur,business_date=today
  where id=(result->>'id')::uuid returning * into r;
 update public.reservation_tables x set period=p.period
  from(select y.id,tstzrange(b.lo,b.hi) period from public.reservation_tables y
   cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
   where y.reservation_id=r.id and y.released_at is null)p
  where x.id=p.id;
 update public.reservations set deposit=private.crm_reservation_deposit(null,r.id,r.starts_at,r.duration_min) where id=r.id;
 delete from private.crm_reservation_orders l where l.venue_id=p_venue and l.table_id=tid and l.opened_at=any(opened);
 insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
  select a,p_venue,r.id,tid,e from unnest(opened)e;
 update public.audit_logs set details=details
   ||case when jsonb_typeof(details->'after')='object' then jsonb_build_object('after',(details->'after')
     ||jsonb_build_object('starts_at',r.starts_at,'arrived_at',r.arrived_at,'duration_min',r.duration_min)) else '{}' end
   ||jsonb_build_object('fromCash',true,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'))
  where account_id=a and entity_id=r.id and action_code='crm.reservation.seated';
 return result;
end $$;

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
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;d date;hookah jsonb;matches jsonb;begin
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

 -- now — «сейчас» базы: вопрос об опоздании на станции считается по нему, не по часам устройства.
 return jsonb_build_object('hookah',hookah,'matches',matches,'now',now());
end $$;

revoke all on function public.crm_hall_cash_seat(uuid,uuid,jsonb) from public,anon,service_role;
grant execute on function public.crm_hall_cash_seat(uuid,uuid,jsonb) to authenticated;

do $$declare o text:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure);f text;begin
 execute format('alter function public.crm_hall_cash_seat(uuid,uuid,jsonb) owner to %I',o);
 execute format('alter table private.crm_reservation_orders owner to %I',o);
 foreach f in array array['private.crm_hall_access(uuid,text)','private.crm_hall_device_allowed(uuid)','private.crm_reservation_deposit(jsonb,uuid,timestamptz,integer)'] loop
  if not has_function_privilege(o,f,'execute') then raise exception 'Владелец функций резервов (%) не может выполнять %',o,f;end if;
 end loop;
 if not has_table_privilege(o,'public.audit_logs','update') or not has_table_privilege(o,'public.venue_table_orders','select') then
  raise exception 'Владельцу функций резервов (%) не хватает прав на таблицы',o;end if;
 foreach f in array array['public.crm_hall_day(uuid,date)','public.crm_hall_alerts(uuid)','public.crm_hall_cash_seat(uuid,uuid,jsonb)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.crm_reservation_orders','select') then raise exception 'Связи чеков доступны снаружи';end if;
end $$;

notify pgrst,'reload schema';
