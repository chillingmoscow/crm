-- Рабочая станция: звук при отметке прихода.
-- Дизайн — docs/superpowers/specs/2026-12-01-station-comfort-design.md (п. 4),
-- план — docs/superpowers/plans/2026-12-01-station-comfort.md (Task 2).
--
-- Что меняется:
--   * private.workstation_home.check_in_sound — играть ли короткий звук, когда на станции
--     отметили приход ПИНом. Общий для станций заведения, по умолчанию включён (нет строки —
--     тоже включён);
--   * public.station_check_in_sound(p_venue) — чтение: в сессии станции — заведение станции
--     (p_venue не важен), вне станции — тому, кто управляет станциями заведения (как
--     station_home_blocks из 463);
--   * public.station_check_in_sound_set(p_venue, p_on) — сохранение: только вне станции,
--     журнал org.workstation.home_changed с details {checkInSound} — только если значение
--     изменилось.
--
-- station_home_set (463) не пересоздаётся: её upsert меняет только blocks, новую колонку не
-- трогает. Здесь новая строка создаётся с blocks = '[]' («не настроено» — порядок по умолчанию).
--
-- Применять на проде под supabase_admin (как 463): функции ниже зовут private-функции
-- станции, которыми владеет supabase_admin.
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 477_station_check_in_sound.sql

alter table private.workstation_home add column check_in_sound boolean not null default true;
comment on column private.workstation_home.check_in_sound is 'Звук на станциях заведения при отметке прихода ПИНом';

create function public.station_check_in_sound(p_venue uuid default null) returns boolean
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare v uuid;begin
 if (private.ws_context()).station is not null then
  v:=(private.ws_home_venue()).venue;
 else
  perform private.ws_require_manager(p_venue);
  v:=p_venue;
 end if;
 return coalesce((select h.check_in_sound from private.workstation_home h where h.venue_id=v),true);
end $$;

create function public.station_check_in_sound_set(p_venue uuid,p_on boolean) returns boolean
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare uid uuid;prev boolean;a uuid;begin
 uid:=private.ws_require_manager(p_venue);
 if p_on is null then raise exception 'Неверное значение настройки звука';end if;
 select account_id into a from public.venues where id=p_venue;
 select h.check_in_sound into prev from private.workstation_home h where h.venue_id=p_venue for update;
 if coalesce(prev,true)=p_on then return p_on;end if;
 insert into private.workstation_home(venue_id,account_id,blocks,check_in_sound,updated_by,updated_at)
  values(p_venue,a,'[]'::jsonb,p_on,uid,now())
 on conflict(venue_id) do update set check_in_sound=excluded.check_in_sound,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
 perform private.ws_audit(p_venue,uid,'org.workstation.home_changed',null,jsonb_build_object('checkInSound',p_on));
 return p_on;
end $$;

-- Функции работают от пользователя (auth.uid() и сессия станции); у anon и ключа сервиса их нет.
revoke all on function public.station_check_in_sound(uuid) from public,anon,service_role;
revoke all on function public.station_check_in_sound_set(uuid,boolean) from public,anon,service_role;
grant execute on function public.station_check_in_sound(uuid),public.station_check_in_sound_set(uuid,boolean) to authenticated;

-- Проверка. REVOKE/GRANT от не-владельца молча не меняют ничего; PL/pgSQL связывает вызовы
-- поздно — применённая не тем пользователем миграция пройдёт, а функции упадут при вызове.
do $$declare f text;o name;begin
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.station_check_in_sound(uuid)'::regprocedure;
 foreach f in array array['private.ws_context()','private.ws_home_venue()','private.ws_require_manager(uuid)',
  'private.ws_audit(uuid,uuid,text,uuid,jsonb)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец функций звука станции (%) не может вызвать %: применяйте 477 под supabase_admin',o,f;end if;
 end loop;
 foreach f in array array['public.station_check_in_sound(uuid)','public.station_check_in_sound_set(uuid,boolean)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute')
   or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Звук станции: права не применились: %',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.workstation_home','select') or has_table_privilege('anon','private.workstation_home','select') then
  raise exception 'Настройка главной станции доступна снаружи';end if;
end $$;
