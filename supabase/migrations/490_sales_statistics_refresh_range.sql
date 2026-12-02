-- «Обновить отчёты» за период (страница «Статистика»): один запрос ставит в
-- очередь отчёты Quick Resto сразу за несколько месяцев, а в журнал пишется
-- одна строка на команду, а не по строке на месяц. Постановка по месяцу — та
-- же `private.sales_request_month_reports` (266), её логика не меняется.
-- Месяцев за раз не больше 36 (≈ 108 отчётов; очередь разбирает по одному
-- отчёту за заход полосы, поэтому большой период считается часами).
-- Месяцы без завершённых дней пропускаются сами, как и в запросе одного месяца.
-- Повторное нажатие не сбрасывает работу: месяц пропускается, если по нему уже
-- что-то ждёт или считается с живой арендой (3 минуты, как в
-- sales_claim_month_report) либо отчёт обновлён меньше 5 минут назад.
-- Строки с ошибкой запрашиваются заново — для этого кнопка и нужна.

begin;

create or replace function public.sales_request_month_range(p_from date, p_to date, p_expected_venue uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_catalog as $$
declare a uuid;v uuid;m date;months integer:=0;reports integer:=0;skipped integer:=0;n integer;
begin
 a:=public.get_active_account_id();v:=public.get_active_venue_id();
 if auth.uid() is null or a is null or v is null or not public.has_permission('sales.sync_shifts') then raise exception 'Нет доступа к обновлению статистики';end if;
 if p_expected_venue is distinct from v then raise exception 'Заведение изменилось. Обновите страницу';end if;
 if not exists(select 1 from public.venues where id=v and account_id=a) then raise exception 'Заведение недоступно';end if;
 if p_from is null or p_to is null or extract(day from p_from)<>1 or extract(day from p_to)<>1
  or extract(year from p_from) not between 2000 and 2100 or extract(year from p_to) not between 2000 and 2100 then raise exception 'Проверьте период';end if;
 if p_from>p_to then raise exception 'Начало периода позже конца';end if;
 if (extract(year from p_to)*12+extract(month from p_to))-(extract(year from p_from)*12+extract(month from p_from))+1>36 then
  raise exception 'За один раз можно обновить не больше 36 месяцев';end if;
 m:=p_from;
 while m<=p_to loop
  if exists(select 1 from public.sales_month_reports r where r.venue_id=v and r.month=m and (
   r.state='pending'
   or (r.state='running' and r.claimed_at>now()-interval '3 minutes')
   or (r.state='ready' and r.synced_at>now()-interval '5 minutes'))) then
   skipped:=skipped+1;
   m:=(m+interval '1 month')::date;
   continue;
  end if;
  n:=private.sales_request_month_reports(v,m,true);
  if n>0 then months:=months+1;reports:=reports+n;end if;
  m:=(m+interval '1 month')::date;
 end loop;
 if reports>0 then
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,v,auth.uid(),'sales.statistics.refresh_requested','venue',v,
   jsonb_build_object('month',p_from,'from',p_from,'to',p_to,'months',months,'reports',reports,'skipped',skipped));
 end if;
 return jsonb_build_object('months',months,'reports',reports,'skipped',skipped);
end $$;

revoke all on function public.sales_request_month_range(date,date,uuid) from public,anon;
grant execute on function public.sales_request_month_range(date,date,uuid) to authenticated;

-- REVOKE/GRANT от роли, которая не владеет функцией, молча ничего не меняет
-- (CLAUDE.md): проверяем результат.
do $$
begin
 if has_function_privilege('anon','public.sales_request_month_range(date,date,uuid)','execute') then
  raise exception 'anon не должен вызывать запрос отчётов за период';
 end if;
 if not has_function_privilege('authenticated','public.sales_request_month_range(date,date,uuid)','execute') then
  raise exception 'authenticated должен вызывать запрос отчётов за период';
 end if;
end $$;

commit;
