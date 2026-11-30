-- Визиты гостя для страницы гостя (/crm/guests/<id>, вкладка «Визиты» и панель «Сводка»).
-- Визит — резерв гостя (и посадка без резерва) в любом заведении аккаунта: гость один на
-- сеть. Видны резервы только тех заведений, где у пользователя есть право смотреть «Зал»
-- (crm.view_reservations), — как и сами резервы в «Зале». Отменённые сразу после создания
-- (voided) — не резервы, их нет. Номера машин — подробности гостя, сюда не входят.
-- Последние 500 резервов: на страницу гостя этого хватает с запасом.
create function public.crm_guest_visits(p_venue uuid,p_id uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;begin
 if p_id is null or not exists(select 1 from private.crm_guests g where g.account_id=a and g.id=p_id) then raise exception 'Гость недоступен';end if;
 if not public.has_permission('crm.view_reservations') then
  return jsonb_build_object('canView',false,'visits','[]'::jsonb);
 end if;
 select coalesce(jsonb_agg(v order by v->>'startsAt' desc),'[]') into rows from(
  select jsonb_build_object(
   'id',r.id,'venueId',r.venue_id,'venueName',ven.name,'businessDate',r.business_date,'startsAt',r.starts_at,
   'time',to_char(r.starts_at at time zone c.tz,'HH24:MI'),'durationMin',r.duration_min,'partySize',r.party_size,
   'state',r.state,'confirmed',r.confirmed,'lateMin',r.late_min,'channel',r.channel,'wishes',r.wishes,
   'wants',r.wants,'hookah',r.hookah,'deposit',(r.deposit->>'final')::numeric,
   'tables',coalesce((select jsonb_agg(t.name order by t.sort_order,t.code) from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.active and x.released_at is null),'[]'::jsonb)
  ) v
  from public.reservations r
  join public.venues ven on ven.id=r.venue_id and ven.account_id=a
  cross join lateral private.crm_hall_clock(r.venue_id) c
  where r.account_id=a and r.guest_id=p_id and not r.voided
   and public.has_venue_permission(r.venue_id,'crm.view_reservations')
  order by r.starts_at desc limit 500)q;
 return jsonb_build_object('canView',true,'visits',rows,'today',private.crm_venue_today(p_venue));
end $$;
revoke all on function public.crm_guest_visits(uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_visits(uuid,uuid) to authenticated;

do $$ begin
 if has_function_privilege('anon','public.crm_guest_visits(uuid,uuid)','execute') then raise exception 'anon не должен вызывать crm_guest_visits';end if;
 if not has_function_privilege('authenticated','public.crm_guest_visits(uuid,uuid)','execute') then raise exception 'authenticated должен вызывать crm_guest_visits';end if;
end $$;
