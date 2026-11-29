-- «Не используется сегодня» — из «Резервов», а не из карточки заведения.
--
-- Закрыть стол на день — решение смены (хостес, старший), а не настройка заведения
-- (Павел, 29.11.2026). Править столы под RLS может только «Создавать/редактировать
-- заведения» (политика venue_tables_update, 432), поэтому отметка идёт отдельной
-- командой с правом «менять брони» в активном заведении — как остальные действия «Зала».
-- Проверку «сидят гости / есть брони на сегодня» по-прежнему делает триггер
-- venue_tables_guard_bookings.

create or replace function public.crm_table_set_closed_today(p_venue uuid,p_table uuid,p_closed boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.manage_reservations');d date:=private.crm_venue_today(p_venue);
 c text;n text;begin
 update public.venue_tables set closed_on=case when p_closed then d end
  where id=p_table and venue_id=p_venue and account_id=a and archived_at is null
  returning code,name into c,n;
 if not found then raise exception 'Стол не найден или в архиве';end if;
 return jsonb_build_object('code',c,'name',n,'closedOn',case when p_closed then d end);
end $$;

revoke all on function public.crm_table_set_closed_today(uuid,uuid,boolean) from public,anon,service_role;
grant execute on function public.crm_table_set_closed_today(uuid,uuid,boolean) to authenticated;

do $$begin
 if has_function_privilege('anon','public.crm_table_set_closed_today(uuid,uuid,boolean)','execute')
  or not has_function_privilege('authenticated','public.crm_table_set_closed_today(uuid,uuid,boolean)','execute') then
  raise exception 'Права на crm_table_set_closed_today не применились';
 end if;
end $$;
