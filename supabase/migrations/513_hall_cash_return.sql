-- 513. «Резервы»: «Вернуть за стол» в окне стола «Занят по кассе». Стол закрыли человеком, а чек
-- на кассе остался открыт: касса такое сама не открывает (только то, что закрыла сама, 512).
--
-- Чьи чеки открыты, решает то же правило, что и у экрана (openOrders в crm_hall_day): команда
-- спрашивает сам зал, чтобы кнопка и отказ не расходились.
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение.

set local lock_timeout='5s';

create function public.crm_hall_cash_return(p_venue uuid,p_id uuid,p_revision integer) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;today date;theirs jsonb;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 today:=private.crm_venue_today(p_venue);
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found or r.voided then raise exception 'Резерв недоступен. Обновите зал';end if;
 -- Уже вернули (повтор после потерянного ответа или второе устройство).
 if r.state='seated' then return jsonb_build_object('id',r.id,'revision',r.revision);end if;
 if r.revision is distinct from p_revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 if r.state<>'finished' or r.business_date<>today then raise exception 'Стол этим гостям не закрывали. Обновите зал';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||x.table_id::text,0))
  from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null order by x.table_id;
 select jsonb_agg(o) into theirs
  from jsonb_array_elements(public.crm_hall_day(p_venue,today)->'openOrders')o where o->>'reservationId'=r.id::text;
 if theirs is null then raise exception 'Чек на кассе уже закрыт. Обновите зал';end if;
 begin
  update public.reservations set state='seated',finished_at=null,auto_finished=false,revision=revision+1,updated_at=now()
   where id=r.id returning * into r;
  perform private.crm_hall_periods_sync(r.id);
 exception when exclusion_violation then
  raise exception 'Стол на это время уже занят другим резервом';
 end;
 -- Их открытые чеки записаны в посадку: расчёт на кассе снова закроет стол сам.
 insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
  select a,p_venue,r.id,(o->>'tableId')::uuid,(o->>'openedAt')::timestamptz from jsonb_array_elements(theirs)o
  on conflict(venue_id,opened_at,table_id) do update set reservation_id=excluded.reservation_id,missed=0,gone_at=null;
 delete from private.crm_ignored_orders g using jsonb_array_elements(theirs)o
  where g.venue_id=p_venue and g.table_id=(o->>'tableId')::uuid and g.opened_at=(o->>'openedAt')::timestamptz;
 update private.crm_reservation_orders set closed_revision=null where reservation_id=r.id;
 -- «Отменить» у самого закрытия после этого не действует.
 update private.crm_reservation_requests set reverted_at=now() where reservation_id=r.id and reverted_at is null;
 -- Запись человека, а не кассы.
 perform private.crm_hall_cash_audit(r.id,'reverted','{"reverted":"finish","fromCash":false}');
 return jsonb_build_object('id',r.id,'revision',r.revision);
end $$;

revoke all on function public.crm_hall_cash_return(uuid,uuid,integer) from public,anon,service_role;
grant execute on function public.crm_hall_cash_return(uuid,uuid,integer) to authenticated;

do $$begin
 if not has_function_privilege('authenticated','public.crm_hall_cash_return(uuid,uuid,integer)','execute')
  or has_function_privilege('anon','public.crm_hall_cash_return(uuid,uuid,integer)','execute')
  or has_function_privilege('service_role','public.crm_hall_cash_return(uuid,uuid,integer)','execute') then
  raise exception 'Права crm_hall_cash_return не выставлены';
 end if;
end $$;
