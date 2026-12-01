-- ============================================================
-- payroll_employees: ПИН подменного нельзя прочитать напрямую через API.
--
-- ПИН подменного (quickresto_pin) — тот же код, что у кассы, и с 469 им отмечают
-- приход на рабочей станции. Видеть и менять его может только тот, кто меняет
-- данные сотрудников (people.edit_staff). Политика payroll_read построчная: вместе
-- со строкой каждому, кто видит зарплату, открывался и ПИН, а через журнал
-- заведения в Quick Resto (quickresto_provisioning, шаг employee.pin) — тоже.
--
-- Решение (как 360 для контактов в profiles): у anon/authenticated отзываем SELECT
-- на таблицу и выдаём его на все колонки, кроме quickresto_pin и
-- quickresto_provisioning. Список «все, кроме» считается при применении.
--
-- Кто читает эти поля после миграции — сервер admin-клиентом за проверкой
-- people.edit_staff («Зарплата», перевод подменного в штат, список сотрудников,
-- «Требует внимания»); security definer функции, триггеры и воркеры — от имени
-- владельца, их это не касается. Запись у authenticated и так только через
-- функции и сервер.
--
-- ВАЖНО на будущее: новая колонка payroll_employees НЕ станет читаемой для
-- authenticated сама — в её миграции нужен
-- `grant select (<колонка>) on public.payroll_employees to anon, authenticated`.
-- `select("*")` по payroll_employees из пользовательского клиента падает с
-- permission denied.
--
-- Применять ПОСЛЕ деплоя кода из того же PR (старый код читает select("*")
-- пользовательским клиентом — «Зарплата» сломается), под supabase_admin.
-- ============================================================

begin;

do $$
declare
  hidden constant text[] := array['quickresto_pin', 'quickresto_provisioning'];
  visible text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into visible
  from information_schema.columns
  where table_schema = 'public'
    and table_name   = 'payroll_employees'
    and column_name <> all (hidden);

  revoke select on public.payroll_employees from anon, authenticated;
  execute format('grant select (%s) on public.payroll_employees to anon, authenticated', visible);

  -- REVOKE/GRANT от роли, которая не владеет таблицей, выдают только WARNING и ничего
  -- не меняют. Проверяем результат.
  if has_column_privilege('authenticated', 'public.payroll_employees', 'quickresto_pin', 'SELECT')
    or has_column_privilege('anon', 'public.payroll_employees', 'quickresto_pin', 'SELECT')
    or has_column_privilege('authenticated', 'public.payroll_employees', 'quickresto_provisioning', 'SELECT')
    or has_column_privilege('anon', 'public.payroll_employees', 'quickresto_provisioning', 'SELECT')
  then
    raise exception 'ПИН подменного в payroll_employees остался открытым: применяйте миграцию от владельца таблицы (supabase_admin)';
  end if;
  if not has_column_privilege('authenticated', 'public.payroll_employees', 'name', 'SELECT') then
    raise exception 'payroll_employees: остальные колонки не открылись для authenticated';
  end if;
end $$;

commit;
