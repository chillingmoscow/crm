-- Рабочая станция: отметка прихода по ПИНу и уникальность ПИНа в заведении.
-- Дизайн — docs/superpowers/specs/2026-11-30-station-checkin-design.md, план —
-- docs/superpowers/plans/2026-11-30-station-checkin.md (задача 1). Станции и вход по ПИНу —
-- миграции 455, 456.
--
-- Что появляется:
--   * public.payroll_station_marks — отметки прихода, сделанные на станции. Отдельная таблица,
--     а не сразу табель: отметка не должна отказывать из-за загрузки дня и не должна
--     затираться ею. Табель берёт их при загрузке дня (следующая миграция). fact_id — номер
--     строки табеля (external_id): своя последовательность с 9000000000000001, не пересекается
--     с id Quick Resto и с графиковыми (< 0);
--   * private.ws_pin_people — кто вводит этот ПИН: действующие сотрудники заведения по ПИНу
--     кассы (user_venue_roles.terminal_pin) и действующие подменные по ПИНу, выданному им для
--     Quick Resto (payroll_employees.quickresto_pin). Одна функция для входа и отметки:
--     ws_match_pin (вход, 456) теперь берёт из неё только учётные записи;
--   * public.workstation_check_in — «Отметить приход» (только service_role, как вход по ПИНу);
--   * public.workstation_check_in_self — отметка того, кто вошёл на станцию своим ПИНом;
--   * триггеры ПИНа: новое или изменённое значение — ровно 4 цифры и не занято другим
--     действующим сотрудником или подменным заведения. Уже сохранённые значения не проверяются,
--     кроме ПИНа сотрудника, которого возвращают в заведение: занятый — сбрасывается.
--
-- Значение ПИНа в журнал и в уведомления не пишется.
-- Функции станции принадлежат supabase_admin: на проде применять под ним (проверка в конце).

-- 1. Отметки станции.
create table public.payroll_station_marks(
 id uuid primary key default gen_random_uuid(),
 fact_id bigint generated always as identity(start with 9000000000000001) unique,
 account_id uuid not null,
 venue_id uuid not null,
 business_date date not null,
 employee_id uuid not null,
 -- Смена, к которой относится приход; null — отметка без смены в графике. Удалили смену —
 -- отметка остаётся без смены.
 shift_id uuid references public.schedule_shifts(id) on delete set null,
 -- До миллисекунд: время прихода проходит через JS Date при загрузке дня (470).
 marked_at timestamptz not null default date_trunc('milliseconds',now()),
 station_id uuid not null,
 -- Кто отметился (учётная запись); у подменного — null.
 created_by uuid references public.profiles(id) on delete set null,
 -- Тенантность (docs/CONVENTIONS.md): сотрудник и станция того же аккаунта и заведения.
 foreign key(account_id,venue_id,employee_id) references public.payroll_employees(account_id,venue_id,id),
 foreign key(account_id,station_id) references private.workstations(account_id,id)
);
-- Одна отметка на смену.
create unique index payroll_station_marks_shift_uidx on public.payroll_station_marks(employee_id,shift_id) where shift_id is not null;
create index payroll_station_marks_employee_idx on public.payroll_station_marks(account_id,venue_id,employee_id);
create index payroll_station_marks_station_idx on public.payroll_station_marks(account_id,station_id);
create index payroll_station_marks_shift_idx on public.payroll_station_marks(shift_id) where shift_id is not null;
create index payroll_station_marks_day_idx on public.payroll_station_marks(venue_id,business_date);
-- Отметки человека за день (выбор смены, «уже отметились»).
create index payroll_station_marks_employee_day_idx on public.payroll_station_marks(employee_id,business_date);
create index payroll_station_marks_created_by_idx on public.payroll_station_marks(created_by) where created_by is not null;
alter table public.payroll_station_marks enable row level security;
-- Пользователям — только через функции; сервер (загрузка дня) читает ключом сервиса.
revoke all on public.payroll_station_marks from public,anon,authenticated;

-- 2. Кто вводит ПИН. Сотрудник — с карточкой зарплаты этого заведения (employee_id) или без
-- неё (null); подменный — без учётной записи (user_id null). Подменный, у которого есть
-- учётная запись с тем же ПИНом, — тот же человек: одна строка (если эта учётная запись
-- действует — тот же отбор, что в первой части, иначе подменный остаётся сам по себе).
create function private.ws_pin_people(p_venue uuid,p_pin text) returns table(user_id uuid,employee_id uuid)
 language sql stable security definer set search_path=public,pg_catalog as $$
 select uvr.user_id,pe.id from public.user_venue_roles uvr
  join auth.users u on u.id=uvr.user_id
  left join public.payroll_employees pe on pe.venue_id=uvr.venue_id and pe.local_user_id=uvr.user_id
  where uvr.venue_id=p_venue and uvr.status='active' and uvr.fired_at is null
    and uvr.terminal_pin is not null and uvr.terminal_pin=p_pin
    and (u.banned_until is null or u.banned_until<=now())
 union all
 select null::uuid,e.id from public.payroll_employees e
  where e.venue_id=p_venue and e.casual and e.active
    and e.quickresto_pin is not null and e.quickresto_pin=p_pin
    and not exists(select 1 from public.user_venue_roles x join auth.users xu on xu.id=x.user_id
     where x.user_id=e.local_user_id and x.venue_id=e.venue_id and x.status='active' and x.fired_at is null and x.terminal_pin=p_pin
       and (xu.banned_until is null or xu.banned_until<=now()))
$$;

-- Вход по ПИНу (456): тот же отбор, только учётные записи — подменный на станцию не входит.
-- Набор пользователей тот же, что раньше: действующие незаблокированные сотрудники с этим ПИНом.
create or replace function private.ws_match_pin(p_venue uuid,p_pin text) returns setof uuid
 language sql stable security definer set search_path=public,pg_catalog as $$
 select distinct p.user_id from private.ws_pin_people(p_venue,p_pin) p where p.user_id is not null
$$;

-- 3. Сама отметка: станция st, человек (учётная запись u — у подменного null, сотрудник
-- зарплаты e). p_self — отметка при входе на станцию: только если сегодня есть неотмеченная
-- смена и приход сотрудника считается по станции (или переходная неделя: рабочий день раньше
-- даты перехода заведения, а приход пока по Quick Resto — отмечаются и там, и здесь); иначе
-- ничего не делает.
--
-- Рабочий день — станции (crm_venue_today): отметка в 00:30 относится к вчерашнему дню.
-- Правило выбора смены (решения Павла 01.12.2026):
--   1. У человека есть отмеченная смена этого рабочего дня, которая ещё не кончилась, —
--      «Вы уже отметились в HH:MM», ничего не меняется: повторный ввод ПИНа во время смены
--      ничего не пишет.
--   2. Иначе — самая ранняя неотмеченная опубликованная смена человека в этот рабочий день,
--      которая ещё не кончилась, как бы рано он ни пришёл (генеральная уборка за 6 часов до
--      смены — приход на эту смену). Вторая смена дня отмечается после конца первой.
--   3. Такой смены нет: отметка за день уже есть — «уже отметились» (время последней
--      отметки), нет — отметка без смены. Отметка без смены не мешает потом отметиться на
--      смену, которую поставили позже: смену получит она (ниже).
create function private.ws_check_in_mark(p_station uuid,p_user uuid,p_employee uuid,p_self boolean) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;e public.payroll_employees;d date;b record;sh uuid;m public.payroll_station_marks;
 nm text;g text;st text;src text;attached boolean:=false;begin
 select * into w from private.workstations where id=p_station;
 d:=private.crm_venue_today(w.venue_id);
 -- Отметки одного человека — по очереди: две одновременные не займут одну смену дважды.
 select * into e from public.payroll_employees where id=p_employee and venue_id=w.venue_id for update;
 if not found then raise exception 'Сотрудник не найден в зарплатном учёте заведения';end if;
 select * into b from private.ws_day_bounds(w.venue_id,d);
 -- 1. Отмеченная смена ещё идёт.
 select x.* into m from public.payroll_station_marks x
  join public.schedule_shifts s on s.id=x.shift_id
  where x.employee_id=e.id and x.business_date=d and s.ends_at>now()
    and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
  order by x.marked_at desc,x.fact_id desc limit 1;
 -- 2. Самая ранняя неотмеченная смена дня, которая ещё не кончилась.
 if m.id is null then
  select s.id into sh from public.schedule_shifts s
   where s.venue_id=w.venue_id and s.published and s.starts_at>=b.lo and s.starts_at<b.hi and s.ends_at>now()
     and (s.payroll_employee_id=e.id or (coalesce(p_user,e.local_user_id) is not null and s.user_id=coalesce(p_user,e.local_user_id)))
     and not exists(select 1 from public.payroll_station_marks x where x.employee_id=e.id and x.shift_id=s.id)
   order by s.starts_at,s.id
   limit 1;
 end if;
 if p_self then
  src:=private.payroll_attendance_source(e.id,d);
  -- Переходная неделя — только дни до даты перехода: правило «Quick Resto» после неё — только касса.
  if sh is null or not (src='workstation' or (src='quickresto' and exists(select 1 from public.payroll_settings ps
    where ps.account_id=w.account_id and ps.venue_id=w.venue_id and ps.station_marks_from>d))) then
   return jsonb_build_object('status','skipped');
  end if;
 end if;
 if m.id is null and sh is null then
  -- 3. Смены нет: «уже», если сегодня отметка есть.
  select * into m from public.payroll_station_marks x
   where x.employee_id=e.id and x.business_date=d
   order by x.marked_at desc,x.fact_id desc limit 1;
 elsif m.id is null then
  -- Человек уже отметился сегодня без смены (смену поставили позже или пришёл заранее):
  -- смена достаётся самой ранней такой отметке, если она до конца смены; новая не пишется —
  -- иначе опоздание считалось бы по повторному вводу ПИНа, а ранняя отметка висела бы без
  -- смены. Нижней границы нет (решение 01.12.2026): утренняя отметка при вечерней смене —
  -- приход на неё. Но только если раньше этой смены у человека нет своей смены дня, которая
  -- кончается после отметки: такая отметка — приход на ту, раннюю смену (так же решает
  -- загрузка дня, stationAttendance, и «Смена сейчас», 471), а сейчас пишется новая.
  select x.* into m from public.payroll_station_marks x
   join public.schedule_shifts s on s.id=sh
   where x.employee_id=e.id and x.business_date=d and x.shift_id is null and x.marked_at<s.ends_at
     and not exists(select 1 from public.schedule_shifts o
      where o.venue_id=w.venue_id and o.published and o.id<>s.id and o.starts_at>=b.lo and o.starts_at<b.hi
        and o.starts_at<s.starts_at and o.ends_at>x.marked_at
        and (o.payroll_employee_id=e.id or (coalesce(p_user,e.local_user_id) is not null and o.user_id=coalesce(p_user,e.local_user_id))))
   order by x.marked_at,x.fact_id limit 1;
  if m.id is not null then
   update public.payroll_station_marks set shift_id=sh where id=m.id returning * into m;
   attached:=true;
  end if;
 end if;
 if m.id is not null then
  st:='already';
 else
  insert into public.payroll_station_marks(account_id,venue_id,business_date,employee_id,shift_id,station_id,created_by)
   values(w.account_id,w.venue_id,d,e.id,sh,w.id,p_user) returning * into m;
  st:='marked';
 end if;
 if st='marked' or attached then
  -- День уже загружен — в пересчёт; идёт загрузка — пересчитать после неё (как правка смены, 426).
  -- Закрытый месяц не трогаем.
  update public.payroll_source_days sd
     set state=case when sd.state='loading' then sd.state else 'pending' end,
         error=case when sd.state='loading' then sd.error else null end,
         resync_requested=(sd.state='loading')
   where sd.venue_id=w.venue_id and sd.business_date=d and sd.state in('complete','error','loading')
     and not exists(select 1 from public.payroll_periods p
      where p.venue_id=sd.venue_id and p.month=date_trunc('month',sd.business_date)::date and p.status<>'draft');
  insert into public.audit_logs(account_id,legal_entity_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  select w.account_id,v.default_legal_entity_id,w.venue_id,p_user,'payroll.attendance.checked_in','payroll_employee',e.id,
    jsonb_build_object('markId',m.id,'shiftId',m.shift_id,'stationId',w.id,'name',e.name)
  from public.venues v where v.id=w.venue_id and st='marked';
 end if;
 select nullif(trim(p.first_name),''),p.gender into nm,g from public.profiles p where p.id=p_user;
 nm:=coalesce(nm,nullif(split_part(trim(e.name),' ',1),''),e.name);
 return jsonb_build_object('status',st,'markedAt',m.marked_at,'name',nm,'gender',g,'shiftId',m.shift_id);
end $$;

-- 4. «Отметить приход» на станции. Ошибки — в {error}, а не исключением: иначе откатились бы
-- счётчик неверных ПИНов и блокировка ввода (как workstation_pin_login, 456).
create function public.workstation_check_in(p_station uuid,p_key_hash text,p_pin text,p_ip text) returns jsonb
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
 return private.ws_check_in_mark(w.id,p.user_id,p.employee_id,false);
end $$;

-- 5. Отметка при входе на станцию по ПИНу (сервер зовёт её после workstation_session_open).
-- Ничего не делает ({status: 'skipped'}), если станция не действует, человек не работает в
-- заведении или не в зарплатном учёте, у него сегодня нет неотмеченной смены (или отмеченная
-- ещё идёт) или его приход считается не по станции (кроме переходной недели, см. п. 3):
-- управляющий, вошедший в выходной, не создаёт «отметку без смены».
create function public.workstation_check_in_self(p_user uuid,p_station uuid) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;e uuid;begin
 select * into w from private.workstations where id=p_station;
 if not found or w.status<>'active' then return jsonb_build_object('status','skipped');end if;
 select pe.id into e from public.payroll_employees pe
  join public.user_venue_roles uvr on uvr.user_id=pe.local_user_id and uvr.venue_id=pe.venue_id and uvr.status='active' and uvr.fired_at is null
  where pe.venue_id=w.venue_id and pe.local_user_id=p_user;
 if e is null then return jsonb_build_object('status','skipped');end if;
 return private.ws_check_in_mark(w.id,p_user,e,true);
end $$;

-- 6. ПИН: 4 цифры и свободен в заведении. Проверяется только новое или изменённое непустое
-- значение. INSERT … ON CONFLICT (импорт Quick Resto при подключении) вызывает триггер
-- вставки до проверки конфликта: ПИН, уже сохранённый у этой же строки, не проверяется. Занят — у другого действующего сотрудника или подменного (тот же отбор, что у
-- входа и отметки). Блокировка заведения — чтобы два одновременных сохранения не заняли один ПИН.
--
-- Возврат уволенного (staff_apply_restore, 315; повторный приём) — строка снова действует со
-- старым ПИНом, а его за это время могли выдать другому: такой ПИН проверяется тоже и, если
-- занят, сбрасывается (не отказ — возврат не должен падать из-за ПИНа). Сотрудник попадает в
-- «Нет ПИНа для рабочей станции», экран возврата предупреждает (restoreStaff).
create function private.ws_pin_guard_staff() returns trigger
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare back boolean:=tg_op='UPDATE' and new.status='active' and new.fired_at is null
  and not (old.status='active' and old.fired_at is null);
begin
 if new.terminal_pin is null or new.terminal_pin='' then return new;end if;
 if tg_op='UPDATE' and new.terminal_pin is not distinct from old.terminal_pin then
  if not back then return new;end if;
  perform pg_advisory_xact_lock(hashtextextended('ws_pin:'||new.venue_id::text,0));
  if exists(select 1 from private.ws_pin_people(new.venue_id,new.terminal_pin) p
    where p.user_id is distinct from new.user_id
      and not (p.user_id is null and exists(select 1 from public.payroll_employees x where x.id=p.employee_id and x.local_user_id=new.user_id))) then
   raise notice 'ПИН возвращённого сотрудника уже занят в заведении — ПИН сброшен';
   new.terminal_pin:=null;
  end if;
  return new;
 end if;
 if tg_op='INSERT' and exists(select 1 from public.user_venue_roles x
   where x.user_id=new.user_id and x.venue_id=new.venue_id and x.terminal_pin=new.terminal_pin) then return new;end if;
 if new.terminal_pin!~'^[0-9]{4}$' then raise exception 'ПИН — 4 цифры';end if;
 perform pg_advisory_xact_lock(hashtextextended('ws_pin:'||new.venue_id::text,0));
 if exists(select 1 from private.ws_pin_people(new.venue_id,new.terminal_pin) p
   where p.user_id is distinct from new.user_id
     and not (p.user_id is null and exists(select 1 from public.payroll_employees x where x.id=p.employee_id and x.local_user_id=new.user_id))) then
  raise exception 'Этот ПИН уже занят в заведении';
 end if;
 return new;
end $$;

create function private.ws_pin_guard_casual() returns trigger
 language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 -- ПИН кассы, оставшийся у карточки после перевода подменного в штат (412), не используется.
 if not new.casual or new.quickresto_pin is null or new.quickresto_pin='' then return new;end if;
 if tg_op='UPDATE' and new.quickresto_pin is not distinct from old.quickresto_pin then return new;end if;
 if tg_op='INSERT' and exists(select 1 from public.payroll_employees x
   where x.id=new.id and x.quickresto_pin=new.quickresto_pin) then return new;end if;
 if new.quickresto_pin!~'^[0-9]{4}$' then raise exception 'ПИН — 4 цифры';end if;
 perform pg_advisory_xact_lock(hashtextextended('ws_pin:'||new.venue_id::text,0));
 if exists(select 1 from private.ws_pin_people(new.venue_id,new.quickresto_pin) p
   where p.employee_id is distinct from new.id
     and (new.local_user_id is null or p.user_id is distinct from new.local_user_id)) then
  raise exception 'Этот ПИН уже занят в заведении';
 end if;
 return new;
end $$;

create trigger ws_pin_guard before insert or update of terminal_pin,status,fired_at on public.user_venue_roles
 for each row execute function private.ws_pin_guard_staff();
create trigger ws_pin_guard before insert or update of quickresto_pin on public.payroll_employees
 for each row execute function private.ws_pin_guard_casual();

-- 7. Права.
revoke all on function private.ws_pin_people(uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_check_in_mark(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
revoke all on function private.ws_pin_guard_staff() from public,anon,authenticated,service_role;
revoke all on function private.ws_pin_guard_casual() from public,anon,authenticated,service_role;
revoke all on function public.workstation_check_in(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.workstation_check_in_self(uuid,uuid) from public,anon,authenticated;
grant execute on function public.workstation_check_in(uuid,text,text,text),public.workstation_check_in_self(uuid,uuid) to service_role;

-- REVOKE/GRANT от не-владельца молча не меняют ничего — проверяем результат.
do $$declare f text;o name;begin
 foreach f in array array['private.ws_pin_people(uuid,text)','private.ws_match_pin(uuid,text)',
  'private.ws_check_in_mark(uuid,uuid,uuid,boolean)','private.ws_pin_guard_staff()','private.ws_pin_guard_casual()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция станции доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['public.workstation_check_in(uuid,text,text,text)','public.workstation_check_in_self(uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then
   raise exception 'Серверная функция станции: права не применились: %',f;end if;
 end loop;
 if has_table_privilege('authenticated','public.payroll_station_marks','select') or has_table_privilege('anon','public.payroll_station_marks','select')
  or has_table_privilege('authenticated','public.payroll_station_marks','insert') then
  raise exception 'Отметки станции доступны пользователям напрямую';end if;
 -- Отметка зовёт функции станции (455/456) и зарплаты с правами владельца: применённая не тем
 -- пользователем миграция пройдёт (PL/pgSQL связывает вызовы поздно), а отметка упадёт.
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.workstation_check_in(uuid,text,text,text)'::regprocedure;
 foreach f in array array['public.workstation_touch(uuid,text,text,text,uuid)','private.ws_pin_fail(uuid,text)',
  'private.crm_venue_today(uuid)','private.ws_day_bounds(uuid,date)','private.payroll_attendance_source(uuid,date)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец функций отметки (%) не может вызвать %: применяйте 469 под supabase_admin',o,f;end if;
 end loop;
 if not has_table_privilege(o,'auth.users','SELECT') then
  raise exception 'У роли % нет SELECT на auth.users: применяйте 469 под supabase_admin',o;end if;
end $$;
