-- 496. «Резервы»: «Список» за период (неделя, месяц, свой диапазон). Новая функция
-- (пересозданных нет).
--
-- public.crm_hall_period(p_venue, p_from, p_to) — резервы за период одним ответом: для каждой
-- даты с резервами (не удалённые) — то же, что отдаёт crm_hall_day (`days[]`: businessDate,
-- reservations с гостями и столами, now, timezone…), но без залов, столов, открытых заказов
-- кассы, «гостей прошлых дней» и «не закрыто»: у периода они не нужны. Столы — один раз на весь
-- период (`tables`, по id): список показывает номера и названия столов, в том числе архивных.
-- До 62 дней. Право — crm.view_reservations (crm_hall_access); сами дни считает crm_hall_day, так
-- что гости, столы и рабочие даты заведения — по тому же правилу, что на экране одного дня.
--
-- Вкладка «Неделя / Месяц» (crm_hall_range, 483) убрана с экрана; функция остаётся в базе
-- без вызовов — её можно убрать отдельной миграцией, когда новый экран выкачен везде.
--
-- Прод: под supabase_admin (функции «Резервов» принадлежат ему):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 496_hall_period.sql

create function public.crm_hall_period(p_venue uuid,p_from date,p_to date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');res jsonb;begin
 if p_from is null or p_to is null or p_from>p_to or p_to-p_from>61 then raise exception 'Проверьте период: не больше 62 дней';end if;
 with ds as(
  select x.d,public.crm_hall_day(p_venue,x.d) j
  from(select distinct r.business_date d from public.reservations r
   where r.account_id=a and r.venue_id=p_venue and r.business_date between p_from and p_to and not r.voided)x
 )
 select jsonb_build_object(
  'days',coalesce((select jsonb_agg(ds.j-array['halls','tables','openOrders','carryOver','unclosed'] order by ds.d) from ds),'[]'),
  'tables',coalesce((select jsonb_agg(u.e) from(select distinct on(e->>'id') e from ds,jsonb_array_elements(ds.j->'tables')e order by e->>'id',ds.d desc)u),'[]'))
 into res;
 return res;
end $$;
revoke all on function public.crm_hall_period(uuid,date,date) from public,anon,service_role;
grant execute on function public.crm_hall_period(uuid,date,date) to authenticated;
-- Тот же владелец, что у crm_hall_day, какой бы ролью ни применяли миграцию.
do $$declare o text:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure);begin
 execute format('alter function public.crm_hall_period(uuid,date,date) owner to %I',o);
end $$;

do $$begin
 if has_function_privilege('anon','public.crm_hall_period(uuid,date,date)','execute')
  or has_function_privilege('service_role','public.crm_hall_period(uuid,date,date)','execute')
  or not has_function_privilege('authenticated','public.crm_hall_period(uuid,date,date)','execute') then
  raise exception 'Права на crm_hall_period не применились';end if;
 if (select proowner from pg_proc where oid='public.crm_hall_period(uuid,date,date)'::regprocedure)
  <>(select proowner from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure) then
  raise exception 'Владелец crm_hall_period не совпадает с владельцем crm_hall_day';end if;
 if not coalesce((select proconfig @> array['search_path=public, pg_catalog'] from pg_proc where oid='public.crm_hall_period(uuid,date,date)'::regprocedure),false) then
  raise exception 'crm_hall_period без search_path';end if;
end $$;
