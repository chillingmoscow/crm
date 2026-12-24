-- ============================================================
-- Расхождения в рабочих чатах, которые управляющий скрыл.
--
-- person_id — как в telegram_chat_memberships: учётная запись сотрудника либо
-- запись подменного в зарплате. chat_id = '*' — за человеком не следим целиком.
-- Скрытое не показывается в таблице, на главной и в «Вступите в чаты»; проверка
-- идёт как прежде. Доступ как у telegram_chat_blocks (542): только сервер.
--
-- Из-за '*' внешнего ключа на чат нет: его заменяет триггер на telegram_chats.
-- ============================================================
create table public.telegram_chat_ignores (
  account_id uuid not null references public.accounts(id) on delete cascade,
  person_id uuid not null,
  chat_id text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (account_id, person_id, chat_id)
);
create index telegram_chat_ignores_chat on public.telegram_chat_ignores (account_id, chat_id);
create index telegram_chat_ignores_created_by on public.telegram_chat_ignores (created_by);

alter table public.telegram_chat_ignores enable row level security;
revoke all on public.telegram_chat_ignores from public, anon, authenticated;
grant all on public.telegram_chat_ignores to service_role;

-- Чат сменил ID — отметка переезжает за ним, чат удалили — исчезает.
create or replace function private.telegram_chat_ignores_follow_chat()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_op = 'UPDATE' then
    update public.telegram_chat_ignores set chat_id = new.chat_id
      where account_id = old.account_id and chat_id = old.chat_id;
  else
    delete from public.telegram_chat_ignores
      where account_id = old.account_id and chat_id = old.chat_id;
  end if;
  return null;
end $$;
revoke all on function private.telegram_chat_ignores_follow_chat() from public, anon, authenticated;

create trigger telegram_chats_ignores_rename
  after update of chat_id on public.telegram_chats
  for each row when (old.chat_id is distinct from new.chat_id)
  execute function private.telegram_chat_ignores_follow_chat();
create trigger telegram_chats_ignores_delete
  after delete on public.telegram_chats
  for each row execute function private.telegram_chat_ignores_follow_chat();

do $$
declare
  role_name text;
  privilege text;
begin
  foreach privilege in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    foreach role_name in array array['anon', 'authenticated'] loop
      if has_table_privilege(role_name, 'public.telegram_chat_ignores', privilege) then
        raise exception 'Права на telegram_chat_ignores не отозваны у %: %', role_name, privilege;
      end if;
    end loop;
    if not has_table_privilege('service_role', 'public.telegram_chat_ignores', privilege) then
      raise exception 'У service_role нет права % на telegram_chat_ignores', privilege;
    end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid = 'public.telegram_chat_ignores'::regclass) then
    raise exception 'RLS на telegram_chat_ignores не включён';
  end if;
  if has_function_privilege('anon', 'private.telegram_chat_ignores_follow_chat()', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.telegram_chat_ignores_follow_chat()', 'EXECUTE')
  then
    raise exception 'Права на telegram_chat_ignores_follow_chat не отозваны';
  end if;
end $$;
