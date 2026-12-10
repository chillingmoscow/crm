-- Медкнижка: «Есть» / «Нет» (521). Запуск на базе с seed.sql, всё откатывается.
begin;
select set_config('test.payroll_owner',(select id::text from auth.users where email='owner@test.com'),true);
do $test$
declare u uuid:=current_setting('test.payroll_owner')::uuid;a uuid;v uuid;r uuid;e uuid;p public.payroll_automation_people;
begin
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();v:=public.get_active_venue_id();
 select id into r from public.roles where venue_id is not null order by created_at limit 1;
 update public.roles set requires_medical_book=true where id=r;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,active,role_id,hired_on,quickresto_id)
  values(a,v,'Two states fixture','Бармен',true,r,current_date-2,999999971) returning id into e;
 select * into p from public.payroll_automation_people where employee_id=e;
 if p.employee_id is null or p.medical_state<>'missing' or p.missing_fine_state<>'not_recorded' or p.hired_on<>current_date-2 or not p.medical_required then
  raise exception 'Новому сотруднику не заведена строка «Нет»';end if;
 begin
  update public.payroll_automation_people set medical_state='unknown' where employee_id=e;
  raise exception '«Нужно уточнить» принято';
 exception when check_violation then null;end;
 if has_function_privilege('authenticated','private.payroll_medical_ensure_row(uuid)','EXECUTE') then raise exception 'Функция открыта';end if;
 raise notice 'PASS: строка «Нет» при приёме, два состояния';
end $test$;
rollback;
