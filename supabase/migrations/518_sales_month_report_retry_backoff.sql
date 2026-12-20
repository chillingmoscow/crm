-- Месячный отчёт, который не получилось построить, повторялся каждые 30 секунд.
-- В 266 пауза считалась как coalesce(least(900, greatest(30, p_retry_ms/1000)), <рост>),
-- а greatest/least в Postgres пропускают NULL: без лимита провайдера (p_retry_ms is null)
-- greatest(30, NULL) = 30, и coalesce до роста паузы не доходил. Упавший отчёт при
-- сортировке «свежие месяцы первыми» каждый раз вставал впереди и не пускал остальные
-- (за ним ждали три отчёта за январь 2022, у отчёта за февраль 2022 было 868 попыток).
-- Теперь без лимита провайдера пауза растёт: 60·2^попытки секунд, не дольше часа;
-- с лимитом — как раньше, от 30 до 900 секунд. Тело остальное то же, что в 266.
begin;
create or replace function public.sales_fail_month_report(p_id uuid,p_lease uuid,p_error text,p_retry_ms integer default null) returns void
language plpgsql security definer set search_path='' as $$
declare r public.sales_month_reports;
begin
 select * into r from public.sales_month_reports where id=p_id and lease_token=p_lease and state='running' for update;
 if r.id is null then return;end if;
 update public.sales_month_reports set state='error',last_error=left(p_error,300),
  next_retry_at=now()+make_interval(secs=>case
   when p_retry_ms is null then least(3600,60*power(2,least(attempts,6))::integer)
   else least(900,greatest(30,p_retry_ms/1000)) end)
  where id=r.id;
 if p_retry_ms is not null then update public.sales_settings set provider_retry_at=greatest(coalesce(provider_retry_at,now()),now()+make_interval(secs=>least(900,greatest(30,p_retry_ms/1000)))) where account_id=r.account_id;end if;
end $$;
revoke all on function public.sales_fail_month_report(uuid,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.sales_fail_month_report(uuid,uuid,text,integer) to service_role;
do $$ begin
 if has_function_privilege('anon','public.sales_fail_month_report(uuid,uuid,text,integer)','execute')
  or has_function_privilege('authenticated','public.sales_fail_month_report(uuid,uuid,text,integer)','execute')
  or not has_function_privilege('service_role','public.sales_fail_month_report(uuid,uuid,text,integer)','execute')
 then raise exception 'Права на sales_fail_month_report не выданы как нужно';end if;
end $$;
notify pgrst,'reload schema';
commit;
