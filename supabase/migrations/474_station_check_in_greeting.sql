-- «Отметить приход» на станции: после ПИНа окно показывает приветствие с фото, сменой и
-- опозданием (макет docs/superpowers/specs/assets/2026-12-01-station-polish.html, вкладка
-- «Отметка прихода»). Для него workstation_check_in отдаёт ещё:
--   fullName      — имя и фамилия (инициалы, если фото нет);
--   avatarUrl     — фото профиля, как в «Смене сейчас» (profiles.avatar_url; у подменного без
--                   учётной записи — null);
--   shiftStartsAt, shiftEndsAt, roleName — смена, которой засчитана отметка, и её должность
--                   (как в «Смене сейчас», 471: должность смены, иначе должность в зарплате);
--   lateMinutes   — опоздание в минутах по правилу зарплаты (470, загрузка дня;
--                   src/lib/payroll/discipline.ts): round((отметка − начало смены) / 1 мин), не меньше
--                   0; опоздание — больше нуля (0:29 — вовремя, 0:30 — 1 мин). Так же считает
--                   «Смена сейчас» (src/lib/workstation/home-shift.ts). Отметка без смены — null.
-- Для «уже отметились» — то же по прежней отметке.
--
-- Тело — из 471 (последняя версия в main и открытых PR на 01.12.2026). Права те же: только
-- service_role. Функция принадлежит supabase_admin: применять под ним (проверка в конце).

create or replace function public.workstation_check_in(p_station uuid,p_key_hash text,p_pin text,p_ip text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare t jsonb;w private.workstations;n integer;p record;r jsonb;x record;begin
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
 r:=private.ws_check_in_mark(w.id,p.user_id,p.employee_id,false);
 -- Для приветствия: человек и смена отметки.
 select
   coalesce(nullif(trim(coalesce(pr.first_name,'')||' '||coalesce(pr.last_name,'')),''),e.name) as full_name,
   pr.avatar_url as avatar,
   s.starts_at,s.ends_at,coalesce(ro.name,e.role_name) as role_name
  into x
  from public.payroll_employees e
  left join public.profiles pr on pr.id=p.user_id
  left join public.schedule_shifts s on s.id=(r->>'shiftId')::uuid and s.venue_id=w.venue_id
  left join public.roles ro on ro.id=s.role_id
  where e.id=p.employee_id;
 return r||jsonb_build_object(
  'timezone',(select c.tz from private.crm_hall_clock(w.venue_id) c),
  'fullName',x.full_name,
  'avatarUrl',x.avatar,
  'shiftStartsAt',x.starts_at,
  'shiftEndsAt',x.ends_at,
  'roleName',case when x.starts_at is not null then x.role_name end,
  'lateMinutes',case when x.starts_at is not null and r->>'markedAt' is not null then
    greatest(0,round(extract(epoch from ((r->>'markedAt')::timestamptz-x.starts_at))/60))::int end);
end $$;
revoke all on function public.workstation_check_in(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.workstation_check_in(uuid,text,text,text) to service_role;

-- Проверка (как в 471). REVOKE/GRANT от не-владельца молча ничего не меняют; PL/pgSQL связывает
-- вызовы поздно — применённая не тем пользователем миграция пройдёт, а «Отметить приход» упадёт
-- с «permission denied».
do $$declare o name;f text;tb text;begin
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.workstation_check_in(uuid,text,text,text)'::regprocedure;
 foreach f in array array['public.workstation_touch(uuid,text,text,text,uuid)','private.ws_pin_people(uuid,text)',
  'private.ws_pin_fail(uuid,text)','private.ws_check_in_mark(uuid,uuid,uuid,boolean)','private.crm_hall_clock(uuid)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец workstation_check_in (%) не может вызвать %: применяйте 474 под supabase_admin',o,f;end if;
 end loop;
 foreach tb in array array['public.payroll_employees','public.profiles','public.schedule_shifts','public.roles'] loop
  if not has_table_privilege(o,tb,'select') then
   raise exception 'Владелец workstation_check_in (%) не читает %: применяйте 474 под supabase_admin',o,tb;end if;
 end loop;
 if has_function_privilege('anon','public.workstation_check_in(uuid,text,text,text)','execute')
   or has_function_privilege('authenticated','public.workstation_check_in(uuid,text,text,text)','execute')
   or not has_function_privilege('service_role','public.workstation_check_in(uuid,text,text,text)','execute') then
  raise exception 'workstation_check_in: права не применились';end if;
end $$;
