-- Фото гостя и последний визит — для «Резервов» и карточки гостя.
--
-- «Резервы» показывают крупное фото гостя при наведении на аватар и «Последний визит»
-- в мини-карточке резерва, карточка гостя — «Последний визит». В ответе crm_hall_day
-- этого нет (stats.lastVisit считает и сегодняшнюю посадку), поэтому — отдельная узкая
-- функция по списку гостей, а не правка большой crm_hall_day.
--
-- p_before — визиты строго раньше этой рабочей даты («до этого дня» на экране «Резервов»);
-- null — раньше сегодняшней рабочей даты: прошлый визит, а не тот, что идёт сейчас
-- (гость сидит — «последний визит» не «сегодня»). Визит — бронь seated/finished, voided не считается
-- (как crm_guest_stats_many). Путь к фото отдаётся только с правом crm.view_guests:
-- без него хранилище фото не отдаст (политика crm_guest_photo_read).
-- today — рабочая дата заведения: клиент пишет «9 дней назад» от неё, а не от часов браузера.
create function public.crm_guest_visit_extras(p_venue uuid,p_guests uuid[],p_before date default null) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=public.get_active_account_id();photos boolean:=public.has_permission('crm.view_guests');
 tz text;dsh integer;rows jsonb;begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к гостям';end if;
 if p_venue is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=p_venue and account_id=a and archived_at is null) then
  raise exception 'Заведение изменилось. Обновите страницу';
 end if;
 if not(photos or public.has_permission('crm.view_reservations')) then raise exception 'Нет доступа к гостям';end if;
 if coalesce(cardinality(p_guests),0)>2000 then raise exception 'Слишком много гостей в запросе';end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,
   'photoPath',case when photos then nullif(trim(private.crm_guest_data(g,p_venue)->>'photoPath'),'') end,
   'lastVisit',(select max(r.business_date) from public.reservations r
     where r.account_id=a and r.guest_id=g.id and not r.voided and r.state in('seated','finished')
      and r.business_date<coalesce(p_before,private.crm_business_date(now(),tz,dsh))))),'[]') into rows
 from private.crm_guests g where g.account_id=a and g.id=any(coalesce(p_guests,'{}'));
 return jsonb_build_object('today',private.crm_business_date(now(),tz,dsh),'guests',rows);
end $$;

revoke all on function public.crm_guest_visit_extras(uuid,uuid[],date) from public,anon,service_role;
grant execute on function public.crm_guest_visit_extras(uuid,uuid[],date) to authenticated;

do $$begin
 if has_function_privilege('anon','public.crm_guest_visit_extras(uuid,uuid[],date)','execute')
  or not has_function_privilege('authenticated','public.crm_guest_visit_extras(uuid,uuid[],date)','execute') then
  raise exception 'Права на crm_guest_visit_extras не применились';
 end if;
end $$;
