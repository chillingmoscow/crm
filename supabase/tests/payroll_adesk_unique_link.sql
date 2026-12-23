-- psql -v ON_ERROR_STOP=1 < supabase/tests/payroll_adesk_unique_link.sql (после 528; всё откатывается)
begin;
-- Проверяется только очередь: выплаты и заведение под ней не нужны.
set local session_replication_role = replica;
insert into public.payroll_adesk_sync(payment_id, account_id, venue_id, state, adesk_id) values
 ('00000000-0000-0000-0000-0000000005a1', '00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-0000000005b0', 'synced', 990000001),
 ('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-0000000005a0', '00000000-0000-0000-0000-0000000005b0', 'sending', null);

do $$
declare r public.payroll_adesk_sync;
begin
 perform public.payroll_finish_adesk_sync('00000000-0000-0000-0000-0000000005a2', '00000000-0000-0000-0000-0000000005a0', 'synced', 990000001, null);
 select * into r from public.payroll_adesk_sync where payment_id = '00000000-0000-0000-0000-0000000005a2';
 if r.state <> 'error' or r.adesk_id is not null or r.attempts <> 1 or r.available_at <= now() then
  raise exception 'занятая операция: %', to_jsonb(r);
 end if;
 update public.payroll_adesk_sync set state = 'sending' where payment_id = r.payment_id;
 perform public.payroll_finish_adesk_sync(r.payment_id, r.account_id, 'synced', 990000002, null);
 select * into r from public.payroll_adesk_sync where payment_id = r.payment_id;
 if r.adesk_id is distinct from 990000002 then raise exception 'свободная операция: %', to_jsonb(r); end if;
 raise notice 'payroll_adesk_unique_link: ok';
end $$;
rollback;
