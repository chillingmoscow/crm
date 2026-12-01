-- 485. Напоминания станции «Резервов»: «Кальян к приходу». Новые таблица и функции
-- (пересозданных нет; crm_hall_alerts пересоздаст 487 — тело брать отсюда).
--
-- Резерв с включённым «Кальян к приходу» (reservations.hookah.prepare) за 15 минут до
-- начала появляется в public.crm_hall_alerts(p_venue).hookah — плашка на рабочей станции
-- (стол, гость, время, что приготовить — строками). Резерв, созданный
-- позже, попадает сразу (условие только по времени). Показ — пока резерв ждёт гостя
-- (state = 'booked', не voided) и не кончилось его время; гость пришёл, резерв отменён или
-- перенесён на другое время — напоминания нет. Рабочая дата резерва не важна: резерв в
-- первые 15 минут нового рабочего дня напоминается ещё в конце предыдущего (рабочая дата
-- ограничена соседними днями только ради индекса reservations_day).
--
-- «Передал(а)» (и галочка «Кальян к приходу» на карточке стола в «Резервах») — public.crm_hall_alert_ack: строка в private.crm_hall_alert_acks (одна на
-- резерв и вид напоминания; повтор — не ошибка). Подтверждение кальяна привязано к началу
-- резерва (starts_at): резерв перенесли на другое время — напоминание появится снова, новое
-- «Передал(а)» перезапишет строку. И пульс раздела reservations (477), чтобы
-- плашка ушла со всех вкладок станции. Журнал событий не пишется: это отметка о передаче
-- мастеру, резерв не меняется. Вид order_match («это резерв?», заказ Quick Resto) заполнит 487.
--
-- Права: показ — crm.view_reservations, «Передал(а)» — crm.manage_reservations (оба в наборе
-- станции); заведение — активное (private.crm_hall_access, 432).
--
-- Прод: под supabase_admin (функции «Резервов» и private.station_pulse_send принадлежат ему):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 485_station_hall_alerts.sql

create table private.crm_hall_alert_acks (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 venue_id uuid not null,
 reservation_id uuid not null,
 kind text not null check(kind in('hookah','order_match')),
 -- Заказ Quick Resto у order_match; у hookah — null.
 order_id bigint,
 -- Начало резерва, к которому относится «Передал(а)» кальяна; перенос резерва — новое напоминание.
 starts_at timestamptz,
 acked_by uuid,
 acked_at timestamptz not null default now(),
 check((kind='hookah')=(order_id is null)),
 check(kind<>'hookah' or starts_at is not null),
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade
);
create unique index crm_hall_alert_acks_once on private.crm_hall_alert_acks(reservation_id,kind,coalesce(order_id,0));
-- Композитный FK — композитный индекс (каскад при удалении резерва).
create index crm_hall_alert_acks_reservation on private.crm_hall_alert_acks(account_id,reservation_id);
create index crm_hall_alert_acks_venue on private.crm_hall_alert_acks(account_id,venue_id);
alter table private.crm_hall_alert_acks enable row level security;
revoke all on table private.crm_hall_alert_acks from public,anon,authenticated;

-- Напоминания станции на сейчас. matches — «это резерв?» (487), пока пусто.
create or replace function public.crm_hall_alerts(p_venue uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;d date;hookah jsonb;begin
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
 return jsonb_build_object('hookah',hookah,'matches','[]'::jsonb);
end $$;
revoke all on function public.crm_hall_alerts(uuid) from public,anon,service_role;
grant execute on function public.crm_hall_alerts(uuid) to authenticated;

-- «Передал(а)»: напоминание закрыто для всех станций заведения.
create or replace function public.crm_hall_alert_ack(p_venue uuid,p_reservation uuid,p_kind text,p_order bigint default null) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.manage_reservations');st timestamptz;begin
 if p_kind is null or p_kind not in('hookah','order_match') or (p_kind='hookah')<>(p_order is null) then
  raise exception 'Неизвестное напоминание';end if;
 select starts_at into st from public.reservations where id=p_reservation and account_id=a and venue_id=p_venue;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 -- Повтор на то же начало — без изменений; после переноса — подтверждение нового времени.
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id,starts_at,acked_by)
  values(a,p_venue,p_reservation,p_kind,p_order,case when p_kind='hookah' then st end,auth.uid())
  on conflict(reservation_id,kind,coalesce(order_id,0)) do update
   set starts_at=excluded.starts_at,acked_by=excluded.acked_by,acked_at=now()
   where crm_hall_alert_acks.starts_at is distinct from excluded.starts_at;
 perform private.station_pulse_send(p_venue,'reservations');
end $$;
revoke all on function public.crm_hall_alert_ack(uuid,uuid,text,bigint) from public,anon,service_role;
grant execute on function public.crm_hall_alert_ack(uuid,uuid,text,bigint) to authenticated;

do $$
declare f text;o regrole;begin
 foreach f in array array['public.crm_hall_alerts(uuid)','public.crm_hall_alert_ack(uuid,uuid,text,bigint)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на % не применились',f;end if;
  if not coalesce((select proconfig @> array['search_path=public, pg_catalog'] from pg_proc where oid=f::regprocedure),false) then
   raise exception '% без search_path',f;end if;
  -- Функции зовут private-функции «Резервов» и пульса (477) от имени своего владельца.
  select proowner::regrole into o from pg_proc where oid=f::regprocedure;
  if not has_function_privilege(o,'private.crm_hall_access(uuid,text)','execute')
   or not has_function_privilege(o,'private.crm_hall_clock(uuid)','execute')
   or not has_function_privilege(o,'private.crm_venue_today(uuid)','execute')
   or not has_function_privilege(o,'private.crm_guest_data(private.crm_guests,uuid)','execute')
   or not has_function_privilege(o,'private.station_pulse_send(uuid,text)','execute')
   or not has_table_privilege(o,'private.crm_hall_alert_acks','insert') then
   raise exception 'Владелец % функции % не может вызвать функции «Резервов» или пульса — применяйте 485 под supabase_admin',o,f;end if;
 end loop;
 if has_table_privilege('authenticated','private.crm_hall_alert_acks','select') or has_table_privilege('anon','private.crm_hall_alert_acks','select') then
  raise exception 'private.crm_hall_alert_acks открыта пользователям';end if;
end $$;

notify pgrst,'reload schema';
