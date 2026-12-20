-- 524. «Резервы»: «Поменять столами» и исправление статуса в карточке резерва.
-- «Поменять столами» — два резерва одного дня («ждём» или «сидят») меняются столами одной
-- командой: по отдельности это две пересадки, и первая упёрлась бы в стол второго.
-- Исправление статуса — шаг назад в любое время сегодня: сидят → ждём («Пришли» по ошибке),
-- ушли → сидят, отменён / не пришли → ждём; без пятиминутного окна «Отменить».
-- Команду резерва (crm_reservation_command) миграция не трогает: обе — отдельные функции.
--
-- Прод: под supabase_admin (функции резервов принадлежат ему), без psql -1 — свои begin/commit:
--   psql -U supabase_admin -v ON_ERROR_STOP=1 -f 524_hall_swap_status.sql
-- затем insert into supabase_migrations.schema_migrations(version,name) values('524','hall_swap_status');
-- Порядок выкатки: сначала миграция, потом приложение (старый экран новых функций не зовёт).

begin;

-- Журнал обмена: одна запись «moved» на каждый резерв, с соседом по обмену.
create function private.crm_reservation_swap_audit(r public.reservations,bf public.reservations,old_tables uuid[],partner public.reservations,tz text) returns void
language sql set search_path=public,pg_catalog as $$
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  select r.account_id,r.venue_id,auth.uid(),'crm.reservation.moved','reservation',r.id,jsonb_build_object('revision',r.revision,'action','swap',
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x join public.venue_tables t on t.id=x.table_id
     where x.reservation_id=r.id and x.released_at is null),
   'tablesBefore',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.venue_tables t where t.id=any(old_tables)),
   'fields',case when bf.deposit is distinct from r.deposit then '["deposit"]'::jsonb else '[]'::jsonb end,
   'before',case when bf.deposit is distinct from r.deposit then jsonb_build_object('deposit',bf.deposit) else '{}'::jsonb end,
   'after',case when bf.deposit is distinct from r.deposit then jsonb_build_object('deposit',r.deposit) else '{}'::jsonb end,
   'state',r.state,'date',r.business_date,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'guest',(select private.crm_guest_name(g,r.venue_id) from private.crm_guests g where g.id=r.guest_id),
   'swap',true,
   'swapGuest',coalesce((select private.crm_guest_name(g,r.venue_id) from private.crm_guests g where g.id=partner.guest_id),'гости без резерва'))
$$;
revoke all on function private.crm_reservation_swap_audit(public.reservations,public.reservations,uuid[],public.reservations,text) from public,anon,authenticated,service_role;

-- «Поменять столами»: резерв p_a получает текущие столы p_b, а p_b — столы p_a. Сидящие
-- пересаживаются с «сейчас» (прежний стол остаётся в истории), ждущие — переносятся.
-- Отказы — как у пересадки: стол закрыт на день, пересечение с третьим резервом, 60 гостей.
create function public.crm_reservation_swap(p_venue uuid,p_a uuid,p_a_revision integer,p_b uuid,p_b_revision integer,p_request uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
 a uuid;uid uuid:=auth.uid();tz text;dsh integer;today date;hash text;prior private.crm_reservation_requests;
 x public.reservations;ra public.reservations;rb public.reservations;bfa public.reservations;bfb public.reservations;
 ta uuid[];tb uuid[];tid uuid;msg text;result jsonb;
begin
 if p_request is null or p_a is null or p_b is null or p_a=p_b then raise exception 'Выберите два разных резерва';end if;
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 hash:=md5(jsonb_build_object('action','swap','a',p_a,'ra',p_a_revision,'b',p_b,'rb',p_b_revision)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-reservation-request:'||p_request,0));
 select * into prior from private.crm_reservation_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from uid then raise exception 'Запрос уже использован для другого изменения';end if;
  if prior.input_hash=hash then return prior.result;end if;
  raise exception 'Изменение уже сохранено — обновите зал и проверьте';
 end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);

 -- Обе строки — под блокировку, по порядку id (два встречных обмена не ждут друг друга).
 for x in select * from public.reservations where id in(p_a,p_b) and account_id=a and venue_id=p_venue order by id for update loop
  if x.id=p_a then ra:=x;else rb:=x;end if;
 end loop;
 if ra.id is null or rb.id is null or ra.voided or rb.voided then raise exception 'Резерв недоступен. Обновите зал';end if;
 if ra.revision is distinct from p_a_revision or rb.revision is distinct from p_b_revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 if ra.state not in('booked','seated') or rb.state not in('booked','seated') then raise exception 'Поменять столами можно резервы, которые ждут гостей или уже сидят';end if;
 if ra.business_date<>rb.business_date then raise exception 'Резервы — в разные дни';end if;
 if ra.business_date<today then raise exception 'Этот день уже прошёл — столы прошлых резервов не меняют';end if;
 select array_agg(table_id order by table_id) into ta from public.reservation_tables where reservation_id=ra.id and released_at is null;
 select array_agg(table_id order by table_id) into tb from public.reservation_tables where reservation_id=rb.id and released_at is null;
 if ta is null or tb is null then raise exception 'У резерва нет стола. Обновите зал';end if;
 if ta&&tb then raise exception 'У резервов общий стол — меняться им нечем';end if;
 perform private.crm_hall_check_tables(p_venue,a,tb,ra.business_date);
 perform private.crm_hall_check_tables(p_venue,a,ta,rb.business_date);
 -- 482: один стол — не больше 60 гостей (мероприятие — до 500).
 if(not private.crm_reservation_is_event(ra.channel,cardinality(tb)) and ra.party_size>60)
   or(not private.crm_reservation_is_event(rb.channel,cardinality(ta)) and rb.party_size>60) then
  raise exception 'Для одного стола — не больше 60 гостей';end if;
 -- 499: блокировка на каждый стол, по порядку id.
 for tid in select t from unnest(ta||tb)t order by t loop
  perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||tid::text,0));
 end loop;
 bfa:=ra;bfb:=rb;

 -- Сначала оба резерва освобождают свои столы, потом занимают чужие: иначе первый упёрся бы
 -- в стол второго. Сидящие — строка закрывается «сейчас» и остаётся в истории.
 foreach x in array array[ra,rb] loop
  if x.state='seated' then
   update public.reservation_tables set released_at=now(),period=period*tstzrange(null,now())
    where reservation_id=x.id and released_at is null;
   delete from public.reservation_tables where reservation_id=x.id and released_at is not null and isempty(period);
  else
   delete from public.reservation_tables where reservation_id=x.id and released_at is null;
  end if;
 end loop;
 -- Ждущий резерв не встаёт поверх третьего (сидящих пересадка спрашивает на экране — обмен нет:
 -- компания уходит с этого стола).
 if ra.state='booked' then
  msg:=private.crm_hall_tables_conflict(p_venue,ra.id,tb,ra.state,ra.starts_at,ra.duration_min,ra.arrived_at,ra.finished_at,true,tz);
  if msg is not null then raise exception '%',msg;end if;
 end if;
 if rb.state='booked' then
  msg:=private.crm_hall_tables_conflict(p_venue,rb.id,ta,rb.state,rb.starts_at,rb.duration_min,rb.arrived_at,rb.finished_at,true,tz);
  if msg is not null then raise exception '%',msg;end if;
 end if;
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  select a,ra.id,p.table_id,p.since,p.period,true from private.crm_hall_table_periods(ra.id,tb,ra.state,ra.starts_at,ra.duration_min,ra.arrived_at,ra.finished_at,true)p;
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  select a,rb.id,p.table_id,p.since,p.period,true from private.crm_hall_table_periods(rb.id,ta,rb.state,rb.starts_at,rb.duration_min,rb.arrived_at,rb.finished_at,true)p;

 -- Депозит — по записанным отрезкам столов (как у пересадки); у мероприятия автодепозита нет.
 update public.reservations set revision=revision+1,updated_at=now(),
  deposit=case when private.crm_reservation_is_event(channel,cardinality(tb)) then null else private.crm_reservation_deposit(bfa.deposit,id,starts_at,duration_min) end
  where id=ra.id returning * into ra;
 update public.reservations set revision=revision+1,updated_at=now(),
  deposit=case when private.crm_reservation_is_event(channel,cardinality(ta)) then null else private.crm_reservation_deposit(bfb.deposit,id,starts_at,duration_min) end
  where id=rb.id returning * into rb;

 perform private.crm_reservation_swap_audit(ra,bfa,ta,rb,tz);
 perform private.crm_reservation_swap_audit(rb,bfb,tb,ra,tz);
 result:=jsonb_build_object('a',jsonb_build_object('id',ra.id,'revision',ra.revision),'b',jsonb_build_object('id',rb.id,'revision',rb.revision));
 -- Две строки запросов (по одной на резерв): «Отменить» смотрит последнюю команду резерва,
 -- обмен не отменяется — его повторяют встречным обменом.
 insert into private.crm_reservation_requests(id,account_id,venue_id,actor_id,action,reservation_id,input_hash,result,before_state)
  values(p_request,a,p_venue,uid,'swap',ra.id,hash,result,to_jsonb(bfa)),
   (md5(p_request::text||':swap-b')::uuid,a,p_venue,uid,'swap',rb.id,hash,result,to_jsonb(bfb));
 return result;
exception when exclusion_violation then
 raise exception 'Стол уже занят в это время другим резервом. Обновите зал';
end $$;

-- Исправление статуса в карточке резерва — шаг назад, без пятиминутного окна «Отменить» (то —
-- только своё последнее действие). p_state — куда возвращаем, он однозначен по текущему:
--   сидят → ждём («Пришли» нажали по ошибке): сегодня, приход отметил человек (по кассе —
--     «Это другие гости»), не посадка без резерва; оплаченный чек — гости приходили. Открытые
--     чеки отвязываются и достанутся отдельной посадке при следующем опросе (по ним резерв сам
--     не отметится — 512, crm_hall_unseated_no);
--   ушли → сидят (стол закрыли рано): сегодня; оплаченные чеки забывает 512 (crm_hall_reseated);
--   отменён / не пришли → ждём: сегодня или позже, право отмены резервов; стол, который за это
--     время занял другой резерв, — отказ с его именем.
-- Право: шаг назад от отмены и неявки — как у них (crm.cancel_reservation), остальное — менять
-- резервы. Журнал — reverted с тем, что вернули (фразы — src/lib/audit/crm-hall-text.ts).
create function public.crm_reservation_reopen(p_venue uuid,p_id uuid,p_revision integer,p_state text,p_request uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
 a uuid;uid uuid:=auth.uid();tz text;dsh integer;today date;hash text;prior private.crm_reservation_requests;
 r public.reservations;bf public.reservations;tid uuid;msg text;result jsonb;back text;undone text;
begin
 if p_request is null or p_id is null or p_state is null then raise exception 'Проверьте действие с резервом';end if;
 a:=private.crm_hall_access(p_venue,'crm.view_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 hash:=md5(jsonb_build_object('action','reopen','id',p_id,'revision',p_revision,'state',p_state)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-reservation-request:'||p_request,0));
 select * into prior from private.crm_reservation_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from uid then raise exception 'Запрос уже использован для другого изменения';end if;
  if prior.input_hash=hash then return prior.result;end if;
  raise exception 'Изменение уже сохранено — обновите карточку и проверьте';
 end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found or r.voided then raise exception 'Резерв недоступен. Обновите зал';end if;
 if r.revision is distinct from p_revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 back:=case r.state when 'seated' then 'booked' when 'finished' then 'seated' when 'cancelled' then 'booked' when 'no_show' then 'booked' end;
 if back is distinct from p_state then raise exception 'Резерв уже в другом состоянии. Обновите зал';end if;
 undone:=case r.state when 'seated' then 'seat' when 'finished' then 'finish' when 'cancelled' then 'cancel' else 'no_show' end;
 if not public.has_permission(case when r.state in('cancelled','no_show') then 'crm.cancel_reservation' else 'crm.manage_reservations' end) then
  raise exception '%',case when r.state in('cancelled','no_show') then 'Нет права отменять резервы' else 'Нет права менять резервы' end;
 end if;
 if r.state in('seated','finished') and r.business_date<>today then raise exception 'Исправить так можно только резерв сегодняшнего дня';end if;
 if r.state in('cancelled','no_show') and r.business_date<today then raise exception 'Этот день уже прошёл — резерв не вернуть';end if;
 if r.state='seated' then
  if r.channel='walk_in' then raise exception 'Это посадка без резерва: ждать по ней некого — закройте стол или удалите посадку';end if;
  if exists(select 1 from private.crm_cash_records k where k.reservation_id=r.id and k.kind='arrival') then
   raise exception 'Приход отметила касса — нажмите «Это другие гости»';end if;
  -- Чек, которого на кассе уже нет (рассчитались), — гости приходили.
  if exists(select 1 from private.crm_reservation_orders l where l.reservation_id=r.id
    and not exists(select 1 from public.venue_table_orders o where o.venue_id=l.venue_id and o.table_id=l.table_id and o.opened_at=l.opened_at)) then
   raise exception 'По резерву уже рассчитались на кассе — гости приходили';end if;
 end if;
 for tid in select x.table_id from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null order by x.table_id loop
  perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||tid::text,0));
 end loop;
 bf:=r;
 if r.state='seated' then
  -- Гости не приходили: пересадок не было — прежние столы из истории убираются, текущие
  -- держат стол с начала резерва.
  delete from public.reservation_tables where reservation_id=r.id and released_at is not null;
  update public.reservation_tables set since=null where reservation_id=r.id and released_at is null and since is not null;
  delete from private.crm_reservation_orders where reservation_id=r.id;
  update public.reservations set state='booked',arrived_at=null,late_min=null,revision=revision+1,updated_at=now() where id=r.id returning * into r;
 elsif r.state='finished' then
  update public.reservations set state='seated',finished_at=null,auto_finished=false,revision=revision+1,updated_at=now() where id=r.id returning * into r;
 else
  update public.reservations set state='booked',cash_resolved=false,revision=revision+1,updated_at=now() where id=r.id returning * into r;
 end if;
 perform private.crm_hall_periods_sync(r.id);
 -- Тост «Отменить» того действия больше не действует.
 update private.crm_reservation_requests set reverted_at=now() where reservation_id=r.id and action=undone and reverted_at is null;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,uid,'crm.reservation.reverted','reservation',r.id,jsonb_build_object('revision',r.revision,'action','reopen',
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x join public.venue_tables t on t.id=x.table_id
     where x.reservation_id=r.id and x.released_at is null),
   'state',r.state,'date',r.business_date,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'guest',(select private.crm_guest_name(g,p_venue) from private.crm_guests g where g.id=r.guest_id),
   'reverted',undone,'corrected',true)
   ||case when undone='seat' then jsonb_build_object('notArrived',true,'arrived',to_char(bf.arrived_at at time zone tz,'HH24:MI')) else '{}' end);
 result:=jsonb_build_object('id',r.id,'revision',r.revision,'state',r.state);
 insert into private.crm_reservation_requests(id,account_id,venue_id,actor_id,action,reservation_id,input_hash,result,before_state)
  values(p_request,a,p_venue,uid,'reopen',r.id,hash,result,to_jsonb(bf));
 return result;
exception when exclusion_violation then
 select private.crm_hall_tables_conflict(p_venue,r.id,array_agg(x.table_id),'booked',r.starts_at,r.duration_min,null,null,false,tz) into msg
  from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null;
 raise exception '%',coalesce(msg,'Стол на это время уже занят другим резервом');
end $$;

revoke all on function public.crm_reservation_swap(uuid,uuid,integer,uuid,integer,uuid),public.crm_reservation_reopen(uuid,uuid,integer,text,uuid) from public,anon,service_role;
grant execute on function public.crm_reservation_swap(uuid,uuid,integer,uuid,integer,uuid),public.crm_reservation_reopen(uuid,uuid,integer,text,uuid) to authenticated;

do $$declare f text;begin
 foreach f in array array['public.crm_reservation_swap(uuid,uuid,integer,uuid,integer,uuid)','public.crm_reservation_reopen(uuid,uuid,integer,text,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
 if has_function_privilege('authenticated','private.crm_reservation_swap_audit(public.reservations,public.reservations,uuid[],public.reservations,text)','execute') then
  raise exception 'Журнал обмена открыт снаружи';end if;
end $$;

commit;
