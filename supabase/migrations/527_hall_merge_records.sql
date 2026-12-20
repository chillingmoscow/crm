-- 527. «Резервы»: объединение задвоенных записей одного стола.
--
-- До сих пор crm_hall_cash_merge забирала только посадку, записанную кассой и не тронутую
-- человеком: указали в ней гостя и нажали «Пришли» у резерва — гость сидел дважды, а объединить
-- было нечем (удаление отнимало у резерва чеки). Теперь в резерв входит любая сидящая посадка
-- без резерва за его столом, и ничего из записанного в ней не теряется.
-- p_auto — «Пришли» объединяет само: тогда чеки, про которые этому резерву уже сказали «не они»
-- («Это другие гости», отмена прихода), не забираются. У параметра есть значение по умолчанию:
-- старый экран зовёт функцию тремя аргументами, как раньше.
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение.

set local lock_timeout='5s';

drop function public.crm_hall_cash_merge(uuid,uuid,uuid);
create function public.crm_hall_cash_merge(p_venue uuid,p_keep uuid,p_cash uuid,p_auto boolean default false) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;k public.reservations;w public.reservations;arrived timestamptz;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 select * into w from public.reservations where id=p_cash and account_id=a and venue_id=p_venue for update;
 -- Уже объединили (повтор после потерянного ответа).
 if not found then return jsonb_build_object('merged',false);end if;
 select * into k from public.reservations where id=p_keep and account_id=a and venue_id=p_venue for update;
 if not found or k.voided or k.state<>'seated' or k.id=w.id or k.business_date<>w.business_date then
  raise exception 'Резерв недоступен. Обновите зал';end if;
 if w.voided or w.state<>'seated' or w.channel<>'walk_in'
   or not exists(select 1 from public.reservation_tables x where x.reservation_id=w.id and x.released_at is null)
   or exists(select 1 from public.reservation_tables x where x.reservation_id=w.id and x.released_at is null
     and not exists(select 1 from public.reservation_tables y where y.reservation_id=k.id and y.released_at is null and y.table_id=x.table_id)) then
  raise exception 'Посадку уже изменили — проверьте стол';end if;
 if p_auto and exists(select 1 from private.crm_reservation_orders l
   join private.crm_hall_alert_acks h on h.table_id=l.table_id and h.opened_at=l.opened_at
   where l.reservation_id=w.id and h.reservation_id=k.id and h.kind='order_match') then
  return jsonb_build_object('merged',false,'separate',true);end if;

 update private.crm_reservation_orders set reservation_id=k.id where reservation_id=w.id;
 update private.crm_guest_checks set reservation_id=k.id where account_id=a and reservation_id=w.id;
 update private.crm_guest_notes set reservation_id=k.id where account_id=a and reservation_id=w.id;

 arrived:=least(k.arrived_at,w.arrived_at);
 -- Приход раньше отметки — по кассе, опоздание по такому времени не пишем.
 update public.reservations set arrived_at=arrived,late_min=case when arrived<k.arrived_at then null else late_min end,
   guest_id=coalesce(k.guest_id,w.guest_id),party_size=greatest(k.party_size,w.party_size),
   wishes=coalesce(k.wishes,w.wishes),hookah=coalesce(k.hookah,w.hookah),-- У мероприятия (2+ стола) депозита VIP не бывает.
   deposit=case when(select count(*) from public.reservation_tables x where x.reservation_id=k.id and x.released_at is null)>1
     then k.deposit else coalesce(k.deposit,w.deposit) end,
   wants=w.wants||k.wants,rules_ack=k.rules_ack or w.rules_ack,
   cars=k.cars||array(select c from unnest(w.cars)c where not c=any(k.cars)),
   revision=revision+1,updated_at=now() where id=k.id returning * into k;

 -- Кто записан в посадке, остаётся за столом: другой главный — тоже. Отметки кассы — после
 -- списка: запись человеком снимает отметку, а эти гости записаны так же, как были.
 insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position,added_by,added_at)
  select a,k.id,g.guest_id,
   coalesce((select max(c.position) from private.crm_reservation_companions c where c.reservation_id=k.id),0)
    +row_number()over(order by g.position,g.added_at),g.added_by,g.added_at
  from(select w.guest_id,0 position,null::uuid added_by,now() added_at where w.guest_id is not null
   union all
   select c.guest_id,c.position,c.added_by,c.added_at from private.crm_reservation_companions c where c.reservation_id=w.id)g
  where g.guest_id is distinct from k.guest_id and k.guest_id is not null
   and not exists(select 1 from private.crm_reservation_companions c where c.reservation_id=k.id and c.guest_id=g.guest_id)
  on conflict do nothing;
 insert into private.crm_reservation_cash_guests(account_id,reservation_id,guest_id,paid)
  select a,k.id,c.guest_id,c.paid from private.crm_reservation_cash_guests c where c.reservation_id=w.id
  on conflict do nothing;
 insert into private.crm_reservation_removed_guests(account_id,reservation_id,guest_id)
  select a,k.id,c.guest_id from private.crm_reservation_removed_guests c where c.reservation_id=w.id
   and c.guest_id is distinct from k.guest_id
   and not exists(select 1 from private.crm_reservation_companions m where m.reservation_id=k.id and m.guest_id=c.guest_id)
  on conflict do nothing;

 delete from public.reservations where id=w.id;
 perform private.crm_hall_periods_sync(k.id);
 perform private.crm_hall_cash_audit(k.id,'updated',jsonb_build_object('action','merge',
  'mergedStart',(select to_char(w.arrived_at at time zone c.tz,'HH24:MI') from private.crm_hall_clock(p_venue)c)));
 return jsonb_build_object('merged',true,'id',k.id,'revision',k.revision);
end $$;

revoke all on function public.crm_hall_cash_merge(uuid,uuid,uuid,boolean) from public,anon,service_role;
grant execute on function public.crm_hall_cash_merge(uuid,uuid,uuid,boolean) to authenticated;

do $$ begin
 if not has_function_privilege('authenticated','public.crm_hall_cash_merge(uuid,uuid,uuid,boolean)','execute')
  or has_function_privilege('anon','public.crm_hall_cash_merge(uuid,uuid,uuid,boolean)','execute')
  or has_function_privilege('service_role','public.crm_hall_cash_merge(uuid,uuid,uuid,boolean)','execute') then
  raise exception 'Права на crm_hall_cash_merge не применились';
 end if;
end $$;
