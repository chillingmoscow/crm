-- Удаление заведения — только из архива (миграция 426). Реальная RLS,
-- владелец и сотрудник аккаунта. Всё откатывается.
-- Запуск: docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/venues-delete-lifecycle.sql
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,aud,role,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,created_at,updated_at) values
('de000000-0000-4000-8000-000000000001','authenticated','authenticated','venue-delete-owner@import.local',now(),'{}','{}',now(),now()),
('de000000-0000-4000-8000-000000000002','authenticated','authenticated','venue-delete-manager@import.local',now(),'{}','{}',now(),now());
insert into public.accounts(id,name,owner_id) values('de000000-0000-4000-8000-000000000010','Удаление заведений QA','de000000-0000-4000-8000-000000000001');
insert into public.venues(id,account_id,name) values
('de000000-0000-4000-8000-000000000020','de000000-0000-4000-8000-000000000010','Живое QA'),
('de000000-0000-4000-8000-000000000021','de000000-0000-4000-8000-000000000010','Архивное QA');
update public.venues set archived_at=now(),archived_by='de000000-0000-4000-8000-000000000001' where id='de000000-0000-4000-8000-000000000021';
-- Управляющий с правом удалять заведения, но не владелец аккаунта.
insert into public.roles(id,venue_id,name,code) values('de000000-0000-4000-8000-000000000030','de000000-0000-4000-8000-000000000020','Управляющий QA','venue_delete_qa_manager');
insert into public.role_permissions(role_id,permission_id,granted) select 'de000000-0000-4000-8000-000000000030',id,true from public.permissions where code in ('org.manage_venues','org.delete_venue');
insert into public.user_venue_roles(user_id,venue_id,role_id,status) values('de000000-0000-4000-8000-000000000002','de000000-0000-4000-8000-000000000020','de000000-0000-4000-8000-000000000030','active');
-- Бронь со столом у обоих заведений: удаление архивного уносит их, живое не трогается.
do $$
declare v uuid;h uuid;t uuid;r uuid;begin
 foreach v in array array['de000000-0000-4000-8000-000000000020','de000000-0000-4000-8000-000000000021']::uuid[] loop
  insert into public.venue_halls(venue_id,name) values(v,'Зал QA') returning id into h;
  insert into public.venue_tables(account_id,venue_id,hall_id,code,name,max_guests)
   values('de000000-0000-4000-8000-000000000010',v,h,'1','Стол QA',4) returning id into t;
  insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,channel)
   values('de000000-0000-4000-8000-000000000010',v,current_date+7,now()+interval '7 days',120,2,'call') returning id into r;
  insert into public.reservation_tables(account_id,reservation_id,table_id,period)
   values('de000000-0000-4000-8000-000000000010',r,t,tstzrange(now()+interval '7 days',now()+interval '7 days 2 hours'));
 end loop;
end $$;

-- 1. Владелец не удаляет живое заведение: политика молча пропускает 0 строк.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"de000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('app.ctx_ready','',true);
do $$declare n integer;begin
 with d as (delete from public.venues where id='de000000-0000-4000-8000-000000000020' returning 1) select count(*) into n from d;
 if n<>0 then raise exception 'Живое заведение удалено (строк: %)',n;end if;
 raise notice 'PASS: живое заведение владелец удалить не может';
end $$;

-- 2. Управляющий с правом удаления не удаляет даже архивное: только владелец.
select set_config('request.jwt.claims','{"sub":"de000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select set_config('app.ctx_ready','',true);
do $$declare n integer;begin
 with d as (delete from public.venues where id in('de000000-0000-4000-8000-000000000020','de000000-0000-4000-8000-000000000021') returning 1) select count(*) into n from d;
 if n<>0 then raise exception 'Управляющий удалил заведение (строк: %)',n;end if;
 raise notice 'PASS: не владелец удалить заведение не может';
end $$;

-- 3. Владелец удаляет архивное заведение вместе с бронями и столами.
select set_config('request.jwt.claims','{"sub":"de000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select set_config('app.ctx_ready','',true);
do $$declare n integer;begin
 with d as (delete from public.venues where id='de000000-0000-4000-8000-000000000021' returning 1) select count(*) into n from d;
 if n<>1 then raise exception 'Архивное заведение не удалено (строк: %)',n;end if;
 raise notice 'PASS: архивное заведение владелец удаляет';
end $$;
reset role;
do $$begin
 if exists(select 1 from public.venues where id='de000000-0000-4000-8000-000000000021') then raise exception 'Архивное заведение осталось';end if;
 if exists(select 1 from public.reservations where venue_id='de000000-0000-4000-8000-000000000021') then raise exception 'Брони удалённого заведения остались';end if;
 if exists(select 1 from public.venue_tables where venue_id='de000000-0000-4000-8000-000000000021') then raise exception 'Столы удалённого заведения остались';end if;
 if not exists(select 1 from public.venues where id='de000000-0000-4000-8000-000000000020' and archived_at is null) then raise exception 'Живое заведение пропало';end if;
 if (select count(*) from public.reservations where venue_id='de000000-0000-4000-8000-000000000020')<>1 then raise exception 'Бронь живого заведения пропала';end if;
 raise notice 'PASS: брони и столы ушли только у удалённого заведения';
end $$;
rollback;
