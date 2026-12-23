-- «Резерв» вместо «брони» в отказах базы (решение владельца 23.12.2026).
--
-- Экран давно называется «Резервы», а отказы из 431, 432, 436 и 455 говорили «брони»: «На стол 4
-- есть брони (2)…», «Нет права менять брони», «Стол 4 уже занят: гость без брони». Меняются только
-- тексты: тела функций — из последних версий, логика и права прежние (create or replace права не
-- трогает). Сигнатуры те же, поэтому старая сборка между миграцией и выкаткой работает.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

CREATE OR REPLACE FUNCTION public.venue_tables_guard_bookings()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare today date:=private.crm_venue_today(new.venue_id);archiving boolean:=old.archived_at is null and new.archived_at is not null;
 closing boolean:=new.closed_on is not null and new.closed_on is distinct from old.closed_on;n integer;begin
 if not(archiving or closing) then return new;end if;
 if (archiving or new.closed_on=today) and exists(select 1 from public.reservation_tables x join public.reservations r on r.id=x.reservation_id
   where x.table_id=new.id and x.active and x.released_at is null and r.state='seated' and not r.voided) then
  raise exception 'За столом % сидят гости — сначала закройте стол в «Резервах» или пересадите их',new.code;
 end if;
 select count(distinct r.id) into n from public.reservation_tables x join public.reservations r on r.id=x.reservation_id
  where x.table_id=new.id and x.active and x.released_at is null and r.state='booked' and not r.voided
   and case when archiving then r.business_date>=today else r.business_date=new.closed_on end;
 if n>0 then raise exception 'На стол % есть резервы (%) — сначала пересадите их за другой стол',new.code,n;end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION public.venues_purge_reservations()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare today date:=coalesce(private.crm_venue_today(old.id),current_date);n integer;begin
 -- Аккаунт удаляется целиком (каскад от accounts): его строки уже нет — история уходит с ним.
 if not exists(select 1 from public.accounts where id=old.account_id) then
  delete from public.reservations where account_id=old.account_id and venue_id=old.id;return old;
 end if;
 select count(*) into n from public.reservations r where r.account_id=old.account_id and r.venue_id=old.id and not r.voided
  and(r.state<>'booked' or r.business_date<today);
 if n>0 then raise exception 'Удалить заведение навсегда нельзя: в нём есть история резервов (%). Оставьте его в архиве',n;end if;
 delete from public.reservations where account_id=old.account_id and venue_id=old.id;
 return old;
end $function$;

CREATE OR REPLACE FUNCTION private.crm_hall_access(v uuid, code text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare a uuid:=public.get_active_account_id();begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к залу';end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then raise exception 'Заведение изменилось или недоступно';end if;
 if not public.has_permission(code) then
  -- На самой станции «только со станции» не подсказка: там отказ — обычное «нет права».
  raise exception '%',case when (private.ws_context()).station is null and private.ws_perm_raw(auth.uid(),v,code) then 'Только с рабочей станции заведения'
   else case code when 'crm.cancel_reservation' then 'Нет права отменять резервы' when 'crm.manage_reservations' then 'Нет права менять резервы' else 'Нет доступа к залу' end end;
 end if;
 return a;
end $function$;

CREATE OR REPLACE FUNCTION private.crm_hall_conflict(v uuid, p_reservation uuid, tables uuid[], per tstzrange, tz text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
 select format('Стол %s уже занят в это время: %s, %s–%s',t.code,
   case when r.guest_id is null then 'гость без резерва' else private.crm_guest_name(g,v) end,
   to_char(lower(x.period) at time zone tz,'HH24:MI'),to_char(upper(x.period) at time zone tz,'HH24:MI'))
 from public.reservation_tables x join public.venue_tables t on t.id=x.table_id join public.reservations r on r.id=x.reservation_id
 left join private.crm_guests g on g.id=r.guest_id
 where x.table_id=any(tables) and x.active and x.reservation_id is distinct from p_reservation and x.period&&per
 order by x.holds desc,lower(x.period),t.sort_order,t.code limit 1
$function$;

CREATE OR REPLACE FUNCTION private.crm_hall_ts(x jsonb)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare t timestamptz;begin
 if jsonb_typeof(x) is distinct from 'string' or length(x#>>'{}')>40 then raise exception 'Проверьте время резерва';end if;
 begin t:=(x#>>'{}')::timestamptz;exception when others then raise exception 'Проверьте время резерва';end;
 if t not between now()-interval '1 day' and now()+interval '400 days' then raise exception 'Проверьте дату резерва';end if;
 return t;
end $function$;

CREATE OR REPLACE FUNCTION public.crm_guest_find_or_create(p_venue uuid, p_name text, p_contact_kind text, p_contact text, p_request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a uuid:=private.crm_guest_access(p_venue,array['crm.manage_reservations','crm.manage_guests']);g private.crm_guests;prior private.crm_guest_requests;kind text:=nullif(trim(coalesce(p_contact_kind,'')),'');contact text:=nullif(trim(coalesce(p_contact,'')),'');name text:=trim(coalesce(p_name,''));k text;hash text;result jsonb;patch jsonb;actor text;cn text;begin
 if not public.has_permission('crm.manage_reservations') and not public.has_permission('crm.view_guests') then raise exception 'Нет доступа к гостям';end if;
 if p_request is null or name='' or length(name)>500 then raise exception 'Укажите имя гостя';end if;
 if (kind is null)<>(contact is null) or coalesce(kind not in('phone','telegram','whatsapp','instagram'),false) or coalesce(length(contact)>200,false) then raise exception 'Проверьте контакт гостя';end if;
 if kind='phone' then k:=private.crm_phone_key(contact);if k is null then raise exception 'Проверьте номер телефона гостя';end if;end if;
 hash:=md5(jsonb_build_object('action','find_or_create','name',name,'kind',kind,'contact',contact)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-request:'||p_request,0));
 select * into prior from private.crm_guest_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id is distinct from p_venue or prior.actor_id is distinct from auth.uid() or prior.input_hash<>hash then raise exception 'Запрос уже использован для другого изменения';end if;
  return prior.result;
 end if;
 perform private.crm_guest_phone_lock(a,k);
 if k is not null then
  select * into g from private.crm_guests where account_id=a and phone_key=k and archived_at is null;
  if found then result:=jsonb_build_object('id',g.id,'created',false);end if;
 end if;
 if result is null then
  patch:=jsonb_build_object('name',name)||case when k is not null then jsonb_build_object('contacts','+7'||k) else '{}' end;
  insert into private.crm_guests(account_id,venue_id,local_data,logins,phone_key,created_by)
   values(a,p_venue,patch,case when kind in('telegram','whatsapp','instagram') then jsonb_build_array(jsonb_build_object('kind',kind,'value',contact)) else '[]' end,k,auth.uid()) returning * into g;
  select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь') into actor from public.profiles where id=auth.uid();
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_id,actor_name,reason) values(g.id,a,p_venue,'create',g.revision,private.crm_guest_data(g,p_venue),auth.uid(),coalesce(actor,'Пользователь'),'Новый гость из резерва или посадки');
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details) values(a,p_venue,auth.uid(),'crm.guest.created','guest',g.id,jsonb_build_object('name',name,'fields',(select jsonb_agg(x order by x) from jsonb_object_keys(patch||case when kind in('telegram','whatsapp','instagram') then '{"logins":1}'::jsonb else '{}' end)x),'revision',g.revision,'source','reservation'));
  result:=jsonb_build_object('id',g.id,'created',true);
 end if;
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result) values(p_request,a,p_venue,auth.uid(),hash,result);
 return result;
exception when unique_violation then
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Гость с таким телефоном уже есть';end if;
 raise;
end $function$;

update public.permissions set description='Видеть резервы' where code='crm.view_reservations';
update public.permissions set description='Создавать и редактировать резервы' where code='crm.manage_reservations';
update public.permissions set description='Отменять резервы' where code='crm.cancel_reservation';

-- Ни одной «брони» в текстах, которые видит человек. Комментарии не считаются; 'Из брони' в
-- crm_reservation_guest_disposable — метка прежних записей истории, она сравнивается, а не показывается.
do $check$
declare left_in text;
begin
 select string_agg(distinct p.oid::regprocedure::text,', ') into left_in
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 cross join lateral regexp_split_to_table(p.prosrc,E'\n') l
 where n.nspname in('public','private') and l ~* 'брон(ь|и|ей|ям|ью|ях)' and l !~ '^\s*--' and l !~ $$'Из брони'$$;
 if left_in is not null then raise exception 'В текстах базы осталась «бронь»: %',left_in;end if;
 if exists(select 1 from public.permissions where description ~* 'брон') then raise exception 'В описаниях прав осталась «бронь»';end if;
end $check$;
