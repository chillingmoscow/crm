-- Гости: заметки сотрудников о визитах, знакомые, частые часы посещения.
--
-- 1. Заметки сотрудников (private.crm_guest_notes): хостес пишет о визите («плохо себя
--    вёл», «много пьёт») из карточки резерва или карточки гостя. Заметка — у гостя, с
--    резервом (если из резерва), автором и временем; лента в карточке гостя и в её
--    истории. Видят — с правом на подробности гостя; пишут — с правом менять резервы
--    или гостей; удаляют — автор или владелец (мягко: deleted_at/deleted_by, в журнал).
-- 2. Знакомые (private.crm_guest_friends): пара гостей «знакомы» — кого из постоянных
--    можно подсадить к кому при полной посадке. Ставит и снимает тот, кто правит гостей.
--    Связь — пара (меньший id, больший id), снятие удаляет строку (журнал хранит факт).
--    Видно и меняется с правом на подробности гостя (круг общения — подробность).
-- Гость один на сеть заведений аккаунта (431): заметки и знакомые тоже по аккаунту, без
-- заведения — заметка из одного заведения видна в другом, как история карточки.
-- 3. Частые часы: crm_guest_visit_extras (443) отдаёт ещё приходы гостя за полгода
--    (день недели рабочей даты и минуты от начала рабочего дня) и id знакомых — экран
--    считает «обычно пт–сб, 21:00–23:00» сам (src/lib/guests/usual-time.ts).
--
-- Таблицы — в private, как гости: прямого доступа у anon/authenticated нет, только через
-- SECURITY DEFINER функции ниже с проверкой аккаунта, заведения и прав. Тенантность —
-- account_id и композитные FK на гостя (account_id, id) и резерв (account_id, id).

create table private.crm_guest_notes(
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 guest_id uuid not null,
 -- Заведение, где оставили; удалили заведение — заметка о госте сети остаётся (как crm_guest_history, 431).
 venue_id uuid,
 reservation_id uuid,
 body text not null check(length(trim(body)) between 1 and 1000),
 author_id uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(),
 deleted_at timestamptz,
 deleted_by uuid references auth.users(id) on delete set null,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade,
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete set null(venue_id),
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete set null(reservation_id)
);
-- Полный индекс под FK на гостя (каскад), частичный — для ленты (без удалённых).
create index crm_guest_notes_guest_fk on private.crm_guest_notes(account_id,guest_id);
create index crm_guest_notes_guest on private.crm_guest_notes(account_id,guest_id,created_at desc) where deleted_at is null;
create index crm_guest_notes_reservation on private.crm_guest_notes(account_id,reservation_id) where reservation_id is not null;
create index crm_guest_notes_venue on private.crm_guest_notes(account_id,venue_id);
create index crm_guest_notes_author on private.crm_guest_notes(author_id);
create index crm_guest_notes_deleted_by on private.crm_guest_notes(deleted_by);
alter table private.crm_guest_notes enable row level security;
revoke all on private.crm_guest_notes from public,anon,authenticated;

create table private.crm_guest_friends(
 account_id uuid not null,
 guest_a uuid not null,
 guest_b uuid not null,
 created_by uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(),
 primary key(account_id,guest_a,guest_b),
 check(guest_a<guest_b),
 foreign key(account_id,guest_a) references private.crm_guests(account_id,id) on delete cascade,
 foreign key(account_id,guest_b) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_guest_friends_b on private.crm_guest_friends(account_id,guest_b);
create index crm_guest_friends_created_by on private.crm_guest_friends(created_by);
alter table private.crm_guest_friends enable row level security;
revoke all on private.crm_guest_friends from public,anon,authenticated;

-- Доступ к гостю из «Гостей» или «Резервов»: активное заведение аккаунта и право на базу
-- гостей или на резервы; details — ещё право на подробности гостя.
create function private.crm_guest_people_access(v uuid,details boolean) returns uuid language plpgsql stable set search_path='' as $$
declare a uuid:=public.get_active_account_id();begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к гостям';end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then
  raise exception 'Заведение изменилось. Обновите страницу';
 end if;
 if not(public.has_permission('crm.view_guests') or public.has_permission('crm.view_reservations')) then raise exception 'Нет доступа к гостям';end if;
 if details and not public.has_permission('crm.view_guest_details') then raise exception 'Нет права на подробности гостя';end if;
 return a;
end $$;
revoke all on function private.crm_guest_people_access(uuid,boolean) from public,anon,authenticated,service_role;

-- Имя сотрудника для ленты.
create function private.crm_person_name(p uuid) returns text language sql stable set search_path='' as $$
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Сотрудник') from public.profiles where id=p
$$;
revoke all on function private.crm_person_name(uuid) from public,anon,authenticated,service_role;

-- Заметки гостя (новые сверху). p_reservation — только заметки этого резерва.
create function public.crm_guest_notes(p_venue uuid,p_guest uuid,p_reservation uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid:=private.crm_guest_people_access(p_venue,true);owner boolean;rows jsonb;begin
 owner:=public.is_account_owner(a);
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',x.id,'body',x.body,'createdAt',x.created_at,'reservationId',x.reservation_id,
   'reservationDate',x.business_date,'author',coalesce(private.crm_person_name(x.author_id),'Сотрудник'),
   'canDelete',coalesce(x.author_id=(select auth.uid()),false) or owner) order by x.created_at desc),'[]') into rows
 from(select n.*,r.business_date from private.crm_guest_notes n left join public.reservations r on r.account_id=n.account_id and r.id=n.reservation_id
  where n.account_id=a and n.guest_id=p_guest and n.deleted_at is null and(p_reservation is null or n.reservation_id=p_reservation)
  order by n.created_at desc limit 200)x;
 return rows;
end $$;

-- Добавить (p_action 'add', p_id — ключ запроса: повтор не создаёт вторую заметку) или
-- удалить ('delete', p_id — заметка) заметку.
create function public.crm_guest_note_command(p_venue uuid,p_action text,p_id uuid,p_guest uuid,p_reservation uuid,p_body text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_people_access(p_venue,true);n private.crm_guest_notes;gname text;begin
 if p_id is null or p_action not in('add','delete') then raise exception 'Проверьте заметку';end if;
 if p_action='add' then
  if not(public.has_permission('crm.manage_reservations') or public.has_permission('crm.manage_guests')) then raise exception 'Нет права оставлять заметки о гостях';end if;
  if p_body is null or length(trim(p_body)) not between 1 and 1000 then raise exception 'Напишите заметку — до 1000 знаков';end if;
  -- Повтор запроса — только в своём аккаунте: чужой id не подтверждается и не раскрывается.
  select * into n from private.crm_guest_notes where id=p_id and account_id=a;
  if found then
   if n.author_id is distinct from auth.uid() then raise exception 'Запрос уже использован';end if;
   return jsonb_build_object('id',n.id);
  end if;
  select private.crm_guest_name(g,p_venue) into gname from private.crm_guests g where g.account_id=a and g.id=p_guest and g.archived_at is null;
  if not found then raise exception 'Гость недоступен';end if;
  if p_reservation is not null and not exists(select 1 from public.reservations r where r.account_id=a and r.id=p_reservation and r.guest_id=p_guest and r.venue_id=p_venue) then
   raise exception 'Резерв этого гостя не найден';
  end if;
  -- Два одновременных повтора с одним ключом: вставит один, второй вернёт ту же заметку.
  insert into private.crm_guest_notes(id,account_id,guest_id,venue_id,reservation_id,body,author_id)
   values(p_id,a,p_guest,p_venue,p_reservation,trim(p_body),auth.uid()) on conflict(id) do nothing returning * into n;
  if n.id is null then
   select * into n from private.crm_guest_notes where id=p_id and account_id=a;
   if not found or n.author_id is distinct from auth.uid() then raise exception 'Запрос уже использован';end if;
   return jsonb_build_object('id',n.id);
  end if;
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
   values(a,p_venue,auth.uid(),'crm.guest.note_added','guest',p_guest,jsonb_build_object('name',gname,'note',n.id,'reservation',p_reservation));
  return jsonb_build_object('id',n.id);
 end if;
 select * into n from private.crm_guest_notes where id=p_id and account_id=a for update;
 if not found then raise exception 'Заметка не найдена';end if;
 -- Повтор после обрыва связи: уже удалена этим же сотрудником — ответ тот же.
 if n.deleted_at is not null then
  if n.deleted_by is not distinct from auth.uid() then return jsonb_build_object('id',n.id);end if;
  raise exception 'Заметка уже удалена';
 end if;
 if n.author_id is distinct from auth.uid() and not public.is_account_owner(a) then raise exception 'Удалить заметку может автор или владелец';end if;
 update private.crm_guest_notes set deleted_at=now(),deleted_by=auth.uid() where id=n.id;
 select private.crm_guest_name(g,p_venue) into gname from private.crm_guests g where g.account_id=a and g.id=n.guest_id;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,auth.uid(),'crm.guest.note_deleted','guest',n.guest_id,jsonb_build_object('name',gname,'note',n.id));
 return jsonb_build_object('id',n.id);
end $$;

-- Знакомые гостя: id и имя (по алфавиту). Круг общения — подробности гостя: с правом на них.
create function public.crm_guest_friends(p_venue uuid,p_guest uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare a uuid:=private.crm_guest_people_access(p_venue,true);rows jsonb;begin
 select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',private.crm_guest_name(g,p_venue)) order by private.crm_guest_name(g,p_venue)),'[]') into rows
 from private.crm_guest_friends f
 join private.crm_guests g on g.account_id=f.account_id and g.id=case when f.guest_a=p_guest then f.guest_b else f.guest_a end
 where f.account_id=a and(f.guest_a=p_guest or f.guest_b=p_guest) and g.archived_at is null;
 return rows;
end $$;

-- Отметить знакомство ('add') или снять ('remove'). Повтор безопасен.
create function public.crm_guest_friend_command(p_venue uuid,p_action text,p_guest uuid,p_friend uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);lo uuid:=least(p_guest,p_friend);hi uuid:=greatest(p_guest,p_friend);n integer;gname text;fname text;begin
 if p_action not in('add','remove') or p_guest is null or p_friend is null then raise exception 'Проверьте знакомство';end if;
 if p_guest=p_friend then raise exception 'Гость не может быть знаком сам с собой';end if;
 select private.crm_guest_name(g,p_venue) into gname from private.crm_guests g where g.account_id=a and g.id=p_guest;
 -- Знакомство с гостем из архива можно снять, но не отметить заново.
 select private.crm_guest_name(g,p_venue) into fname from private.crm_guests g where g.account_id=a and g.id=p_friend and(p_action='remove' or g.archived_at is null);
 if gname is null or fname is null then raise exception 'Гость недоступен';end if;
 if p_action='add' then
  insert into private.crm_guest_friends(account_id,guest_a,guest_b,created_by) values(a,lo,hi,auth.uid()) on conflict do nothing;
 else
  delete from private.crm_guest_friends where account_id=a and guest_a=lo and guest_b=hi;
 end if;
 get diagnostics n=row_count;
 if n>0 then
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
   values(a,p_venue,auth.uid(),'crm.guest.'||case when p_action='add' then 'friend_added' else 'friend_removed' end,'guest',p_guest,
    jsonb_build_object('name',gname,'friend',p_friend,'friendName',fname));
 end if;
 return jsonb_build_object('changed',n>0);
end $$;

-- 443 + приходы за полгода (частые часы) и знакомые. Подпись та же: права сохраняются.
create or replace function public.crm_guest_visit_extras(p_venue uuid,p_guests uuid[],p_before date default null) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=public.get_active_account_id();photos boolean:=public.has_permission('crm.view_guests');
 details boolean:=public.has_permission('crm.view_guest_details');tz text;dsh integer;today date;rows jsonb;begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к гостям';end if;
 if p_venue is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=p_venue and account_id=a and archived_at is null) then
  raise exception 'Заведение изменилось. Обновите страницу';
 end if;
 if not(photos or public.has_permission('crm.view_reservations')) then raise exception 'Нет доступа к гостям';end if;
 if coalesce(cardinality(p_guests),0)>2000 then raise exception 'Слишком много гостей в запросе';end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,
   'photoPath',case when photos then nullif(trim(private.crm_guest_data(g,p_venue)->>'photoPath'),'') end,
   'lastVisit',(select max(r.business_date) from public.reservations r
     where r.account_id=a and r.guest_id=g.id and not r.voided and r.state in('seated','finished')
      and r.business_date<coalesce(p_before,today)),
   -- Приходы за полгода в этом заведении: [день недели рабочей даты 1–7, минуты от начала рабочего дня].
   -- Привычки и знакомые — подробности гостя: без права на них не отдаём.
   'arrivals',case when details then(select coalesce(jsonb_agg(jsonb_build_array(x.dow,x.m)),'[]') from(
     select extract(isodow from r.business_date)::integer dow,
      greatest(0,floor(extract(epoch from coalesce(r.arrived_at,r.starts_at)-((r.business_date::timestamp+make_interval(hours=>dsh)) at time zone tz))/60))::integer m
     from public.reservations r
     where r.account_id=a and r.venue_id=p_venue and r.guest_id=g.id and not r.voided and r.state in('seated','finished')
      and r.business_date>=today-183
     order by r.business_date desc limit 60)x) else '[]' end,
   'friends',case when details then(select coalesce(jsonb_agg(o.id),'[]')
     from private.crm_guest_friends f join private.crm_guests o on o.account_id=f.account_id and o.id=case when f.guest_a=g.id then f.guest_b else f.guest_a end
     where f.account_id=a and(f.guest_a=g.id or f.guest_b=g.id) and o.archived_at is null) else '[]' end)),'[]') into rows
 from private.crm_guests g where g.account_id=a and g.id=any(coalesce(p_guests,'{}'));
 return jsonb_build_object('today',today,'dayStart',dsh,'guests',rows);
end $$;

revoke all on function public.crm_guest_notes(uuid,uuid,uuid) from public,anon,service_role;
revoke all on function public.crm_guest_note_command(uuid,text,uuid,uuid,uuid,text) from public,anon,service_role;
revoke all on function public.crm_guest_friends(uuid,uuid) from public,anon,service_role;
revoke all on function public.crm_guest_friend_command(uuid,text,uuid,uuid) from public,anon,service_role;
revoke all on function public.crm_guest_visit_extras(uuid,uuid[],date) from public,anon,service_role;
grant execute on function public.crm_guest_notes(uuid,uuid,uuid) to authenticated;
grant execute on function public.crm_guest_note_command(uuid,text,uuid,uuid,uuid,text) to authenticated;
grant execute on function public.crm_guest_friends(uuid,uuid) to authenticated;
grant execute on function public.crm_guest_friend_command(uuid,text,uuid,uuid) to authenticated;
grant execute on function public.crm_guest_visit_extras(uuid,uuid[],date) to authenticated;

do $$
declare f text;begin
 foreach f in array array['public.crm_guest_notes(uuid,uuid,uuid)','public.crm_guest_note_command(uuid,text,uuid,uuid,uuid,text)',
  'public.crm_guest_friends(uuid,uuid)','public.crm_guest_friend_command(uuid,text,uuid,uuid)','public.crm_guest_visit_extras(uuid,uuid[],date)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на % не применились',f;
  end if;
 end loop;
 if has_table_privilege('authenticated','private.crm_guest_notes','select') or has_table_privilege('authenticated','private.crm_guest_friends','select') then
  raise exception 'Таблицы заметок и знакомых открыты напрямую';
 end if;
end $$;
