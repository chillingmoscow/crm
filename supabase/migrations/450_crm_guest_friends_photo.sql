-- Знакомые гостя — с фото: страница гостя и поиск знакомых показывают мини-фото.
-- Тело как в 444, к id и имени добавлен путь к фото (photoPath из данных гостя);
-- постоянный адрес фото собирает сервер приложения (mediaUrl). Атрибуты и права те же.
create or replace function public.crm_guest_friends(p_venue uuid,p_guest uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid:=private.crm_guest_people_access(p_venue,true);rows jsonb;begin
 select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',private.crm_guest_name(g,p_venue),
   'photoPath',private.crm_guest_data(g,p_venue)->>'photoPath') order by private.crm_guest_name(g,p_venue)),'[]') into rows
 from private.crm_guest_friends f
 join private.crm_guests g on g.account_id=f.account_id and g.id=case when f.guest_a=p_guest then f.guest_b else f.guest_a end
 where f.account_id=a and(f.guest_a=p_guest or f.guest_b=p_guest) and g.archived_at is null;
 return rows;
end $$;
revoke all on function public.crm_guest_friends(uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_friends(uuid,uuid) to authenticated;

do $$ begin
 if has_function_privilege('anon','public.crm_guest_friends(uuid,uuid)','execute') then raise exception 'anon не должен вызывать crm_guest_friends';end if;
 if not has_function_privilege('authenticated','public.crm_guest_friends(uuid,uuid)','execute') then raise exception 'authenticated должен вызывать crm_guest_friends';end if;
end $$;
