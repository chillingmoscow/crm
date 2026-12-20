begin;
-- Гости: «С нами с» — с какого дня гость с нами.
-- Карточку в CRM могли завести позже, чем гостя в прежней базе (Notion, Glide):
-- «С нами с» — самая ранняя из дат: создание карточки или карточка в источнике
-- (private.crm_guest_origins, 458). Одно правило для списка (столбец и сортировка)
-- и страницы гостя; там же — источники с датами (с правом на подробности).
-- Наружу «С нами с» и даты источников уходят календарной датой заведения (YYYY-MM-DD,
-- пояс — private.crm_hall_clock): страница Notion, созданная около полуночи UTC, не
-- съезжает на соседний день, и сервер с браузером рисуют одну и ту же дату.
-- crm_guest_projection, crm_guest_list и crm_guest_detail пересоздаются из 431.

create function private.crm_guest_since(g private.crm_guests) returns timestamptz language sql stable set search_path='' as $$
 select least(g.created_at,(select min(o.source_created_at) from private.crm_guest_origins o where o.account_id=g.account_id and o.guest_id=g.id))
$$;
revoke all on function private.crm_guest_since(private.crm_guests) from public,anon,authenticated,service_role;

create or replace function private.crm_guest_projection(g private.crm_guests,v uuid,detailed boolean) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',g.id,'revision',g.revision,'qrId',(select l.qr_id from private.crm_guest_links l where l.account_id=g.account_id and l.guest_id=g.id and l.venue_id=v order by l.missing,l.updated_at desc,l.qr_id limit 1),'legacyId',g.legacy_id,'archived',g.archived_at is not null,'createdAt',g.created_at,'updatedAt',g.updated_at,
  'since',(private.crm_guest_since(g) at time zone (select c.tz from private.crm_hall_clock(v) c))::date,
  'data',case when detailed then d else d-array['contacts','instagram','gender','sociability','personality','hobbies','work','alcohol','channels','benefits','mobility','note','logins','cars'] end)
 from(select private.crm_guest_data(g,v)d)x
$$;

create or replace function public.crm_guest_list(p_venue uuid,p_search text default '',p_group text default '',p_birthday text default '',p_archived boolean default false,p_page integer default 0,p_size integer default 25,p_sort text default 'name',p_desc boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;total bigint;groups jsonb;today date;can_details boolean:=public.has_permission('crm.view_guest_details');begin
 if length(p_search)>120 or length(p_group)>500 or p_birthday not in ('','today','upcoming') or p_page not between 0 and 100000 or p_size not in (25,50,100) or p_sort not in ('name','birthday','group','updated','since') then raise exception 'Проверьте фильтры гостей';end if;
 -- «Сегодня» — рабочая дата заведения, как в «Зале».
 today:=private.crm_venue_today(p_venue);
 -- The list deliberately projects no contact/preferences fields.
 -- «С нами с» считается только для сортировки по нему: остальным сортировкам он не нужен.
 with candidates as(
  select g.id,g.updated_at,case when p_sort='since' then private.crm_guest_since(g) end since,private.crm_guest_source(g,p_venue)||g.local_data data from private.crm_guests g
  where g.account_id=a and (g.archived_at is not null)=p_archived
 ),filtered as(
  select *,private.crm_next_birthday((data->>'day')::integer,(data->>'month')::integer,today) next_birthday from candidates
   where (p_search='' or position(lower(trim(p_search)) in lower(coalesce(data->>'name','')))>0 or (can_details and position(lower(trim(p_search)) in lower(coalesce(data->>'contacts','')))>0)) and (p_group='' or data->>'groupTitle'=p_group)
 ),selected as(select * from filtered where p_birthday='' or(p_birthday='today' and next_birthday=today) or(p_birthday='upcoming' and next_birthday between today and today+14)),ordered as(
  select id,count(*)over() n,row_number()over(order by
   case when not p_desc and p_sort='name' then lower(data->>'name') end asc nulls last,case when p_desc and p_sort='name' then lower(data->>'name') end desc nulls last,
   case when not p_desc and p_sort='group' then lower(data->>'groupTitle') end asc nulls last,case when p_desc and p_sort='group' then lower(data->>'groupTitle') end desc nulls last,
   case when not p_desc and p_sort='birthday' then next_birthday end asc nulls last,case when p_desc and p_sort='birthday' then next_birthday end desc nulls last,
   case when not p_desc and p_sort='updated' then updated_at end asc nulls last,case when p_desc and p_sort='updated' then updated_at end desc nulls last,
   case when not p_desc and p_sort='since' then since end asc nulls last,case when p_desc and p_sort='since' then since end desc nulls last,id) rn from selected
 )select coalesce(max(o.n),0),coalesce(jsonb_agg(private.crm_guest_projection(g,p_venue,false) order by o.rn)filter(where o.rn>p_page*p_size and o.rn<=(p_page+1)*p_size),'[]') into total,rows from ordered o join private.crm_guests g on g.id=o.id;
 select coalesce(jsonb_agg(title order by title),'[]') into groups from(select distinct l.source_data->>'groupTitle' title from private.crm_guest_links l join private.crm_guests g on g.id=l.guest_id where l.account_id=a and l.venue_id=p_venue and g.archived_at is null)q where title is not null;
 return jsonb_build_object('venueId',p_venue,'rows',rows,'total',total,'groups',groups,'today',today,'canManage',public.has_permission('crm.manage_guests') and can_details,'canDetails',can_details,'canConfigure',public.is_account_owner(a));
end $$;

create or replace function public.crm_guest_detail(p_venue uuid,p_id uuid,p_before bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);g private.crm_guests;rows jsonb;origins jsonb;tz text;detailed boolean:=public.has_permission('crm.view_guest_details');begin
 select * into g from private.crm_guests where account_id=a and id=p_id;
 if not found then raise exception 'Гость недоступен';end if;
 if p_before is not null and p_before<=0 then raise exception 'Некорректная страница истории';end if;
 -- История гостя — по всем заведениям аккаунта.
 select coalesce(jsonb_agg(case when detailed then to_jsonb(h) else to_jsonb(h)-array['before_data','after_data','reason'] end order by h.id desc),'[]') into rows from(select id,action,revision,before_data,after_data,actor_name,reason,created_at from private.crm_guest_history where guest_id=g.id and account_id=a and(p_before is null or id<p_before) order by id desc limit 21)h;
 -- Источники гостя (Notion, Glide, бот) с датами в источнике — только с правом на подробности.
 if detailed then
  select c.tz into tz from private.crm_hall_clock(p_venue) c;
  select coalesce(jsonb_agg(jsonb_build_object('source',o.source,'createdAt',(o.source_created_at at time zone tz)::date,'updatedAt',(o.source_updated_at at time zone tz)::date) order by o.source_created_at nulls last,o.source,o.external_id),'[]') into origins
   from private.crm_guest_origins o where o.account_id=a and o.guest_id=g.id;
 end if;
 return private.crm_guest_projection(g,p_venue,detailed)||jsonb_build_object('history',rows,'canManage',public.has_permission('crm.manage_guests') and detailed,'canDetails',detailed)
  ||case when detailed then jsonb_build_object('origins',origins) else '{}'::jsonb end;
end $$;

-- Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего; create or replace
-- сохраняет прежние права — проверяем, что они те же, что в 431.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean)','public.crm_guest_detail(uuid,uuid,bigint)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_since(private.crm_guests)','private.crm_guest_projection(private.crm_guests,uuid,boolean)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
end $$;
commit;
