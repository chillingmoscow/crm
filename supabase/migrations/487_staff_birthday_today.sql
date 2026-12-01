-- Тела: workstation_check_in — из 474, workstation_check_in_self — из 469, station_home_shift — из 471
-- (последние версии в main и открытых PR на 01.12.2026).
--
-- День рождения сотрудника на станции (спека docs/superpowers/specs/2026-12-01-hall-events-design.md,
-- п. 1; план docs/superpowers/plans/2026-12-01-hall-events.md, Task 8). Дата рождения
-- (profiles.birth_date, пользователю не читается с 360) из базы наружу не уходит — только
-- признак «сегодня день рождения». «Сегодня» — рабочая дата заведения (crm_venue_today:
-- crm_hall_clock + crm_business_date): отметка в 01:00 — ещё вчерашний день. 29 февраля в
-- невисокосный год празднуем 28-го.
--
--   private.ws_birthday_on(born, day)  — правило дня;
--   private.ws_birthday_greetings      — кого уже поздравили в этот рабочий день: праздник
--                                        (заголовок «С днём рождения», конфетти, фанфары) — один раз
--                                        на человека в день, кто бы ни поздравил первым — вход
--                                        своим ПИНом или «Отметить приход»; повтор — обычное
--                                        приветствие. Отметку ставит private.ws_birthday_claim;
--   workstation_check_in               — birthday (сегодня) и birthdayFirst (праздник сейчас:
--                                        первая отметка в день рождения и поздравления ещё не было);
--   workstation_check_in_self          — birthday, birthdayFirst и sound (настройка звука
--                                        заведения, 478) для приветствия при входе своим ПИНом;
--   station_home_shift                 — birthday у строки («Смена сейчас» станции, значок торта);
--   public.home_shift_birthdays(venue) — кто из смены рабочего дня заведения сейчас именинник,
--                                        для главной; день и окно смен считает сама функция
--                                        (перебором окон и дней даты не узнать); только с
--                                        schedule.view_all.
--
-- Функции станции принадлежат supabase_admin: применять под ним (проверка в конце).
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 487_staff_birthday_today.sql

-- Без «set search_path»: с ним SQL-функция не встраивается в запрос, а «Смена сейчас» зовёт её на
-- каждую строку. Внутри только встроенные выражения и pg_catalog.make_date (имя схемы указано
-- явно), чужой search_path на результат не влияет; функция в private, пользователям не видна.
create function private.ws_birthday_on(p_born date,p_day date) returns boolean
 language sql immutable as $$
 select p_born is not null and p_day is not null and (
  (extract(month from p_born)=extract(month from p_day) and extract(day from p_born)=extract(day from p_day))
  -- 29 февраля в невисокосный год — 28-го.
  or (extract(month from p_born)=2 and extract(day from p_born)=29
   and extract(month from p_day)=2 and extract(day from p_day)=28
   and extract(day from pg_catalog.make_date(extract(year from p_day)::int,3,1)-1)=28))
$$;
revoke all on function private.ws_birthday_on(date,date) from public,anon,authenticated,service_role;
-- Владелец — тот же, что у функций станции (на проде supabase_admin, на локальном стенде после
-- db:reset — postgres): иначе они не смогут её вызвать, если миграцию применил другой пользователь.
do $$begin
 execute format('alter function private.ws_birthday_on(date,date) owner to %I',
  (select pg_get_userbyid(proowner) from pg_proc where oid='private.ws_check_in_mark(uuid,uuid,uuid,boolean)'::regprocedure));
end $$;

-- Кого уже поздравили: одна строка на человека, заведение и рабочий день. Таблица служебная,
-- пользователям недоступна; старые строки не нужны, но и не мешают (по строке на именинника в день).
create table private.ws_birthday_greetings(
 venue_id uuid not null references public.venues(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 business_date date not null,
 greeted_at timestamptz not null default now(),
 primary key(venue_id,user_id,business_date)
);
create index ws_birthday_greetings_user_idx on private.ws_birthday_greetings(user_id);
alter table private.ws_birthday_greetings enable row level security;
revoke all on private.ws_birthday_greetings from public,anon,authenticated,service_role;

-- Первое поздравление за день: true — праздник сейчас (строка записана), false — уже поздравляли.
-- Одновременные вызовы решает первичный ключ: праздник достанется одному.
create function private.ws_birthday_claim(p_venue uuid,p_user uuid,p_day date) returns boolean
 language plpgsql set search_path=public,pg_catalog as $$
begin
 if p_venue is null or p_user is null or p_day is null then return false;end if;
 insert into private.ws_birthday_greetings(venue_id,user_id,business_date)values(p_venue,p_user,p_day)
  on conflict do nothing;
 return found;
end $$;
revoke all on function private.ws_birthday_claim(uuid,uuid,date) from public,anon,authenticated,service_role;
do $$declare o name;begin
 o:=(select pg_get_userbyid(proowner) from pg_proc where oid='private.ws_check_in_mark(uuid,uuid,uuid,boolean)'::regprocedure);
 execute format('alter function private.ws_birthday_claim(uuid,uuid,date) owner to %I',o);
 execute format('alter table private.ws_birthday_greetings owner to %I',o);
end $$;

-- 1. «Отметить приход» (тело 474) + birthday, birthdayFirst.
create or replace function public.workstation_check_in(p_station uuid,p_key_hash text,p_pin text,p_ip text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare t jsonb;w private.workstations;n integer;p record;r jsonb;x record;d date;bd boolean;begin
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
   pr.birth_date as born,
   s.starts_at,s.ends_at,coalesce(ro.name,e.role_name) as role_name
  into x
  from public.payroll_employees e
  left join public.profiles pr on pr.id=p.user_id
  left join public.schedule_shifts s on s.id=(r->>'shiftId')::uuid and s.venue_id=w.venue_id
  left join public.roles ro on ro.id=s.role_id
  where e.id=p.employee_id;
 d:=private.crm_venue_today(w.venue_id);
 -- Только признак: сама дата не отдаётся. У подменного без учётной записи — false.
 bd:=coalesce(private.ws_birthday_on(x.born,d),false);
 return r||jsonb_build_object(
  'timezone',(select c.tz from private.crm_hall_clock(w.venue_id) c),
  'fullName',x.full_name,
  'avatarUrl',x.avatar,
  'shiftStartsAt',x.starts_at,
  'shiftEndsAt',x.ends_at,
  'roleName',case when x.starts_at is not null then x.role_name end,
  'lateMinutes',case when x.starts_at is not null and r->>'markedAt' is not null then
    greatest(0,round(extract(epoch from ((r->>'markedAt')::timestamptz-x.starts_at))/60))::int end,
  'birthday',bd,
  -- Праздник — при новой отметке, если сегодня ещё не поздравляли (ни здесь, ни при входе).
  -- Повторный ПИН («уже отметились») поздравление не тратит.
  -- case: отметка поздравления ставится, только когда приход правда отмечен (порядок and не гарантирован).
  'birthdayFirst',case when bd and r->>'status'='marked' then private.ws_birthday_claim(w.venue_id,p.user_id,d) else false end);
end $$;
revoke all on function public.workstation_check_in(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.workstation_check_in(uuid,text,text,text) to service_role;

-- 2. Вход своим ПИНом (тело 469) + birthday, birthdayFirst и звук заведения: приветствие входа
-- празднует день рождения (если сегодня ещё не поздравляли) и играет фанфары, если в заведении
-- включён «Звук при отметке прихода» (478). Признак — при любом исходе отметки (вход уже открыт),
-- кроме неузнанной станции. Отметка идёт первой: её исход праздник не меняет.
create or replace function public.workstation_check_in_self(p_user uuid,p_station uuid) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;e uuid;r jsonb;d date;bd boolean;begin
 select * into w from private.workstations where id=p_station;
 if not found or w.status<>'active' then return jsonb_build_object('status','skipped');end if;
 select pe.id into e from public.payroll_employees pe
  join public.user_venue_roles uvr on uvr.user_id=pe.local_user_id and uvr.venue_id=pe.venue_id and uvr.status='active' and uvr.fired_at is null
  where pe.venue_id=w.venue_id and pe.local_user_id=p_user;
 r:=case when e is null then jsonb_build_object('status','skipped') else private.ws_check_in_mark(w.id,p_user,e,true) end;
 d:=private.crm_venue_today(w.venue_id);
 bd:=coalesce((select private.ws_birthday_on(pr.birth_date,d) from public.profiles pr where pr.id=p_user),false);
 return r||jsonb_build_object(
  'birthday',bd,
  'birthdayFirst',case when bd then private.ws_birthday_claim(w.venue_id,p_user,d) else false end,
  'sound',coalesce((select h.check_in_sound from private.workstation_home h where h.venue_id=w.venue_id),true));
end $$;
revoke all on function public.workstation_check_in_self(uuid,uuid) from public,anon,authenticated;
grant execute on function public.workstation_check_in_self(uuid,uuid) to service_role;

-- 3. «Смена сейчас» станции (тело 471) + birthday у строки.
create or replace function public.station_home_shift() returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;begin
 c:=private.ws_home_venue();
 return coalesce((select jsonb_agg(x.j order by x.starts_at,x.name,x.id) from(
  select s.id,s.starts_at,n.name,jsonb_build_object(
    'shiftId',s.id,'userId',s.user_id,'casualId',s.payroll_employee_id,'name',n.name,
    'avatarUrl',p.avatar_url,'role',coalesce(r.name,e.role_name),'gender',p.gender,
    'startsAt',s.starts_at,'endsAt',s.ends_at,
    -- Только признак по рабочей дате станции; у подменного без учётной записи — false.
    'birthday',coalesce(private.ws_birthday_on(p.birth_date,c.business_date),false),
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
revoke all on function public.station_home_shift() from public,anon,service_role;
grant execute on function public.station_home_shift() to authenticated;

-- 4. Главная: именинники смены рабочего дня заведения сейчас — строка «Сегодня на смене день
-- рождения у …». Рабочий день и окно смен (как у «Смены сейчас», ws_day_bounds) считает сама
-- функция: вызывающий не выбирает ни дня, ни окна. Только тем, кто планирует график
-- (schedule.view_all в заведении); без права — пустой список, без ошибки.
create function public.home_shift_birthdays(p_venue uuid) returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare d date;begin
 if p_venue is null or not public.has_venue_permission(p_venue,'schedule.view_all') then return '[]'::jsonb;end if;
 d:=private.crm_venue_today(p_venue);
 return coalesce((select jsonb_agg(jsonb_build_object('userId',x.id,'firstName',x.first_name,'gender',x.gender)
   order by x.first_name,x.id) from(
  select distinct p.id,nullif(trim(p.first_name),'') as first_name,p.gender
   from private.ws_day_bounds(p_venue,d) b
   join public.schedule_shifts s on s.venue_id=p_venue and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
   join public.profiles p on p.id=s.user_id
   where private.ws_birthday_on(p.birth_date,d)) x),'[]'::jsonb);
end $$;
revoke all on function public.home_shift_birthdays(uuid) from public,anon,service_role;
grant execute on function public.home_shift_birthdays(uuid) to authenticated;

-- Проверка (как в 471/474). REVOKE/GRANT от не-владельца молча ничего не меняют; PL/pgSQL
-- связывает вызовы поздно — применённая не тем пользователем миграция пройдёт, а функции упадут
-- с «permission denied».
do $$declare o name;f text;tb text;fn text;begin
 foreach fn in array array['public.workstation_check_in(uuid,text,text,text)','public.workstation_check_in_self(uuid,uuid)',
  'public.station_home_shift()','public.home_shift_birthdays(uuid)'] loop
  select pg_get_userbyid(proowner) into o from pg_proc where oid=fn::regprocedure;
  foreach f in array array['private.ws_birthday_on(date,date)','private.crm_venue_today(uuid)','private.ws_birthday_claim(uuid,uuid,date)','private.ws_day_bounds(uuid,date)'] loop
   if not has_function_privilege(o,f,'execute') then
    raise exception 'Владелец % (%) не может вызвать %: применяйте 487 под supabase_admin',fn,o,f;end if;
  end loop;
  if not has_column_privilege(o,'public.profiles','birth_date','select') then
   raise exception 'Владелец % (%) не читает profiles.birth_date: применяйте 487 под supabase_admin',fn,o;end if;
 end loop;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.workstation_check_in(uuid,text,text,text)'::regprocedure;
 foreach f in array array['public.workstation_touch(uuid,text,text,text,uuid)','private.ws_pin_people(uuid,text)',
  'private.ws_pin_fail(uuid,text)','private.ws_check_in_mark(uuid,uuid,uuid,boolean)','private.crm_hall_clock(uuid)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец workstation_check_in (%) не может вызвать %: применяйте 487 под supabase_admin',o,f;end if;
 end loop;
 foreach tb in array array['public.payroll_employees','public.profiles','public.schedule_shifts','public.roles'] loop
  if not has_table_privilege(o,tb,'select') then
   raise exception 'Владелец workstation_check_in (%) не читает %: применяйте 487 под supabase_admin',o,tb;end if;
 end loop;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.workstation_check_in_self(uuid,uuid)'::regprocedure;
 if not has_function_privilege(o,'private.ws_check_in_mark(uuid,uuid,uuid,boolean)','execute')
   or not has_table_privilege(o,'private.workstation_home','select') then
  raise exception 'Владелец workstation_check_in_self (%) без прав на отметку или настройку звука: применяйте 487 под supabase_admin',o;end if;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.station_home_shift()'::regprocedure;
 if not has_table_privilege(o,'public.payroll_station_marks','select') then
  raise exception 'Владелец station_home_shift (%) не читает отметки станции: применяйте 487 под supabase_admin',o;end if;
 foreach f in array array['private.ws_home_venue()','private.ws_day_bounds(uuid,date)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец station_home_shift (%) не может вызвать %: применяйте 487 под supabase_admin',o,f;end if;
 end loop;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.home_shift_birthdays(uuid)'::regprocedure;
 if not has_function_privilege(o,'public.has_venue_permission(uuid,text)','execute')
   or not has_table_privilege(o,'public.schedule_shifts','select') then
  raise exception 'Владелец home_shift_birthdays (%) без прав на проверку права или смены: применяйте 487 под supabase_admin',o;end if;
 -- Права вызова.
 if has_function_privilege('anon','public.workstation_check_in(uuid,text,text,text)','execute')
   or has_function_privilege('authenticated','public.workstation_check_in(uuid,text,text,text)','execute')
   or not has_function_privilege('service_role','public.workstation_check_in(uuid,text,text,text)','execute') then
  raise exception 'workstation_check_in: права не применились';end if;
 if has_function_privilege('anon','public.workstation_check_in_self(uuid,uuid)','execute')
   or has_function_privilege('authenticated','public.workstation_check_in_self(uuid,uuid)','execute')
   or not has_function_privilege('service_role','public.workstation_check_in_self(uuid,uuid)','execute') then
  raise exception 'workstation_check_in_self: права не применились';end if;
 if has_function_privilege('anon','public.station_home_shift()','execute')
   or has_function_privilege('service_role','public.station_home_shift()','execute')
   or not has_function_privilege('authenticated','public.station_home_shift()','execute') then
  raise exception 'station_home_shift: права не применились';end if;
 if has_function_privilege('anon','public.home_shift_birthdays(uuid)','execute')
   or has_function_privilege('service_role','public.home_shift_birthdays(uuid)','execute')
   or not has_function_privilege('authenticated','public.home_shift_birthdays(uuid)','execute') then
  raise exception 'home_shift_birthdays: права не применились';end if;
 if has_function_privilege('anon','private.ws_birthday_on(date,date)','execute')
   or has_function_privilege('authenticated','private.ws_birthday_on(date,date)','execute') then
  raise exception 'ws_birthday_on: права не применились';end if;
 if has_function_privilege('anon','private.ws_birthday_claim(uuid,uuid,date)','execute')
   or has_function_privilege('authenticated','private.ws_birthday_claim(uuid,uuid,date)','execute')
   or has_table_privilege('anon','private.ws_birthday_greetings','select')
   or has_table_privilege('authenticated','private.ws_birthday_greetings','select')
   or has_table_privilege('service_role','private.ws_birthday_greetings','select') then
  raise exception 'ws_birthday_greetings: права не применились';end if;
end $$;
