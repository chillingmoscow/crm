-- Direct employee-linked schedule facts must survive conversion to staff.
-- Run on the isolated local DB; every fixture change is rolled back.
begin;
create function pg_temp.expect_error(q text, pattern text) returns void language plpgsql as $f$
begin
 begin execute q;
 exception when others then
  if strpos(sqlerrm,pattern)>0 then return; end if;
  raise exception 'Unexpected error: %',sqlerrm;
 end;
 raise exception 'Expected guard rejection: %',pattern;
end $f$;
do $test$
declare actor uuid; account uuid; venue uuid; employee uuid; model uuid; plan public.schedule_shifts; mark uuid;
 day constant date:='2026-09-19'; station_fake bigint:=9000000000000999;
begin
 select id into actor from auth.users where email='owner@test.com';
 if actor is null then raise exception 'Local test owner is required'; end if;
 perform set_config('request.jwt.claim.sub',actor::text,true),set_config('app.ctx_ready','0',true);
 account:=public.get_active_account_id(); venue:=public.get_active_venue_id();
 insert into public.sales_settings(venue_id,account_id,enabled) values(venue,account,false)
 on conflict(venue_id) do update set timezone='Europe/Moscow',day_start_hour=9;
 insert into public.payroll_settings(venue_id,account_id,starts_on,quickresto_venue_id)
 values(venue,account,'2026-09-01',1) on conflict(venue_id) do nothing;
 update public.payroll_settings set schedule_fallback_from='2026-09-01 00:00+03' where venue_id=venue;
 insert into public.payroll_periods(venue_id,account_id,month)values(venue,account,'2026-09-01') on conflict(venue_id,month)do nothing;
 insert into public.sales_days(account_id,venue_id,business_date,status)values(account,venue,day,'complete')
 on conflict(venue_id,business_date)do update set status='complete';
 insert into public.payroll_models(account_id,venue_id,name,role_name,basis)
 values(account,venue,'QA direct regular','QA direct regular','none') returning id into model;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,model_id,local_user_id,casual,opening_confirmed)
 values(account,venue,'QA direct regular','QA direct regular',model,actor,false,true) returning id into employee;
 -- The old shift remains directly linked to the same payroll card after conversion.
 insert into public.schedule_shifts(venue_id,payroll_employee_id,payroll_model_id,title,starts_at,ends_at,published)
 values(venue,employee,model,'QA historical direct regular','2026-09-19 12:00+03','2026-09-19 23:00+03',true) returning * into plan;
 insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,employee_id,starts_at,ends_at,shift_id,role_name,status)
 values(account,venue,day,plan.payroll_fact_id,employee,plan.starts_at,plan.ends_at,plan.id,'QA direct regular','confirmed') returning id into mark;
 if not exists(select 1 from public.payroll_attendance where id=mark and status='confirmed') then raise exception 'Direct staff fact was not accepted'; end if;
 perform pg_temp.expect_error(format('update public.payroll_attendance set external_id=%s where id=%L',plan.payroll_fact_id-100000,mark),'Запись графика изменилась');
 perform pg_temp.expect_error(format('update public.payroll_attendance set business_date=%L where id=%L',day-1,mark),'Запись графика изменилась');
 perform pg_temp.expect_error(format('update public.payroll_attendance set starts_at=starts_at+interval ''1 minute'' where id=%L',mark),'Запись графика изменилась');
 update public.sales_days set status='preliminary' where venue_id=venue and business_date=day;
 perform pg_temp.expect_error(format('update public.payroll_attendance set status=''confirmed'' where id=%L',mark),'Запись графика изменилась');
 update public.sales_days set status='complete' where venue_id=venue and business_date=day;
 -- The new workstation fact range still requires an existing station mark.
 perform pg_temp.expect_error(format('insert into public.payroll_attendance(account_id,venue_id,business_date,external_id,employee_id,starts_at,ends_at,shift_id,role_name,status) values(%L,%L,%L,%s,%L,%L,%L,%L,%L,%L)',account,venue,day,station_fake,employee,plan.starts_at,plan.ends_at,plan.id,'QA direct regular','confirmed'),'Отметка рабочей станции изменилась');
 -- Exact owner exclusion must continue blocking schedule credit.
 insert into public.payroll_schedule_reviews(account_id,venue_id,employee_id,business_date,shift_id,decision,reason,snapshot,reviewed_by)
 values(account,venue,employee,day,plan.id,'exclude','QA not worked',jsonb_build_object('user_id',plan.user_id,'payroll_employee_id',plan.payroll_employee_id,'starts_at',plan.starts_at,'ends_at',plan.ends_at),actor);
 perform pg_temp.expect_error(format('update public.payroll_attendance set status=''confirmed'' where id=%L',mark),'Запись графика изменилась');
 raise notice 'PASS: direct regular mapping; wrong id/date/time, incomplete day, unbacked workstation mark and owner exclusion rejected';
end $test$;
rollback;
