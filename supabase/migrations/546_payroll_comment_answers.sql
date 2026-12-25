-- Комментарий сотрудника к штрафу, предупреждению или премии доходит до управляющих.
--
-- Уведомление staff.payroll_comment уходило автору записи, сотруднику и тем, кто писал раньше.
-- У автоматических штрафов (опоздание, нет отметки, незакрытая смена) автора нет — о возражении
-- не узнавал никто. Теперь о комментарии сотрудника к своей записи узнают все, кто может её
-- изменить, а сам комментарий «ждёт ответа» на главной, пока ему не ответили.
--
-- Дизайн — docs/superpowers/specs/2026-12-25-payroll-comment-answers-design.md.
begin;

-- 1. Кто может изменить запись зарплаты: активные сотрудники заведения с правом проверки
--    начислений, которые видят зарплату команды (без него карточка не откроется).
create function private.payroll_reviewers(p_venue uuid) returns setof uuid
language sql stable security definer set search_path='' as $$
 select m.user_id
 from public.user_venue_roles m
 join public.role_permissions rp on rp.role_id=m.role_id and rp.granted
 join public.permissions p on p.id=rp.permission_id
 where m.venue_id=p_venue and m.status='active' and m.fired_at is null and p.code in ('payroll.review','payroll.view')
 group by m.user_id having count(distinct p.code)=2
$$;
revoke all on function private.payroll_reviewers(uuid) from public,anon,authenticated;

-- 2. Комментарии, которые ждут ответа: последний комментарий сотрудника к своей записи, пока
--    после него не ответил другой человек, человек не изменил сумму или основание и никто не
--    отметил этот комментарий рассмотренным. Перенесённые из прежнего учёта (source_ref) не в
--    счёт; пересчёт без человека (actor_id пуст) вопрос не закрывает. Одно правило для главной,
--    журнала и карточки — своё рядом не заводить.
create function private.payroll_open_comments(p_account uuid,p_venue uuid)
returns table(comment_id uuid,adjustment_id uuid,employee_id uuid,employee_name text,author_id uuid,kind text,business_date date,body text,created_at timestamptz)
language sql stable security definer set search_path='' as $$
 with latest as (
  select distinct on (c.adjustment_id) c.id,c.adjustment_id,c.author_id,c.body,c.created_at,e.id employee_id,e.name
  from public.payroll_adjustment_comments c
  join public.payroll_employees e on e.id=c.employee_id and e.local_user_id=c.author_id
  where c.account_id=p_account and c.venue_id=p_venue and c.source_ref is null
  order by c.adjustment_id,c.created_at desc,c.id desc
 )
 select l.id,r.id,l.employee_id,l.name,l.author_id,r.kind,r.business_date,l.body,l.created_at
 from latest l
 join public.payroll_adjustments r on r.id=l.adjustment_id and r.account_id=p_account and r.venue_id=p_venue and r.deleted_at is null
 where not exists(select 1 from public.payroll_adjustment_comments x
   where x.adjustment_id=l.adjustment_id and x.created_at>l.created_at and x.author_id is distinct from l.author_id)
 and not exists(select 1 from public.payroll_adjustment_history h
   where h.adjustment_id=l.adjustment_id and (
    (h.action='comment_reviewed' and h.details->>'comment_id'=l.id::text)
    or (h.action='updated' and h.created_at>l.created_at and h.actor_id is not null and h.actor_id<>l.author_id
        and (h.details->'amount' is distinct from h.details->'previous_amount' or h.details->>'reason' is distinct from h.details->>'previous_reason'))))
$$;
revoke all on function private.payroll_open_comments(uuid,uuid) from public,anon,authenticated;

-- 3. То же для экрана: только тому, кто может решить вопрос, и без его собственных записей.
create function public.payroll_open_comments()
returns table(comment_id uuid,adjustment_id uuid,employee_name text,kind text,business_date date,body text,created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if not public.has_permission('payroll.review') or not public.has_permission('payroll.view') then return;end if;
 return query
  select c.comment_id,c.adjustment_id,c.employee_name,c.kind,c.business_date,left(c.body,300),c.created_at
  from private.payroll_open_comments(public.get_active_account_id(),public.get_active_venue_id()) c
  where c.author_id is distinct from auth.uid()
  order by c.created_at,c.comment_id;
end $$;
revoke all on function public.payroll_open_comments() from public,anon;
grant execute on function public.payroll_open_comments() to authenticated;

-- 4. «Рассмотрено»: закрывает тот комментарий, который управляющий видел. Повторное нажатие
--    ничего не меняет. Сотруднику уведомление не уходит.
create function public.payroll_comment_review(p_comment uuid) returns void
language plpgsql security definer set search_path='' as $$
declare a uuid;v uuid;u uuid;c public.payroll_adjustment_comments;actor text;
begin
 select s.a,s.v,s.u into a,v,u from private.payroll_scope('payroll.review') s;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 select * into c from public.payroll_adjustment_comments where id=p_comment and account_id=a and venue_id=v;
 if c.id is null or not private.payroll_read(a,v,c.employee_id) then raise exception 'Комментарий недоступен';end if;
 if c.author_id=u then raise exception 'Свой комментарий рассматривает другой управляющий';end if;
 if not exists(select 1 from private.payroll_open_comments(a,v) o where o.comment_id=c.id) then
  if exists(select 1 from private.payroll_open_comments(a,v) o where o.adjustment_id=c.adjustment_id) then
   raise exception 'Сотрудник написал ещё один комментарий. Прочитайте его и отметьте снова';
  end if;
  return;
 end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Сотрудник') into actor from public.profiles where id=u;
 insert into public.payroll_adjustment_history(account_id,venue_id,employee_id,adjustment_id,actor_id,actor_name,action,details)
 values(a,v,c.employee_id,c.adjustment_id,u,actor,'comment_reviewed',jsonb_build_object('comment_id',c.id));
end $$;
revoke all on function public.payroll_comment_review(uuid) from public,anon;
grant execute on function public.payroll_comment_review(uuid) to authenticated;

-- 5. Отметка попадает и в общий журнал событий (тело — из 250, добавлено действие).
create or replace function private.payroll_adjustment_history_audit() returns trigger
language plpgsql security definer set search_path='' as $$
declare entry public.payroll_adjustments; employee_name text;
begin
 if new.action not in ('commented','photo_added','comment_reviewed') then return new;end if;
 select * into entry from public.payroll_adjustments where id=new.adjustment_id;
 select name into employee_name from public.payroll_employees where id=new.employee_id;
 insert into public.audit_logs(id,account_id,venue_id,user_id,action_code,entity_type,entity_id,details,created_at)
 values(new.id,new.account_id,new.venue_id,new.actor_id,'payroll.adjustment.'||new.action,'payroll_adjustment',new.adjustment_id,
 new.details||jsonb_build_object('employee_id',new.employee_id,'employee_name',employee_name,'kind',entry.kind,'business_date',entry.business_date),new.created_at);
 return new;
end $$;

-- 6. Команда записи (тело — из 382): получатели комментария и ссылка сразу на «Комментарии».
create or replace function public.payroll_journal_command(p_action text,p_input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare a uuid:=public.get_active_account_id();v uuid:=public.get_active_venue_id();u uuid:=auth.uid();r public.payroll_adjustments;e public.payroll_employees;x uuid;d date;k text;m text;amt numeric;actor text;op public.payroll_bonus_operations;rev public.payroll_bonus_operations;
begin
 if u is null or a is null or v is null then raise exception 'Войдите в аккаунт и выберите заведение';end if;
 perform pg_advisory_xact_lock(hashtextextended(v::text,0));
 if p_action='create' then
  if not public.has_permission('payroll.review') then raise exception 'Нет доступа';end if;
  select * into e from public.payroll_employees where id=(p_input->>'employee_id')::uuid and account_id=a and venue_id=v;
  if e.id is null then raise exception 'Сотрудник не найден';end if;
  d:=(p_input->>'date')::date;k:=p_input->>'kind';m:=case when k='warning' then 'none' else p_input->>'medium' end;amt:=coalesce((p_input->>'amount')::numeric,0);
  if p_input->>'request_key' is null or d is null or k not in ('bonus','deduction','warning','allowance') or m not in ('money','bonus','none') or (k<>'warning' and (m='none' or amt<=0 or amt>1000000000)) or length(trim(coalesce(p_input->>'reason','')))<3 then raise exception 'Проверьте дату, сумму и основание';end if;
  if k='allowance' and (m<>'money' or d<>date_trunc('month',d)::date) then raise exception 'Надбавка задаётся деньгами за полный месяц';end if;
  if not exists(select 1 from public.payroll_settings where venue_id=v and account_id=a and starts_on<=d) then raise exception 'Дата раньше начала учёта';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and month=date_trunc('month',d)::date and status<>'draft') then raise exception 'Период зафиксирован. Укажите дату в открытом месяце';end if;
  select * into r from public.payroll_adjustments where account_id=a and request_key=(p_input->>'request_key')::uuid;
  if r.id is not null then
   if r.employee_id<>e.id or r.business_date<>d or r.kind<>k or r.medium<>m or abs(r.amount)<>(case when k='warning' then 0 else round(amt,2) end) or r.reason<>trim(p_input->>'reason') then raise exception 'Повторный запрос содержит другие данные';end if;return r.id;
  end if;
  x:=coalesce((p_input->>'id')::uuid,gen_random_uuid());
  insert into public.payroll_adjustments(id,account_id,venue_id,employee_id,business_date,kind,medium,amount,reason,source_ref,approved,created_by,approved_by,managed,request_key,external_state)
  values(x,a,v,e.id,d,k,m,case when k='warning' then 0 when k='deduction' then -round(amt,2) else round(amt,2) end,trim(p_input->>'reason'),'payroll-entry:'||x,true,u,u,true,(p_input->>'request_key')::uuid,case when m='bonus' then 'pending' else 'not_required' end);
  return x;
 end if;
 select * into r from public.payroll_adjustments where id=(p_input->>'id')::uuid and account_id=a and venue_id=v for update;
 if r.id is null or not private.payroll_read(a,v,r.employee_id) then raise exception 'Запись недоступна';end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Сотрудник') into actor from public.profiles where id=u;
 if p_action='delete' then
  if not public.has_permission('payroll.review') then raise exception 'Нет доступа к удалению этой записи';end if;
  if r.deleted_at is not null then return r.id;end if;
  if length(trim(coalesce(p_input->>'reason','')))<3 then raise exception 'Укажите причину удаления';end if;
  if exists(select 1 from public.payroll_periods where venue_id=v and month=date_trunc('month',r.business_date)::date and status<>'draft') then raise exception 'Период зафиксирован';end if;
  if r.medium='bonus' then
   select * into rev from public.payroll_bonus_operations where adjustment_id=r.id and operation='reverse' for update;
   -- Повторное нажатие, пока возврат в очереди, ничего не меняет.
   if rev.state in ('pending','reading','sending') then return r.id;end if;
   if rev.state='review' then raise exception 'Возврат бонусов требует сверки с историей Quick Resto';end if;
   select * into op from public.payroll_bonus_operations where adjustment_id=r.id and operation='apply' for update;
   if op.state in ('reading','sending') then raise exception 'Бонусы сейчас отправляются в Quick Resto. Попробуйте удалить запись через минуту';end if;
   if op.state='review' then raise exception 'Бонусная операция требует сверки с историей Quick Resto. Удалить запись можно после сверки';end if;
   if op.state='done' then
    if not exists(select 1 from public.payroll_execution_policy where venue_id=v and legacy_stopped and bonus_from is not null) then
     raise exception 'Вернуть бонусы сейчас нельзя: Quick Resto работает в режиме сравнения';
    end if;
    -- Запись остаётся в расчёте, пока Quick Resto не подтвердит обратную операцию:
    -- её проводит фоновая обработка, она же помечает запись удалённой.
    if rev.id is null then
     insert into public.payroll_bonus_operations(account_id,venue_id,employee_id,adjustment_id,operation,reverses_id,guest_id,bonus_account_id,direction,amount,policy_version,requested_by,request_reason)
     values(a,v,op.employee_id,r.id,'reverse',op.id,op.guest_id,op.bonus_account_id,case when op.direction='debit' then 'credit' else 'debit' end,op.amount,
      (select version from public.payroll_execution_policy where venue_id=v),u,trim(p_input->>'reason'));
    else
     update public.payroll_bonus_operations set state='pending',policy_version=(select version from public.payroll_execution_policy where venue_id=v),
      lease_token=null,claimed_at=null,before_balance=null,after_balance=null,message=null,finished_at=null,requested_by=u,request_reason=trim(p_input->>'reason')
     where id=rev.id;
    end if;
    return r.id;
   end if;
   if r.external_state='done' then
    raise exception 'Бонусы по этой записи проведены до перехода на Sheerly. Верните их в Quick Resto вручную';
   end if;
   -- Ещё не отправленная операция просто отменяется вместе с записью.
   if op.state='pending' then
    update public.payroll_bonus_operations set state='cancelled',message='Запись удалена до отправки в Quick Resto',finished_at=now() where id=op.id;
   end if;
  end if;
  if not r.managed then
   if r.source_ref is null then raise exception 'Не удалось связать прежнюю запись с расчётом';end if;
   -- Adopt the stable component identity before reversing an imported entry.
   -- The overlay removes this component; no worker or external source is needed.
   update public.payroll_accruals c set components=(select jsonb_agg(case when part->>'source'=r.source_ref then jsonb_set(part,'{source}',to_jsonb('payroll-entry:'||r.id)) else part end) from jsonb_array_elements(c.components) part)
   where c.employee_id=r.employee_id and c.venue_id=v and c.business_date=r.business_date and exists(select 1 from jsonb_array_elements(c.components) part where part->>'source'=r.source_ref);
  end if;
  update public.payroll_adjustments set managed=true,deleted_at=now(),deleted_by=u,delete_reason=trim(p_input->>'reason'),
   external_state=case when r.medium='bonus' then 'not_required' else r.external_state end where id=r.id;return r.id;
 elsif p_action='comment' then
  if r.deleted_at is not null then raise exception 'Запись удалена';end if;
  if length(trim(coalesce(p_input->>'body',''))) not between 1 and 4000 then raise exception 'Введите комментарий до 4000 символов';end if;
  insert into public.payroll_adjustment_comments(account_id,venue_id,employee_id,adjustment_id,author_id,body,request_key)
  values(a,v,r.employee_id,r.id,u,trim(p_input->>'body'),(p_input->>'request_key')::uuid) on conflict(author_id,request_key) do nothing returning id into x;
  if x is null then return r.id;end if;
  insert into public.payroll_adjustment_history(account_id,venue_id,employee_id,adjustment_id,actor_id,actor_name,action,details) values(a,v,r.employee_id,r.id,u,actor,'commented',jsonb_build_object('comment_id',x));
  insert into public.notifications(user_id,venue_id,type,category,title,body,link,actor_user_id,entity_type,entity_id,payload)
  select distinct recipient,v,'staff.payroll_comment','staff',actor||': комментарий к '||case r.kind when 'warning' then 'предупреждению' when 'bonus' then 'премии' when 'deduction' then 'штрафу' when 'allowance' then 'надбавке' else 'записи' end,left(p_input->>'body',180),'/people/payroll?entry='||r.id||'&month='||to_char(r.business_date,'YYYY-MM')||'&view=comments',u,'payroll_adjustment',r.id,jsonb_build_object('preview',left(p_input->>'body',180),'preview_kind','comment_text')
  from (
   select r.created_by recipient union select local_user_id from public.payroll_employees where id=r.employee_id union select author_id from public.payroll_adjustment_comments where adjustment_id=r.id
   -- Сотрудник написал к своей записи: узнают все, кто может её изменить. У автоматических
   -- штрафов автора нет, и без этой строки комментарий не увидел бы никто.
   union select reviewer from private.payroll_reviewers(v) reviewer where u=(select local_user_id from public.payroll_employees where id=r.employee_id)
  ) recipients where recipient is not null and recipient<>u
  and exists(select 1 from public.user_venue_roles membership where membership.user_id=recipient and membership.venue_id=v and membership.status='active' and membership.fired_at is null)
  and (recipient=(select local_user_id from public.payroll_employees where id=r.employee_id) or exists(select 1 from public.user_venue_roles mr join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions perm on perm.id=rp.permission_id where mr.user_id=recipient and mr.venue_id=v and rp.granted and perm.code='payroll.view'));
  return x;
 elsif p_action='photo' then
  if not public.has_permission('payroll.review') or r.deleted_at is not null then raise exception 'Нет доступа';end if;
  if p_input->>'path' not like a::text||'/'||v::text||'/'||r.id::text||'/%' then raise exception 'Фотография другого заведения';end if;
  if not exists(select 1 from storage.objects where bucket_id='payroll-photos' and name=p_input->>'path') then raise exception 'Фотография не загружена';end if;
  insert into public.payroll_adjustment_photos(account_id,venue_id,employee_id,adjustment_id,storage_path,name,uploaded_by) values(a,v,r.employee_id,r.id,p_input->>'path',left(p_input->>'name',120),u) returning id into x;
  insert into public.payroll_adjustment_history(account_id,venue_id,employee_id,adjustment_id,actor_id,actor_name,action) values(a,v,r.employee_id,r.id,u,actor,'photo_added');return x;
 end if;
 raise exception 'Неизвестное действие';
end $$;

-- 7. REVOKE и GRANT от не-владельца молча ничего не делают — проверяем результат.
do $$
begin
 if has_function_privilege('anon','public.payroll_open_comments()','execute')
  or has_function_privilege('anon','public.payroll_comment_review(uuid)','execute')
  or has_function_privilege('anon','public.payroll_journal_command(text,jsonb)','execute')
  or not has_function_privilege('authenticated','public.payroll_open_comments()','execute')
  or not has_function_privilege('authenticated','public.payroll_comment_review(uuid)','execute')
  or not has_function_privilege('authenticated','public.payroll_journal_command(text,jsonb)','execute')
  or has_function_privilege('authenticated','private.payroll_open_comments(uuid,uuid)','execute')
  or has_function_privilege('authenticated','private.payroll_reviewers(uuid)','execute')
 then raise exception '546: права на функции выставлены не так, как задумано';end if;
end $$;

notify pgrst,'reload schema';
commit;
