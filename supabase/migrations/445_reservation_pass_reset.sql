-- 445. «Пропуск заказан» сбрасывается, когда резерв поменялся так, что заказанный
-- пропуск может уже не подойти: другие номера машин, другой день или время, другой гость.
--
-- Триггер, а не правка crm_reservation_command (432 → 442): сброс должен срабатывать на
-- любое изменение этих полей, каким бы действием оно ни пришло («Изменить», «дополнить»,
-- перенос), и не зависеть от того, что следующая миграция снова пересоздаст команду.
-- Отметку саму по себе (crm_reservation_pass, 439) эти поля не трогают — триггер её не
-- сбрасывает. Команда резервов пишет в журнал изменённые поля: сброс виден там как
-- «отметка о пропуске» рядом с причиной (машины, время, гость).

create or replace function public.reservations_pass_reset() returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
 if new.pass_ordered_at is not null
  and(new.cars,new.business_date,new.starts_at,new.guest_id) is distinct from(old.cars,old.business_date,old.starts_at,old.guest_id) then
  new.pass_ordered_at:=null;
  new.pass_ordered_by:=null;
 end if;
 return new;
end $$;
revoke all on function public.reservations_pass_reset() from public,anon,authenticated,service_role;

drop trigger if exists reservations_pass_reset on public.reservations;
create trigger reservations_pass_reset before update of cars,business_date,starts_at,guest_id on public.reservations
 for each row execute function public.reservations_pass_reset();

do $$begin
 if has_function_privilege('anon','public.reservations_pass_reset()','execute')
  or has_function_privilege('authenticated','public.reservations_pass_reset()','execute') then
  raise exception 'Права на reservations_pass_reset не применились';
 end if;
end $$;
