-- 486. Подсказка станции «это резерв?». crm_hall_alerts — тело из 484 (+ matches); остальное
-- без изменений (crm_hall_alert_ack из 484 уже принимает вид order_match с заказом).
--
-- На столе резерва открылся заказ Quick Resto (public.venue_table_orders, 485) в окне
-- [начало − 30 мин, конец резерва), а гость ещё не пришёл (state = 'booked', не voided) — на
-- станции «Похоже, пришёл Алексей (резерв на 15:00, стол 8)?». «Да, посадить» — обычная
-- посадка (crm_reservation_command 'seat', с вопросом об опоздании, как вручную); «Нет» —
-- crm_hall_alert_ack(…, 'order_match', <заказ>): подсказка по этому заказу уходит, стол
-- остаётся «Занят по кассе» (строку заказа подсказка не трогает). Сама подсказка никого не
-- сажает.
--
-- У мероприятия — заказ на любом из его текущих столов. Один заказ — одному резерву: тому, чьё
-- начало ближе ко времени открытия (среди резервов, где по этому заказу не ответили «Нет»).
-- У резерва — одна подсказка за раз: по самому раннему заказу; «Нет» — покажется следующий.
-- Пол гостя — из карточки («Мужской»/«Женский»), только для согласования «пришёл/пришла».
-- В ответе и «now» базы: опоздание для вопроса при «Да, посадить» — по часам базы.
--
-- Прод: под supabase_admin (владелец функций «Резервов» и private.station_pulse_send):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 486_hall_order_match.sql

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

 -- 486: «это резерв?» — пары «заказ на текущем столе резерва — резерв» в окне, без «Нет».
 with pairs as(
  select r.id rid,r.revision,r.starts_at,r.guest_id,o.order_id,o.opened_at,t.code table_code
  from public.reservations r
  join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null
  join public.venue_table_orders o on o.account_id=a and o.venue_id=p_venue and o.table_id=x.table_id
  join public.venue_tables t on t.id=o.table_id
  where r.account_id=a and r.venue_id=p_venue and r.business_date between d-1 and d+1 and r.state='booked' and not r.voided
   and o.opened_at>=r.starts_at-interval '30 minutes' and o.opened_at<r.starts_at+make_interval(mins=>r.duration_min)
   and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=r.id and k.kind='order_match' and k.order_id=o.order_id)),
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
revoke all on function public.crm_hall_alerts(uuid) from public,anon,service_role;
grant execute on function public.crm_hall_alerts(uuid) to authenticated;

do $$
declare f text:='public.crm_hall_alerts(uuid)';o regrole;begin
 if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
  raise exception 'Права на % не применились',f;end if;
 if not coalesce((select proconfig @> array['search_path=public, pg_catalog'] from pg_proc where oid=f::regprocedure),false) then
  raise exception '% без search_path',f;end if;
 select proowner::regrole into o from pg_proc where oid=f::regprocedure;
 if not has_function_privilege(o,'private.crm_hall_access(uuid,text)','execute')
  or not has_function_privilege(o,'private.crm_guest_data(private.crm_guests,uuid)','execute')
  or not has_table_privilege(o,'public.venue_table_orders','select')
  or not has_table_privilege(o,'private.crm_hall_alert_acks','select') then
  raise exception 'Владелец % функции % не может читать заказы или функции «Резервов» — применяйте 486 под supabase_admin',o,f;end if;
end $$;

notify pgrst,'reload schema';
