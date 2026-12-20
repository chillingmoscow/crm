-- Прямые payroll_employee_id-смены остаются на карточке после перевода разового в штат.
-- Не меняем критерии допуска: исправляем только разрешение той же личности сотрудника.
-- Новая workstation-проверка и все date/time/review/no-double-counting guards сохраняются.
begin;
do $migration$
declare definition text; old_mapping constant text := '(s.payroll_employee_id is null and s.user_id = e.local_user_id and (';
 new_mapping constant text := '((s.payroll_employee_id = e.id or (s.payroll_employee_id is null and s.user_id = e.local_user_id)) and (';
begin
 select pg_get_functiondef('private.payroll_schedule_fact_guard()'::regprocedure) into definition;
 if strpos(definition,new_mapping)>0 then return; end if;
 if (length(definition)-length(replace(definition,old_mapping,'')))/length(old_mapping)<>1 then
  raise exception 'Unexpected payroll schedule fact guard identity contract; inspect before applying';
 end if;
 execute replace(definition,old_mapping,new_mapping);
end $migration$;
commit;
