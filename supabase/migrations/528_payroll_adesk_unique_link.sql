-- Одна операция Adesk — не больше чем у одной выплаты. Воркер и так не берёт
-- занятую операцию, но проверяет это чтением: два одновременных запуска могли
-- привязать две одинаковые выплаты к одной операции, и отмена одной удалила бы
-- расход другой.
create unique index payroll_adesk_sync_adesk_id on public.payroll_adesk_sync(adesk_id) where adesk_id is not null;

-- Тело из 347; добавлена только ветка unique_violation: строка не должна
-- зависнуть в sending, повтор увидит занятую операцию и обойдёт её.
create or replace function public.payroll_finish_adesk_sync(p_payment uuid, p_account uuid, p_state text, p_adesk_id bigint, p_error text)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare current_state text; payment_state text;
begin
 if p_state not in ('synced','error','review') then raise exception 'Некорректный результат синхронизации'; end if;
 select s.state into current_state from public.payroll_adesk_sync s
  where s.account_id = p_account and s.payment_id = p_payment for update;
 if current_state is null then return; end if;
 begin
  update public.payroll_adesk_sync
     set adesk_id = case when p_state = 'synced' then p_adesk_id else coalesce(p_adesk_id, adesk_id) end,
         state = case when current_state = 'sending' then p_state else current_state end,
         attempts = case when current_state = 'sending' and p_state = 'error' then attempts + 1 else attempts end,
         available_at = case when current_state = 'sending' and p_state = 'error'
           then now() + make_interval(mins => least((attempts + 1) * (attempts + 1), 60)) else available_at end,
         last_error = case when p_state = 'synced' then null else left(p_error, 1000) end,
         synced_at = case when p_state = 'synced' then now() else synced_at end,
         updated_at = now()
   where account_id = p_account and payment_id = p_payment;
 exception when unique_violation then
  update public.payroll_adesk_sync
     set state = case when current_state = 'sending' then 'error' else current_state end,
         attempts = case when current_state = 'sending' then attempts + 1 else attempts end,
         available_at = now() + make_interval(mins => least((attempts + 1) * (attempts + 1), 60)),
         last_error = 'Операция в Adesk уже связана с другой выплатой',
         updated_at = now()
   where account_id = p_account and payment_id = p_payment;
  return;
 end;
 -- The payout was cancelled or restored while the worker held it: reconcile once more.
 select x.state into payment_state from public.payroll_payments x where x.account_id = p_account and x.id = p_payment;
 if current_state = 'sending' and p_state = 'synced'
    and ((payment_state = 'posted') <> (p_adesk_id is not null)) then
  update public.payroll_adesk_sync set state = 'pending', available_at = now(), updated_at = now()
   where account_id = p_account and payment_id = p_payment;
 end if;
end $$;
