-- Акты списания / приготовления / переработки: схема и права (миграции 525, 537). Только чтение.
-- psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/stock_acts_schema.sql
do $$
declare t text;
begin
 -- Набор станции: прежние 12 кодов + оформление трёх видов актов.
 if (select array_agg(code order by code) from public.permissions where station_only) is distinct from
   array['crm.cancel_reservation','crm.delete_reservations','crm.manage_guests','crm.manage_reservations',
         'crm.view_guest_details','crm.view_guests','crm.view_loyalty','crm.view_reservations',
         'kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review',
         'stock.create_acts','stock.create_cooking','stock.create_processing','stock.create_supplies'] then
  raise exception 'FAIL: набор станции не совпадает';
 end if;
 if exists(select 1 from public.permissions where code in('stock.post_acts','stock.post_cooking','stock.post_processing') and station_only) then
  raise exception 'FAIL: проводить акты на станции нельзя';
 end if;
 -- Выдача по умолчанию.
 if exists(select 1 from public.role_permissions o join public.permissions po on po.id=o.permission_id and po.code='inventory.adjust_results'
    cross join public.permissions n
    where o.granted and n.code in('stock.post_acts','stock.post_cooking','stock.post_processing','stock.create_processing')
      and not exists(select 1 from public.role_permissions x where x.role_id=o.role_id and x.permission_id=n.id and x.granted)) then
  raise exception 'FAIL: роль с inventory.adjust_results без права проводить акты / stock.create_processing';
 end if;
 if exists(select 1 from public.roles r join public.permissions n on n.code in('stock.create_acts','stock.create_cooking')
    where not exists(select 1 from public.role_permissions x where x.role_id=r.id and x.permission_id=n.id and x.granted)) then
  raise exception 'FAIL: есть должность без права оформлять списания или приготовления';
 end if;
 -- Нет прямых записей.
 foreach t in array array['stock_acts','stock_act_lines','stock_act_photos','stock_act_qr_docs','stock_discard_reasons','stock_store_rules'] loop
  if to_regclass('public.'||t) is null then raise exception 'FAIL: нет таблицы %',t; end if;
  if has_table_privilege('authenticated','public.'||t,'INSERT') or has_table_privilege('authenticated','public.'||t,'UPDATE')
     or has_table_privilege('authenticated','public.'||t,'DELETE') or has_table_privilege('anon','public.'||t,'SELECT') then
   raise exception 'FAIL: лишние права на %',t;
  end if;
  if not has_table_privilege('service_role','public.'||t,'INSERT') or not has_table_privilege('service_role','public.'||t,'UPDATE')
     or not has_table_privilege('service_role','public.'||t,'DELETE') or not has_table_privilege('service_role','public.'||t,'SELECT') then
   raise exception 'FAIL: у service_role нет полного доступа к %',t;
  end if;
  if not has_table_privilege('authenticated','public.'||t,'SELECT') then raise exception 'FAIL: нет SELECT на %',t; end if;
 end loop;
 -- Автор: удаление профиля не удаляет акт и не падает на ссылке (финальное ревью, п. 10).
 if (select attnotnull from pg_attribute where attrelid = 'public.stock_acts'::regclass and attname = 'created_by') then
  raise exception 'FAIL: stock_acts.created_by должен допускать null';
 end if;
 if (select c.confdeltype from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
     where c.conrelid = 'public.stock_acts'::regclass and c.contype = 'f' and a.attname = 'created_by') is distinct from 'n' then
  raise exception 'FAIL: stock_acts.created_by — нужен on delete set null';
 end if;
 raise notice 'PASS: stock_acts_schema';
end $$;
