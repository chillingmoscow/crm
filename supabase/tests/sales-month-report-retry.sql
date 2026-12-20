-- Повтор упавшего месячного отчёта (миграция 518): без лимита провайдера пауза растёт
-- с числом попыток, с лимитом — берётся срок провайдера. Всё откатывается.
-- psql "$DB" -f supabase/tests/sales-month-report-retry.sql
begin;
create function pg_temp.job(att integer) returns uuid language plpgsql as $f$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.va')::uuid;rid uuid;
begin
 delete from public.sales_month_reports where venue_id=v and month='2022-02-01' and kind='average_check';
 insert into public.sales_month_reports(account_id,venue_id,month,kind,request,state,lease_token,claimed_at,attempts)
  values(a,v,'2022-02-01','average_check','{"report_id":120}','running','00000000-0000-0000-0000-000000000001',now(),att)returning id into rid;
 return rid;
end $f$;
-- Пауза до следующей попытки в секундах (округлённо: now() внутри транзакции один).
create function pg_temp.pause(rid uuid) returns integer language sql as $f$
 select round(extract(epoch from next_retry_at-now()))::integer from public.sales_month_reports where id=rid;
$f$;

do $$
declare u uuid;a uuid;va uuid;rid uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);

 -- Без лимита провайдера: 60·2^попытки, не дольше часа (раньше всегда 30 секунд).
 rid:=pg_temp.job(1);perform public.sales_fail_month_report(rid,'00000000-0000-0000-0000-000000000001','e',null);
 if pg_temp.pause(rid)<>120 then raise exception 'попытка 1: ждём % с, нужно 120',pg_temp.pause(rid);end if;
 rid:=pg_temp.job(4);perform public.sales_fail_month_report(rid,'00000000-0000-0000-0000-000000000001','e',null);
 if pg_temp.pause(rid)<>960 then raise exception 'попытка 4: ждём % с, нужно 960',pg_temp.pause(rid);end if;
 rid:=pg_temp.job(868);perform public.sales_fail_month_report(rid,'00000000-0000-0000-0000-000000000001','e',null);
 if pg_temp.pause(rid)<>3600 then raise exception 'попытка 868: ждём % с, нужно 3600',pg_temp.pause(rid);end if;
 if (select state from public.sales_month_reports where id=rid)<>'error' then raise exception 'состояние не error';end if;

 -- Лимит провайдера: срок провайдера, от 30 до 900 секунд.
 rid:=pg_temp.job(868);perform public.sales_fail_month_report(rid,'00000000-0000-0000-0000-000000000001','e',45000);
 if pg_temp.pause(rid)<>45 then raise exception 'лимит 45 с: ждём % с',pg_temp.pause(rid);end if;
 rid:=pg_temp.job(1);perform public.sales_fail_month_report(rid,'00000000-0000-0000-0000-000000000001','e',5000);
 if pg_temp.pause(rid)<>30 then raise exception 'лимит 5 с: ждём % с, нужно 30',pg_temp.pause(rid);end if;
 rid:=pg_temp.job(1);perform public.sales_fail_month_report(rid,'00000000-0000-0000-0000-000000000001','e',9999000);
 if pg_temp.pause(rid)<>900 then raise exception 'лимит 9999 с: ждём % с, нужно 900',pg_temp.pause(rid);end if;
 raise notice 'OK: повтор отчёта';
end $$;
rollback;
