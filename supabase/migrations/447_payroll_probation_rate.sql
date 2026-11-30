-- Пониженная ставка для новичков (Павел, 30.11.2026).
--
-- В условиях оплаты должности (payroll_rule_versions.config) появляются три
-- ключа: сколько месяцев от даты трудоустройства действует пониженная ставка
-- (probation_months, 0–12; 0 — выключено), на сколько рублей меньше выход
-- (probation_base_cut) и на сколько процентных пунктов меньше процент от
-- продаж (probation_percent_cut). Сам расчёт — в приложении (computeAccrual).
--
-- public.payroll_command (последнее тело — 384, на проде совпадает с ним
-- 30.11.2026): ветка 'rule' принимает новые ключи и проверяет их значения.
-- Остальное тело не меняется.
--
-- Применять от supabase_admin; свои begin/commit — без `psql -1`.

begin;

create or replace function public.payroll_command(p_action text, p_input jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare a uuid;v uuid;u uuid;perm text;x uuid;emp public.payroll_employees;m public.payroll_models;p public.payroll_periods;
 r public.payroll_attendance;plan public.schedule_shifts;reason text:=trim(coalesce(p_input->>'reason',''));v_month date;amount numeric;
begin
 perm:=case p_action when 'period' then 'payroll.approve' when 'attendance' then 'payroll.review' when 'missing_shift' then 'payroll.review' when 'adjustment' then 'payroll.review' when 'approve_adjustment' then 'payroll.approve' else 'payroll.configure' end;
 select s.a,s.v,s.u into a,v,u from private.payroll_scope(perm) s;
 if a is null or v is null then raise exception 'Выберите заведение';end if;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 if p_action in ('employee','rule','qualification','attendance','missing_shift','adjustment','approve_adjustment','settings','new_employee') and exists(select 1 from public.payroll_source_days where venue_id=v and state='loading') then raise exception 'Дождитесь обновления расчёта перед изменением условий';end if;
 if p_action='initialize' then
  if exists(select 1 from public.payroll_settings where venue_id=v) then raise exception 'Настройка уже выполнена';end if;
  insert into public.payroll_settings(account_id,venue_id,starts_on,quickresto_venue_id,enabled) values(a,v,(p_input->>'starts_on')::date,(p_input->>'quickresto_venue_id')::bigint,true) returning venue_id into x;
 elsif p_action='model' then
  if coalesce(length(trim(p_input->>'name')),0)<2 or coalesce(length(trim(p_input->>'role_name')),0)<2 then raise exception 'Введите название модели и должность';end if;
  insert into public.payroll_models(account_id,venue_id,name,role_name,basis,monthly_amount,tips,experience,knowledge_amount,food_amount,cleaner_bonus)
  values(a,v,trim(p_input->>'name'),trim(p_input->>'role_name'),p_input->>'basis',coalesce((p_input->>'monthly_amount')::numeric,0),coalesce((p_input->>'tips')::boolean,false),coalesce((p_input->>'experience')::boolean,false),coalesce((p_input->>'knowledge_amount')::numeric,0),coalesce((p_input->>'food_amount')::numeric,0),coalesce((p_input->>'cleaner_bonus')::numeric,0)) returning id into x;
 elsif p_action='new_employee' then
  if not exists(select 1 from public.user_venue_roles where user_id=(p_input->>'local_user_id')::uuid and venue_id=v and status='active' and fired_at is null) then raise exception 'Сотрудник не работает в заведении';end if;
  select * into m from public.payroll_models where id=(p_input->>'model_id')::uuid and venue_id=v and account_id=a and not archived;
  if m.id is null then raise exception 'Модель оплаты недоступна';end if;
  insert into public.payroll_employees(account_id,venue_id,local_user_id,name,model_id,role_name,hired_on,quickresto_id)
  select a,v,profile.id,trim(concat_ws(' ',profile.first_name,profile.last_name)),m.id,m.role_name,(p_input->>'hired_on')::date,
   (select l.external_id::bigint from public.external_entity_links l where l.account_id=a and l.provider='quickresto' and l.entity_type='staff' and l.local_id=profile.id and l.external_id ~ '^[0-9]+$' limit 1)
  from public.profiles profile where profile.id=(p_input->>'local_user_id')::uuid returning id into x;
 elsif p_action='employee' then
  select * into emp from public.payroll_employees where id=(p_input->>'id')::uuid and account_id=a and venue_id=v for update;
  if emp.id is null then raise exception 'Сотрудник не найден';end if;
  if p_input ? 'model_id' and not exists(select 1 from public.payroll_models where id=(p_input->>'model_id')::uuid and account_id=a and venue_id=v and not archived) then raise exception 'Модель оплаты недоступна';end if;
  if p_input ? 'local_user_id' and nullif(p_input->>'local_user_id','') is not null and not exists(select 1 from public.user_venue_roles where user_id=(p_input->>'local_user_id')::uuid and venue_id=v and status='active' and fired_at is null) then raise exception 'Сотрудник не работает в заведении';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and status<>'draft') and p_input ? 'opening_balance' then raise exception 'Для изменения после проверки ведомости используйте новую версию ставки или корректировку';end if;
  if p_input ? 'model_id' and (p_input->>'model_id')::uuid is distinct from emp.model_id then
   if (p_input->>'valid_from')::date is null then raise exception 'Укажите дату назначения модели';end if;
   if exists(select 1 from public.payroll_periods where venue_id=v and status<>'draft' and month+interval '1 month'>(p_input->>'valid_from')::date) then raise exception 'Утверждённые условия оплаты защищены';end if;
   if not exists(select 1 from public.payroll_employee_models where employee_id=emp.id) and emp.model_id is not null then insert into public.payroll_employee_models(account_id,venue_id,employee_id,model_id,valid_from) select a,v,emp.id,emp.model_id,starts_on from public.payroll_settings where venue_id=v;end if;
   insert into public.payroll_employee_models(account_id,venue_id,employee_id,model_id,valid_from,created_by) values(a,v,emp.id,(p_input->>'model_id')::uuid,(p_input->>'valid_from')::date,u);
  end if;
  update public.payroll_employees set model_id=case when p_input ? 'model_id' then (p_input->>'model_id')::uuid else model_id end,
   local_user_id=case when p_input ? 'local_user_id' then nullif(p_input->>'local_user_id','')::uuid else local_user_id end,
   role_name=case when p_input ? 'model_id' then (select role_name from public.payroll_models where id=(p_input->>'model_id')::uuid) else role_name end,opening_balance=coalesce((p_input->>'opening_balance')::numeric,opening_balance),opening_confirmed=coalesce((p_input->>'opening_confirmed')::boolean,opening_confirmed) where id=emp.id;
  x:=emp.id;
 elsif p_action='rule' then
  select * into m from public.payroll_models where id=(p_input->>'model_id')::uuid and account_id=a and venue_id=v;
  if m.id is null then raise exception 'Модель не найдена';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and status<>'draft' and month+interval '1 month'>(p_input->>'valid_from')::date) then raise exception 'Проверенный период защищён от изменения ставок';end if;
  if p_input ? 'employee_id' and not exists(select 1 from public.payroll_employees where id=(p_input->>'employee_id')::uuid and venue_id=v and account_id=a and model_id=m.id) then raise exception 'Сотрудник и модель не соответствуют';end if;
  if p_input ? 'config' then
   if jsonb_typeof(p_input->'config')<>'object' or exists(select 1 from jsonb_each(p_input->'config') z where z.key not in ('knowledge_amount','food_amount','cleaner_bonus','tips','experience','basis','shift_pay','extras_enabled','probation_months','probation_base_cut','probation_percent_cut')) then raise exception 'Некорректные параметры модели';end if;
   if p_input->'config' ? 'probation_months' and (jsonb_typeof(p_input->'config'->'probation_months')<>'number' or (p_input->'config'->>'probation_months')::numeric not in (0,1,2,3,4,5,6,7,8,9,10,11,12)) then raise exception 'Срок пониженной ставки — от 0 до 12 месяцев';end if;
   if p_input->'config' ? 'probation_base_cut' and (jsonb_typeof(p_input->'config'->'probation_base_cut')<>'number' or (p_input->'config'->>'probation_base_cut')::numeric<0 or (p_input->'config'->>'probation_base_cut')::numeric>1000000) then raise exception 'Некорректное понижение выхода';end if;
   if p_input->'config' ? 'probation_percent_cut' and (jsonb_typeof(p_input->'config'->'probation_percent_cut')<>'number' or (p_input->'config'->>'probation_percent_cut')::numeric<0 or (p_input->'config'->>'probation_percent_cut')::numeric>100) then raise exception 'Некорректное понижение процента';end if;
   if exists(select 1 from jsonb_each(p_input->'config') z where z.key in ('knowledge_amount','food_amount','cleaner_bonus') and (jsonb_typeof(z.value)<>'number' or (z.value::text)::numeric<0 or (z.value::text)::numeric>1000000)) then raise exception 'Некорректная надбавка';end if;
   if exists(select 1 from jsonb_each(p_input->'config') z where z.key in ('tips','experience','shift_pay','extras_enabled') and jsonb_typeof(z.value)<>'boolean') then raise exception 'Некорректный параметр надбавки';end if;
   if p_input->'config' ? 'basis' and p_input->'config'->>'basis' not in ('hookah','bar','turnover','none') then raise exception 'Некорректная база процента';end if;
  end if;
  if jsonb_typeof(coalesce(p_input->'experience_steps','{}'))<>'object' or exists(select 1 from jsonb_each(coalesce(p_input->'experience_steps','{}')) level where level.key !~ '^[0-9]{1,4}$' or jsonb_typeof(level.value)<>'number' or (level.value::text)::numeric<0 or (level.value::text)::numeric>1000000) then raise exception 'Некорректная шкала стажа';end if;
  if not private.payroll_valid_rates(p_input->'rates') then raise exception 'Некорректные ставки';end if;
  insert into public.payroll_rule_versions(account_id,venue_id,model_id,employee_id,valid_from,rates,experience_steps,monthly_amount,tenure_requires_exam,config,created_by,change_reason)
   values(a,v,m.id,(p_input->>'employee_id')::uuid,(p_input->>'valid_from')::date,p_input->'rates',coalesce(p_input->'experience_steps','{}'),(p_input->>'monthly_amount')::numeric,coalesce((p_input->>'tenure_requires_exam')::boolean,true),coalesce(p_input->'config','{}'),u,p_input->>'reason') returning id into x;
 elsif p_action='attendance' then
  if length(reason)<3 then raise exception 'Укажите причину проверки';end if;
  select * into r from public.payroll_attendance where id=(p_input->>'id')::uuid and account_id=a and venue_id=v for update;
  if r.id is null or r.employee_id is null then raise exception 'Сначала свяжите сотрудника';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and month=date_trunc('month',r.business_date)::date and status<>'draft') then raise exception 'Период уже проверен';end if;
  if r.version<>(p_input->>'version')::integer then raise exception 'Табель изменился. Обновите страницу';end if;
  if p_input->>'status' not in ('confirmed','ignored') then raise exception 'Некорректный результат проверки';end if;
  update public.payroll_attendance set status=p_input->>'status',reviewed_by=u,review_reason=reason,version=version+1 where id=r.id;
  x:=r.id;
 elsif p_action='missing_shift' then
  if length(reason)<3 then raise exception 'Укажите причину подтверждения невыхода';end if;
  select * into plan from public.schedule_shifts where id=(p_input->>'id')::uuid and venue_id=v and published and user_id is not null;
  if plan.id is null or plan.user_id is distinct from (p_input->>'user_id')::uuid or plan.ends_at>now() or plan.starts_at is distinct from (p_input->>'starts_at')::timestamptz or plan.ends_at is distinct from (p_input->>'ends_at')::timestamptz then raise exception 'График изменился или смена ещё не закончилась';end if;
  if ((plan.starts_at at time zone (select timezone from public.venues where id=v))-make_interval(hours=>(select day_start_hour from public.sales_settings where venue_id=v)))::date is distinct from (p_input->>'date')::date then raise exception 'Рабочий день изменился';end if;
  if not exists(select 1 from public.payroll_source_days where venue_id=v and business_date=(p_input->>'date')::date and state='complete') then raise exception 'Сначала загрузите фактические отметки Quick Resto';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and month=date_trunc('month',(p_input->>'date')::date)::date and status<>'draft') then raise exception 'Период уже проверен';end if;
  select * into emp from public.payroll_employees where account_id=a and venue_id=v and local_user_id=plan.user_id;
  if exists(select 1 from public.payroll_attendance where venue_id=v and business_date=(p_input->>'date')::date and (shift_id=plan.id or employee_id=emp.id) and status<>'ignored') then raise exception 'У сотрудника есть фактическая отметка: проверьте выход';end if;
  insert into public.payroll_schedule_reviews(account_id,venue_id,shift_id,employee_id,business_date,snapshot,reason,reviewed_by) values(a,v,plan.id,emp.id,(p_input->>'date')::date,jsonb_build_object('starts_at',plan.starts_at,'ends_at',plan.ends_at,'user_id',plan.user_id),reason,u)
   on conflict(shift_id) do update set business_date=excluded.business_date,snapshot=excluded.snapshot,reason=excluded.reason,reviewed_by=u,reviewed_at=now() returning id into x;
 elsif p_action='adjustment' then
  if length(reason)<3 then raise exception 'Укажите основание';end if;
  select * into emp from public.payroll_employees where id=(p_input->>'employee_id')::uuid and account_id=a and venue_id=v;
  if emp.id is null then raise exception 'Сотрудник не найден';end if;
  v_month:=date_trunc('month',(p_input->>'date')::date)::date;
  if exists(select 1 from public.payroll_periods where venue_id=v and payroll_periods.month=v_month and status<>'draft') then raise exception 'Добавьте корректировку в открытый период';end if;
  insert into public.payroll_adjustments(account_id,venue_id,employee_id,business_date,kind,amount,reason,source_ref,created_by)
   values(a,v,emp.id,(p_input->>'date')::date,p_input->>'kind',(p_input->>'amount')::numeric,reason,p_input->>'source_ref',u) returning id into x;
 elsif p_action='approve_adjustment' then
  update public.payroll_adjustments set approved=true,approved_by=u where id=(p_input->>'id')::uuid and account_id=a and venue_id=v and not exists(select 1 from public.payroll_periods q where q.venue_id=v and q.month=date_trunc('month',payroll_adjustments.business_date)::date and q.status<>'draft') returning id into x;
  if x is null then raise exception 'Корректировка недоступна';end if;
 elsif p_action='period' then
  select * into p from public.payroll_periods where id=(p_input->>'id')::uuid and account_id=a and venue_id=v for update;
  if p.id is null or p.version<>(p_input->>'version')::integer then raise exception 'Ведомость изменилась';end if;
  if p.status='closed' or p_input->>'status' not in ('checked','closed') then raise exception 'Недопустимое состояние ведомости';end if;
  if p.status='draft' and p_input->>'status' in ('checked','closed') then
   if exists(select 1 from generate_series(p.month::timestamp,p.month+interval '1 month'-interval '1 day',interval '1 day') day where not exists(select 1 from public.payroll_source_days d where d.venue_id=v and d.business_date=day::date and d.state='complete')) then raise exception 'Дождитесь загрузки всех дней';end if;
   if (current_timestamp at time zone (select timezone from public.venues where id=v))::date<p.month+interval '1 month' then raise exception 'Расчётный месяц ещё не завершён';end if;
   if p.status<>'draft' then raise exception 'Ведомость уже проверена';end if;
   if exists(select 1 from public.payroll_cashbox where venue_id=v and business_date>=p.month and business_date<p.month+interval '1 month' and source_error is not null) then raise exception 'Изменилась проведённая инкассация: требуется сверка';end if;
   if exists(select 1 from public.payroll_attendance where venue_id=v and business_date>=p.month and business_date<p.month+interval '1 month' and private.payroll_blocks_salary(status,issue,ends_at)) or exists(select 1 from public.payroll_source_days where venue_id=v and business_date>=p.month and business_date<p.month+interval '1 month' and (jsonb_array_length(coalesce(source->'cross_boundary_ids','[]'))>0)) then raise exception 'Сначала проверьте табель';end if;
   if exists(select 1 from public.payroll_accruals where period_id=p.id and (status<>'ready' or cardinality(issues)>0)) then raise exception 'Сначала проверьте начисления';end if;
   if exists(select 1 from public.payroll_accruals c where c.period_id=p.id and c.calculation_snapshot->>'financial_day_id' is not null and not exists(select 1 from public.sales_days day where day.id=(c.calculation_snapshot->>'financial_day_id')::uuid and day.account_id=a and day.venue_id=v and day.business_date=c.business_date and day.status='complete' and day.version=(c.calculation_snapshot->>'financial_day_version')::integer)) then raise exception 'Продажи изменились. Обновите расчёт перед проверкой ведомости';end if;
   if not exists(select 1 from public.payroll_accruals where period_id=p.id) then raise exception 'Ведомость пуста';end if;
   if exists(select 1 from public.payroll_employees e where e.venue_id=v and not e.opening_confirmed and exists(select 1 from public.payroll_accruals c where c.period_id=p.id and c.employee_id=e.id)) then raise exception 'Подтвердите начальные остатки';end if;
   if exists(select 1 from public.payroll_adjustments d where d.venue_id=v and date_trunc('month',d.business_date)::date=p.month and not d.approved) then raise exception 'Есть неподтверждённые корректировки';end if;
   update public.payroll_accruals set status='approved' where period_id=p.id;
   update public.payroll_periods set status=p_input->>'status',checked_at=now(),checked_by=u,closed_at=case when p_input->>'status'='closed' then now() end,closed_by=case when p_input->>'status'='closed' then u end,version=version+1 where id=p.id;
   perform private.payroll_link_accruals(pay.id) from public.payroll_payments pay where pay.venue_id=v and pay.state='posted' and pay.kind<>'tips' and exists(select 1 from public.payroll_allocations allocation where allocation.payment_id=pay.id and allocation.month=p.month);
  else
   if p.status<>'checked' then raise exception 'Сначала проверьте ведомость';end if;
   update public.payroll_periods set status='closed',closed_at=now(),closed_by=u,version=version+1 where id=p.id;
  end if;
  x:=p.id;
 elsif p_action='qualification' then
  if length(reason)<3 then raise exception 'Укажите основание сдачи теста';end if;
  if not exists(select 1 from public.payroll_employees where id=(p_input->>'employee_id')::uuid and account_id=a and venue_id=v) then raise exception 'Сотрудник недоступен';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and status<>'draft' and month+interval '1 month'>(p_input->>'valid_from')::date) then raise exception 'Проверенный период защищён';end if;
  insert into public.payroll_qualifications(account_id,venue_id,employee_id,valid_from,valid_until,knowledge,experience,reason,created_by) values(a,v,(p_input->>'employee_id')::uuid,(p_input->>'valid_from')::date,(p_input->>'valid_until')::date,(p_input->>'knowledge')::boolean,(p_input->>'experience')::boolean,reason,u) returning id into x;
 elsif p_action='settings' then
  if (p_input ? 'tip_comments' and array(select jsonb_array_elements_text(p_input->'tip_comments')) is distinct from (select tip_comments from public.payroll_settings where venue_id=v)) or (p_input ? 'cashbox_accounts' and p_input->'cashbox_accounts' is distinct from (select cashbox_accounts from public.payroll_settings where venue_id=v)) or (p_input ? 'tip_category_id' and (p_input->>'tip_category_id')::uuid is distinct from (select tip_category_id from public.payroll_settings where venue_id=v)) or (p_input ? 'salary_category_id' and (p_input->>'salary_category_id')::uuid is distinct from (select salary_category_id from public.payroll_settings where venue_id=v))
   or (p_input ? 'official_from' and nullif(p_input->>'official_from','') is distinct from (select official_from::text from public.payroll_settings where venue_id=v))
   or (p_input ? 'official_pay_day' and p_input->>'official_pay_day' is distinct from (select official_pay_day::text from public.payroll_settings where venue_id=v))
   or (p_input ? 'official_bank_account_id' and nullif(p_input->>'official_bank_account_id','') is distinct from (select official_bank_account_id::text from public.payroll_settings where venue_id=v)) then
   if not public.has_permission('payroll.pay') or not public.has_permission('finance.create_transaction') then raise exception 'Для связи с финансами нужны права проведения выплат';end if;
  end if;
  if exists(select 1 from public.payroll_source_days where venue_id=v and state='loading') then raise exception 'Дождитесь синхронизации';end if;
  if exists(select 1 from jsonb_each_text(coalesce(p_input->'cashbox_accounts','{}')) z where not exists(select 1 from public.bank_accounts b where b.id=z.value::uuid and b.account_id=a and b.is_active and b.currency='RUB' and (b.venue_id is null or b.venue_id=v))) then raise exception 'Счёт другого заведения';end if;
  if exists(select 1 from jsonb_each_text(p_input) z where z.key in ('salary_category_id','tip_category_id') and not exists(select 1 from public.finance_categories c where c.id=z.value::uuid and c.account_id=a and c.type='expense' and c.archived_at is null)) then raise exception 'Статья расхода недоступна';end if;
  -- Официальная зарплата: с какого месяца, день проведения, расчётный счёт по умолчанию.
  if nullif(p_input->>'official_from','') is not null and extract(day from (p_input->>'official_from')::date)<>1 then raise exception 'Месяц начала официальных выплат — с первого числа';end if;
  if nullif(p_input->>'official_from','') is not null and (p_input->>'official_from')::date<(select starts_on from public.payroll_settings where venue_id=v) then raise exception 'Официальные выплаты не могут начинаться раньше начала расчёта зарплаты';end if;
  if p_input ? 'official_pay_day' and (jsonb_typeof(p_input->'official_pay_day')<>'number' or (p_input->>'official_pay_day')::numeric not between 1 and 28 or (p_input->>'official_pay_day')::numeric<>trunc((p_input->>'official_pay_day')::numeric)) then raise exception 'День официальной выплаты — с 1 по 28 число';end if;
  if nullif(p_input->>'official_bank_account_id','') is not null and not exists(select 1 from public.bank_accounts b join public.venues place on place.id=v where b.id=(p_input->>'official_bank_account_id')::uuid and b.account_id=a and b.is_active and b.deleted_at is null and b.currency='RUB' and b.type='checking' and (b.venue_id=v or (b.venue_id is null and (place.default_legal_entity_id is null or b.legal_entity_id=place.default_legal_entity_id)))) then raise exception 'Выберите расчётный счёт заведения';end if;
  update public.payroll_settings set benefits_mode=coalesce(p_input->>'benefits_mode',benefits_mode),tip_comments=case when p_input ? 'tip_comments' then array(select jsonb_array_elements_text(p_input->'tip_comments')) else tip_comments end,
    tip_tolerance=coalesce((p_input->>'tip_tolerance')::numeric,tip_tolerance),cashbox_accounts=coalesce(p_input->'cashbox_accounts',cashbox_accounts),
    salary_category_id=coalesce((p_input->>'salary_category_id')::uuid,salary_category_id),tip_category_id=coalesce((p_input->>'tip_category_id')::uuid,tip_category_id),
    official_from=case when p_input ? 'official_from' then nullif(p_input->>'official_from','')::date else official_from end,
    official_pay_day=coalesce((p_input->>'official_pay_day')::smallint,official_pay_day),
    official_bank_account_id=case when p_input ? 'official_bank_account_id' then nullif(p_input->>'official_bank_account_id','')::uuid else official_bank_account_id end,
    enabled=coalesce((p_input->>'enabled')::boolean,enabled),updated_at=now() where venue_id=v returning venue_id into x;
  if x is null then raise exception 'Начальная настройка не выполнена';end if;
 else raise exception 'Неизвестное действие';
 end if;
 insert into public.payroll_events(account_id,venue_id,entity_id,actor_id,action,details) values(a,v,x,u,p_action,jsonb_build_object('reason',reason));
 return jsonb_build_object('id',x);
end $function$;

do $$
begin
  if has_function_privilege('anon', 'public.payroll_command(text, jsonb)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.payroll_command(text, jsonb)', 'EXECUTE')
  then
    raise exception 'payroll_command: права на функцию не те — применяйте от supabase_admin';
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
