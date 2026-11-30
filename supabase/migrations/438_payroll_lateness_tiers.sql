-- Ступени штрафа за опоздание.
--
-- Раньше сумма считалась одной формулой: «N ₽ за каждые начатые M минут, не
-- больше X за смену». Владелец хочет мягкое начало (до 10 мин — 100 ₽, до 15 —
-- 300 ₽), а дальше — прежнюю формулу целиком. Ступени задаются в «Оплате
-- труда» → «Дисциплина»: список «до N минут — сумма», по возрастанию минут.
-- Опоздание, которое не попало ни в одну ступень, считается прежней формулой.
-- Пустой список — поведение как раньше.

alter table public.payroll_discipline_settings
  add column if not exists late_tiers jsonb not null default '[]'::jsonb;

alter table public.payroll_discipline_settings
  drop constraint if exists payroll_discipline_late_tiers_array;
alter table public.payroll_discipline_settings
  add constraint payroll_discipline_late_tiers_array check (jsonb_typeof(late_tiers) = 'array');

-- Колонки таблицы читаются пользователем целиком (grant select на таблицу в 248),
-- отдельный grant новой колонке не нужен.

-- Сумма штрафа за опоздание на p_minutes минут (без учёта предупреждения).
create or replace function private.payroll_lateness_fine(s public.payroll_discipline_settings, p_minutes integer)
returns numeric
language sql
immutable
set search_path = public, pg_catalog
as $$
  select least(
    coalesce(
      (select (t->>'amount')::numeric
         from jsonb_array_elements(coalesce(s.late_tiers, '[]'::jsonb)) t
        where p_minutes <= (t->>'minutes')::integer
        order by (t->>'minutes')::integer
        limit 1),
      ceil(p_minutes::numeric / greatest(s.late_step, 1)) * s.late_amount
    ),
    s.late_max
  )
$$;

revoke all on function private.payroll_lateness_fine(public.payroll_discipline_settings, integer) from public, anon, authenticated;

-- Сохранение настроек: тело — из 248, добавлены ступени.
create or replace function public.payroll_save_discipline(p_input jsonb) returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare a uuid:=public.get_active_account_id();v uuid:=public.get_active_venue_id();old public.payroll_discipline_settings;step jsonb;prev integer:=0;tiers jsonb:=coalesce(p_input->'late_tiers','[]'::jsonb);
begin
 if auth.uid() is null or a is null or v is null or not public.has_permission('payroll.configure') then raise exception 'Нет доступа';end if;
 select * into old from public.payroll_discipline_settings where account_id=a and venue_id=v for update;
 if old.version<>(p_input->>'version')::integer or old.version is null then raise exception 'Настройки изменились. Обновите страницу';end if;
 if jsonb_typeof(p_input->'warning_steps')<>'array' or jsonb_array_length(p_input->'warning_steps')>20 then raise exception 'Проверьте шкалу предупреждений';end if;
 for step in select * from jsonb_array_elements(p_input->'warning_steps') loop
 if (step->>'count')::integer<=prev or (step->>'count')::integer>1000 or (step->>'amount')::numeric<=0 or (step->>'amount')::numeric>1000000 then raise exception 'Пороги должны возрастать, суммы — быть положительными';end if;prev:=(step->>'count')::integer;
 end loop;
 if jsonb_typeof(tiers)<>'array' or jsonb_array_length(tiers)>10 then raise exception 'Проверьте ступени штрафа за опоздание';end if;
 prev:=(p_input->>'late_grace')::integer;
 for step in select * from jsonb_array_elements(tiers) loop
  if jsonb_typeof(step)<>'object' or step - array['minutes','amount'] <> '{}'::jsonb
     or (step->>'minutes') is null or (step->>'amount') is null then raise exception 'Проверьте ступени штрафа за опоздание';end if;
  if (step->>'minutes')::integer<=prev or (step->>'minutes')::integer>1440 then raise exception 'Минуты в ступенях должны возрастать и быть больше времени предупреждения';end if;
  if (step->>'amount')::numeric<=0 or (step->>'amount')::numeric>1000000 then raise exception 'Сумма ступени должна быть положительной';end if;
  prev:=(step->>'minutes')::integer;
 end loop;
 update public.payroll_discipline_settings set enabled=(p_input->>'enabled')::boolean,warning_steps=p_input->'warning_steps',late_enabled=(p_input->>'late_enabled')::boolean,late_grace=(p_input->>'late_grace')::integer,late_step=(p_input->>'late_step')::integer,late_amount=(p_input->>'late_amount')::numeric,late_max=(p_input->>'late_max')::numeric,late_tiers=tiers,late_bonus=(p_input->>'late_bonus')::boolean,missing_enabled=(p_input->>'missing_enabled')::boolean,missing_amount=(p_input->>'missing_amount')::numeric,unclosed_enabled=(p_input->>'unclosed_enabled')::boolean,unclosed_amount=(p_input->>'unclosed_amount')::numeric,version=version+1,updated_at=now(),updated_by=auth.uid() where venue_id=v;
 insert into public.payroll_events(account_id,venue_id,entity_id,action,actor_id,details) values(a,v,v,'discipline_settings',auth.uid(),jsonb_build_object('before',to_jsonb(old),'after',p_input));
end $$;
revoke all on function public.payroll_save_discipline(jsonb) from public,anon;
grant execute on function public.payroll_save_discipline(jsonb) to authenticated;

-- Начисление штрафов дня: тело — из 346, сумма опоздания — через payroll_lateness_fine.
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
 select e.id employee_id,e.casual casual,p.id shift_id,p.starts_at,p.ends_at,actual.starts_at actual_start,actual.ends_at actual_end,actual.id attendance_id,actual.status,
 (select count(*) from public.schedule_shifts other where other.venue_id=p.venue_id and (other.user_id=p.user_id or other.payroll_employee_id=p.payroll_employee_id) and other.published and other.starts_at<actual.ends_at and other.ends_at>actual.starts_at) matches
 from public.schedule_shifts p join public.payroll_employees e on e.venue_id=p.venue_id and e.active and (e.local_user_id=p.user_id or (e.casual and e.quickresto_id is not null and p.payroll_employee_id=e.id))
 left join lateral(select t.* from public.payroll_attendance t where t.venue_id=p.venue_id and t.employee_id=e.id and t.business_date=new.business_date and t.shift_id=p.id and t.status<>'ignored' and (t.external_id>0 or p.starts_at<s.missing_mark_strict_from) order by t.starts_at limit 1) actual on true
 where private.payroll_attendance_source(e.id,new.business_date)='quickresto' and p.venue_id=new.venue_id and p.published and (p.user_id is not null or p.payroll_employee_id is not null) and p.ends_at<now() and ((p.starts_at at time zone tz)-make_interval(hours=>day_hour))::date=new.business_date
 loop
  entry_kind:=null;entry_medium:='money';entry_amount:=0;entry_key:=r.shift_id||':attendance';
  if r.attendance_id is not null then cleared:=cleared||entry_key;end if;
  if r.attendance_id is null and s.missing_enabled and not r.casual and not exists(select 1 from public.payroll_attendance t where t.venue_id=new.venue_id and t.employee_id=r.employee_id and t.business_date=new.business_date and (t.external_id>0 or r.starts_at<s.missing_mark_strict_from)) and not exists(select 1 from public.payroll_schedule_reviews rv where rv.shift_id=r.shift_id and rv.employee_id=r.employee_id and rv.decision='include') then
   wanted:=wanted||entry_key;
   select * into x from public.payroll_adjustments where venue_id=new.venue_id and automation_key=entry_key;
   if x.id is null then
    select count(*) into previous from public.payroll_adjustments where venue_id=new.venue_id and employee_id=r.employee_id and origin='missing_clockin' and deleted_at is null and business_date>=date_trunc('month',new.business_date)::date and business_date<date_trunc('month',new.business_date)::date+interval '1 month';
    entry_kind:=case when previous=0 then 'warning' else 'deduction' end;entry_medium:=case when previous=0 then 'none' else 'money' end;entry_amount:=case when previous=0 then 0 else -s.missing_amount end;entry_reason:='Нет отметки о смене Quick Resto';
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

-- ---------------------------------------------------------------------------
-- 2. Удаление смены с невыполненной задачей

do $$
begin
  if has_function_privilege('anon', 'public.payroll_save_discipline(jsonb)', 'execute') then
    raise exception 'payroll_save_discipline доступна анониму';
  end if;
  if has_function_privilege('authenticated', 'private.payroll_lateness_fine(public.payroll_discipline_settings,integer)', 'execute') then
    raise exception 'payroll_lateness_fine доступна пользователям';
  end if;
end
$$;

notify pgrst, 'reload schema';
