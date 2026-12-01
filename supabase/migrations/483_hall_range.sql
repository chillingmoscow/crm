-- 483. «Резервы»: вид «Неделя / Месяц». Новая функция (пересозданных нет).
--
-- public.crm_hall_range(p_venue, p_from, p_to) — дни с резервами за период (до 42 дней:
-- сетка месяца — 6 недель): число резервов и гостей, сколько из них мероприятий
-- (резерв на 2+ стола, private.crm_reservation_is_event из 482) и первые три резерва
-- дня по началу — время в поясе заведения, имя гостя, мероприятие ли. Резервы считаются
-- как в crm_hall_month_load (432): не удалённые, не посадка без резерва, «ждём»,
-- «сидят» или «ушли». Право — crm.view_reservations (crm_hall_access).
--
-- Прод: под supabase_admin (функции «Резервов» принадлежат ему):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 483_hall_range.sql

create function public.crm_hall_range(p_venue uuid,p_from date,p_to date) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;begin
 if p_from is null or p_to is null or p_from>p_to or p_to-p_from>41 then raise exception 'Проверьте период';end if;
 select c.tz into tz from private.crm_hall_clock(p_venue)c;
 return(with rs as(
  select r.id,r.business_date d,r.starts_at,r.party_size,r.guest_id,
   -- Мероприятие — по текущим столам, как tableIds в crm_hall_day.
   private.crm_reservation_is_event(r.channel,(select count(*)::integer from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null)) ev,
   row_number() over(partition by r.business_date order by r.starts_at,r.id) n
  from public.reservations r
  where r.account_id=a and r.venue_id=p_venue and r.business_date between p_from and p_to
   and not r.voided and r.channel<>'walk_in' and r.state in('booked','seated','finished')
 )
 select coalesce(jsonb_agg(jsonb_build_object('date',g.d,'count',g.cnt,'guests',g.guests,'events',g.events,'first',g.first) order by g.d),'[]')
 from(select rs.d,count(*) cnt,sum(rs.party_size) guests,count(*)filter(where rs.ev) events,
   coalesce(jsonb_agg(jsonb_build_object('time',to_char(rs.starts_at at time zone tz,'HH24:MI'),
    'name',(select private.crm_guest_name(g,p_venue) from private.crm_guests g where g.account_id=a and g.id=rs.guest_id),
    'event',rs.ev) order by rs.n)filter(where rs.n<=3),'[]') first
  from rs group by rs.d)g);
end $$;
revoke all on function public.crm_hall_range(uuid,date,date) from public,anon,service_role;
grant execute on function public.crm_hall_range(uuid,date,date) to authenticated;
-- Внутренние функции зала (права у всех сняты) зовутся от имени владельца: он тот же,
-- что у crm_hall_day, какой бы ролью ни применяли миграцию.
do $$declare o text:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure);begin
 execute format('alter function public.crm_hall_range(uuid,date,date) owner to %I',o);
end $$;

do $$begin
 if has_function_privilege('anon','public.crm_hall_range(uuid,date,date)','execute')
  or has_function_privilege('service_role','public.crm_hall_range(uuid,date,date)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_range(uuid,date,date)','execute') then
  raise exception 'Права на crm_hall_range не применились';end if;
 if (select proowner from pg_proc where oid='public.crm_hall_range(uuid,date,date)'::regprocedure)
  <>(select proowner from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure) then
  raise exception 'Владелец crm_hall_range не совпадает с владельцем crm_hall_day';end if;
 if not coalesce((select proconfig @> array['search_path=public, pg_catalog'] from pg_proc where oid='public.crm_hall_range(uuid,date,date)'::regprocedure),false) then
  raise exception 'crm_hall_range без search_path';end if;
end $$;
