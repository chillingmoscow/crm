-- ============================================================
-- Кто в каких рабочих чатах: результат фоновой проверки.
--
-- person_id — учётная запись сотрудника либо запись подменного в зарплате (тот
-- же идентификатор, что в staff_telegram_actions). Читает и пишет только
-- сервер (service_role). Строки относятся к Telegram-аккаунту, которым человек
-- пользовался при проверке, поэтому при смене ID они удаляются: иначе прежнее
-- «состоит» осталось бы за новым аккаунтом (неудачная проверка его не снимает).
--
-- checked_at — последняя попытка, confirmed_at — последний определённый ответ.
-- ============================================================
create table public.telegram_chat_memberships (
  account_id uuid not null references public.accounts(id) on delete cascade,
  person_id uuid not null,
  chat_id text not null,
  status text not null check (status in ('member', 'absent', 'unknown')),
  checked_at timestamptz not null,
  confirmed_at timestamptz,
  primary key (account_id, person_id, chat_id),
  foreign key (account_id, chat_id) references public.telegram_chats(account_id, chat_id)
    on delete cascade on update cascade
);
create index telegram_chat_memberships_chat on public.telegram_chat_memberships (account_id, chat_id);
create index telegram_chat_memberships_person on public.telegram_chat_memberships (person_id);

alter table public.telegram_chat_memberships enable row level security;
revoke all on public.telegram_chat_memberships from public, anon, authenticated;
grant all on public.telegram_chat_memberships to service_role;

-- Убранные управляющим: сам сотрудник в такой чат ссылку не получает, пока ему
-- снова не отправят приглашение. Наше исключение сразу снимает бан в Telegram,
-- поэтому помним о нём здесь. При смене Telegram ID не очищается.
create table public.telegram_chat_blocks (
  account_id uuid not null references public.accounts(id) on delete cascade,
  person_id uuid not null,
  chat_id text not null,
  created_at timestamptz not null default now(),
  primary key (account_id, person_id, chat_id),
  foreign key (account_id, chat_id) references public.telegram_chats(account_id, chat_id)
    on delete cascade on update cascade
);
create index telegram_chat_blocks_chat on public.telegram_chat_blocks (account_id, chat_id);

alter table public.telegram_chat_blocks enable row level security;
revoke all on public.telegram_chat_blocks from public, anon, authenticated;
grant all on public.telegram_chat_blocks to service_role;

-- Пробелы по краям ID — тот же набор, что режет trim() в приложении: иначе ID с
-- неразрывным пробелом приложение проверяет, а база не записывает.
create or replace function private.telegram_id_trim(p_value text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select btrim(p_value, E' \t\n\u000B\f\r\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF')
$$;
revoke all on function private.telegram_id_trim(text) from public, anon, authenticated;

-- TG_ARGV[0] — колонка строки с идентификатором человека.
create or replace function private.telegram_chat_memberships_reset()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if nullif(private.telegram_id_trim(new.telegram_id), '') is distinct from nullif(private.telegram_id_trim(old.telegram_id), '') then
    delete from public.telegram_chat_memberships
    where person_id = (to_jsonb(new) ->> tg_argv[0])::uuid;
  end if;
  return null;
end $$;
revoke all on function private.telegram_chat_memberships_reset() from public, anon, authenticated;

create trigger profiles_telegram_chat_memberships_reset
  after update of telegram_id on public.profiles
  for each row execute function private.telegram_chat_memberships_reset('id');
create trigger payroll_casual_contacts_chat_memberships_reset
  after update of telegram_id on public.payroll_casual_contacts
  for each row execute function private.telegram_chat_memberships_reset('employee_id');

-- Переведённый в штат подменный дальше проверяется по учётной записи.
create or replace function private.telegram_chat_memberships_casual_moved()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if old.casual and not new.casual then
    delete from public.telegram_chat_memberships where person_id = old.id;
  end if;
  return null;
end $$;
revoke all on function private.telegram_chat_memberships_casual_moved() from public, anon, authenticated;

create trigger payroll_employees_chat_memberships_moved
  after update of casual on public.payroll_employees
  for each row execute function private.telegram_chat_memberships_casual_moved();

-- Запись результата проверки. Ничего не пишет и отвечает false, если у человека
-- уже не тот Telegram ID, что проверяли; «unknown» не заменяет определённый
-- ответ. Строка человека блокируется до конца транзакции, поэтому смена ID
-- не проскочит между сверкой и записью (после неё сработает триггер удаления).
create or replace function public.telegram_chat_membership_record(
  p_account uuid, p_person uuid, p_chat text, p_status text, p_telegram_id text
) returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  perform 1 from public.profiles p
    where p.id = p_person and private.telegram_id_trim(p.telegram_id) = p_telegram_id
    for share;
  if not found then
    perform 1
      from public.payroll_casual_contacts c
      join public.payroll_employees e on e.id = c.employee_id
      where c.employee_id = p_person and c.account_id = p_account and e.casual
        and private.telegram_id_trim(c.telegram_id) = p_telegram_id
      for share;
    if not found then return false; end if;
  end if;

  insert into public.telegram_chat_memberships as m
    (account_id, person_id, chat_id, status, checked_at, confirmed_at)
  values (p_account, p_person, p_chat, p_status, now(), case when p_status <> 'unknown' then now() end)
  on conflict (account_id, person_id, chat_id) do update set
    status = case when excluded.status = 'unknown' then m.status else excluded.status end,
    checked_at = excluded.checked_at,
    confirmed_at = coalesce(excluded.confirmed_at, m.confirmed_at);
  return true;
end $$;
revoke all on function public.telegram_chat_membership_record(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.telegram_chat_membership_record(uuid, uuid, text, text, text) to service_role;

-- Бот подтвердил, что аккаунта p_telegram_id в чате нет. Отмечается только
-- если это нынешний Telegram человека: «Убрать из чатов» и смена Telegram
-- убирают и старые аккаунты, о новом это ничего не говорит.
create or replace function public.telegram_chat_membership_removed(
  p_account uuid, p_person uuid, p_chat text, p_telegram_id text
) returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  perform 1 from public.profiles p
    where p.id = p_person and private.telegram_id_trim(p.telegram_id) = p_telegram_id
    for share;
  if not found then
    perform 1 from public.payroll_casual_contacts c
      where c.employee_id = p_person and c.account_id = p_account
        and private.telegram_id_trim(c.telegram_id) = p_telegram_id
      for share;
    if not found then return false; end if;
  end if;

  update public.telegram_chat_memberships
    set status = 'absent', checked_at = now(), confirmed_at = now()
    where account_id = p_account and person_id = p_person and chat_id = p_chat;
  return found;
end $$;
revoke all on function public.telegram_chat_membership_removed(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.telegram_chat_membership_removed(uuid, uuid, text, text) to service_role;

do $$
declare
  role_name text;
  privilege text;
begin
  foreach privilege in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    foreach role_name in array array['anon', 'authenticated'] loop
      if has_table_privilege(role_name, 'public.telegram_chat_blocks', privilege) then
        raise exception 'Права на telegram_chat_blocks не отозваны у %: %', role_name, privilege;
      end if;
    end loop;
    if not has_table_privilege('service_role', 'public.telegram_chat_blocks', privilege) then
      raise exception 'У service_role нет права % на telegram_chat_blocks', privilege;
    end if;
  end loop;
  foreach privilege in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    foreach role_name in array array['anon', 'authenticated'] loop
      if has_table_privilege(role_name, 'public.telegram_chat_memberships', privilege) then
        raise exception 'Права на telegram_chat_memberships не отозваны у %: %', role_name, privilege;
      end if;
    end loop;
    if not has_table_privilege('service_role', 'public.telegram_chat_memberships', privilege) then
      raise exception 'У service_role нет права % на telegram_chat_memberships', privilege;
    end if;
  end loop;
  if has_function_privilege('anon', 'private.telegram_id_trim(text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.telegram_id_trim(text)', 'EXECUTE')
  then
    raise exception 'Права на telegram_id_trim не отозваны';
  end if;
  if has_function_privilege('anon', 'private.telegram_chat_memberships_reset()', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.telegram_chat_memberships_reset()', 'EXECUTE')
  then
    raise exception 'Права на telegram_chat_memberships_reset не отозваны';
  end if;
  if has_function_privilege('anon', 'private.telegram_chat_memberships_casual_moved()', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.telegram_chat_memberships_casual_moved()', 'EXECUTE')
  then
    raise exception 'Права на telegram_chat_memberships_casual_moved не отозваны';
  end if;
  if has_function_privilege('anon', 'public.telegram_chat_membership_record(uuid, uuid, text, text, text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.telegram_chat_membership_record(uuid, uuid, text, text, text)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.telegram_chat_membership_record(uuid, uuid, text, text, text)', 'EXECUTE')
  then
    raise exception 'Права на telegram_chat_membership_record выставлены неверно';
  end if;
  if has_function_privilege('anon', 'public.telegram_chat_membership_removed(uuid, uuid, text, text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.telegram_chat_membership_removed(uuid, uuid, text, text)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.telegram_chat_membership_removed(uuid, uuid, text, text)', 'EXECUTE')
  then
    raise exception 'Права на telegram_chat_membership_removed выставлены неверно';
  end if;
end $$;
