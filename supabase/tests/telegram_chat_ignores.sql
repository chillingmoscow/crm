-- Миграция 545. Всё внутри отменяемой транзакции; данные выдуманные.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/telegram_chat_ignores.sql
-- Нужны организация и профиль из seed.
begin;

do $$
declare
  a uuid; p uuid; other uuid := gen_random_uuid();
  n int;
begin
  select id into a from public.accounts limit 1;
  select id into p from public.profiles limit 1;
  insert into public.telegram_chats(account_id, chat_id) values (a, '-545'), (a, '-546');
  insert into public.telegram_chat_ignores(account_id, person_id, chat_id, created_by)
    values (a, p, '-545', p), (a, p, '-546', p), (a, other, '*', p);

  -- Повтор — отказ по ключу: приложение пишет с «ничего не делать».
  insert into public.telegram_chat_ignores(account_id, person_id, chat_id) values (a, p, '-545') on conflict do nothing;
  select count(*) into n from public.telegram_chat_ignores where person_id = p;
  assert n = 2, 'повтор добавил строку';

  update public.profiles set telegram_id = '5450001' where id = p;
  select count(*) into n from public.telegram_chat_ignores where person_id = p;
  assert n = 2, 'смена Telegram ID стёрла скрытое';

  update public.telegram_chats set title = 'Тест' where account_id = a and chat_id = '-545';
  update public.telegram_chats set chat_id = '-547' where account_id = a and chat_id = '-545';
  select count(*) into n from public.telegram_chat_ignores where person_id = p and chat_id = '-547';
  assert n = 1, 'отметка не переехала за чатом';

  delete from public.telegram_chats where account_id = a and chat_id in ('-546', '-547');
  select count(*) into n from public.telegram_chat_ignores where person_id = p;
  assert n = 0, 'отметка пережила чат';
  select count(*) into n from public.telegram_chat_ignores where person_id = other and chat_id = '*';
  assert n = 1, 'удаление чата сняло «не следить»';

  assert not has_table_privilege('authenticated', 'public.telegram_chat_ignores', 'SELECT'), 'таблица открыта сотрудникам';

  raise notice 'telegram_chat_ignores: ok';
end $$;

rollback;
