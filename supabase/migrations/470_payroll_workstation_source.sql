-- Зарплата: отметки рабочей станции — источник прихода вместо Quick Resto.
-- Дизайн — docs/superpowers/specs/2026-11-30-station-checkin-design.md (§2–§4, §6), план —
-- docs/superpowers/plans/2026-11-30-station-checkin.md (задача 2). Отметки — миграция 469.
--
-- Что меняется:
--   * источник прихода 'workstation' (правила payroll_attendance_rules, сохранение источника);
--   * payroll_settings.station_marks_from — с какого рабочего дня заведение отмечает приход на
--     рабочей станции. Сотрудник без своего правила с этой даты — 'workstation', до неё —
--     'quickresto' (private.payroll_attendance_source; то же в TS — attendanceSourceAtDate);
--   * payroll_attendance.source: строки из отметок станции (external_id ≥ 9000000000000001,
--     последовательность payroll_station_marks.fact_id) — 'workstation';
--   * проверка строк табеля (payroll_schedule_fact_guard): строка станции — только по
--     существующей отметке; «удалённые в Quick Resto» отметки другого источника не учитываются;
--   * дисциплина (payroll_generate_discipline, тело из 438): опоздание и «нет отметки» — и для
--     источника 'workstation'; подменный с отметкой станции — опоздание, без отметки — без штрафа;
--   * приём из кандидатов с источником «Quick Resto» после перехода заведения — 'workstation';
--   * переход: private.payroll_switch_to_station_marks(дата) — заведениям с действующей
--     (не отозванной) станцией ставит дату перехода, а их сотрудникам, у которых на эту дату
--     приход по Quick Resto (своё правило или по умолчанию), добавляет правило 'workstation'
--     с этой даты (автор — система, причина «Переход на отметки рабочей станции»); правило
--     'quickresto', уже стоящее на дату после перехода, перекрывает правилом 'workstation' на
--     ту же дату — иначе с неё приход снова считался бы по Quick Resto.
--     Прошлые дни не пересчитываются.
--   * переходная неделя (решение Павла 01.12.2026): дата перехода — 2026-12-07, до неё
--     сотрудники отмечаются и в Quick Resto, и на станции. Пока приход сотрудника по Quick
--     Resto, отметки станции, привязанные к смене, загрузка дня кладёт в табель рядом с
--     отметками Quick Resto (src/lib/payroll/attendance.ts, stationAttendance): опоздание —
--     по более ранней из двух (дисциплина ниже берёт самую раннюю строку смены, номера станции
--     > 0), «нет отметки» — только если нет ни той, ни другой, оплата — одна на сотрудника и
--     день. Отметки станции без смены в переходную неделю в табель не попадают.
--
-- Дата перехода — первый полный рабочий день после выкатки — передаётся настройкой сессии
-- app.station_marks_from (переменная psql -v тут не годится: локальный `supabase db reset`
-- применяет миграции без psql и не знает её синтаксиса). На проде, под supabase_admin, файл
-- подаётся потоком, а настройка — первой строкой того же потока (одна сессия; `-c` вместе с
-- `-f` здесь не годится: файл лежит не в контейнере, а `-c … -f -` psql выполняет по-разному
-- в разных версиях):
--   { echo "set app.station_marks_from = '2026-12-07';"; cat supabase/migrations/470_payroll_workstation_source.sql; } \
--     | docker exec -i <контейнер БД> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1
-- Пробный прогон — тем же потоком с `sed 's/^commit;$/rollback;/'` вместо `cat`.
-- Без даты миграция падает, если есть хоть одна действующая станция (на чистой базе
-- `db reset` станций нет — переход не нужен). Дата должна быть позже текущего рабочего дня
-- каждого переводимого заведения (первый полный день). Повторный запуск перехода ничего не
-- меняет: заведение с уже заданной датой пропускается.
--
-- Станция появилась в заведении позже (после этой миграции) — перевести его вручную, под
-- supabase_admin, тем же переходом (он берёт только заведения с действующей станцией и без
-- даты перехода, ставит дату и правила 'workstation' сотрудникам на Quick Resto; правила
-- 'quickresto' на даты после перехода перекрывает правилом 'workstation' на ту же дату):
--   psql -U supabase_admin -v ON_ERROR_STOP=1 -c "
--     select private.crm_venue_today(venue_id) as business_day, venue_id
--       from private.workstations where status <> 'revoked';          -- дата — позже business_day
--     select private.payroll_switch_to_station_marks('ГГГГ-ММ-ДД');    -- сколько правил добавлено"
-- Передеплоить приложение после этого не нужно: загрузка дня читает дату из настроек.

begin;

-- 1. Источник 'workstation' и дата перехода заведения.
alter table public.payroll_attendance_rules drop constraint payroll_attendance_rules_source_check,
 add constraint payroll_attendance_rules_source_check check(source in ('quickresto','schedule','excluded','workstation'));
alter table public.payroll_settings add column station_marks_from date;
comment on column public.payroll_settings.station_marks_from is
 'С какого рабочего дня приход по умолчанию — отметки рабочей станции (миграция 470). null — Quick Resto.';

-- Генерируемый источник строки табеля. Выражение генерируемой колонки в PostgreSQL 15
-- (прод) не меняется на месте — колонку пересоздаём; от неё ничего не зависит.
alter table public.payroll_attendance drop column source;
alter table public.payroll_attendance add column source text generated always as (
 case when external_id<0 then 'schedule' when external_id>=9000000000000001 then 'workstation' else 'quickresto' end) stored;

-- 2. Источник прихода сотрудника на день: своё правило, иначе — по заведению.
create or replace function private.payroll_attendance_source(p_employee uuid,p_date date) returns text
 language sql stable security definer set search_path='' as $$
 select coalesce(
  (select source from public.payroll_attendance_rules where employee_id=p_employee and valid_from<=p_date order by valid_from desc,created_at desc,id desc limit 1),
  (select 'workstation' from public.payroll_employees e join public.payroll_settings ps on ps.account_id=e.account_id and ps.venue_id=e.venue_id
    where e.id=p_employee and ps.station_marks_from<=p_date),
  'quickresto');
$$;
revoke all on function private.payroll_attendance_source(uuid,date) from public,anon,authenticated;

-- 3. Смена источника вручную — тело из 420, добавлен 'workstation'.
create or replace function public.payroll_set_attendance_source(p_employee_id uuid,p_source text,p_valid_from date,p_reason text,p_expected_rule_id uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare a uuid;v uuid;u uuid;e public.payroll_employees;latest uuid;x uuid;
begin
 select s.a,s.v,s.u into a,v,u from private.payroll_scope('payroll.configure') s;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 select * into e from public.payroll_employees where id=p_employee_id and account_id=a and venue_id=v for update;
 if e.id is null then raise exception 'Сотрудник недоступен';end if;
 if e.casual then raise exception 'Выход подменного сотрудника уже учитывается по графику';end if;
 if p_source is null or p_source not in ('quickresto','schedule','excluded','workstation') or p_valid_from is null or length(trim(coalesce(p_reason,'')))<3 then raise exception 'Укажите источник, дату и причину';end if;
 if p_source='schedule' and e.local_user_id is null then raise exception 'Сначала свяжите сотрудника с графиком';end if;
 if p_valid_from<(select starts_on from public.payroll_settings where account_id=a and venue_id=v) then raise exception 'Дата раньше начала учёта';end if;
 if exists(select 1 from public.payroll_source_days where venue_id=v and state='loading') then raise exception 'Дождитесь завершения расчёта';end if;
 select id into latest from public.payroll_attendance_rules where employee_id=e.id order by valid_from desc,created_at desc,id desc limit 1;
 if latest is distinct from p_expected_rule_id then raise exception 'Условия изменились. Обновите данные';end if;
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason,created_by)
 values(a,v,e.id,p_source,p_valid_from,trim(p_reason),u) returning id into x;
 return x;
end $$;
revoke all on function public.payroll_set_attendance_source(uuid,text,date,text,uuid) from public,anon;
grant execute on function public.payroll_set_attendance_source(uuid,text,date,text,uuid) to authenticated;

-- 4. Проверка строки табеля — тело из 324. Добавлено:
--   * строка станции (external_id ≥ 9000000000000001) — только по отметке того же сотрудника,
--     дня и времени прихода: табель не принимает «отметку», которой не было;
--   * загрузка дня не передала отметку («Отметка удалена в Quick Resto»): у источника
--     «рабочая станция» не учитываются отметки Quick Resto, у другого источника — отметки
--     станции;
--   * выход по графику без отметки засчитывается и при источнике «рабочая станция».
create or replace function private.payroll_schedule_fact_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare src text := private.payroll_attendance_source(new.employee_id, new.business_date);
begin
  if src = 'excluded' then
    new.status := 'ignored';
    new.issue := 'Не участвует в зарплатном учёте';
    return new;
  end if;
  if new.status = 'deviation' and new.issue = 'Отметка удалена в Quick Resto' then
    if new.external_id < 0 then
      new.status := 'ignored';
      new.issue := 'Смена изменена в графике';
    elsif src = 'schedule' then
      new.status := 'ignored';
      new.issue := 'Выход учитывается по опубликованному графику';
    elsif new.external_id >= 9000000000000001 then
      if src <> 'workstation' then
        new.status := 'ignored';
        new.issue := 'Приход учитывается не по рабочей станции';
      else
        new.issue := 'Отметка рабочей станции не найдена';
      end if;
    elsif src = 'workstation' then
      new.status := 'ignored';
      new.issue := 'Приход учитывается по отметкам рабочей станции';
    end if;
  end if;
  if new.external_id >= 9000000000000001
     and (tg_op = 'INSERT' or new.employee_id is distinct from old.employee_id or new.starts_at is distinct from old.starts_at
          or new.business_date is distinct from old.business_date)
     and not exists (
       select 1 from public.payroll_station_marks m
       where m.fact_id = new.external_id and m.account_id = new.account_id and m.venue_id = new.venue_id
         and m.employee_id = new.employee_id and m.business_date = new.business_date
         -- До миллисекунд: время прихода проходит через JS при загрузке дня.
         and date_trunc('milliseconds', m.marked_at) = date_trunc('milliseconds', new.starts_at)
     ) then raise exception 'Отметка рабочей станции изменилась. Повторите расчёт'; end if;
  if new.external_id < 0 and new.status = 'confirmed' and not exists (
    select 1 from public.schedule_shifts s
    join public.payroll_employees e on e.id = new.employee_id and e.account_id = new.account_id and e.venue_id = s.venue_id
    join public.sales_settings cfg on cfg.account_id = e.account_id and cfg.venue_id = e.venue_id
    join public.payroll_settings pay on pay.account_id = e.account_id and pay.venue_id = e.venue_id
    left join public.payroll_schedule_reviews r on r.shift_id = s.id and r.employee_id = e.id and r.business_date = new.business_date
      and (r.snapshot->>'user_id')::uuid is not distinct from s.user_id
      and (r.snapshot->>'payroll_employee_id')::uuid is not distinct from s.payroll_employee_id
      and (r.snapshot->>'starts_at')::timestamptz = s.starts_at and (r.snapshot->>'ends_at')::timestamptz = s.ends_at
    where s.id = new.shift_id and s.venue_id = new.venue_id and s.payroll_fact_id = new.external_id
      and s.published and s.ends_at <= now() and s.starts_at = new.starts_at and s.ends_at = new.ends_at
      and ((s.starts_at at time zone cfg.timezone) - make_interval(hours => cfg.day_start_hour))::date = new.business_date
      and not exists (
        select 1 from public.payroll_attendance previous
        where previous.venue_id = s.venue_id and previous.employee_id = e.id and previous.shift_id = s.id
          and previous.business_date < new.business_date and previous.external_id > 0
          and previous.status = 'confirmed'
          and previous.starts_at < s.ends_at and previous.ends_at > s.starts_at
      )
      and (r.id is null or r.decision is distinct from 'exclude')
      and ((s.payroll_employee_id = e.id and e.casual) or
        (s.payroll_employee_id is null and s.user_id = e.local_user_id and (
          private.payroll_attendance_source(e.id, new.business_date) = 'schedule' or r.decision = 'include' or
          (r.id is null and private.payroll_attendance_source(e.id, new.business_date) in ('quickresto', 'workstation')
            and (e.active or exists (
              select 1 from public.payroll_attendance previous
              where previous.venue_id = s.venue_id and previous.business_date = new.business_date
                and previous.external_id = s.payroll_fact_id and previous.employee_id = e.id
                and previous.shift_id = s.id and previous.status = 'confirmed'
                and previous.starts_at = s.starts_at and previous.ends_at = s.ends_at
            ))
            and s.starts_at >= pay.schedule_fallback_from and exists (
              select 1 from public.sales_days d where d.account_id = e.account_id and d.venue_id = e.venue_id
                and d.business_date = new.business_date and d.status = 'complete'
            ))
        )))
  ) then raise exception 'Запись графика изменилась. Повторите расчёт'; end if;
  return new;
end $$;
revoke all on function private.payroll_schedule_fact_guard() from public,anon,authenticated;

-- 5. Штрафы дисциплины — тело из 438. Изменено: источник 'quickresto' или 'workstation'
-- (у станции отметки Quick Resto не считаются), подменный — и с отметкой станции,
-- текст «нет отметки» по источнику.
create or replace function private.payroll_generate_discipline()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  s public.payroll_discipline_settings; r record; x public.payroll_adjustments; sh public.schedule_shifts;
  entry_kind text; entry_medium text; entry_amount numeric; entry_reason text; entry_key text;
  late_minutes integer; previous integer; tz text; day_hour integer;
  released text := private.payroll_shift_fine_released_reason();
  -- Ключи, для которых по текущему графику штраф положен / точно не положен.
  wanted text[] := '{}'; cleared text[] := '{}';
begin
 if exists(select 1 from public.payroll_settings where account_id=new.account_id and venue_id=new.venue_id and new.business_date<=historical_through) then return new;end if;
 if new.state<>'complete' then return new;end if;
 select * into s from public.payroll_discipline_settings where venue_id=new.venue_id and account_id=new.account_id;
 if not s.enabled or s.venue_id is null or new.business_date<s.valid_from or new.business_date>=(now() at time zone (select timezone from public.venues where id=new.venue_id))::date then return new;end if;
 if exists(select 1 from public.payroll_periods where venue_id=new.venue_id and month=date_trunc('month',new.business_date)::date and status<>'draft') then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended(new.venue_id::text,0));
 select timezone into tz from public.venues where id=new.venue_id;
 select day_start_hour into day_hour from public.sales_settings where venue_id=new.venue_id;
 if tz is null or day_hour is null then return new;end if;
 for r in
 select e.id employee_id,e.casual casual,so.src,p.id shift_id,p.starts_at,p.ends_at,actual.starts_at actual_start,actual.ends_at actual_end,actual.id attendance_id,actual.status,
 (select count(*) from public.schedule_shifts other where other.venue_id=p.venue_id and (other.user_id=p.user_id or other.payroll_employee_id=p.payroll_employee_id) and other.published and other.starts_at<actual.ends_at and other.ends_at>actual.starts_at) matches
 from public.schedule_shifts p join public.payroll_employees e on e.venue_id=p.venue_id and e.active and (e.local_user_id=p.user_id or (e.casual and p.payroll_employee_id=e.id))
 cross join lateral(select private.payroll_attendance_source(e.id,new.business_date) src) so
 -- Отметка смены: у источника «рабочая станция» — только отметки станции (и графиковые до
 -- строгого правила), отметки Quick Resto не считаются. У источника «Quick Resto» в переходную
 -- неделю — и отметки Quick Resto, и отметки станции этой смены: берётся самая ранняя.
 left join lateral(select t.* from public.payroll_attendance t where t.venue_id=p.venue_id and t.employee_id=e.id and t.business_date=new.business_date and t.shift_id=p.id and t.status<>'ignored' and (t.external_id>0 or p.starts_at<s.missing_mark_strict_from) and (so.src<>'workstation' or t.source<>'quickresto') order by t.starts_at limit 1) actual on true
 -- Подменный отмечается на кассе своим кодом Quick Resto или ПИНом на рабочей станции.
 where so.src in ('quickresto','workstation') and (not e.casual or e.local_user_id=p.user_id or e.quickresto_id is not null or so.src='workstation') and p.venue_id=new.venue_id and p.published and (p.user_id is not null or p.payroll_employee_id is not null) and p.ends_at<now() and ((p.starts_at at time zone tz)-make_interval(hours=>day_hour))::date=new.business_date
 loop
  entry_kind:=null;entry_medium:='money';entry_amount:=0;entry_key:=r.shift_id||':attendance';
  if r.attendance_id is not null then cleared:=cleared||entry_key;end if;
  if r.attendance_id is null and s.missing_enabled and not r.casual and not exists(select 1 from public.payroll_attendance t where t.venue_id=new.venue_id and t.employee_id=r.employee_id and t.business_date=new.business_date and (t.external_id>0 or r.starts_at<s.missing_mark_strict_from) and (r.src<>'workstation' or t.source<>'quickresto')) and not exists(select 1 from public.payroll_schedule_reviews rv where rv.shift_id=r.shift_id and rv.employee_id=r.employee_id and rv.decision='include') then
   wanted:=wanted||entry_key;
   select * into x from public.payroll_adjustments where venue_id=new.venue_id and automation_key=entry_key;
   if x.id is null then
    select count(*) into previous from public.payroll_adjustments where venue_id=new.venue_id and employee_id=r.employee_id and origin='missing_clockin' and deleted_at is null and business_date>=date_trunc('month',new.business_date)::date and business_date<date_trunc('month',new.business_date)::date+interval '1 month';
    entry_kind:=case when previous=0 then 'warning' else 'deduction' end;entry_medium:=case when previous=0 then 'none' else 'money' end;entry_amount:=case when previous=0 then 0 else -s.missing_amount end;entry_reason:=case when r.src='workstation' then 'Нет отметки о смене на рабочей станции' else 'Нет отметки о смене Quick Resto' end;
    insert into public.payroll_adjustments(account_id,venue_id,employee_id,business_date,kind,medium,amount,reason,approved,managed,origin,automation_key)
    values(new.account_id,new.venue_id,r.employee_id,new.business_date,entry_kind,entry_medium,entry_amount,entry_reason,true,true,'missing_clockin',entry_key) on conflict(venue_id,automation_key) where automation_key is not null do nothing;
   elsif x.deleted_at is not null and x.deleted_by is null and x.delete_reason=released and x.employee_id=r.employee_id then
    update public.payroll_adjustments set deleted_at=null,delete_reason=null where id=x.id;
   end if;
  elsif r.actual_end is not null and r.matches=1 and s.late_enabled and r.status not in ('unlinked','open','missing') then
   entry_key:=r.shift_id||':lateness';
   late_minutes:=round(extract(epoch from (r.actual_start-r.starts_at))/60);
   if late_minutes>0 then
    wanted:=wanted||entry_key;
    entry_kind:=case when late_minutes<=s.late_grace then 'warning' else 'deduction' end;
    entry_medium:=case when entry_kind='warning' then 'none' when s.late_bonus then 'bonus' else 'money' end;
    entry_amount:=case when entry_kind='warning' then 0 else -private.payroll_lateness_fine(s,late_minutes) end;
    entry_reason:='Опоздание на '||late_minutes||' мин.';
    select * into x from public.payroll_adjustments where venue_id=new.venue_id and automation_key=entry_key;
    if x.id is null then
     insert into public.payroll_adjustments(account_id,venue_id,employee_id,business_date,kind,medium,amount,reason,approved,managed,origin,automation_key,external_state,rule_snapshot)
     values(new.account_id,new.venue_id,r.employee_id,new.business_date,entry_kind,entry_medium,entry_amount,entry_reason,true,true,'lateness',entry_key,case when entry_medium='bonus' then 'review' else 'not_required' end,
            jsonb_build_object('auto',jsonb_build_object('amount',entry_amount,'reason',entry_reason))) on conflict(venue_id,automation_key) where automation_key is not null do nothing;
    elsif x.employee_id=r.employee_id and (x.deleted_at is null or (x.deleted_by is null and x.delete_reason=released))
      and private.payroll_adjustment_auto_mutable(x.id) then
     if x.reason<>entry_reason and not private.payroll_adjustment_touched(x.id,x.amount,x.reason,x.rule_snapshot) then
      -- Минуты опоздания изменились (поменяли время смены) — пересчитываем.
      -- При тех же минутах сумму не трогаем: иначе смена ставок переписала
      -- бы прошлые штрафы.
      update public.payroll_adjustments
         set deleted_at=null,delete_reason=null,kind=entry_kind,reason=entry_reason,amount=entry_amount,
             rule_snapshot=x.rule_snapshot||jsonb_build_object('auto',jsonb_build_object('amount',entry_amount,'reason',entry_reason)),
             -- Способ списания (бонусы/деньги после сверки баланса) сохраняем;
             -- меняем только при переходе предупреждение ↔ штраф.
             medium=case when entry_kind='warning' then 'none' when x.kind='warning' then entry_medium else x.medium end,
             external_state=case
               when entry_kind='warning' then 'not_required'
               when x.kind='warning' then case when entry_medium='bonus' then 'review' else 'not_required' end
               else x.external_state end
       where id=x.id;
     elsif x.deleted_at is not null then
      update public.payroll_adjustments set deleted_at=null,delete_reason=null where id=x.id;
     end if;
    end if;
   else
    cleared:=cleared||entry_key;
   end if;
  end if;
  if r.attendance_id is not null and s.unclosed_enabled and (r.actual_end is null or r.actual_end-r.actual_start>interval '24 hours') and r.actual_start<now()-interval '24 hours' then
   insert into public.payroll_adjustments(account_id,venue_id,employee_id,business_date,kind,amount,reason,approved,managed,origin,automation_key)
   values(new.account_id,new.venue_id,r.employee_id,new.business_date,'deduction',-s.unclosed_amount,'Не закрыта персональная смена',true,true,'unclosed_shift',r.attendance_id||':unclosed') on conflict(venue_id,automation_key) where automation_key is not null do nothing;
  end if;
 end loop;

 -- Штрафы дня, которые больше не положены по графику.
 for x in
  select a.* from public.payroll_adjustments a
  where a.venue_id=new.venue_id and a.business_date=new.business_date and a.deleted_at is null and a.managed
    and a.origin in ('missing_clockin','lateness') and a.automation_key ~ '^[0-9a-f-]{36}:(attendance|lateness)$'
    and not (a.automation_key = any(wanted))
  for update
 loop
  select * into sh from public.schedule_shifts where id=split_part(x.automation_key,':',1)::uuid;
  if not (
       x.automation_key = any(cleared)
       -- Смену удалили, сняли с публикации, перенесли на другой день или отдали другому.
       or sh.id is null or not sh.published
       or ((sh.starts_at at time zone tz)-make_interval(hours=>day_hour))::date is distinct from x.business_date
       or not exists(select 1 from public.payroll_employees e where e.id=x.employee_id and (e.local_user_id=sh.user_id or (e.casual and sh.payroll_employee_id=e.id)))
     ) then continue; end if;
  if not private.payroll_adjustment_auto_mutable(x.id) then continue; end if;
  update public.payroll_adjustments set deleted_at=now(),deleted_by=null,delete_reason=released where id=x.id;
 end loop;
 return new;
end $function$;
revoke all on function private.payroll_generate_discipline() from public,anon,authenticated;

-- 6. Приём из кандидатов: форма найма передаёт «Quick Resto». В заведении, перешедшем на
-- отметки станции, новый сотрудник — на станции: с даты приёма, если она не раньше перехода,
-- иначе Quick Resto до перехода и станция с даты перехода (как у остальных при переходе).
create function private.payroll_hire_attendance_rules(p_account uuid,p_venue uuid,p_employee uuid,p_source text,p_from date,p_actor uuid)
 returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare switch_on date;
begin
 select station_marks_from into switch_on from public.payroll_settings where account_id=p_account and venue_id=p_venue;
 insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason,created_by)
 values(p_account,p_venue,p_employee,case when p_source='quickresto' and switch_on<=p_from then 'workstation' else p_source end,p_from,'Приём из кандидатов',p_actor);
 if p_source='quickresto' and switch_on>p_from then
  insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason,created_by)
  values(p_account,p_venue,p_employee,'workstation',switch_on,'Переход на отметки рабочей станции',null);
 end if;
end $$;
revoke all on function private.payroll_hire_attendance_rules(uuid,uuid,uuid,text,date,uuid) from public,anon,authenticated,service_role;
-- Зовёт её candidate_finish_hire (SECURITY DEFINER), чей владелец не меняется от create or
-- replace ниже: на проде это может быть postgres, а функцию создаёт supabase_admin — без
-- явного права приём упал бы «permission denied» (как ws_context в 455). Проверка — в п. 8.
grant execute on function private.payroll_hire_attendance_rules(uuid,uuid,uuid,text,date,uuid) to postgres;

-- Тело candidate_finish_hire (351) большое — меняется одна вставка, с проверкой, что она на месте.
do $$
declare
  definition text := pg_get_functiondef('public.candidate_finish_hire(uuid)'::regprocedure);
  old_rule text := 'insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason,created_by) values(h.account_id,v,emp,h.input->>''attendance_source'',d,''Приём из кандидатов'',h.actor_id);';
begin
  if strpos(definition, old_rule) = 0 then raise exception 'Не найден источник прихода при приёме из кандидатов'; end if;
  execute replace(definition, old_rule,
    'perform private.payroll_hire_attendance_rules(h.account_id,v,emp,h.input->>''attendance_source'',d,h.actor_id);');
end $$;

-- 7. Переход заведений со станцией на отметки рабочей станции.
create function private.payroll_switch_to_station_marks(p_from date) returns integer
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare n integer;
begin
 if p_from is null then raise exception 'Укажите дату перехода на отметки рабочей станции';end if;
 -- Первый полный рабочий день: сегодняшний уже начался с отметками Quick Resto, а прошлые
 -- дни не пересчитываются.
 if exists(select 1 from public.payroll_settings ps join private.workstations w on w.account_id=ps.account_id and w.venue_id=ps.venue_id
   where ps.station_marks_from is null and w.status<>'revoked' and p_from<=private.crm_venue_today(ps.venue_id)) then
  raise exception 'Дата перехода % — не позже текущего рабочего дня заведения со станцией. Нужен первый полный рабочий день',p_from;
 end if;
 with switched as (
  update public.payroll_settings ps set station_marks_from=p_from
   where ps.station_marks_from is null
     and exists(select 1 from private.workstations w where w.account_id=ps.account_id and w.venue_id=ps.venue_id and w.status<>'revoked')
  returning ps.account_id,ps.venue_id),
 from_date as (
  insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason,created_by)
  select e.account_id,e.venue_id,e.id,'workstation',p_from,'Переход на отметки рабочей станции',null
  from switched x join public.payroll_employees e on e.account_id=x.account_id and e.venue_id=x.venue_id
  where coalesce((select r.source from public.payroll_attendance_rules r where r.employee_id=e.id and r.valid_from<=p_from
    order by r.valid_from desc,r.created_at desc,r.id desc limit 1),'quickresto')='quickresto'
  returning 1),
 -- Правило «Quick Resto», уже поставленное на дату после перехода, вернуло бы кассу с этой
 -- даты: перекрываем его правилом станции на ту же дату (из правил одной даты действует
 -- более позднее). Само правило остаётся в истории.
 future as (
  insert into public.payroll_attendance_rules(account_id,venue_id,employee_id,source,valid_from,reason,created_by)
  select r.account_id,r.venue_id,r.employee_id,'workstation',r.valid_from,'Переход на отметки рабочей станции',null
  from switched x join public.payroll_attendance_rules r on r.account_id=x.account_id and r.venue_id=x.venue_id
  where r.source='quickresto' and r.valid_from>p_from
  returning 1)
 select (select count(*) from from_date)+(select count(*) from future) into n;
 return n;
end $$;
revoke all on function private.payroll_switch_to_station_marks(date) from public,anon,authenticated,service_role;

do $$
declare
  raw text := nullif(trim(current_setting('app.station_marks_from', true)), '');
  d date; n integer;
begin
  if raw is null then
    if exists(select 1 from private.workstations where status<>'revoked') then
      raise exception 'Миграция 470: укажите дату перехода на отметки рабочей станции (первый полный рабочий день после выкатки) первой строкой потока: set app.station_marks_from = ''ГГГГ-ММ-ДД''; — см. шапку миграции';
    end if;
    raise notice 'Действующих рабочих станций нет — переход на отметки станции не нужен';
    return;
  end if;
  if raw !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Дата перехода — в виде ГГГГ-ММ-ДД, получено «%»', raw; end if;
  d := raw::date;
  n := private.payroll_switch_to_station_marks(d);
  raise notice 'Переход на отметки рабочей станции с %: правил источника добавлено — %', d, n;
end $$;

-- 8. Самопроверки.
do $$
declare f text; o name;
begin
  foreach f in array array['private.payroll_attendance_source(uuid,date)','private.payroll_schedule_fact_guard()',
    'private.payroll_generate_discipline()','private.payroll_switch_to_station_marks(date)',
    'private.payroll_hire_attendance_rules(uuid,uuid,uuid,text,date,uuid)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Внутренняя функция % доступна пользователям', f;
    end if;
  end loop;
  if has_function_privilege('service_role', 'private.payroll_switch_to_station_marks(date)', 'execute')
     or has_function_privilege('service_role', 'private.payroll_hire_attendance_rules(uuid,uuid,uuid,text,date,uuid)', 'execute') then
    raise exception 'Переход на отметки станции доступен ключу сервиса';
  end if;
  if has_function_privilege('anon', 'public.payroll_set_attendance_source(uuid,text,date,text,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.payroll_set_attendance_source(uuid,text,date,text,uuid)', 'execute') then
    raise exception 'Права на payroll_set_attendance_source изменились';
  end if;
  if not has_column_privilege('authenticated', 'public.payroll_attendance', 'source', 'select')
     or not has_column_privilege('authenticated', 'public.payroll_settings', 'station_marks_from', 'select') then
    raise exception 'Пользователь не читает источник строки табеля или дату перехода';
  end if;
  if strpos(pg_get_functiondef('public.candidate_finish_hire(uuid)'::regprocedure), 'private.payroll_hire_attendance_rules(') = 0 then
    raise exception 'Приём из кандидатов не учитывает переход на отметки станции';
  end if;
  -- Владельцы вызывающих функций могут вызвать то, что зовут, и читать отметки станции:
  -- REVOKE/GRANT и поздняя привязка PL/pgSQL иначе сломали бы приём и загрузку дня только на проде.
  select pg_get_userbyid(proowner) into o from pg_proc where oid = 'public.candidate_finish_hire(uuid)'::regprocedure;
  if not has_function_privilege(o, 'private.payroll_hire_attendance_rules(uuid,uuid,uuid,text,date,uuid)', 'execute') then
    raise exception 'Владелец candidate_finish_hire (%) не может вызвать payroll_hire_attendance_rules: нужен grant execute', o;
  end if;
  foreach f in array array['private.payroll_schedule_fact_guard()', 'private.payroll_generate_discipline()'] loop
    select pg_get_userbyid(proowner) into o from pg_proc where oid = f::regprocedure;
    if not has_function_privilege(o, 'private.payroll_attendance_source(uuid,date)', 'execute') then
      raise exception 'Владелец % (%) не может вызвать payroll_attendance_source', f, o;
    end if;
  end loop;
  select pg_get_userbyid(proowner) into o from pg_proc where oid = 'private.payroll_schedule_fact_guard()'::regprocedure;
  if not has_table_privilege(o, 'public.payroll_station_marks', 'select') then
    raise exception 'Владелец payroll_schedule_fact_guard (%) не читает payroll_station_marks', o;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
