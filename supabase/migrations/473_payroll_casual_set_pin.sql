-- ПИН подменного: смена одной функцией под блокировкой строки.
-- План — docs/superpowers/plans/2026-11-30-station-checkin.md (итоговое ревью, п. 4).
--
-- Раньше «ПИН подменного» (casual-actions.ts, updateCasualPin) читал строку и писал её
-- обратно с условием «ничего не изменилось» — в том числе сравнением журнала заведения в
-- Quick Resto (quickresto_provisioning, jsonb) через PostgREST `eq`. Это хрупко: журнал целиком
-- уходил в адрес запроса, а числа больше 2^53 после JSON.parse не совпадали никогда.
--
-- public.payroll_casual_set_pin — то же в одной транзакции:
--   * право people.edit_staff в активном заведении (has_venue_permission);
--   * строка подменного берётся `for update` — заведение в Quick Resto (аренда,
--     quickresto_lease_until) и другие правки ПИНа ждут или видят новое значение;
--   * отказ, если подменного сейчас заводят (аренда), журнал заведения не доведён или ПИН уже
--     не тот, что видел пользователь (p_expected_pin);
--   * пишет quickresto_pin и, если в журнале есть шаг employee, его pin (jsonb_set) — чтобы
--     повтор заведения не вернул старый ПИН. Уникальность и формат проверяет триггер 469.
-- Значение ПИНа в журнал событий и в ошибки не пишется.
-- Функцию создаёт supabase_admin: на проде применять под ним (`psql -1`, своих begin/commit нет).

create function public.payroll_casual_set_pin(p_employee uuid,p_pin text,p_expected_pin text) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare v uuid;e public.payroll_employees;steps jsonb;
begin
 v:=public.get_active_venue_id();
 if v is null then raise exception 'Выберите заведение';end if;
 if not public.has_venue_permission(v,'people.edit_staff') then raise exception 'Нет права редактировать сотрудников';end if;
 if p_pin is null or p_pin!~'^[0-9]{4}$' then raise exception 'ПИН — 4 цифры';end if;
 select * into e from public.payroll_employees where id=p_employee and venue_id=v and casual and active for update;
 if not found then raise exception 'Подменный не найден в заведении';end if;
 if e.quickresto_lease_until>now() then raise exception 'Подменного сейчас заводят в Quick Resto — повторите через минуту';end if;
 steps:=e.quickresto_provisioning->'steps';
 if jsonb_typeof(steps)='object' and steps<>'{}'::jsonb
    and coalesce((e.quickresto_provisioning->>'complete')::boolean,false) is not true then
  raise exception 'Заведение подменного в Quick Resto не доведено — сначала завершите его, потом меняйте ПИН';
 end if;
 if nullif(e.quickresto_pin,'') is distinct from nullif(p_expected_pin,'') then
  raise exception 'Подменного только что изменили (ПИН или заведение в Quick Resto) — обновите страницу и повторите';
 end if;
 if e.quickresto_pin is not distinct from p_pin then return;end if;
 update public.payroll_employees
    set quickresto_pin=p_pin,
        quickresto_provisioning=case when jsonb_typeof(quickresto_provisioning->'steps'->'employee')='object'
          then jsonb_set(quickresto_provisioning,'{steps,employee,pin}',to_jsonb(p_pin)) else quickresto_provisioning end
  where id=e.id;
end $$;

revoke all on function public.payroll_casual_set_pin(uuid,text,text) from public,anon,service_role;
grant execute on function public.payroll_casual_set_pin(uuid,text,text) to authenticated;

-- REVOKE/GRANT от не-владельца молча не меняют ничего; владелец должен вызывать то, что зовёт.
do $$declare o name;f text;begin
 if has_function_privilege('anon','public.payroll_casual_set_pin(uuid,text,text)','execute')
  or not has_function_privilege('authenticated','public.payroll_casual_set_pin(uuid,text,text)','execute') then
  raise exception 'payroll_casual_set_pin: права не применились';end if;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.payroll_casual_set_pin(uuid,text,text)'::regprocedure;
 foreach f in array array['public.get_active_venue_id()','public.has_venue_permission(uuid,text)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец payroll_casual_set_pin (%) не может вызвать %: применяйте 473 под supabase_admin',o,f;end if;
 end loop;
 if not has_table_privilege(o,'public.payroll_employees','select,update') then
  raise exception 'Владелец payroll_casual_set_pin (%) не меняет payroll_employees',o;end if;
end $$;

notify pgrst, 'reload schema';
