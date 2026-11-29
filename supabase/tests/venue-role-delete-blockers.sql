-- Удаление навсегда заведения и должности без истории (миграция 434).
-- История останавливает удаление, настройки — нет; статья ФОТ не держит
-- должность; проверка заранее называет, что мешает. Всё откатывается.
-- Запуск: docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/venue-role-delete-blockers.sql
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,created_at,updated_at) values
('db000000-0000-4000-8000-000000000001','authenticated','authenticated','delete-blockers-owner@import.local',now(),'{}','{}',now(),now()),
('db000000-0000-4000-8000-000000000002','authenticated','authenticated','delete-blockers-stranger@import.local',now(),'{}','{}',now(),now());
insert into public.accounts(id,name,owner_id) values
('db000000-0000-4000-8000-000000000010','Удаление без истории QA','db000000-0000-4000-8000-000000000001'),
('db000000-0000-4000-8000-000000000011','Чужой аккаунт QA','db000000-0000-4000-8000-000000000002');

-- Заведения: 20 — новое, 22 — пробное с настройками, 21 — с историей,
-- 23 — с моделью оплаты (ключ без каскада, истории в каскаде нет),
-- 24 — только с днём продаж (история, которая раньше уходила каскадом).
select set_config('request.jwt.claims','{"sub":"db000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into public.venues(id,account_id,name) values
('db000000-0000-4000-8000-000000000020','db000000-0000-4000-8000-000000000010','Новое QA'),
('db000000-0000-4000-8000-000000000021','db000000-0000-4000-8000-000000000010','С историей QA'),
('db000000-0000-4000-8000-000000000022','db000000-0000-4000-8000-000000000010','Пробное QA'),
('db000000-0000-4000-8000-000000000023','db000000-0000-4000-8000-000000000010','С моделью QA'),
('db000000-0000-4000-8000-000000000024','db000000-0000-4000-8000-000000000010','С продажами QA');
insert into public.user_venue_roles(user_id,venue_id,role_id,status)
select 'db000000-0000-4000-8000-000000000001',v,id,'active'
  from public.roles, unnest(array['db000000-0000-4000-8000-000000000020','db000000-0000-4000-8000-000000000022']::uuid[]) v
 where code='owner' and venue_id is null;
select public.seed_default_venue_roles('db000000-0000-4000-8000-000000000020');
select public.seed_default_venue_roles('db000000-0000-4000-8000-000000000022');

do $$begin
 if (select count(*) from public.finance_categories c join public.roles r on r.id=c.payroll_role_id
      where r.venue_id='db000000-0000-4000-8000-000000000020')=0 then
  raise exception 'У стартовых должностей нет статей ФОТ — тест не проверяет то, что должен';
 end if;
end $$;
select set_config('qa.new_venue_categories',string_agg(c.id::text,','),true)
  from public.finance_categories c join public.roles r on r.id=c.payroll_role_id
 where r.venue_id='db000000-0000-4000-8000-000000000020';

-- Новое заведение: черновик смены на завтра и будущая бронь «ждём» — не история.
insert into public.schedule_shifts(venue_id,title,starts_at,ends_at,published) values
('db000000-0000-4000-8000-000000000020','Черновик QA',now()+interval '1 day',now()+interval '1 day 8 hours',false);
insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000020',current_date+7,now()+interval '7 days',120,2,'call');

-- Пробное заведение: только сохранённые настройки.
insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id)
values ('db000000-0000-4000-8000-000000000022','db000000-0000-4000-8000-000000000010',date_trunc('month',current_date)::date,990002);
insert into public.schedule_task_settings(venue_id,account_id)
values ('db000000-0000-4000-8000-000000000022','db000000-0000-4000-8000-000000000010');

-- Заведение с историей. Должности: 30 — статья ФОТ в настройках зарплаты,
-- 31 — модель оплаты, 32 — нанятый кандидат, 33 — допуск к сменам,
-- 34 — условия KPI, 35 — статья в правиле разнесения, 36 — без ссылок.
insert into public.roles(id,venue_id,name,code) values
('db000000-0000-4000-8000-000000000030','db000000-0000-4000-8000-000000000021','Повар QA','delete_blockers_cook'),
('db000000-0000-4000-8000-000000000031','db000000-0000-4000-8000-000000000021','Бармен QA','delete_blockers_bar'),
('db000000-0000-4000-8000-000000000032','db000000-0000-4000-8000-000000000021','Хостес QA','delete_blockers_host'),
('db000000-0000-4000-8000-000000000033','db000000-0000-4000-8000-000000000021','Раннер QA','delete_blockers_runner'),
('db000000-0000-4000-8000-000000000034','db000000-0000-4000-8000-000000000021','Старший QA','delete_blockers_senior'),
('db000000-0000-4000-8000-000000000035','db000000-0000-4000-8000-000000000021','Курьер QA','delete_blockers_courier'),
('db000000-0000-4000-8000-000000000036','db000000-0000-4000-8000-000000000021','Мойщик QA','delete_blockers_wash');
select set_config('qa.wash_category',(select id::text from public.finance_categories
  where payroll_role_id='db000000-0000-4000-8000-000000000036'),true);
insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id,salary_category_id)
select 'db000000-0000-4000-8000-000000000021','db000000-0000-4000-8000-000000000010',date_trunc('month',current_date)::date,990001,c.id
  from public.finance_categories c where c.payroll_role_id='db000000-0000-4000-8000-000000000030';
insert into public.payroll_models(account_id,venue_id,name,role_name,basis,role_id) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021','Модель QA','Бармен QA','none','db000000-0000-4000-8000-000000000031'),
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000023','Модель QA','Бармен QA','none',null);
insert into public.candidates(account_id,full_name,stage_changed_at,hired_role_id) values
('db000000-0000-4000-8000-000000000010','Кандидат QA',now(),'db000000-0000-4000-8000-000000000032');
insert into public.schedule_qualifications(venue_id,user_id,role_id) values
('db000000-0000-4000-8000-000000000021','db000000-0000-4000-8000-000000000001','db000000-0000-4000-8000-000000000033');
insert into public.payroll_kpi_terms(account_id,venue_id,role_id,valid_from,items,change_reason) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021','db000000-0000-4000-8000-000000000034',date_trunc('month',current_date)::date,'[{"code":"qa"}]','Проверка QA');
insert into public.finance_posting_rules(account_id,conditions,action_category_id)
select 'db000000-0000-4000-8000-000000000010','[{"field":"description","op":"contains","value":"QA"}]',c.id
  from public.finance_categories c where c.payroll_role_id='db000000-0000-4000-8000-000000000035';
-- История в каскадных таблицах: вчерашняя опубликованная смена с отметкой
-- прихода, день продаж, вчерашняя бронь.
insert into public.schedule_shifts(id,venue_id,title,starts_at,ends_at,published) values
('db000000-0000-4000-8000-000000000040','db000000-0000-4000-8000-000000000021','Смена QA',now()-interval '1 day',now()-interval '16 hours',true);
insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,status,shift_id) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021',current_date-1,990003,now()-interval '1 day','confirmed','db000000-0000-4000-8000-000000000040');
insert into public.sales_days(account_id,venue_id,business_date) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021',current_date-1),
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000024',current_date-1);
insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021',current_date-1,now()-interval '1 day',120,2,'call');
update public.venues set archived_at=now(),archived_by='db000000-0000-4000-8000-000000000001'
 where account_id='db000000-0000-4000-8000-000000000010';

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"db000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('app.ctx_ready','',true);

-- 1. Новому и пробному заведению ничего не мешает: черновик, будущая
--    бронь «ждём» и настройки — не история.
do $$declare got text;begin
 select string_agg(table_name||'='||row_count, ', ') into got
   from public.venue_delete_blockers('db000000-0000-4000-8000-000000000020');
 if got is not null then raise exception 'У нового заведения нашлись блокеры: %', got; end if;
 select string_agg(table_name||'='||row_count, ', ') into got
   from public.venue_delete_blockers('db000000-0000-4000-8000-000000000022');
 if got is not null then raise exception 'Настройки пробного заведения считаются историей: %', got; end if;
 raise notice 'PASS: новому и пробному заведению удалению ничего не мешает';
end $$;

-- 2. Заведение с историей: ключи без каскада (модель оплаты, кандидат через
--    должность, отметка прихода через смену) и история, которая раньше
--    уходила каскадом (смена, день продаж, бронь).
do $$declare got text;begin
 select string_agg(table_name||'='||row_count, ', ' order by table_name) into got
   from public.venue_delete_blockers('db000000-0000-4000-8000-000000000021');
 if got is distinct from 'public.candidates=1, public.payroll_attendance=1, public.payroll_models=1, public.reservations=1, public.sales_days=1, public.schedule_shifts=1' then
  raise exception 'Неверные блокеры заведения с историей: %', got;
 end if;
 select string_agg(table_name||'='||row_count, ', ') into got
   from public.venue_delete_blockers('db000000-0000-4000-8000-000000000023');
 if got is distinct from 'public.payroll_models=1' then
  raise exception 'Неверные блокеры заведения с моделью оплаты: %', got;
 end if;
 select string_agg(table_name||'='||row_count, ', ') into got
   from public.venue_delete_blockers('db000000-0000-4000-8000-000000000024');
 if got is distinct from 'public.sales_days=1' then
  raise exception 'Неверные блокеры заведения с днём продаж: %', got;
 end if;
 raise notice 'PASS: проверка называет историю заведения, в том числе каскадную';
end $$;

-- 3. Должности: каждая ссылка без каскада называется; статья ФОТ
--    в настройках зарплаты — тоже; статья в правиле разнесения — нет.
do $$declare got text; r record;begin
 for r in select * from (values
   ('db000000-0000-4000-8000-000000000031'::uuid,'public.payroll_models=1'),
   ('db000000-0000-4000-8000-000000000032'::uuid,'public.candidates=1'),
   ('db000000-0000-4000-8000-000000000033'::uuid,'public.schedule_qualifications=1'),
   ('db000000-0000-4000-8000-000000000034'::uuid,'public.payroll_kpi_terms=1'),
   ('db000000-0000-4000-8000-000000000030'::uuid,'public.payroll_settings=1')) as t(id, want)
 loop
  select string_agg(table_name||'='||row_count, ', ') into got from public.role_delete_blockers(r.id);
  if got is distinct from r.want then
   raise exception 'Неверные блокеры должности %: % вместо %', r.id, got, r.want;
  end if;
 end loop;
 if exists(select 1 from public.role_delete_blockers('db000000-0000-4000-8000-000000000035'))
    or exists(select 1 from public.role_delete_blockers('db000000-0000-4000-8000-000000000036')) then
  raise exception 'Статья ФОТ в правиле разнесения считается блокером должности';
 end if;
 raise notice 'PASS: проверка называет ссылки на должность';
end $$;

-- 4. Новое заведение владелец удаляет навсегда: черновик, будущая бронь
--    и неиспользованные статьи ФОТ уходят с ним.
do $$declare n integer;begin
 with d as (delete from public.venues where id='db000000-0000-4000-8000-000000000020' returning 1) select count(*) into n from d;
 if n<>1 then raise exception 'Новое заведение не удалено (строк: %)',n;end if;
 if exists(select 1 from public.reservations where venue_id='db000000-0000-4000-8000-000000000020') then
  raise exception 'Будущая бронь удалённого заведения осталась';
 end if;
 raise notice 'PASS: новое заведение удаляется навсегда';
end $$;

-- 5. Заведение с историей не удаляется: проверка истории отказывает
--    раньше ключей. Заведение с одной моделью оплаты — отказ ключа (23503).
do $$begin
 begin
  delete from public.venues where id='db000000-0000-4000-8000-000000000021';
  raise exception 'Заведение с историей удалено';
 exception when raise_exception then
  if sqlerrm not like 'Удалить заведение навсегда нельзя: в нём есть история%' then raise; end if;
 end;
 begin
  delete from public.venues where id='db000000-0000-4000-8000-000000000024';
  raise exception 'Заведение с днём продаж удалено — день продаж ушёл бы каскадом';
 exception when raise_exception then
  if sqlerrm <> 'Удалить заведение навсегда нельзя: в нём есть история. Оно останется в архиве' then raise; end if;
 end;
 begin
  delete from public.venues where id='db000000-0000-4000-8000-000000000023';
  raise exception 'Заведение с моделью оплаты удалено';
 exception when foreign_key_violation then null;
 end;
 raise notice 'PASS: заведение с историей не удаляется';
end $$;

-- 6. Чужому владельцу проверка не отвечает.
select set_config('request.jwt.claims','{"sub":"db000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
do $$begin
 begin
  perform public.venue_delete_blockers('db000000-0000-4000-8000-000000000021');
  raise exception 'Чужой владелец увидел блокеры заведения';
 exception when raise_exception then
  if sqlerrm not like 'Заведение не найдено%' then raise; end if;
 end;
 begin
  perform public.role_delete_blockers('db000000-0000-4000-8000-000000000031');
  raise exception 'Чужой владелец увидел блокеры должности';
 exception when raise_exception then
  if sqlerrm not like 'Должность не найдена%' then raise; end if;
 end;
 raise notice 'PASS: чужому владельцу проверка недоступна';
end $$;

-- Дальше — от владельца базы (архивные статьи RLS пользователю не
-- показывает), но с собранным контекстом аккаунта, как у сервера
-- приложения: так пишется журнал.
reset role;
select set_config('request.jwt.claims','{"sub":"db000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('app.account_id','db000000-0000-4000-8000-000000000010',true);
select set_config('app.perms',',people.delete_role,',true);
select set_config('app.ctx_ready','1',true);

-- 7. Статьи ФОТ: без ссылок удалены, со ссылкой — в архиве и отвязаны,
--    статья из настроек зарплаты не даёт удалить должность.
do $$declare cat public.finance_categories; n integer;begin
 if exists(select 1 from public.finance_categories c
            where c.id = any(string_to_array(current_setting('qa.new_venue_categories'),',')::uuid[])) then
  raise exception 'Неиспользованные статьи ФОТ удалённого заведения остались';
 end if;
 begin
  delete from public.roles where id='db000000-0000-4000-8000-000000000030';
  raise exception 'Удалилась должность, чья статья выбрана в настройках зарплаты';
 exception when raise_exception then
  if sqlerrm not like 'Статья ФОТ должности выбрана в настройках зарплаты%' then raise; end if;
 end;
 with d as (delete from public.roles where id='db000000-0000-4000-8000-000000000035' returning 1) select count(*) into n from d;
 if n<>1 then raise exception 'Должность со статьёй в правиле разнесения не удалена';end if;
 select c.* into cat from public.finance_categories c
   join public.finance_posting_rules p on p.action_category_id=c.id
  where p.account_id='db000000-0000-4000-8000-000000000010';
 if cat.id is null then raise exception 'Статья ФОТ из правила разнесения пропала';end if;
 if cat.payroll_role_id is not null then raise exception 'Статья ФОТ осталась привязана к удалённой должности';end if;
 if cat.archived_at is null then raise exception 'Статья ФОТ удалённой должности не ушла в архив';end if;
 with d as (delete from public.roles where id='db000000-0000-4000-8000-000000000036' returning 1) select count(*) into n from d;
 if n<>1 then raise exception 'Должность без ссылок не удалена';end if;
 if exists(select 1 from public.finance_categories where id=current_setting('qa.wash_category')::uuid) then
  raise exception 'Неиспользованная статья ФОТ удалённой должности осталась';
 end if;
 raise notice 'PASS: статья ФОТ со ссылкой ушла в архив, без ссылок — удалена';
end $$;

-- 8. Пробное заведение удаляется вместе с настройками; журнал — одно
--    событие на команду, без строк на должности и статьи.
do $$declare n integer;begin
 delete from public.audit_logs where account_id='db000000-0000-4000-8000-000000000010';
 with d as (delete from public.venues where id='db000000-0000-4000-8000-000000000022' returning 1) select count(*) into n from d;
 if n<>1 then raise exception 'Пробное заведение не удалено';end if;
 if exists(select 1 from public.payroll_settings where venue_id='db000000-0000-4000-8000-000000000022')
    or exists(select 1 from public.schedule_task_settings where venue_id='db000000-0000-4000-8000-000000000022') then
  raise exception 'Настройки удалённого заведения остались';
 end if;
 if (select array_agg(action_code) from public.audit_logs
      where account_id='db000000-0000-4000-8000-000000000010') is distinct from array['venue.deleted'] then
  raise exception 'В журнале не одно событие удаления заведения: %',
   (select string_agg(action_code, ', ') from public.audit_logs where account_id='db000000-0000-4000-8000-000000000010');
 end if;
 delete from public.audit_logs where account_id='db000000-0000-4000-8000-000000000010';
 delete from public.schedule_qualifications where role_id='db000000-0000-4000-8000-000000000033';
 delete from public.roles where id='db000000-0000-4000-8000-000000000033';
 if (select array_agg(action_code) from public.audit_logs
      where account_id='db000000-0000-4000-8000-000000000010') is distinct from array['role.deleted'] then
  raise exception 'В журнале не одно событие удаления должности: %',
   (select string_agg(action_code, ', ') from public.audit_logs where account_id='db000000-0000-4000-8000-000000000010');
 end if;
 raise notice 'PASS: пробное заведение удалено с настройками, журнал — одно событие на команду';
end $$;

-- 9. Аккаунт удаляется целиком и с историей заведения: проверка истории
--    каскад от аккаунта не останавливает.
do $$begin
 insert into public.accounts(id,name,owner_id) values
 ('db000000-0000-4000-8000-000000000012','Удаляемый аккаунт QA','db000000-0000-4000-8000-000000000002');
 insert into public.venues(id,account_id,name) values
 ('db000000-0000-4000-8000-000000000025','db000000-0000-4000-8000-000000000012','Заведение удаляемого аккаунта QA');
 insert into public.sales_days(account_id,venue_id,business_date) values
 ('db000000-0000-4000-8000-000000000012','db000000-0000-4000-8000-000000000025',current_date-1);
 insert into public.schedule_shifts(venue_id,title,starts_at,ends_at,published) values
 ('db000000-0000-4000-8000-000000000025','Прошлая смена QA',now()-interval '2 days',now()-interval '40 hours',true);
 delete from public.accounts where id='db000000-0000-4000-8000-000000000012';
 if exists(select 1 from public.venues where id='db000000-0000-4000-8000-000000000025') then
  raise exception 'Заведение удалённого аккаунта осталось';
 end if;
 raise notice 'PASS: аккаунт удаляется вместе с заведением, где есть история';
end $$;

-- 10. Анониму проверка недоступна.
do $$begin
 if has_function_privilege('anon','public.venue_delete_blockers(uuid)','execute')
    or has_function_privilege('anon','public.role_delete_blockers(uuid)','execute') then
  raise exception 'Проверка удаления доступна анониму';
 end if;
 raise notice 'PASS: анониму проверка недоступна';
end $$;
rollback;
