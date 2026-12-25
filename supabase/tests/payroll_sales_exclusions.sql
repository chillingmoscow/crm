-- Исключение позиций чека из оплаты труда (миграция 546).
-- docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f - < supabase/tests/payroll_sales_exclusions.sql
\set ON_ERROR_STOP on
begin;
do $$
declare u uuid;a uuid;v uuid;d uuid;j uuid;dep uuid;ing uuid;p jsonb;x public.payroll_sales_exclusions;n integer;msg text;day date;ids uuid[];before_day public.sales_days;after_day public.sales_days;
begin
 select id into u from auth.users where email='owner@test.com';
 if u is null then raise exception 'TEST SETUP: seed owner@test.com is missing';end if;
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();v:=public.get_active_venue_id();
 insert into public.sales_settings(venue_id,account_id,enabled,tip_products,deposit_products,parking_product_ids) values(v,a,true,'{"679":-1}','{"1649":-1}','{1503}')
 on conflict(venue_id) do update set enabled=true,tip_products=excluded.tip_products,deposit_products=excluded.deposit_products,parking_product_ids=excluded.parking_product_ids;
 day:=date '2020-02-03';
 insert into public.sales_days(account_id,venue_id,business_date,status,calculated) values(a,v,day,'complete','{"turnover":2000,"hookah":0}') returning id into d;
 insert into public.sales_sync_jobs(account_id,venue_id,business_date,status,payload,finished_at) values(a,v,day,'success','{"orders_count":3,"staff_ids":[77]}',now()) returning id into j;
 insert into public.sales_sync_receipts(job_id,order_id,order_data,detail_data) values
 (j,1,'{"id":1,"payer_id":null,"returned":false,"deleted":false,"status":"paid"}','{"id":1,"returned":false,"deleted":false,"service":100,"lines":[
   {"product_id":2925,"kind":"dish","quantity":3,"amount":630},{"product_id":2953,"kind":"modifier","quantity":4,"amount":420},
   {"product_id":679,"kind":"dish","quantity":5,"amount":0},
   {"product_id":2925,"kind":"dish","quantity":2,"amount":1050}]}'),
 (j,2,'{"id":2,"payer_id":77,"returned":false,"deleted":false,"status":"paid"}','{"id":2,"returned":false,"deleted":false,"service":0,"lines":[{"product_id":2925,"kind":"dish","quantity":1,"amount":10}]}'),
 (j,3,'{"id":3,"payer_id":null,"returned":true,"deleted":false,"status":"paid"}','{"id":3,"returned":false,"deleted":false,"service":0,"lines":[{"product_id":2925,"kind":"dish","quantity":1,"amount":10}]}');
 insert into public.payroll_settings(account_id,venue_id,starts_on,quickresto_venue_id) values(a,v,date '2020-01-01',1) on conflict(venue_id) do nothing;
 insert into public.payroll_source_days(account_id,venue_id,business_date,state) values(a,v,day,'complete');
 select * into before_day from public.sales_days where id=d;

 -- Позиции: блюдо с модификаторами вместе, чаевых нет, сбор вычтен долей.
 p:=public.payroll_exclusion_check(d,1);
 if jsonb_array_length(p)<>2 or (p->0->>'line')::int<>1 or (p->0->>'quantity')::numeric<>3 or (p->0->>'amount')::numeric<>1000
    or jsonb_array_length(p->0->'modifiers')<>1 or (p->1->>'line')::int<>4 or (p->1->>'amount')::numeric<>1000 then raise exception 'TEST FAILED: positions %',p;end if;

 for n,msg in select * from (values (2,'%чек сотрудника%'),(3,'%отменён%'),(9,'%не найден%')) t(o,m) loop
  begin perform public.payroll_exclusion_check(d,n);raise exception 'TEST FAILED: check % accepted',n;
  exception when raise_exception then if sqlerrm like 'TEST FAILED%' or sqlerrm not like msg then raise;end if;end;
 end loop;

 if public.payroll_exclusion_create(d,1,array[1],'bar','Не отдавали гостям')<>1 then raise exception 'TEST FAILED: create';end if;
 select * into x from public.payroll_sales_exclusions where day_id=d;
 if x.amount<>1000 or x.quantity<>3 or x.items<>'[{"kind":"dish","quantity":3,"product_id":2925},{"kind":"modifier","quantity":4,"product_id":2953}]'::jsonb then raise exception 'TEST FAILED: snapshot %',to_jsonb(x);end if;
 if (select state from public.payroll_source_days where venue_id=v and business_date=day)<>'pending' then raise exception 'TEST FAILED: payroll not requeued';end if;
 select * into after_day from public.sales_days where id=d;
 if to_jsonb(before_day) is distinct from to_jsonb(after_day) then raise exception 'TEST FAILED: shift metrics changed';end if;
 if not exists(select 1 from public.sales_events where day_id=d and kind='exclusion' and reason='Не отдавали гостям' and (changes->'exclusion'->>'amount')::numeric=1000) then raise exception 'TEST FAILED: event';end if;
 if not exists(select 1 from public.audit_logs where entity_id=d and action_code='sales.payroll_exclusion.created') then raise exception 'TEST FAILED: audit';end if;

 -- Повтор, чужая строка, пустая причина и неверная база отклоняются.
 for n in 1..4 loop
  begin
   if n=1 then perform public.payroll_exclusion_create(d,1,array[1,4],'bar','Повтор');
   elsif n=2 then perform public.payroll_exclusion_create(d,1,array[2],'bar','Не та строка');
   elsif n=3 then perform public.payroll_exclusion_create(d,1,array[4],'bar','  ');
   else perform public.payroll_exclusion_create(d,1,array[4],'tips','Не та база');end if;
   raise exception 'TEST FAILED: bad input % accepted',n;
  exception when raise_exception then if sqlerrm like 'TEST FAILED%' then raise;end if;end;
 end loop;

 -- День считается прямо сейчас: просим посчитать его ещё раз.
 update public.payroll_source_days set state='loading' where venue_id=v and business_date=day;
 perform public.payroll_exclusion_restore(d,array[x.id]);
 if not (select state='loading' and resync_requested from public.payroll_source_days where venue_id=v and business_date=day) then raise exception 'TEST FAILED: resync';end if;
 if exists(select 1 from public.payroll_sales_exclusions where day_id=d and restored_at is null) then raise exception 'TEST FAILED: restore';end if;
 begin perform public.payroll_exclusion_restore(d,array[x.id]);raise exception 'TEST FAILED: double restore';
 exception when raise_exception then if sqlerrm like 'TEST FAILED%' then raise;end if;end;
 -- После возврата позицию можно исключить снова.
 perform public.payroll_exclusion_create(d,1,array[1,4],'hookah','Ещё раз');

 -- Без входа нельзя.
 perform set_config('request.jwt.claim.sub','',true);
 begin perform public.payroll_exclusion_check(d,1);raise exception 'TEST FAILED: anonymous';
 exception when raise_exception then if sqlerrm like 'TEST FAILED%' then raise;end if;end;
end $$;
rollback;
\echo payroll_sales_exclusions: ok
