-- Удаление навсегда заведения и должности без истории (миграция 427).
-- Статья ФОТ не держит должность, проверка заранее называет, что мешает.
-- Всё откатывается.
-- Запуск: docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/venue-role-delete-blockers.sql
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,created_at,updated_at) values
('db000000-0000-4000-8000-000000000001','authenticated','authenticated','delete-blockers-owner@import.local',now(),'{}','{}',now(),now()),
('db000000-0000-4000-8000-000000000002','authenticated','authenticated','delete-blockers-stranger@import.local',now(),'{}','{}',now(),now());
insert into public.accounts(id,name,owner_id) values
('db000000-0000-4000-8000-000000000010','Удаление без истории QA','db000000-0000-4000-8000-000000000001'),
('db000000-0000-4000-8000-000000000011','Чужой аккаунт QA','db000000-0000-4000-8000-000000000002');

-- Новое заведение, как его заводит интерфейс: стартовые должности со статьями ФОТ.
select set_config('request.jwt.claims','{"sub":"db000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into public.venues(id,account_id,name) values
('db000000-0000-4000-8000-000000000020','db000000-0000-4000-8000-000000000010','Новое QA'),
('db000000-0000-4000-8000-000000000021','db000000-0000-4000-8000-000000000010','С историей QA');
insert into public.user_venue_roles(user_id,venue_id,role_id,status)
select 'db000000-0000-4000-8000-000000000001','db000000-0000-4000-8000-000000000020',id,'active'
  from public.roles where code='owner' and venue_id is null;
select public.seed_default_venue_roles('db000000-0000-4000-8000-000000000020');

do $$begin
 if (select count(*) from public.finance_categories c join public.roles r on r.id=c.payroll_role_id
      where r.venue_id='db000000-0000-4000-8000-000000000020')=0 then
  raise exception 'У стартовых должностей нет статей ФОТ — тест не проверяет то, что должен';
 end if;
end $$;
select set_config('qa.new_venue_categories',string_agg(c.id::text,','),true)
  from public.finance_categories c join public.roles r on r.id=c.payroll_role_id
 where r.venue_id='db000000-0000-4000-8000-000000000020';

-- Заведение с историей: две должности, статья ФОТ первой — в настройках
-- зарплаты, вторая — в модели оплаты; смена с отметкой прихода.
insert into public.roles(id,venue_id,name,code) values
('db000000-0000-4000-8000-000000000030','db000000-0000-4000-8000-000000000021','Повар QA','delete_blockers_cook'),
('db000000-0000-4000-8000-000000000031','db000000-0000-4000-8000-000000000021','Бармен QA','delete_blockers_bar');
insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id,salary_category_id)
select 'db000000-0000-4000-8000-000000000021','db000000-0000-4000-8000-000000000010',date_trunc('month',current_date)::date,990001,c.id
  from public.finance_categories c where c.payroll_role_id='db000000-0000-4000-8000-000000000030';
insert into public.payroll_models(account_id,venue_id,name,role_name,basis,role_id) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021','Модель QA','Бармен QA','none','db000000-0000-4000-8000-000000000031');
insert into public.schedule_shifts(id,venue_id,title,starts_at,ends_at) values
('db000000-0000-4000-8000-000000000040','db000000-0000-4000-8000-000000000021','Смена QA',now(),now()+interval '8 hours');
insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,starts_at,status,shift_id) values
('db000000-0000-4000-8000-000000000010','db000000-0000-4000-8000-000000000021',current_date,990003,now(),'confirmed','db000000-0000-4000-8000-000000000040');
update public.venues set archived_at=now(),archived_by='db000000-0000-4000-8000-000000000001'
 where id in('db000000-0000-4000-8000-000000000020','db000000-0000-4000-8000-000000000021');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"db000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('app.ctx_ready','',true);

-- 1. У нового заведения мешающих данных нет.
do $$begin
 if exists(select 1 from public.venue_delete_blockers('db000000-0000-4000-8000-000000000020')) then
  raise exception 'У нового заведения нашлись блокеры: %',
   (select string_agg(table_name||'='||row_count, ', ') from public.venue_delete_blockers('db000000-0000-4000-8000-000000000020'));
 end if;
 raise notice 'PASS: новому заведению удалению ничего не мешает';
end $$;

-- 2. Заведение с историей: прямые ссылки и ссылки через смену и должность.
do $$declare got text;begin
 select string_agg(table_name||'='||row_count, ', ' order by table_name) into got
   from public.venue_delete_blockers('db000000-0000-4000-8000-000000000021');
 if got is distinct from 'public.payroll_attendance=1, public.payroll_models=1, public.payroll_settings=1' then
  raise exception 'Неверные блокеры заведения с историей: %', got;
 end if;
 select string_agg(table_name||'='||row_count, ', ') into got
   from public.role_delete_blockers('db000000-0000-4000-8000-000000000031');
 if got is distinct from 'public.payroll_models=1' then
  raise exception 'Неверные блокеры должности с моделью оплаты: %', got;
 end if;
 if exists(select 1 from public.role_delete_blockers('db000000-0000-4000-8000-000000000030')) then
  raise exception 'Статья ФОТ в настройках зарплаты считается блокером должности';
 end if;
 raise notice 'PASS: проверка называет историю заведения и должности';
end $$;

-- 3. Новое заведение владелец удаляет навсегда; неиспользованные статьи ФОТ уходят с ним.
do $$declare n integer;begin
 with d as (delete from public.venues where id='db000000-0000-4000-8000-000000000020' returning 1) select count(*) into n from d;
 if n<>1 then raise exception 'Новое заведение не удалено (строк: %)',n;end if;
 raise notice 'PASS: новое заведение удаляется навсегда';
end $$;

-- 4. Заведение с историей не удаляется: внешний ключ отказывает (23503).
do $$begin
 begin
  delete from public.venues where id='db000000-0000-4000-8000-000000000021';
  raise exception 'Заведение с историей удалено';
 exception when foreign_key_violation then
  raise notice 'PASS: заведение с историей не удаляется (23503)';
 end;
end $$;

-- 5. Чужому владельцу проверка не отвечает.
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
reset role;

-- 6. Статьи ФОТ: без ссылок удалены, со ссылкой — в архиве, отвязаны и при истории.
do $$declare cat public.finance_categories;begin
 if exists(select 1 from public.finance_categories c
            where c.id = any(string_to_array(current_setting('qa.new_venue_categories'),',')::uuid[])) then
  raise exception 'Неиспользованные статьи ФОТ удалённого заведения остались';
 end if;
 delete from public.roles where id='db000000-0000-4000-8000-000000000030';
 select c.* into cat from public.finance_categories c
   join public.payroll_settings s on s.salary_category_id=c.id
  where s.venue_id='db000000-0000-4000-8000-000000000021';
 if cat.id is null then raise exception 'Статья ФОТ из настроек зарплаты пропала';end if;
 if cat.payroll_role_id is not null then raise exception 'Статья ФОТ осталась привязана к удалённой должности';end if;
 if cat.archived_at is null then raise exception 'Статья ФОТ удалённой должности не ушла в архив';end if;
 raise notice 'PASS: статья ФОТ с историей ушла в архив, без истории — удалена';
end $$;

-- 7. Анониму проверка недоступна.
do $$begin
 if has_function_privilege('anon','public.venue_delete_blockers(uuid)','execute')
    or has_function_privilege('anon','public.role_delete_blockers(uuid)','execute') then
  raise exception 'Проверка удаления доступна анониму';
 end if;
 raise notice 'PASS: анониму проверка недоступна';
end $$;
rollback;
