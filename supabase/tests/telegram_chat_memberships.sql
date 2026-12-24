-- Миграция 542. Всё внутри отменяемой транзакции; данные выдуманные.
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/telegram_chat_memberships.sql
-- Нужны организация, заведение и профиль из seed.
begin;

do $$
declare
  a uuid; v uuid; p uuid; e uuid := gen_random_uuid();
  r public.telegram_chat_memberships;
  first_confirmed timestamptz;
  n int;
begin
  select venues.account_id, venues.id into a, v from public.venues limit 1;
  select id into p from public.profiles limit 1;
  insert into public.telegram_chats(account_id, chat_id) values (a, '-541'), (a, '-542');
  update public.profiles set telegram_id = '5410001' where id = p;

  assert public.telegram_chat_membership_record(a, p, '-541', 'member', '5410001'), 'member не записан';
  select * into r from public.telegram_chat_memberships where person_id = p and chat_id = '-541';
  first_confirmed := r.confirmed_at;
  assert first_confirmed is not null, 'confirmed_at пуст после member';
  update public.telegram_chat_memberships set checked_at = now() - interval '1 day', confirmed_at = now() - interval '1 day' where person_id = p;

  assert public.telegram_chat_membership_record(a, p, '-541', 'unknown', '5410001'), 'unknown не принят';
  select * into r from public.telegram_chat_memberships where person_id = p and chat_id = '-541';
  assert r.status = 'member', 'unknown затёр member';
  assert r.checked_at = now() and r.confirmed_at = now() - interval '1 day', 'unknown сдвинул confirmed_at или не сдвинул checked_at';

  perform public.telegram_chat_membership_record(a, p, '-541', 'absent', '5410001');
  perform public.telegram_chat_membership_record(a, p, '-541', 'unknown', '5410001');
  select * into r from public.telegram_chat_memberships where person_id = p and chat_id = '-541';
  assert r.status = 'absent', 'unknown затёр absent';

  perform public.telegram_chat_membership_record(a, p, '-542', 'unknown', '5410001');
  select * into r from public.telegram_chat_memberships where person_id = p and chat_id = '-542';
  assert r.status = 'unknown' and r.confirmed_at is null, 'первый unknown записан неверно';

  -- Исключение: чужой (старый) ID ничего не меняет, нынешний ставит absent.
  perform public.telegram_chat_membership_record(a, p, '-541', 'member', '5410001');
  assert not public.telegram_chat_membership_removed(a, p, '-541', '5410009'), 'отмечено по старому ID';
  select * into r from public.telegram_chat_memberships where person_id = p and chat_id = '-541';
  assert r.status = 'member', 'старый ID сменил статус';
  assert public.telegram_chat_membership_removed(a, p, '-541', '5410001'), 'исключение не отмечено';
  select * into r from public.telegram_chat_memberships where person_id = p and chat_id = '-541';
  assert r.status = 'absent' and r.confirmed_at = now(), 'после исключения не absent';

  -- Сменили Telegram: строки удалены, ответ по прежнему ID не пишется.
  update public.profiles set telegram_id = '5410002' where id = p;
  assert not public.telegram_chat_membership_record(a, p, '-541', 'member', '5410001'), 'записан прежний ID';
  select count(*) into n from public.telegram_chat_memberships where person_id = p;
  assert n = 0, 'остались строки прежнего ID';

  -- Подменный: пишется по своему ID, переименование чата переносит строку, удаление и перевод в штат — стирают.
  insert into public.payroll_employees(id, account_id, venue_id, name, role_name, casual)
    values (e, a, v, 'Тест Подменный', 'Бар', true);
  insert into public.payroll_casual_contacts(employee_id, account_id, venue_id, telegram_id)
    values (e, a, v, '5410003');
  assert public.telegram_chat_membership_record(a, e, '-541', 'member', '5410003'), 'подменный не записан';
  assert not public.telegram_chat_membership_record(a, e, '-541', 'member', '5410004'), 'записан чужой ID подменного';

  assert not public.telegram_chat_membership_removed(a, e, '-541', '5410004'), 'подменный отмечен по чужому ID';
  assert public.telegram_chat_membership_removed(a, e, '-541', '5410003'), 'исключение подменного не отмечено';

  update public.telegram_chats set chat_id = '-543' where account_id = a and chat_id = '-541';
  select count(*) into n from public.telegram_chat_memberships where person_id = e and chat_id = '-543';
  assert n = 1, 'строка не переехала за чатом';
  delete from public.telegram_chats where account_id = a and chat_id = '-543';
  select count(*) into n from public.telegram_chat_memberships where person_id = e;
  assert n = 0, 'строка пережила чат';

  perform public.telegram_chat_membership_record(a, e, '-542', 'member', '5410003');
  update public.payroll_casual_contacts set telegram_id = '5410005' where employee_id = e;
  select count(*) into n from public.telegram_chat_memberships where person_id = e;
  assert n = 0, 'смена ID подменного не стёрла строки';

  perform public.telegram_chat_membership_record(a, e, '-542', 'member', '5410005');
  update public.payroll_employees set casual = false where id = e;
  select count(*) into n from public.telegram_chat_memberships where person_id = e;
  assert n = 0, 'перевод в штат оставил строки';

  -- Неразрывный пробел и прочие пробелы по краям ID режутся так же, как в приложении.
  update public.profiles set telegram_id = E'\u00A05410007\u2009' where id = p;
  assert public.telegram_chat_membership_record(a, p, '-542', 'member', '5410007'), 'ID с неразрывным пробелом не записан';
  update public.profiles set telegram_id = '5410007' where id = p;
  select count(*) into n from public.telegram_chat_memberships where person_id = p and chat_id = '-542';
  assert n = 1, 'очистка пробелов в ID стёрла строки';

  -- Запрет управляющего переживает смену Telegram ID.
  insert into public.telegram_chats(account_id, chat_id) values (a, '-543');
  insert into public.telegram_chat_blocks(account_id, person_id, chat_id) values (a, p, '-543');
  update public.profiles set telegram_id = '5410009' where id = p;
  select count(*) into n from public.telegram_chat_blocks where person_id = p;
  assert n = 1, 'смена ID стёрла запрет';

  raise notice 'telegram_chat_memberships: ok';
end $$;

rollback;
