-- Главная станции: отметка «Отметить приход» видна в «Смене сейчас» сразу.
-- План — docs/superpowers/plans/2026-11-30-station-checkin.md (задача 3).
--
-- Отметка станции (public.payroll_station_marks, 467) попадает в табель только при загрузке
-- рабочего дня (468). Пока день не перезагружен, «Смена сейчас» станции не видела бы прихода,
-- поэтому station_home_shift берёт приход ещё и из самих отметок станции:
--   * отметка, привязанная к смене (shift_id);
--   * отметка без смены того же рабочего дня того же сотрудника — по тому же правилу, что
--     несвязанная отметка табеля: по payroll_employee_id смены или по карточке зарплаты,
--     связанной с пользователем смены, и только если пересекается со сменой (у отметки
--     станции нет конца — приход раньше конца смены).
-- Приход — самый ранний из табеля и отметок станции.
--
-- Тело — из 463 (последняя версия в main и открытых PR на 30.11.2026), меняется только arrivedAt.
-- Функция принадлежит supabase_admin: применять под ним (проверка в конце).

create or replace function public.station_home_shift() returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;begin
 c:=private.ws_home_venue();
 return coalesce((select jsonb_agg(x.j order by x.starts_at,x.name,x.id) from(
  select s.id,s.starts_at,n.name,jsonb_build_object(
    'shiftId',s.id,'userId',s.user_id,'casualId',s.payroll_employee_id,'name',n.name,
    'avatarUrl',p.avatar_url,'role',coalesce(r.name,e.role_name),'gender',p.gender,
    'startsAt',s.starts_at,'endsAt',s.ends_at,
    'arrivedAt',least(
     (select min(a.starts_at) from public.payroll_attendance a
      where a.venue_id=s.venue_id and a.business_date between c.business_date-1 and c.business_date
        and a.status in('confirmed','deviation','open','unplanned')
        and (a.shift_id=s.id
         or (a.shift_id is null and a.business_date=c.business_date and a.employee_id is not null
          -- Несвязанная отметка — только та, что пересекается со сменой: при двух сменах в день
          -- приход на первую не засчитывается второй.
          and a.starts_at<s.ends_at and (a.ends_at is null or a.ends_at>s.starts_at)
          and (a.employee_id=s.payroll_employee_id
           or (s.user_id is not null and exists(select 1 from public.payroll_employees pe
                where pe.venue_id=a.venue_id and pe.id=a.employee_id and pe.local_user_id=s.user_id)))))),
     -- Отметки станции — сразу, не дожидаясь загрузки дня в табель.
     (select min(m.marked_at) from public.payroll_station_marks m
      where m.venue_id=s.venue_id
        and (m.shift_id=s.id
         or (m.shift_id is null and m.business_date=c.business_date and m.marked_at<s.ends_at
          and (m.employee_id=s.payroll_employee_id
           or (s.user_id is not null and exists(select 1 from public.payroll_employees pe
                where pe.venue_id=m.venue_id and pe.id=m.employee_id and pe.local_user_id=s.user_id)))))))) j
  from private.ws_day_bounds(c.venue,c.business_date) b
  join public.schedule_shifts s on s.venue_id=c.venue and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
   -- Свободная смена (никто не назначен) — не «кто работает».
   and (s.user_id is not null or s.payroll_employee_id is not null)
  left join public.profiles p on p.id=s.user_id
  left join public.payroll_employees e on e.venue_id=s.venue_id and e.id=s.payroll_employee_id
  left join public.roles r on r.id=s.role_id
  cross join lateral(select coalesce(nullif(trim(coalesce(p.first_name,'')||' '||coalesce(p.last_name,'')),''),e.name) as name) n
 ) x),'[]'::jsonb);
end $$;

-- Права те же, что в 463: только пользователь (сессия станции).
revoke all on function public.station_home_shift() from public,anon,service_role;
grant execute on function public.station_home_shift() to authenticated;

-- Проверка. REVOKE/GRANT от не-владельца молча ничего не меняют; функция читает отметки
-- станции (закрыты от пользователей) с правами владельца.
do $$declare o name;begin
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.station_home_shift()'::regprocedure;
 if not has_table_privilege(o,'public.payroll_station_marks','select') then
  raise exception 'Владелец station_home_shift (%) не читает отметки станции: применяйте 469 под supabase_admin',o;end if;
 if not has_function_privilege(o,'private.ws_home_venue()','execute') then
  raise exception 'Владелец station_home_shift (%) не может вызвать private.ws_home_venue(): применяйте 469 под supabase_admin',o;end if;
 if has_function_privilege('anon','public.station_home_shift()','execute')
   or has_function_privilege('service_role','public.station_home_shift()','execute')
   or not has_function_privilege('authenticated','public.station_home_shift()','execute') then
  raise exception 'station_home_shift: права не применились';end if;
end $$;
