-- «Не используется сегодня» — из «Резервов», а не из карточки заведения.
--
-- Закрыть стол на день — решение смены (хостес, старший), а не настройка заведения
-- (Павел, 29.11.2026). Править столы под RLS может только «Создавать/редактировать
-- заведения» (политика venue_tables_update, 432), поэтому отметка идёт отдельной
-- командой с правом «менять брони» в активном заведении — как остальные действия «Зала».
-- Проверку «сидят гости / есть брони на сегодня» по-прежнему делает триггер
-- venue_tables_guard_bookings.
--
-- Закрывая стол, смена пишет причину своими словами — она видна на
-- карточке стола в «Резервах» и в журнале. Причина хранится вместе с датой закрытия и
-- значима только для неё: на следующий день стол открывается сам, старая причина не
-- показывается.

alter table public.venue_tables add column closed_reason text check(length(closed_reason)<=200);

-- Причина в столах дня — тело 436, плюс 'closedReason'.
create or replace function public.crm_hall_day(p_venue uuid,p_date date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;dsh integer;d date;details boolean:=public.has_permission('crm.view_guest_details');
 device boolean:=private.crm_hall_device_allowed(p_venue);rows jsonb;carry jsonb;tbls jsonb;halls jsonb;today date;unclosed jsonb;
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
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'channel',rs.channel,
   'wishes',rs.wishes,'wants',rs.wants,'cars',case when details then to_jsonb(rs.cars) else '[]' end,'hookah',rs.hookah,'rulesAck',rs.rules_ack,
   'deposit',rs.deposit-'changedById','createdAt',rs.created_at,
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
  'canManage',device and can_manage,'canCancel',device and can_cancel,'canSeeDetails',details,'unclosed',unclosed);
end $$;
revoke all on function public.crm_hall_day(uuid,date) from public,anon,service_role;
grant execute on function public.crm_hall_day(uuid,date) to authenticated;

do $$begin
 if has_function_privilege('anon','public.crm_hall_day(uuid,date)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_day(uuid,date)','execute') then
  raise exception 'Права на crm_hall_day не применились';
 end if;
end $$;


create or replace function public.crm_table_set_closed_today(p_venue uuid,p_table uuid,p_closed boolean,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.manage_reservations');d date:=private.crm_venue_today(p_venue);
 r text:=nullif(btrim(coalesce(p_reason,'')),'');t public.venue_tables;begin
 -- Сначала право, потом устройство (рабочая станция заведения) — как у команд броней.
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Столы закрываются только с рабочей станции заведения';end if;
 if p_closed and r is null then raise exception 'Укажите причину, почему стол не используется';end if;
 if length(r)>200 then raise exception 'Причина — не длиннее 200 символов';end if;
 select * into t from public.venue_tables where id=p_table and venue_id=p_venue and account_id=a and archived_at is null for update;
 if not found then raise exception 'Стол не найден или в архиве';end if;
 -- Ничего не меняется (повторное нажатие, «Отменить» после «Вернуть в работу») — без
 -- записи: changed=false, и сервер не пишет журнал.
 if (p_closed and t.closed_on is not distinct from d and t.closed_reason is not distinct from r)
  or (not p_closed and t.closed_on is distinct from d) then
  return jsonb_build_object('code',t.code,'name',t.name,'closedOn',case when p_closed then d end,'reason',case when p_closed then r end,'changed',false);
 end if;
 update public.venue_tables set closed_on=case when p_closed then d end,closed_reason=case when p_closed then r end where id=t.id;
 return jsonb_build_object('code',t.code,'name',t.name,'closedOn',case when p_closed then d end,'reason',case when p_closed then r end,'changed',true);
end $$;

revoke all on function public.crm_table_set_closed_today(uuid,uuid,boolean,text) from public,anon,service_role;
grant execute on function public.crm_table_set_closed_today(uuid,uuid,boolean,text) to authenticated;

do $$begin
 if has_function_privilege('anon','public.crm_table_set_closed_today(uuid,uuid,boolean,text)','execute')
  or not has_function_privilege('authenticated','public.crm_table_set_closed_today(uuid,uuid,boolean,text)','execute') then
  raise exception 'Права на crm_table_set_closed_today не применились';
 end if;
end $$;

-- Закрыть стол теперь можно только командой выше: прямую запись closed_on пользователем
-- (политика venue_tables_update, права 432) снимаем — иначе дата ставилась бы без причины
-- и без проверки права «менять брони».
revoke insert(closed_on),update(closed_on) on public.venue_tables from authenticated;
do $$begin
 if has_column_privilege('authenticated','public.venue_tables','closed_on','update')
  or has_column_privilege('authenticated','public.venue_tables','closed_on','insert') then
  raise exception 'Право записи closed_on не снялось';
 end if;
end $$;

-- «Выше/Ниже» больше нет — столы в зале идут по номеру (приложение держит порядок при
-- каждом сохранении). Существующие залы перенумеровываем один раз: сначала номера-числа
-- по значению, затем остальные (Bar, VIP-1) по алфавиту — как сортирует приложение.
with o as(
 select id,row_number()over(partition by venue_id,hall_id order by
  (substring(code from '^[0-9]+'))::bigint nulls last,lower(code)) pos
 from public.venue_tables where archived_at is null
)
update public.venue_tables t set sort_order=o.pos from o where t.id=o.id and t.sort_order is distinct from o.pos;
