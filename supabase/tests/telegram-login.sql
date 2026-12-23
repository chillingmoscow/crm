-- Миграция 536: где настроен вход через Telegram, свой telegram_id из
-- пользовательской сессии не меняется.
\set ON_ERROR_STOP on
begin;
-- 1 — владелец A, 2 — управляющий A, 3 — сотрудник A, 4 — владелец B (без входа),
-- 5 — сотрудник A без действующего членства и без записанного ID.
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
select ('c5360000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'authenticated','authenticated',
 'tg-login-qa-'||n||'@example.com',now(),'{}'::jsonb,'{}'::jsonb,now(),now()
from generate_series(1,5)n;
insert into public.accounts(id,name,owner_id) values
 ('c5360000-0000-4000-8001-000000000001','TG login A','c5360000-0000-4000-8000-000000000001'),
 ('c5360000-0000-4000-8001-000000000002','TG login B','c5360000-0000-4000-8000-000000000004');
insert into public.venues(id,account_id,name,timezone) values
 ('c5360000-0000-4000-8002-000000000001','c5360000-0000-4000-8001-000000000001','TG venue A','Europe/Moscow'),
 ('c5360000-0000-4000-8002-000000000002','c5360000-0000-4000-8001-000000000002','TG venue B','Europe/Moscow');
insert into public.roles(id,venue_id,name,code) values
 ('c5360000-0000-4000-8003-000000000001','c5360000-0000-4000-8002-000000000001','TG manager','tg_qa_manager'),
 ('c5360000-0000-4000-8003-000000000002','c5360000-0000-4000-8002-000000000001','TG barista','tg_qa_barista'),
 ('c5360000-0000-4000-8003-000000000003','c5360000-0000-4000-8002-000000000002','TG barista','tg_qa_barista');
insert into public.role_permissions(role_id,permission_id,granted)
select 'c5360000-0000-4000-8003-000000000001',id,true from public.permissions
where code in ('people.view_staff','people.edit_staff')
on conflict (role_id,permission_id) do update set granted=true;
insert into public.user_venue_roles(user_id,venue_id,role_id,status) values
 ('c5360000-0000-4000-8000-000000000002','c5360000-0000-4000-8002-000000000001','c5360000-0000-4000-8003-000000000001','active'),
 ('c5360000-0000-4000-8000-000000000003','c5360000-0000-4000-8002-000000000001','c5360000-0000-4000-8003-000000000002','active'),
 ('c5360000-0000-4000-8000-000000000004','c5360000-0000-4000-8002-000000000002','c5360000-0000-4000-8003-000000000003','active'),
 ('c5360000-0000-4000-8000-000000000005','c5360000-0000-4000-8002-000000000001','c5360000-0000-4000-8003-000000000002','fired');
update public.profiles set telegram_id='100',
 active_venue_id=case when id='c5360000-0000-4000-8000-000000000004'
   then 'c5360000-0000-4000-8002-000000000002'::uuid else 'c5360000-0000-4000-8002-000000000001'::uuid end
where id::text like 'c5360000-0000-4000-8000-%';
update public.profiles set telegram_id=null where id='c5360000-0000-4000-8000-000000000005';
insert into public.organization_telegram_settings(account_id,secret,login_client_id) values
 ('c5360000-0000-4000-8001-000000000001','{}','1000001'),
 ('c5360000-0000-4000-8001-000000000002','{}',null);

do $$begin
 if exists(select 1 from public.organization_telegram_settings
           where account_id::text like 'c5360000-%' and require_telegram) then
  raise exception 'require_telegram must default to false'; end if;
end $$;

set local role authenticated;
select set_config('app.ctx_ready','0',true);

-- Сотрудник и владелец организации с настроенным входом: свой ID не меняется
-- и не очищается; прочие поля и прежнее значение сохраняются.
do $$
declare person text; value text; n int;
begin
  foreach person in array array['c5360000-0000-4000-8000-000000000003','c5360000-0000-4000-8000-000000000001'] loop
    perform set_config('request.jwt.claim.sub',person,true);
    foreach value in array array['200', ''] loop
      begin
        update public.profiles set telegram_id=value where id=person::uuid;
        raise exception 'Own telegram_id changed by %',person;
      exception when raise_exception then
        if sqlerrm <> 'Telegram подключается кнопкой «Подключить Telegram»' then raise; end if;
      end;
    end loop;
    update public.profiles set telegram_id='100', first_name='QA' where id=person::uuid;
    get diagnostics n=row_count;
    if n<>1 then raise exception 'Unchanged telegram_id must save for %',person; end if;
  end loop;
end $$;

-- Upsert своей строки (ON CONFLICT DO UPDATE) идёт через тот же запрет.
select set_config('request.jwt.claim.sub','c5360000-0000-4000-8000-000000000003',true);
do $$begin
 begin
  insert into public.profiles(id,telegram_id) values('c5360000-0000-4000-8000-000000000003','200')
  on conflict (id) do update set telegram_id='200';
  raise exception 'Own telegram_id changed by upsert';
 exception when raise_exception then
  if sqlerrm <> 'Telegram подключается кнопкой «Подключить Telegram»' then raise; end if;
 end;
end $$;

-- Первая запись (NULL → значение) у действующего сотрудника тоже отклоняется.
set local role service_role;
select set_config('request.jwt.claim.sub','',true);
update public.profiles set telegram_id=null where id='c5360000-0000-4000-8000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.sub','c5360000-0000-4000-8000-000000000003',true);
do $$begin
 begin
  update public.profiles set telegram_id='200' where id='c5360000-0000-4000-8000-000000000003';
  raise exception 'First own telegram_id write accepted';
 exception when raise_exception then
  if sqlerrm <> 'Telegram подключается кнопкой «Подключить Telegram»' then raise; end if;
 end;
end $$;

-- Принятая граница: без действующего членства организации у человека нет,
-- запись проходит (по дизайну ранее вписанные ID засчитываются).
select set_config('request.jwt.claim.sub','c5360000-0000-4000-8000-000000000005',true);
do $$
declare n int;
begin
  update public.profiles set telegram_id='600' where id='c5360000-0000-4000-8000-000000000005';
  get diagnostics n=row_count;
  if n<>1 then raise exception 'Person without active membership must write telegram_id'; end if;
end $$;

-- Управляющий меняет чужую карточку.
select set_config('request.jwt.claim.sub','c5360000-0000-4000-8000-000000000002',true);
do $$
declare n int;
begin
  update public.profiles set telegram_id='300' where id='c5360000-0000-4000-8000-000000000003';
  get diagnostics n=row_count;
  if n<>1 then raise exception 'Manager must change a colleague telegram_id'; end if;
end $$;

-- Без настройки входа свой ID меняется как раньше.
select set_config('request.jwt.claim.sub','c5360000-0000-4000-8000-000000000004',true);
do $$
declare n int;
begin
  update public.profiles set telegram_id='400' where id='c5360000-0000-4000-8000-000000000004';
  get diagnostics n=row_count;
  if n<>1 then raise exception 'Own telegram_id must change without login setting'; end if;
end $$;

-- Service role (сервер после проверки подписи).
set local role service_role;
select set_config('request.jwt.claim.sub','',true);
do $$
declare n int;
begin
  update public.profiles set telegram_id='500' where id='c5360000-0000-4000-8000-000000000003';
  get diagnostics n=row_count;
  if n<>1 then raise exception 'Service role must write telegram_id'; end if;
end $$;
reset role;
rollback;
