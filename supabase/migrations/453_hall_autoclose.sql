-- «Резервы»: автозакрытие столов в конце рабочего дня (решение Павла 30.11.2026).
--
-- Заведение закончило работу, а столы остались «Сидят — стол не закрыт» — их забыли
-- закрыть. За час до начала следующего рабочего дня (sales_settings.day_start_hour,
-- private.crm_hall_clock) сидящие гости закончившегося дня и всех прошлых дней
-- закрываются сами. Время ухода — закрытие заведения в тот день недели (часы работы
-- заведения, venues.working_hours); если часы не заданы или день отмечен выходным — конец
-- резерва. В любом случае не раньше прихода (и пересадки за стол) и не позже конца
-- рабочего дня резерва. Когда чеки свяжутся с Quick Resto, время ухода поправим по
-- закрытию чека — такие резервы отличает reservations.auto_finished.
--
-- Резервы «ждём», на которые гости не пришли, не трогаем: неявку отмечает человек.
-- Запускает cron «Смен» (/api/cron/sales-shifts) на каждом тике; повтор безопасен —
-- закрываются только ещё сидящие. Отменить автозакрытие из уведомления нельзя.

alter table public.reservations
 add column auto_finished text,
 add constraint reservations_auto_finished check(auto_finished is null or(auto_finished in('closing','reservation_end') and state='finished'));
comment on column public.reservations.auto_finished is 'Стол закрыт автоматически в конце дня: closing — время ухода по закрытию заведения, reservation_end — по концу резерва';
grant select(auto_finished) on public.reservations to authenticated;

-- Закрытие заведения в рабочий день d: часы работы того дня недели («close», местное
-- время). Время раньше начала рабочего дня — уже ночь следующей календарной даты (до
-- 02:00 при начале дня в 09:00). Нет часов, выходной или время не читается — null.
create function private.crm_hall_closing_at(v uuid,d date,tz text,day_start integer) returns timestamptz language plpgsql stable set search_path=public,pg_catalog as $$
declare day jsonb;t time;
begin
 select ven.working_hours->(array['mon','tue','wed','thu','fri','sat','sun'])[extract(isodow from d)::integer] into day from public.venues ven where ven.id=v;
 if day is null or jsonb_typeof(day)<>'object' or coalesce(day->>'closed','false')='true' or coalesce(day->>'close','')!~'^\d{1,2}:\d{2}$' then return null;end if;
 begin t:=(day->>'close')::time;exception when others then return null;end;
 return ((d+case when t<make_time(day_start,0,0) then 1 else 0 end)+t) at time zone tz;
end $$;
revoke all on function private.crm_hall_closing_at(uuid,date,text,integer) from public,anon,authenticated,service_role;

-- Закрыть сидящих, у кого до конца рабочего дня резерва остался час или меньше.
-- Только для cron (service_role). Возвращает число закрытых резервов.
create function public.crm_hall_autoclose() returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare v uuid;tz text;dsh integer;r public.reservations;day_end timestamptz;closing timestamptz;src text;
 left_at timestamptz;nxt timestamptz;tbls jsonb;closed integer:=0;
begin
 for v in select distinct x.venue_id from public.reservations x where x.state='seated' and not x.voided loop
  select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(v)c;
  for r in select x.* from public.reservations x where x.venue_id=v and x.state='seated' and not x.voided
    and now()>=private.crm_business_day_end(x.business_date,tz,dsh)-interval '1 hour'
    order by x.business_date,x.starts_at for update skip locked loop
   day_end:=private.crm_business_day_end(r.business_date,tz,dsh);
   closing:=private.crm_hall_closing_at(v,r.business_date,tz,dsh);
   src:=case when closing is null then 'reservation_end' else 'closing' end;
   select max(x.since) into nxt from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null;
   left_at:=coalesce(closing,r.starts_at+make_interval(mins=>r.duration_min));
   left_at:=least(left_at,now(),day_end-interval '1 minute');
   left_at:=greatest(left_at,r.arrived_at,nxt);
   update public.reservations set state='finished',finished_at=left_at,auto_finished=src,revision=revision+1,updated_at=now()
    where id=r.id returning * into r;
   -- Периоды столов — как у «Закрыть стол» (crm_reservation_command): открытые строки
   -- заканчиваются уходом, но не позже конца резерва.
   update public.reservation_tables x set period=p.period
    from(select y.id,tstzrange(b.lo,b.hi) period from public.reservation_tables y
     cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
     where y.reservation_id=r.id and y.released_at is null)p
    where x.id=p.id and x.period is distinct from p.period;
   select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') into tbls
    from public.reservation_tables x join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null;
   insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
    values(r.account_id,v,null,'crm.reservation.finished','reservation',r.id,jsonb_build_object('revision',r.revision,'action','finish',
     'tables',tbls,'fields',to_jsonb(array['finished_at','state']),
     'before',jsonb_build_object('finished_at',null,'state','seated'),'after',jsonb_build_object('finished_at',r.finished_at,'state',r.state),
     'state',r.state,'date',r.business_date,
     'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
     'guest',(select private.crm_guest_name(g,v) from private.crm_guests g where g.id=r.guest_id),
     'backdated',true,'auto',true,'leftBy',src,'left',to_char(r.finished_at at time zone tz,'HH24:MI')));
   closed:=closed+1;
  end loop;
 end loop;
 return jsonb_build_object('closed',closed);
end $$;
revoke all on function public.crm_hall_autoclose() from public,anon,authenticated;
grant execute on function public.crm_hall_autoclose() to service_role;

do $$begin
 if has_function_privilege('anon','public.crm_hall_autoclose()','execute')
  or has_function_privilege('authenticated','public.crm_hall_autoclose()','execute')
  or not has_function_privilege('service_role','public.crm_hall_autoclose()','execute') then
  raise exception 'Права на crm_hall_autoclose не применились';
 end if;
 if not has_column_privilege('authenticated','public.reservations','auto_finished','select') then
  raise exception 'Права на колонку reservations.auto_finished не применились';
 end if;
end $$;

-- Экран «Резервы»: у резерва — закрыт ли он автоматически (autoFinished).
-- Тело — из 445 без изменений, кроме поля autoFinished.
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
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'autoFinished',rs.auto_finished,'channel',rs.channel,
   'wishes',rs.wishes,'wants',rs.wants,'cars',case when details then to_jsonb(rs.cars) else '[]' end,'hookah',rs.hookah,'rulesAck',rs.rules_ack,
   'deposit',rs.deposit-'changedById','createdAt',rs.created_at,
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
