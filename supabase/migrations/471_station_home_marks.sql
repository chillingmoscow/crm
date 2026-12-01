-- Главная станции: отметка «Отметить приход» видна в «Смене сейчас» сразу; время отметки —
-- по поясу заведения. План — docs/superpowers/plans/2026-11-30-station-checkin.md (задача 3).
--
-- 1. station_home_shift (тело из 463 — последняя версия в main и открытых PR на 30.11.2026).
-- Отметка станции (public.payroll_station_marks, 469) попадает в табель только при загрузке
-- рабочего дня (470). Пока день не перезагружен, «Смена сейчас» станции не видела бы прихода,
-- поэтому приход берётся и из табеля, и из самих отметок станции — самый ранний.
-- Правило одно для обоих источников и то же, что у зарплаты (469 ws_check_in_mark, 470,
-- src/lib/payroll/attendance.ts) и у «Смены сейчас» главной (src/lib/home/shift-arrival.ts),
-- с решениями Павла 01.12.2026 (нижней границы окна нет):
-- отметка засчитывается смене, если она того же рабочего дня, время прихода раньше конца
-- смены и она либо привязана к этой смене, либо не привязана ни к какой и принадлежит
-- сотруднику смены (payroll_employee_id смены или карточка зарплаты, связанная с пользователем
-- смены). Непривязанная отметка достаётся самой ранней смене человека в этот день, которая
-- кончается после неё: утренняя отметка без смены — приход на вечернюю смену, а при двух
-- сменах — на первую. Строка табеля, закончившаяся до начала смены, — приход на другую смену
-- (как в 463).
--
-- В переходную неделю (до даты перехода сотрудники отмечаются и в Quick Resto, и на станции)
-- приход — самый ранний из отметки Quick Resto в табеле и отметки станции.
--
-- 2. workstation_check_in (тело из 469) отдаёт ещё пояс заведения (timezone) — время отметки
-- на экране станции показывается по нему, а не по поясу по умолчанию.
--
-- Функции принадлежат supabase_admin: применять под ним (проверка в конце).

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
      where a.venue_id=s.venue_id and a.business_date=c.business_date
        and a.status in('confirmed','deviation','open','unplanned')
        and a.starts_at<s.ends_at
        and (a.ends_at is null or a.ends_at>s.starts_at)
        and (a.shift_id=s.id
         or (a.shift_id is null and a.employee_id is not null
          and (a.employee_id=s.payroll_employee_id
           or (s.user_id is not null and exists(select 1 from public.payroll_employees pe
                where pe.venue_id=a.venue_id and pe.id=a.employee_id and pe.local_user_id=s.user_id)))
          -- Не раньше другой смены человека этого дня, которая кончается после отметки.
          and not exists(select 1 from public.schedule_shifts o
           where o.venue_id=s.venue_id and o.published and o.id<>s.id and o.starts_at>=b.lo and o.starts_at<b.hi
             and o.starts_at<s.starts_at and o.ends_at>a.starts_at
             and ((s.user_id is not null and o.user_id=s.user_id)
              or (s.payroll_employee_id is not null and o.payroll_employee_id=s.payroll_employee_id)))))),
     -- Отметки станции — сразу, не дожидаясь загрузки дня в табель.
     (select min(m.marked_at) from public.payroll_station_marks m
      where m.venue_id=s.venue_id and m.business_date=c.business_date
        and m.marked_at<s.ends_at
        and (m.shift_id=s.id
         or (m.shift_id is null
          and (m.employee_id=s.payroll_employee_id
           or (s.user_id is not null and exists(select 1 from public.payroll_employees pe
                where pe.venue_id=m.venue_id and pe.id=m.employee_id and pe.local_user_id=s.user_id)))
          and not exists(select 1 from public.schedule_shifts o
           where o.venue_id=s.venue_id and o.published and o.id<>s.id and o.starts_at>=b.lo and o.starts_at<b.hi
             and o.starts_at<s.starts_at and o.ends_at>m.marked_at
             and ((s.user_id is not null and o.user_id=s.user_id)
              or (s.payroll_employee_id is not null and o.payroll_employee_id=s.payroll_employee_id)))))))) j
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

-- «Отметить приход»: тело из 469, к ответу об отметке добавлен пояс заведения.
create or replace function public.workstation_check_in(p_station uuid,p_key_hash text,p_pin text,p_ip text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare t jsonb;w private.workstations;n integer;p record;begin
 t:=public.workstation_touch(p_station,p_key_hash,null,p_ip,null);
 if t->>'status'='blocked' then return jsonb_build_object('error','Станция заблокирована');end if;
 if t->>'status' not in('ok','rotate') then return jsonb_build_object('error','Станция не узнана');end if;
 select * into w from private.workstations where id=p_station for update;
 if w.pin_locked_until>now() then
  return jsonb_build_object('error','Слишком много неверных ПИНов. Попробуйте через '
   ||greatest(1,ceil(extract(epoch from w.pin_locked_until-now())/60))::int||' мин.');
 end if;
 -- ПИН — ровно 4 цифры. Другой ввод — опечатка, в счёт неудач не идёт.
 if p_pin is null or p_pin!~'^[0-9]{4}$' then return jsonb_build_object('error','Введите ПИН из 4 цифр');end if;
 select count(*) into n from private.ws_pin_people(w.venue_id,p_pin);
 if n=0 then
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','Неверный ПИН');
 end if;
 -- Совпавший ПИН (старые данные): отметку нельзя отдать никому из них.
 if n>1 then
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','У этого ПИНа несколько сотрудников — обратитесь к управляющему');
 end if;
 select * into p from private.ws_pin_people(w.venue_id,p_pin);
 if p.employee_id is null then
  -- Как любой неуспех ПИНа (456) — в счёт неудач.
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','Обратитесь к управляющему: вас нет в зарплатном учёте');
 end if;
 return private.ws_check_in_mark(w.id,p.user_id,p.employee_id,false)
  ||jsonb_build_object('timezone',(select c.tz from private.crm_hall_clock(w.venue_id) c));
end $$;
revoke all on function public.workstation_check_in(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.workstation_check_in(uuid,text,text,text) to service_role;

-- Проверка. REVOKE/GRANT от не-владельца молча ничего не меняют; функции вызывают
-- private-функции станции и читают отметки станции (закрыты от пользователей) с правами
-- владельца. PL/pgSQL связывает вызовы поздно: применённая не тем пользователем миграция
-- пройдёт, а блок «Смена сейчас» и «Отметить приход» упадут с «permission denied».
do $$declare o name;f text;begin
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.station_home_shift()'::regprocedure;
 if not has_table_privilege(o,'public.payroll_station_marks','select') then
  raise exception 'Владелец station_home_shift (%) не читает отметки станции: применяйте 471 под supabase_admin',o;end if;
 foreach f in array array['private.ws_home_venue()','private.ws_day_bounds(uuid,date)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец station_home_shift (%) не может вызвать %: применяйте 471 под supabase_admin',o,f;end if;
 end loop;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.workstation_check_in(uuid,text,text,text)'::regprocedure;
 foreach f in array array['public.workstation_touch(uuid,text,text,text,uuid)','private.ws_pin_people(uuid,text)',
  'private.ws_pin_fail(uuid,text)','private.ws_check_in_mark(uuid,uuid,uuid,boolean)','private.crm_hall_clock(uuid)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец workstation_check_in (%) не может вызвать %: применяйте 471 под supabase_admin',o,f;end if;
 end loop;
 if has_function_privilege('anon','public.station_home_shift()','execute')
   or has_function_privilege('service_role','public.station_home_shift()','execute')
   or not has_function_privilege('authenticated','public.station_home_shift()','execute') then
  raise exception 'station_home_shift: права не применились';end if;
 if has_function_privilege('anon','public.workstation_check_in(uuid,text,text,text)','execute')
   or has_function_privilege('authenticated','public.workstation_check_in(uuid,text,text,text)','execute')
   or not has_function_privilege('service_role','public.workstation_check_in(uuid,text,text,text)','execute') then
  raise exception 'workstation_check_in: права не применились';end if;
end $$;
