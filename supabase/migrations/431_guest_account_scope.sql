begin;
-- Гость один на весь аккаунт (сеть). Связь с клиентом Quick Resto — по заведению:
-- id клиента в Quick Resto свой у каждого заведения, поэтому qr_id и данные
-- источника переезжают в private.crm_guest_links. Группа и скидка показываются
-- по текущему заведению.

-- 1. Ключ телефона. Зеркало src/lib/hall/phone.ts (phoneKey / firstPhoneKey);
-- тестовые векторы повторены в supabase/tests/guest-account-scope.sql.
-- Пробельный класс — ровно JS \s (WhiteSpace + LineTerminator), цифры — только ASCII.
create function private.crm_phone_key(t text) returns text language sql immutable set search_path='' as $$
 select case when d~'^[0-9]{10}$' then d when d~'^[78][0-9]{10}$' then substr(d,2) end from(select regexp_replace(coalesce(t,''),'[^0-9]','','g')d)x
$$;
revoke all on function private.crm_phone_key(text) from public,anon,authenticated,service_role;
-- Первый номер в свободном тексте (контакты могут хранить несколько номеров и слова).
-- Токен без пробелов — сам номер (11 цифр на 7/8 или 10 цифр на 3, 4, 8, 9). Группы цифр
-- через пробел склеиваются, только когда 10 цифр лежат по реальной раскладке (3+3+2+2,
-- 3+3+4, 3+7; скобки и дефисы — разделители): с префиксом «7»/«8»/«+7» код на 3, 4, 8
-- или 9, без префикса — только мобильный на 9. Иначе даты и суммы дали бы чужие ключи.
-- Одна функция без вложенных вызовов: её считают для каждого клиента чтения Quick Resto.
create function private.crm_first_phone_key(t text) returns text language plpgsql immutable set search_path='' as $$
declare ws constant text:='\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';m text;tok text;grp text[];dg text[];segs text[];n integer;i integer;j integer;pass integer;start integer;total integer;d text;prefixed boolean;begin
 if t is null or t!~'[0-9]' then return null;end if;
 for m in select x[1] from regexp_matches(t,'(\+?[0-9][0-9'||ws||'()-]*)','g')x loop
  tok:=regexp_replace(m,'^['||ws||']+|['||ws||']+$','','g');
  grp:=regexp_split_to_array(tok,'['||ws||']+');n:=cardinality(grp);
  dg:=array(select regexp_replace(u.x,'[^0-9]','','g') from unnest(grp)with ordinality u(x,o) order by u.o);
  for i in 1..n loop
   d:=dg[i];
   if length(d)=11 and left(d,1) in('7','8') then return substr(d,2);end if;
   if length(d)=10 and left(d,1) in('3','4','8','9') then return d;end if;
   if n=1 then exit;end if;
   for pass in 1..2 loop
    if pass=1 then
     if not(grp[i] in('7','8','+7') and i<n) then continue;end if;
     start:=i+1;prefixed:=true;
    else start:=i;prefixed:=false;end if;
    total:=0;
    for j in start..n loop
     total:=total+length(dg[j]);
     continue when total<10;
     exit when total>10;
     segs:=array_remove(regexp_split_to_array(translate(array_to_string(grp[start:j],' '),'()','  '),'['||ws||'-]+'),'');
     if not exists(select 1 from unnest(segs)x where x!~'^[0-9]+$')
      and(select string_agg(length(u.x)::text,',' order by u.o) from unnest(segs)with ordinality u(x,o))in('3,3,2,2','3,3,4','3,7')
      and left(segs[1],1)=any(case when prefixed then '{3,4,8,9}'::text[] else '{9}'::text[] end) then return array_to_string(segs,'');end if;
     exit;
    end loop;
   end loop;
  end loop;
 end loop;return null;
end $$;
revoke all on function private.crm_first_phone_key(text) from public,anon,authenticated,service_role;

-- 2. Схема: гость на аккаунте, ссылки Quick Resto по заведениям.
drop function private.crm_guest_projection(private.crm_guests,boolean);
alter table private.crm_guests
 add column phone_key text check(phone_key~'^[0-9]{10}$'),
 add column logins jsonb not null default '[]' check(jsonb_typeof(logins)='array'),
 add column cars text[] not null default '{}',
 add column rules_ack_at timestamptz,
 add column face_id boolean not null default false,
 alter column venue_id drop not null;
-- venue_id — только заведение, где гость появился: удаление заведения не удаляет гостя сети.
alter table private.crm_guests drop constraint crm_guests_account_id_venue_id_fkey,
 add constraint crm_guests_account_id_venue_id_fkey foreign key(account_id,venue_id) references public.venues(account_id,id) on delete set null(venue_id),
 add constraint crm_guests_account_id_id_key unique(account_id,id);
-- История и ключи запросов гостя сети тоже переживают удаление заведения: остаются без
-- заведения (venue_id = null), а не стираются вместе с ним.
alter table private.crm_guest_history alter column venue_id drop not null,
 drop constraint crm_guest_history_account_id_venue_id_fkey,
 add constraint crm_guest_history_account_id_venue_id_fkey foreign key(account_id,venue_id) references public.venues(account_id,id) on delete set null(venue_id);
alter table private.crm_guest_requests alter column venue_id drop not null,
 drop constraint crm_guest_requests_account_id_venue_id_fkey,
 add constraint crm_guest_requests_account_id_venue_id_fkey foreign key(account_id,venue_id) references public.venues(account_id,id) on delete set null(venue_id);
create table private.crm_guest_links (
 account_id uuid not null,venue_id uuid not null,guest_id uuid not null,qr_id bigint not null check(qr_id>0),
 source_data jsonb not null default '{}' check(jsonb_typeof(source_data)='object'),missing boolean not null default false,updated_at timestamptz not null default now(),
 primary key(venue_id,qr_id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_guest_links_guest on private.crm_guest_links(account_id,guest_id);
create index crm_guest_links_scope on private.crm_guest_links(account_id,venue_id);
alter table private.crm_guest_links enable row level security;
revoke all on private.crm_guest_links from public,anon,authenticated,service_role;
insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data,missing,updated_at)
 select account_id,venue_id,id,qr_id,source_data-'sourceMissing',coalesce((source_data->>'sourceMissing')::boolean,false),updated_at from private.crm_guests where qr_id is not null;
-- Данных источника без id клиента быть не должно; если есть — не теряем их.
update private.crm_guests set local_data=(source_data-array['sourceMissing','groupId','groupTitle','discountPercent','issues'])||local_data where qr_id is null and source_data<>'{}';
alter table private.crm_guests drop constraint crm_guests_venue_id_qr_id_key,drop constraint crm_guests_venue_id_legacy_id_key;
alter table private.crm_guests drop column qr_id,drop column source_data;
alter table private.crm_guests add constraint crm_guests_account_id_legacy_id_key unique(account_id,legacy_id);
drop index private.crm_guests_scope;
create index crm_guests_scope on private.crm_guests(account_id,archived_at,id);
create index crm_guests_origin on private.crm_guests(account_id,venue_id);
create unique index crm_guests_phone on private.crm_guests(account_id,phone_key) where phone_key is not null and archived_at is null;

-- 3. Представление гостя из заведения v.
-- Данные источника — ссылка текущего заведения; если её нет — любая ссылка без
-- группы и скидки (имя, контакты, дата рождения одни на человека).
-- Единственное правило «какая ссылка Quick Resto представляет гостя в заведении v»:
-- им пользуются карточка (crm_guest_data), список гостей и поиск гостя для брони.
create function private.crm_guest_source(g private.crm_guests,v uuid) returns jsonb language sql stable set search_path='' as $$
 select coalesce((select case when l.venue_id=v then l.source_data||case when l.missing then '{"sourceMissing":true}'::jsonb else '{}'::jsonb end else l.source_data-array['groupId','groupTitle','discountPercent','issues'] end
  from private.crm_guest_links l where l.account_id=g.account_id and l.guest_id=g.id order by l.venue_id<>v,l.missing,l.updated_at desc,l.venue_id,l.qr_id limit 1),'{}')
$$;
revoke all on function private.crm_guest_source(private.crm_guests,uuid) from public,anon,authenticated,service_role;
create function private.crm_guest_data(g private.crm_guests,v uuid) returns jsonb language sql stable set search_path='' as $$
 select private.crm_guest_source(g,v)||g.local_data||jsonb_build_object('logins',g.logins,'cars',to_jsonb(g.cars),'faceId',g.face_id)
$$;
revoke all on function private.crm_guest_data(private.crm_guests,uuid) from public,anon,authenticated,service_role;
create function private.crm_guest_projection(g private.crm_guests,v uuid,detailed boolean) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',g.id,'revision',g.revision,'qrId',(select l.qr_id from private.crm_guest_links l where l.account_id=g.account_id and l.guest_id=g.id and l.venue_id=v order by l.missing,l.updated_at desc,l.qr_id limit 1),'legacyId',g.legacy_id,'archived',g.archived_at is not null,'createdAt',g.created_at,'updatedAt',g.updated_at,
  'data',case when detailed then d else d-array['contacts','instagram','gender','sociability','personality','hobbies','work','alcohol','channels','benefits','mobility','note','logins','cars'] end)
 from(select private.crm_guest_data(g,v)d)x
$$;
revoke all on function private.crm_guest_projection(private.crm_guests,uuid,boolean) from public,anon,authenticated,service_role;
-- Телефон гостя: первый номер в своих контактах, иначе в контактах Quick Resto.
create function private.crm_guest_phone_of(p_guest uuid) returns text language sql stable set search_path='' as $$
 select coalesce(private.crm_first_phone_key(g.local_data->>'contacts'),(select s.k from(select private.crm_first_phone_key(l.source_data->>'contacts')k,l.missing,l.updated_at,l.venue_id,l.qr_id from private.crm_guest_links l where l.account_id=g.account_id and l.guest_id=g.id)s where s.k is not null order by s.missing,s.updated_at desc,s.venue_id,s.qr_id limit 1))
 from private.crm_guests g where g.id=p_guest
$$;
revoke all on function private.crm_guest_phone_of(uuid) from public,anon,authenticated,service_role;
create function private.crm_guest_name(g private.crm_guests,v uuid) returns text language sql stable set search_path='' as $$
 select coalesce(nullif(trim(private.crm_guest_data(g,v)->>'name'),''),'без имени')
$$;
revoke all on function private.crm_guest_name(private.crm_guests,uuid) from public,anon,authenticated,service_role;
-- Пояс и начало рабочего дня заведения (зеркало — src/lib/hall/time.ts businessDate).
-- Единственное место: «сегодня» гостей (день рождения в списке и поиске), «Зала» и
-- «Не используется сегодня» в карточке заведения (crm_venue_business_date, 432).
create function private.crm_hall_clock(v uuid,out tz text,out day_start integer) language sql stable set search_path=public,pg_catalog as $$
 select coalesce(s.timezone,ven.timezone,'Europe/Moscow'),coalesce(s.day_start_hour,9)
 from public.venues ven left join public.sales_settings s on s.venue_id=ven.id where ven.id=v
$$;
revoke all on function private.crm_hall_clock(uuid) from public,anon,authenticated,service_role;
-- Рабочая дата момента: до day_start по местному времени — ещё предыдущий день.
create function private.crm_business_date(ts timestamptz,tz text,day_start integer) returns date language sql immutable set search_path=public,pg_catalog as $$
 select ((ts at time zone tz)-make_interval(hours=>day_start))::date
$$;
revoke all on function private.crm_business_date(timestamptz,text,integer) from public,anon,authenticated,service_role;
-- Рабочая дата заведения сейчас.
create function private.crm_venue_today(v uuid) returns date language sql stable set search_path=public,pg_catalog as $$
 select private.crm_business_date(now(),c.tz,c.day_start) from private.crm_hall_clock(v)c
$$;
revoke all on function private.crm_venue_today(uuid) from public,anon,authenticated,service_role;
-- Блокировки телефонов. Чтение Quick Resto (десятки тысяч клиентов) берёт одну
-- исключительную блокировку аккаунта и ни одной на номер: блокировка на каждый номер
-- переполняет таблицу блокировок и в порядке фактов может взаимно заблокировать два
-- чтения. Одиночные операции (бронь, карточка) — разделяемая на аккаунт + своя на номер.
-- Порядок везде: блокировка аккаунта раньше блокировок строк гостей.
create function private.crm_guest_phone_lock(a uuid,k text) returns void language plpgsql set search_path='' as $$
begin
 perform pg_advisory_xact_lock_shared(hashtextextended('crm-guest-phones:'||a,0));
 if k is not null then perform pg_advisory_xact_lock(hashtextextended('crm-guest-phone:'||a||':'||k,0));end if;
end $$;
revoke all on function private.crm_guest_phone_lock(uuid,text) from public,anon,authenticated,service_role;
-- Запись phone_conflict в историю (один раз на один и тот же текст).
create function private.crm_guest_note_conflict(p_guest uuid,v uuid,p_other uuid,p_reason text default null) returns void language sql set search_path='' as $$
 insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,actor_name,reason)
 select g.id,g.account_id,v,'phone_conflict',g.revision,'Система',r.reason from private.crm_guests g
 cross join lateral(select coalesce(p_reason,'Телефон уже записан у гостя «'||(select private.crm_guest_name(o,v) from private.crm_guests o where o.id=p_other)||'». Объедините карточки или исправьте контакты')reason)r
 where g.id=p_guest and r.reason is not null and not exists(select 1 from private.crm_guest_history h where h.guest_id=g.id and h.action='phone_conflict' and h.reason=r.reason)
$$;
revoke all on function private.crm_guest_note_conflict(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
-- Пересчёт ключа телефона. Совпадение с живым гостем: strict — ошибка с именем;
-- иначе у этого гостя ключ снимается (null), в историю — phone_conflict, возвращается
-- id того гостя. locked — вызывающий уже держит исключительную блокировку аккаунта.
create function private.crm_guest_set_key(p_guest uuid,v uuid,strict boolean,locked boolean) returns uuid language plpgsql set search_path='' as $$
declare g private.crm_guests;other private.crm_guests;k text;begin
 select * into g from private.crm_guests where id=p_guest;
 k:=private.crm_guest_phone_of(p_guest);
 if k is not distinct from g.phone_key then return null;end if;
 if k is not null and g.archived_at is null then
  if not locked then perform private.crm_guest_phone_lock(g.account_id,k);end if;
  select * into other from private.crm_guests where account_id=g.account_id and phone_key=k and archived_at is null and id<>g.id limit 1;
  if found then
   if strict then raise exception 'Гость с таким телефоном уже есть: %',private.crm_guest_name(other,v);end if;
   update private.crm_guests set phone_key=null where id=p_guest and phone_key is not null;
   perform private.crm_guest_note_conflict(p_guest,v,other.id);
   return other.id;
  end if;
 end if;
 update private.crm_guests set phone_key=k where id=p_guest;return null;
end $$;
revoke all on function private.crm_guest_set_key(uuid,uuid,boolean,boolean) from public,anon,authenticated,service_role;
-- Доступ к гостям по любому из прав (бронь работает без прав на модуль гостей).
create function private.crm_guest_access(v uuid,codes text[]) returns uuid language plpgsql set search_path='' as $$
declare a uuid:=public.get_active_account_id();begin
 if auth.uid() is null or a is null or not exists(select 1 from unnest(codes)c where public.has_permission(c)) then raise exception 'Нет доступа к гостям';end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then raise exception 'Заведение изменилось или недоступно';end if;
 return a;
end $$;
revoke all on function private.crm_guest_access(uuid,text[]) from public,anon,authenticated,service_role;

-- 4. Ключи телефона существующих гостей. Дубль среди живых: ключ остаётся у
-- более ранней карточки, у остальных — null и запись phone_conflict в истории.
do $$declare r record;begin
 for r in select id,venue_id from private.crm_guests order by archived_at is not null,created_at,id loop
  perform private.crm_guest_set_key(r.id,r.venue_id,false,true);
 end loop;
end $$;

-- 5. Функции модуля на уровне аккаунта.
create or replace function private.crm_validate_guest_patch(p jsonb,a uuid,v uuid) returns void language plpgsql set search_path='' as $$
declare k text;x jsonb;begin
 if p is null or jsonb_typeof(p)<>'object' or octet_length(p::text)>50000 or p-array['name','contacts','instagram','gender','groupTitle','discountPercent','day','month','year','regular','recognized','sociability','personality','hobbies','work','alcohol','channels','benefits','mobility','note','photoPath','logins','cars','faceId']<>'{}' then raise exception 'Проверьте поля карточки гостя';end if;
 for k,x in select key,value from jsonb_each(p) loop
  if x='null'::jsonb then continue;end if;
  if k in ('day','month','year','discountPercent') then
   if jsonb_typeof(x)<>'number' or (k<>'discountPercent' and (x::text)::numeric<>trunc((x::text)::numeric)) or (k='day' and (x::text)::integer not between 1 and 31) or(k='month' and (x::text)::integer not between 1 and 12) or(k='year' and (x::text)::integer not between 1900 and 2100) or(k='discountPercent' and (x::text)::numeric not between 0 and 100) then raise exception 'Проверьте дату рождения и размер скидки';end if;
  elsif k in ('regular','recognized','faceId') then
   if jsonb_typeof(x)<>'boolean' then raise exception 'Проверьте признаки гостя';end if;
  elsif k in ('personality','hobbies','channels','benefits') then
   if jsonb_typeof(x)<>'array' or jsonb_array_length(x)>50 or exists(select 1 from jsonb_array_elements(x)e where jsonb_typeof(e)<>'string' or length(e#>>'{}')>500) then raise exception 'Проверьте список предпочтений гостя';end if;
  elsif k='logins' then
   if jsonb_typeof(x)<>'array' or jsonb_array_length(x)>20 or exists(select 1 from jsonb_array_elements(x)e where jsonb_typeof(e)<>'object' or not(e?&array['kind','value']) or e-array['kind','value']<>'{}' or jsonb_typeof(e->'kind') is distinct from 'string' or e->>'kind' not in('telegram','whatsapp','instagram') or jsonb_typeof(e->'value') is distinct from 'string' or length(trim(e->>'value')) not between 1 and 200) then raise exception 'Проверьте логины гостя';end if;
  elsif k='cars' then
   if jsonb_typeof(x)<>'array' or jsonb_array_length(x)>20 or exists(select 1 from jsonb_array_elements(x)e where jsonb_typeof(e)<>'string' or length(trim(e#>>'{}')) not between 1 and 20) then raise exception 'Проверьте номера машин гостя';end if;
  else
   if jsonb_typeof(x)<>'string' or length(x#>>'{}')>(case when k in ('name','groupTitle') then 500 when k='photoPath' then 300 else 4000 end) then raise exception 'Проверьте текстовые поля гостя';end if;
   if k='name' and trim(x#>>'{}')='' then raise exception 'Укажите имя гостя';end if;
   -- Фото гостя сети: новые — <аккаунт>/guests/<uuid>, прежние <аккаунт>/<заведение>/<uuid> — любого заведения аккаунта.
   if k='photoPath' and (not((x#>>'{}')~('^'||a||'/guests/[a-f0-9-]{36}\.(jpg|jpeg|png|webp)$') or((x#>>'{}')~('^'||a||'/[a-f0-9-]{36}/[a-f0-9-]{36}\.(jpg|jpeg|png|webp)$') and exists(select 1 from public.venues where account_id=a and id::text=split_part(x#>>'{}','/',2)))) or not exists(select 1 from storage.objects where bucket_id='crm-guest-photos' and name=x#>>'{}')) then raise exception 'Фотография гостя недоступна';end if;
  end if;
 end loop;
end $$;

create or replace function public.crm_guest_list(p_venue uuid,p_search text default '',p_group text default '',p_birthday text default '',p_archived boolean default false,p_page integer default 0,p_size integer default 25,p_sort text default 'name',p_desc boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;total bigint;groups jsonb;today date;can_details boolean:=public.has_permission('crm.view_guest_details');begin
 if length(p_search)>120 or length(p_group)>500 or p_birthday not in ('','today','upcoming') or p_page not between 0 and 100000 or p_size not in (25,50,100) or p_sort not in ('name','birthday','group','updated') then raise exception 'Проверьте фильтры гостей';end if;
 -- «Сегодня» — рабочая дата заведения, как в «Зале».
 today:=private.crm_venue_today(p_venue);
 -- The list deliberately projects no contact/preferences fields.
 with candidates as(
  select g.id,g.updated_at,private.crm_guest_source(g,p_venue)||g.local_data data from private.crm_guests g
  where g.account_id=a and (g.archived_at is not null)=p_archived
 ),filtered as(
  select *,private.crm_next_birthday((data->>'day')::integer,(data->>'month')::integer,today) next_birthday from candidates
   where (p_search='' or position(lower(trim(p_search)) in lower(coalesce(data->>'name','')))>0 or (can_details and position(lower(trim(p_search)) in lower(coalesce(data->>'contacts','')))>0)) and (p_group='' or data->>'groupTitle'=p_group)
 ),selected as(select * from filtered where p_birthday='' or(p_birthday='today' and next_birthday=today) or(p_birthday='upcoming' and next_birthday between today and today+14)),ordered as(
  select id,count(*)over() n,row_number()over(order by
   case when not p_desc and p_sort='name' then lower(data->>'name') end asc nulls last,case when p_desc and p_sort='name' then lower(data->>'name') end desc nulls last,
   case when not p_desc and p_sort='group' then lower(data->>'groupTitle') end asc nulls last,case when p_desc and p_sort='group' then lower(data->>'groupTitle') end desc nulls last,
   case when not p_desc and p_sort='birthday' then next_birthday end asc nulls last,case when p_desc and p_sort='birthday' then next_birthday end desc nulls last,
   case when not p_desc and p_sort='updated' then updated_at end asc nulls last,case when p_desc and p_sort='updated' then updated_at end desc nulls last,id) rn from selected
 )select coalesce(max(o.n),0),coalesce(jsonb_agg(private.crm_guest_projection(g,p_venue,false) order by o.rn)filter(where o.rn>p_page*p_size and o.rn<=(p_page+1)*p_size),'[]') into total,rows from ordered o join private.crm_guests g on g.id=o.id;
 select coalesce(jsonb_agg(title order by title),'[]') into groups from(select distinct l.source_data->>'groupTitle' title from private.crm_guest_links l join private.crm_guests g on g.id=l.guest_id where l.account_id=a and l.venue_id=p_venue and g.archived_at is null)q where title is not null;
 return jsonb_build_object('venueId',p_venue,'rows',rows,'total',total,'groups',groups,'today',today,'canManage',public.has_permission('crm.manage_guests') and can_details,'canDetails',can_details,'canConfigure',public.is_account_owner(a));
end $$;

create or replace function public.crm_guest_detail(p_venue uuid,p_id uuid,p_before bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);g private.crm_guests;rows jsonb;detailed boolean:=public.has_permission('crm.view_guest_details');begin
 select * into g from private.crm_guests where account_id=a and id=p_id;
 if not found then raise exception 'Гость недоступен';end if;
 if p_before is not null and p_before<=0 then raise exception 'Некорректная страница истории';end if;
 -- История гостя — по всем заведениям аккаунта.
 select coalesce(jsonb_agg(case when detailed then to_jsonb(h) else to_jsonb(h)-array['before_data','after_data','reason'] end order by h.id desc),'[]') into rows from(select id,action,revision,before_data,after_data,actor_name,reason,created_at from private.crm_guest_history where guest_id=g.id and account_id=a and(p_before is null or id<p_before) order by id desc limit 21)h;
 return private.crm_guest_projection(g,p_venue,detailed)||jsonb_build_object('history',rows,'canManage',public.has_permission('crm.manage_guests') and detailed,'canDetails',detailed);
end $$;

create or replace function public.crm_guest_command(p_venue uuid,p_action text,p_id uuid,p_revision integer,p_request uuid,p_patch jsonb,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);g private.crm_guests;other private.crm_guests;before_data jsonb;after_data jsonb;actor text;prior private.crm_guest_requests;hash text;result jsonb;changed jsonb;k text;birth date;local_patch jsonb;cn text;begin
 if p_request is null or p_action not in ('create','update','archive','restore') or p_reason is null or length(trim(p_reason)) not between 1 and 1000 then raise exception 'Укажите действие и основание';end if;
 if p_patch?|array['groupTitle','discountPercent'] then raise exception 'Действующие группа и скидка берутся из Quick Resto';end if;
 perform private.crm_validate_guest_patch(p_patch,a,p_venue);
 hash:=md5(jsonb_build_object('action',p_action,'id',p_id,'revision',p_revision,'patch',p_patch,'reason',trim(p_reason))::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-request:'||p_request,0));
 select * into prior from private.crm_guest_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id is distinct from p_venue or prior.actor_id is distinct from auth.uid() or prior.input_hash<>hash then raise exception 'Запрос уже использован для другого изменения';end if;
  return prior.result;
 end if;
 perform private.crm_guest_phone_lock(a,null);
 -- Логины, машины и Face ID — колонки гостя (по ним ищем), остальное — local_data.
 -- Номера машин — заглавными и без повторов, как в брони (сравнение «а123вс» и «А123ВС»).
 local_patch:=p_patch-array['logins','cars','faceId'];
 if p_action='create' then
  if p_id is not null or p_revision is distinct from 0 or trim(coalesce(p_patch->>'name',''))='' then raise exception 'Укажите имя нового гостя';end if;
  local_patch:=private.crm_complete_guest_birthday(local_patch,'{}');
  insert into private.crm_guests(account_id,venue_id,local_data,logins,cars,face_id,created_by)
   values(a,p_venue,local_patch,case when jsonb_typeof(p_patch->'logins')='array' then p_patch->'logins' else '[]' end,case when jsonb_typeof(p_patch->'cars')='array' then array(select q.c from(select upper(trim(e)) c,min(o) o from jsonb_array_elements_text(p_patch->'cars')with ordinality t(e,o) group by 1)q order by q.o) else '{}' end,coalesce((p_patch->>'faceId')::boolean,false),auth.uid()) returning * into g;
  before_data:=null;
 else
  select * into g from private.crm_guests where account_id=a and id=p_id for update;
  if not found then raise exception 'Гость недоступен';end if;
  if g.revision is distinct from p_revision then raise exception 'Карточка уже изменилась. Обновите её перед сохранением';end if;
  if (p_action='update' and g.archived_at is not null) or(p_action='archive' and g.archived_at is not null) or(p_action='restore' and g.archived_at is null) then raise exception 'Состояние карточки изменилось';end if;
  if p_action in ('archive','restore') and p_patch<>'{}' then raise exception 'Для изменения архива не нужны новые поля';end if;
  if p_action='restore' and g.phone_key is not null then
   perform private.crm_guest_phone_lock(a,g.phone_key);
   select * into other from private.crm_guests where account_id=a and phone_key=g.phone_key and archived_at is null and id<>g.id limit 1;
   if found then raise exception 'Гость с таким телефоном уже есть: %',private.crm_guest_name(other,p_venue);end if;
  end if;
  before_data:=private.crm_guest_data(g,p_venue);
  if p_action='update'then local_patch:=private.crm_complete_guest_birthday(local_patch,before_data-array['logins','cars','faceId']);end if;
  update private.crm_guests set local_data=case when p_action='update' then local_data||local_patch else local_data end,
   logins=case when p_action='update' and p_patch?'logins' then case when jsonb_typeof(p_patch->'logins')='array' then p_patch->'logins' else '[]' end else logins end,
   cars=case when p_action='update' and p_patch?'cars' then case when jsonb_typeof(p_patch->'cars')='array' then array(select q.c from(select upper(trim(e)) c,min(o) o from jsonb_array_elements_text(p_patch->'cars')with ordinality t(e,o) group by 1)q order by q.o) else '{}' end else cars end,
   face_id=case when p_action='update' and p_patch?'faceId' then coalesce((p_patch->>'faceId')::boolean,false) else face_id end,
   archived_at=case when p_action='archive' then now() when p_action='restore' then null else archived_at end,revision=revision+1,updated_at=now() where id=g.id returning * into g;
 end if;
 if p_action in('create','restore') or p_patch?'contacts' then perform private.crm_guest_set_key(g.id,p_venue,true,false);end if;
 after_data:=private.crm_guest_data(g,p_venue);
 if (after_data->>'day' is null) is distinct from (after_data->>'month' is null) or (after_data->>'year' is not null and after_data->>'day' is null) then raise exception 'Укажите день и месяц рождения вместе';end if;
 if after_data->>'day' is not null then
  begin birth:=make_date(coalesce((after_data->>'year')::integer,2000),(after_data->>'month')::integer,(after_data->>'day')::integer);exception when datetime_field_overflow then raise exception 'Проверьте дату рождения';end;
 end if;
 if trim(coalesce(after_data->>'name',''))='' then raise exception 'Укажите имя гостя';end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь') into actor from public.profiles where id=auth.uid();
 insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason) values(g.id,a,p_venue,p_action,g.revision,before_data,after_data,auth.uid(),coalesce(actor,'Пользователь'),trim(p_reason));
 select coalesce(jsonb_agg(key order by key),'[]') into changed from jsonb_object_keys(coalesce(before_data,'{}')||after_data)key where before_data->key is distinct from after_data->key;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details) values(a,p_venue,auth.uid(),'crm.guest.'||case p_action when 'create' then 'created' when 'update' then 'updated' when 'archive' then 'archived' else 'restored' end,'guest',g.id,jsonb_build_object('name',after_data->>'name','fields',changed,'revision',g.revision));
 result:=jsonb_build_object('id',g.id,'revision',g.revision);
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result) values(p_request,a,p_venue,auth.uid(),hash,result);
 return result;
exception when unique_violation then
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Гость с таким телефоном уже есть';end if;
 raise;
end $$;

-- Бронь и посадка: найти гостя аккаунта по телефону или завести минимальную карточку.
create function public.crm_guest_find_or_create(p_venue uuid,p_name text,p_contact_kind text,p_contact text,p_request uuid) returns jsonb language plpgsql security definer set search_path='' as $$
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
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_id,actor_name,reason) values(g.id,a,p_venue,'create',g.revision,private.crm_guest_data(g,p_venue),auth.uid(),coalesce(actor,'Пользователь'),'Новый гость из брони или посадки');
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details) values(a,p_venue,auth.uid(),'crm.guest.created','guest',g.id,jsonb_build_object('name',name,'fields',(select jsonb_agg(x order by x) from jsonb_object_keys(patch||case when kind in('telegram','whatsapp','instagram') then '{"logins":1}'::jsonb else '{}' end)x),'revision',g.revision,'source','reservation'));
  result:=jsonb_build_object('id',g.id,'created',true);
 end if;
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result) values(p_request,a,p_venue,auth.uid(),hash,result);
 return result;
exception when unique_violation then
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Гость с таким телефоном уже есть';end if;
 raise;
end $$;
-- Вызывается только внутри команды броней (crm_reservation_command, 432): прямой вызов
-- завёл бы карточку гостя вне «Зала» и в обход проверки рабочей станции.
revoke all on function public.crm_guest_find_or_create(uuid,text,text,text,uuid) from public,anon,authenticated,service_role;

-- Поиск гостя для брони: до 6 гостей аккаунта по имени, телефону (от 2 цифр) или логину.
-- Телефон в ответе и поиск по части номера или логина — только с правом на подробности.
-- Статистику подставит миграция 432.
create function public.crm_guest_search(p_venue uuid,p_query text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_access(p_venue,array['crm.view_guests','crm.view_reservations','crm.manage_reservations']);q text:=lower(trim(coalesce(p_query,'')));d text;lq text;exact text;today date;details boolean:=public.has_permission('crm.view_guest_details');rows jsonb;begin
 if length(q)>120 then raise exception 'Слишком длинный запрос';end if;
 if q='' then return '[]';end if;
 d:=regexp_replace(q,'[^0-9]','','g');lq:=ltrim(q,'@');exact:=private.crm_phone_key(q);
 -- «Сегодня» — рабочая дата заведения, как в «Зале».
 today:=private.crm_venue_today(p_venue);
 with c as(
  select g.id,g.phone_key,g.face_id,g.logins,private.crm_guest_source(g,p_venue)||g.local_data data from private.crm_guests g
  where g.account_id=a and g.archived_at is null
 ),m as(
  select *,case when exact is not null and phone_key=exact then 0 when left(lower(coalesce(data->>'name','')),length(q))=q then 1 else 2 end rank from c
  where position(q in lower(coalesce(data->>'name','')))>0
   -- Без права на подробности — только полный номер или логин целиком: по частям
   -- цифр и логина иначе можно перебрать телефоны гостей.
   or(details and length(d)>=2 and phone_key is not null and(position(d in phone_key)>0 or(d~'^[78]' and length(d) between 4 and 11 and left(phone_key,length(d)-1)=substr(d,2))))
   or(not details and exact is not null and phone_key=exact)
   or(details and length(lq)>=2 and exists(select 1 from jsonb_array_elements(c.logins)e where position(lq in lower(ltrim(e->>'value','@')))>0))
   or(not details and lq<>'' and exists(select 1 from jsonb_array_elements(c.logins)e where lower(ltrim(e->>'value','@'))=lq))
  order by rank,lower(data->>'name'),id limit 6
 )select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',data->>'name','phone',case when details and phone_key is not null then '+7'||phone_key end,'group',data->>'groupTitle','discount',data->'discountPercent',
  'flags',jsonb_build_object('regular',coalesce((data->>'regular')::boolean,false),'faceId',face_id,'birthdayToday',coalesce((data->>'day')::integer=extract(day from today)::integer and(data->>'month')::integer=extract(month from today)::integer,false)),
  'stats',jsonb_build_object('visits',0,'late',0,'avgLate',0,'noshow',0,'cancel',0))order by rank,lower(data->>'name'),id),'[]') into rows from m;
 return rows;
end $$;
revoke all on function public.crm_guest_search(uuid,text) from public,anon,service_role;
grant execute on function public.crm_guest_search(uuid,text) to authenticated;

-- Чтение Quick Resto пишет в ссылки заведения. Новый клиент присоединяется к
-- гостю аккаунта с тем же телефоном; «нет в источнике» помечает ссылку, не гостя.
-- Сохранение идёт частями: вызов PostgREST ограничен 8 с, а полная база — десятки
-- тысяч клиентов. crm_guest_publish проверяет два прохода и готовит задание (фаза
-- publish); crm_guest_publish_next сохраняет следующие 500 клиентов в своей
-- транзакции, затем по 500 отмечает пропавших; последний вызов обновляет источник,
-- журнал и уведомления. Блокировка телефонов аккаунта держится только на время одной части.
alter table private.crm_guest_jobs drop constraint crm_guest_jobs_phase_check,
 add constraint crm_guest_jobs_phase_check check(phase in('first','verify','publish')),
 add column progress jsonb not null default '{}' check(jsonb_typeof(progress)='object');
create or replace function public.crm_guest_publish(p_job uuid,p_lease uuid,p_facts jsonb,p_provider text,p_groups jsonb,p_verified_groups jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.crm_guest_jobs;s private.crm_guest_sources;first_sorted jsonb;second_sorted jsonb;hash text;dups jsonb;begin
 select * into j from private.crm_guest_jobs where id=p_job and state='running' and phase='verify' and lease=p_lease and claimed_at>now()-interval '2 minutes' for update;
 if not found then raise exception 'Чтение передано другому обработчику';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||j.venue_id,0));
 perform 1 from public.venues where id=j.venue_id and account_id=j.account_id and archived_at is null for share;if not found then raise exception 'Заведение недоступно';end if;
 if p_provider is distinct from j.payload->>'provider' or p_provider is distinct from private.finance_execution_provider(j.account_id,j.venue_id) then raise exception 'Подключение изменилось до сохранения гостей';end if;
 if not exists(select 1 from public.sales_settings where account_id=j.account_id and venue_id=j.venue_id and timezone=j.request->>'timezone' and day_start_hour=(j.request->>'dayStartHour')::integer) then raise exception 'Настройки источника изменились';end if;
 perform private.crm_guest_facts_valid(p_facts);
 if exists(select 1 from jsonb_array_elements(p_facts)f where (f->>'groupId' is null and(f->>'groupTitle' is not null or f->>'discountPercent' is not null))or(f->>'groupId'is not null and not exists(select 1 from jsonb_array_elements(p_groups)grp where grp->>'id'=f->>'groupId'and grp->'title'=f->'groupTitle'and grp->'discountPercent'=f->'discountPercent')))then raise exception 'Группа и скидка гостя не совпали со справочником';end if;
 perform private.crm_guest_groups_valid(p_groups);
 if p_groups is distinct from p_verified_groups or p_groups is distinct from j.payload->'groups' or (j.cursor>0 and p_verified_groups is distinct from j.payload->'verifiedGroups') then raise exception 'Два прохода групп гостей не совпали';end if;
 select coalesce(jsonb_agg(x order by(x->>'id')::bigint),'[]') into first_sorted from jsonb_array_elements(j.payload->'first')x;
 select coalesce(jsonb_agg(x order by(x->>'id')::bigint),'[]') into second_sorted from jsonb_array_elements(j.payload->'second')x;
 if first_sorted is distinct from second_sorted or first_sorted is distinct from p_facts or j.cursor<>jsonb_array_length(p_facts) then raise exception 'Два прохода гостей не совпали';end if;
 select * into s from private.crm_guest_sources where venue_id=j.venue_id for update;
 if found and s.provider<>p_provider then raise exception 'Источник гостей изменился. Нужна сверка прежних связей';end if;
 if s.version is not null and jsonb_array_length(s.facts)>0 and jsonb_array_length(p_facts)=0 then raise exception 'Пустой источник требует проверки перед заменой базы';end if;
 hash:=md5(jsonb_build_object('provider',p_provider,'facts',p_facts,'groups',p_groups)::text);
 if s.source_hash is not distinct from hash then
  -- Источник не изменился: одна короткая транзакция, как раньше.
  update private.crm_guest_sources set checked_at=now() where venue_id=j.venue_id;
  perform private.crm_guest_notify_due(j.account_id,j.venue_id);
  update private.crm_guest_jobs set state='done',lease=null,claimed_at=null,last_error=null,payload='{}',progress='{}',updated_at=now() where id=j.id;
  return jsonb_build_object('done',true,'created',0,'changed',0,'version',s.version,'rows',jsonb_array_length(p_facts));
 end if;
 -- Номера, общие для нескольких клиентов чтения, считаются один раз на всё чтение.
 select coalesce(jsonb_agg(d.k),'[]') into dups from(select x.k from(select private.crm_first_phone_key(f->>'contacts')k from jsonb_array_elements(p_facts)f)x where x.k is not null group by x.k having count(*)>1)d;
 update private.crm_guest_jobs set phase='publish',cursor=0,payload=jsonb_build_object('provider',p_provider,'groups',p_groups,'facts',p_facts),
  progress=jsonb_build_object('hash',hash,'version',coalesce(s.version,0)+1,'created',0,'changed',0,'dupKeys',dups),claimed_at=now(),updated_at=now() where id=j.id;
 return jsonb_build_object('done',false,'cursor',0,'rows',jsonb_array_length(p_facts));
end $$;
revoke all on function public.crm_guest_publish(uuid,uuid,jsonb,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.crm_guest_publish(uuid,uuid,jsonb,text,jsonb,jsonb) to service_role;

-- Следующая часть сохранения (до 500 клиентов: запас до лимита 8 с под нагрузкой). p_release — отпустить задание после
-- части (обработчик выходит по времени), иначе аренда продлевается для следующей части.
create function public.crm_guest_publish_next(p_job uuid,p_lease uuid,p_release boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.crm_guest_jobs;g private.crm_guests;l private.crm_guest_links;r jsonb;data jsonb;before_data jsonb;k text;dup_keys text[];matched boolean;conflict text;other uuid;total integer;next_cursor integer;marked integer:=0;created_n integer:=0;changed_n integer:=0;
 shared_phone constant text:='Этот телефон указан у нескольких клиентов Quick Resto заведения. Карточки не объединены — проверьте контакты';begin
 select * into j from private.crm_guest_jobs where id=p_job and state='running' and phase='publish' and lease=p_lease and claimed_at>now()-interval '2 minutes' for update;
 if not found then raise exception 'Чтение передано другому обработчику';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||j.venue_id,0));
 -- Исключительная блокировка телефонов аккаунта — на одну часть (см. crm_guest_phone_lock).
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||j.account_id,0));
 perform 1 from public.venues where id=j.venue_id and account_id=j.account_id and archived_at is null for share;if not found then raise exception 'Заведение недоступно';end if;
 if j.payload->>'provider' is distinct from private.finance_execution_provider(j.account_id,j.venue_id) then raise exception 'Подключение изменилось до сохранения гостей';end if;
 total:=jsonb_array_length(j.payload->'facts');next_cursor:=least(j.cursor+500,total);
 dup_keys:=array(select jsonb_array_elements_text(j.progress->'dupKeys'));
 for r,k in select f.value,private.crm_first_phone_key(f.value->>'contacts') from jsonb_array_elements(j.payload->'facts')with ordinality f(value,n) where f.n>j.cursor and f.n<=next_cursor order by f.n loop
  data:=r-'id';
  select * into l from private.crm_guest_links where venue_id=j.venue_id and qr_id=(r->>'id')::bigint for update;
  if not found then
   matched:=false;conflict:=null;other:=null;
   -- Один телефон у нескольких клиентов этого чтения (общий, «служебный» номер или
   -- дубль в Quick Resto) не склеивает их: отдельные гости без ключа и phone_conflict.
   if k is not null and k=any(dup_keys) then conflict:=shared_phone;
   elsif k is not null then
    select * into g from private.crm_guests where account_id=j.account_id and phone_key=k and archived_at is null for update;matched:=found;
    -- У гостя уже есть клиент в этом заведении: второй клиент с тем же номером — другой человек или общий номер.
    if matched and exists(select 1 from private.crm_guest_links x where x.account_id=j.account_id and x.guest_id=g.id and x.venue_id=j.venue_id) then matched:=false;other:=g.id;end if;
   end if;
   if matched then
    before_data:=private.crm_guest_data(g,j.venue_id);
    insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data) values(j.account_id,j.venue_id,g.id,(r->>'id')::bigint,data);
    update private.crm_guests set revision=revision+1,updated_at=now() where id=g.id returning * into g;
    insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_linked',g.revision,before_data,private.crm_guest_data(g,j.venue_id),'Quick Resto','Клиент Quick Resto с тем же телефоном');changed_n:=changed_n+1;
   else
    insert into private.crm_guests(account_id,venue_id,phone_key) values(j.account_id,j.venue_id,case when conflict is null and other is null then k end) returning * into g;
    insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data) values(j.account_id,j.venue_id,g.id,(r->>'id')::bigint,data);
    insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_created',g.revision,private.crm_guest_data(g,j.venue_id),'Quick Resto','Первое подтверждённое чтение');created_n:=created_n+1;
    if conflict is not null or other is not null then perform private.crm_guest_note_conflict(g.id,j.venue_id,other,conflict);end if;
   end if;
  elsif l.source_data is distinct from data or l.missing then
   select * into g from private.crm_guests where id=l.guest_id for update;
   before_data:=private.crm_guest_data(g,j.venue_id);
   update private.crm_guest_links set source_data=data,missing=false,updated_at=now() where venue_id=l.venue_id and qr_id=l.qr_id;
   update private.crm_guests set revision=revision+1,updated_at=now() where id=g.id returning * into g;
   -- Ключ пересчитывается только при смене контактов в источнике.
   if l.source_data->'contacts' is distinct from data->'contacts' then
    if k is not null and k=any(dup_keys) and private.crm_first_phone_key(g.local_data->>'contacts') is null then
     update private.crm_guests set phone_key=null where id=g.id and phone_key is not null;
     perform private.crm_guest_note_conflict(g.id,j.venue_id,null,shared_phone);
    else perform private.crm_guest_set_key(g.id,j.venue_id,false,true);end if;
   end if;
   insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_updated',g.revision,before_data,private.crm_guest_data(g,j.venue_id),'Quick Resto','Обновление подтверждённого источника');changed_n:=changed_n+1;
  end if;
 end loop;
 created_n:=created_n+coalesce((j.progress->>'created')::integer,0);
 if next_cursor<total then
  update private.crm_guest_jobs set cursor=next_cursor,progress=progress||jsonb_build_object('created',created_n,'changed',changed_n+coalesce((j.progress->>'changed')::integer,0),'failures',0),
   state=case when p_release then 'pending' else 'running' end,lease=case when p_release then null else lease end,claimed_at=case when p_release then null else now() end,next_retry_at=now(),updated_at=now() where id=j.id;
  return jsonb_build_object('done',false,'cursor',next_cursor,'rows',total);
 end if;
 -- Absence from a verified full source is visible, while manual archiving and
 -- local preferences remain intact. A later return clears only this marker.
 -- Тоже частями по 500: пропасть может большая часть прежней базы.
 for l in with ids as(select(f->>'id')::bigint id from jsonb_array_elements(j.payload->'facts')f)
  select x.* from private.crm_guest_links x where x.account_id=j.account_id and x.venue_id=j.venue_id and not x.missing and not exists(select 1 from ids where ids.id=x.qr_id) order by x.qr_id limit 500 for update of x loop
  select * into g from private.crm_guests where id=l.guest_id for update;
  before_data:=private.crm_guest_data(g,j.venue_id);
  update private.crm_guest_links set missing=true,updated_at=now() where venue_id=l.venue_id and qr_id=l.qr_id;
  update private.crm_guests set revision=revision+1,updated_at=now() where id=g.id returning * into g;
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_missing',g.revision,before_data,private.crm_guest_data(g,j.venue_id),'Quick Resto','Гостя нет в подтверждённом полном источнике');changed_n:=changed_n+1;marked:=marked+1;
 end loop;
 changed_n:=changed_n+coalesce((j.progress->>'changed')::integer,0);
 if marked=500 then
  update private.crm_guest_jobs set cursor=total,progress=progress||jsonb_build_object('created',created_n,'changed',changed_n,'failures',0),
   state=case when p_release then 'pending' else 'running' end,lease=case when p_release then null else lease end,claimed_at=case when p_release then null else now() end,next_retry_at=now(),updated_at=now() where id=j.id;
  return jsonb_build_object('done',false,'cursor',total,'rows',total);
 end if;
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts,groups) values(j.account_id,j.venue_id,j.payload->>'provider',(j.progress->>'version')::integer,j.progress->>'hash',j.payload->'facts',j.payload->'groups')
  on conflict(venue_id) do update set version=excluded.version,source_hash=excluded.source_hash,facts=excluded.facts,groups=excluded.groups,checked_at=now();
 insert into public.audit_logs(account_id,venue_id,action_code,entity_type,entity_id,details) values(j.account_id,j.venue_id,'crm.guest.source_updated','venue',j.venue_id,jsonb_build_object('version',(j.progress->>'version')::integer,'created',created_n,'changed',changed_n,'rows',total));
 perform private.crm_guest_notify_due(j.account_id,j.venue_id);
 update private.crm_guest_jobs set state='done',lease=null,claimed_at=null,last_error=null,cursor=0,payload='{}',progress='{}',updated_at=now() where id=j.id;
 return jsonb_build_object('done',true,'created',created_n,'changed',changed_n,'version',(j.progress->>'version')::integer,'rows',total);
end $$;
revoke all on function public.crm_guest_publish_next(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.crm_guest_publish_next(uuid,uuid,boolean) to service_role;
-- Сбой части сохранения: задание возвращается в очередь и продолжается с курсора, не
-- больше 5 повторов подряд (удачная часть обнуляет счётчик) (дальше — ошибка, следующее чтение начнётся заново). Запрос к
-- Quick Resto в этой фазе не идёт, поэтому паузу подключению аккаунта не ставим.
create or replace function public.crm_guest_fail(p_job uuid,p_lease uuid,p_message text,p_retry_seconds integer default null) returns void language plpgsql security definer set search_path='' as $$
declare j private.crm_guest_jobs;failures integer;retry boolean;begin
 select * into j from private.crm_guest_jobs where id=p_job and state='running' and lease=p_lease and claimed_at>now()-interval '2 minutes' for update;if not found then return;end if;
 failures:=case when j.phase='publish' then coalesce((j.progress->>'failures')::integer,0)+1 end;
 retry:=p_retry_seconds is not null and(j.phase<>'publish' or failures<=5);
 update private.crm_guest_jobs set state=case when retry then 'pending' else 'error' end,lease=null,claimed_at=null,last_error=left(p_message,1000),next_retry_at=now()+make_interval(secs=>greatest(30,least(900,coalesce(p_retry_seconds,60)))),
  progress=case when j.phase='publish' then progress||jsonb_build_object('failures',failures) else progress end,updated_at=now() where id=j.id;
 if p_retry_seconds is not null and j.phase<>'publish' then update public.sales_settings set provider_retry_at=greatest(coalesce(provider_retry_at,now()),now()+make_interval(secs=>greatest(30,least(900,p_retry_seconds)))) where account_id=j.account_id;end if;
end $$;

create or replace function public.crm_guest_import_legacy(p_venue uuid,p_provider text,p_actor uuid,p_rows jsonb,p_seen jsonb)returns jsonb language plpgsql security definer set search_path=''as $$
declare a uuid;owner uuid;g private.crm_guests;lk private.crm_guest_links;r jsonb;patch jsonb;before_data jsonb;after_data jsonb;actor text;created_n integer:=0;linked_n integer:=0;skipped_n integer:=0;legacy_hash text;begin
 select v.account_id,ac.owner_id into a,owner from public.venues v join public.accounts ac on ac.id=v.account_id where v.id=p_venue and v.archived_at is null for share of v;
 if a is null or p_actor is distinct from owner or p_provider is distinct from private.finance_execution_provider(a,p_venue)or not exists(select 1 from private.crm_guest_sources where venue_id=p_venue and account_id=a and provider=p_provider)then raise exception 'Не подтверждены источник и владелец переноса гостей';end if;
 if jsonb_typeof(p_rows)is distinct from 'array'or jsonb_array_length(p_rows)>10000 or octet_length(p_rows::text)>20000000 or jsonb_typeof(p_seen)is distinct from 'array'or jsonb_array_length(p_seen)>100000 then raise exception 'Проверьте состав переноса гостей';end if;
 if(select count(*)<>count(distinct input_row->>'legacyId')from jsonb_array_elements(p_rows)input_row)or(select count(input_row->>'qrId')<>count(distinct input_row->>'qrId')from jsonb_array_elements(p_rows)input_row)then raise exception 'Повторные связи гостей в переносе';end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Владелец')into actor from public.profiles where id=p_actor;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||p_venue,0));
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||a,0));
 for r in select value from jsonb_array_elements(p_rows)loop
  if jsonb_typeof(r)<>'object'or not(r?&array['legacyId','qrId','patch','legacyData','reason'])or r-array['legacyId','qrId','patch','legacyData','reason']<>'{}'or jsonb_typeof(r->'legacyId')is distinct from 'string'or length(r->>'legacyId')not between 1 and 200 or jsonb_typeof(r->'legacyData')is distinct from 'object'or jsonb_typeof(r->'reason')is distinct from 'string'or length(trim(r->>'reason'))not between 1 and 1000 or(r->'qrId'<>'null'and(jsonb_typeof(r->'qrId')<>'number'or(r->>'qrId')!~'^[1-9][0-9]{0,15}$'))then raise exception 'Проверьте строку переноса гостя';end if;
  patch:=r->'patch';perform private.crm_validate_guest_patch(patch,a,p_venue);
  if patch?|array['groupTitle','discountPercent']then raise exception 'Прежние условия не меняют действующий Quick Resto';end if;
  if patch?|array['logins','cars','faceId']then raise exception 'Проверьте строку переноса гостя';end if;
  select *into g from private.crm_guests where account_id=a and legacy_id=r->>'legacyId'for update;
  legacy_hash:=md5((r->'legacyData')::text);
  if found then
   if(r->>'qrId'is not null and not exists(select 1 from private.crm_guest_links where venue_id=p_venue and qr_id=(r->>'qrId')::bigint and guest_id=g.id))or md5(g.legacy_data::text)<>legacy_hash then raise exception 'Прежний перенос гостя отличается. Нужна отдельная сверка';end if;
   skipped_n:=skipped_n+1;continue;
  end if;
  if r->>'qrId'is not null then
   select *into lk from private.crm_guest_links where venue_id=p_venue and qr_id=(r->>'qrId')::bigint;
   if not found then raise exception 'Не подтверждена однозначная связь гостя Quick Resto';end if;
   select *into g from private.crm_guests where id=lk.guest_id for update;
   if g.legacy_id is not null then raise exception 'Не подтверждена однозначная связь гостя Quick Resto';end if;
   before_data:=private.crm_guest_data(g,p_venue);
   update private.crm_guests set legacy_id=r->>'legacyId',legacy_data=r->'legacyData',local_data=patch||local_data,revision=revision+1,updated_at=now()where id=g.id returning *into g;linked_n:=linked_n+1;
  else
   if trim(coalesce(patch->>'name',''))=''then raise exception 'Не указано имя прежнего гостя';end if;
   before_data:=null;insert into private.crm_guests(account_id,venue_id,legacy_id,legacy_data,local_data,created_by)values(a,p_venue,r->>'legacyId',r->'legacyData',patch,p_actor)returning *into g;created_n:=created_n+1;
  end if;
  -- A legacy birthday must be valid as a whole, including partial-year rules.
  after_data:=private.crm_guest_data(g,p_venue);
  if(after_data->>'day'is null)is distinct from(after_data->>'month'is null)then raise exception 'Неполная дата рождения в прежней карточке';end if;
  if after_data->>'day'is not null then perform make_date(coalesce((after_data->>'year')::integer,2000),(after_data->>'month')::integer,(after_data->>'day')::integer);end if;
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason)values(g.id,a,p_venue,'legacy_imported',g.revision,before_data,after_data,p_actor,coalesce(actor,'Владелец'),r->>'reason');
  perform private.crm_guest_set_key(g.id,p_venue,false,true);
 end loop;
 for r in select value from jsonb_array_elements(p_seen)loop
  if jsonb_typeof(r)<>'object'or(r->>'guestId')!~'^[1-9][0-9]{0,15}$'or r-array['guestId','joinedAt']<>'{}'then raise exception 'Некорректная история Silver';end if;
  insert into private.crm_guest_seen_groups(account_id,venue_id,provider,group_id,qr_id,first_seen_at,origin)values(a,p_venue,p_provider,4,(r->>'guestId')::bigint,coalesce((r->>'joinedAt')::timestamptz,now()),'n8n')on conflict do nothing;
 end loop;
 if created_n+linked_n>0 then insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)values(a,p_venue,p_actor,'crm.guest.legacy_imported','venue',p_venue,jsonb_build_object('created',created_n,'linked',linked_n,'source','Glide'));end if;
 return jsonb_build_object('created',created_n,'linked',linked_n,'skipped',skipped_n);
end $$;

-- Уведомления остаются по заведению: гости заведения — живая ссылка Quick Resto
-- в нём или карточка, заведённая в нём без ссылки на него.
create or replace function private.crm_guest_notify_due(a uuid,v uuid)returns integer language plpgsql security definer set search_path='' as $$
declare rule private.crm_guest_rules;source private.crm_guest_sources;g private.crm_guests;rec record;data jsonb;tz text;today date;target date;scheduled timestamptz;since timestamptz;k text;lead integer;key text;n integer:=0;begin
 select *into rule from private.crm_guest_rules where account_id=a and venue_id=v order by version desc limit 1;if not found then return 0;end if;
 select *into source from private.crm_guest_sources where account_id=a and venue_id=v;if not found or source.checked_at<now()-interval '48 hours'then return 0;end if;
 select timezone into tz from public.sales_settings where account_id=a and venue_id=v;today:=(now()at time zone tz)::date;
 foreach k in array array['birthdayToday','birthdayUpcoming']loop
  if not(rule.config->>k)::boolean then continue;end if;
  scheduled:=(today+make_time((rule.config->>'birthdayHour')::integer,(rule.config->>'birthdayMinute')::integer,0))at time zone tz;
  since:=private.crm_guest_notice_since(v,k);if scheduled>now()or since is null or scheduled<since then continue;end if;
  lead:=case when k='birthdayToday'then 0 else(rule.config->>'leadDays')::integer end;target:=today+lead;
  for g in select gg.* from private.crm_guests gg where gg.account_id=a and gg.archived_at is null and(exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=gg.id and l.venue_id=v and not l.missing)or(gg.venue_id=v and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=gg.id and l.venue_id=v)))loop
   data:=private.crm_guest_data(g,v);
   if(data->>'day')::integer is distinct from extract(day from target)::integer or(data->>'month')::integer is distinct from extract(month from target)::integer then continue;end if;
   key:=case when k='birthdayToday'then 'birthday:'else 'birthday_upcoming:'end||source.provider||':'||g.id||':'||extract(year from target)::integer;
   if private.crm_emit_guest_event(a,v,g.id,case when k='birthdayToday'then 'birthday'else 'birthday_upcoming'end,key,case when k='birthdayToday'then 'День рождения гостя'else 'Скоро день рождения гостя'end,(data->>'name')||case when lead=0 then ' — сегодня.'else ' — '||to_char(target,'DD.MM')||' (через '||lead||' дн.).'end,jsonb_build_object('date',target,'guestId',g.id,'ruleVersion',rule.version))then n:=n+1;end if;
  end loop;
 end loop;
 if(rule.config->>'groupTransitions')::boolean then
  scheduled:=(today+make_time((rule.config->>'groupHour')::integer,(rule.config->>'groupMinute')::integer,0))at time zone tz;
  since:=private.crm_guest_notice_since(v,'groupTransitions',rule.config->>'groupId');
  if scheduled<=now()and since is not null and scheduled>=since then
   for rec in select l.guest_id,l.qr_id,l.source_data from private.crm_guest_links l join private.crm_guests gg on gg.id=l.guest_id where l.account_id=a and l.venue_id=v and not l.missing and gg.archived_at is null and l.source_data->>'groupId'=rule.config->>'groupId' order by l.qr_id loop
    insert into private.crm_guest_seen_groups(account_id,venue_id,provider,group_id,qr_id,origin)values(a,v,source.provider,(rule.config->>'groupId')::bigint,rec.qr_id,'notification')on conflict do nothing;
    if not found then continue;end if;
    select *into g from private.crm_guests where id=rec.guest_id;
    if private.crm_emit_guest_event(a,v,g.id,'group','group:'||source.provider||':'||(rule.config->>'groupId')||':'||rec.qr_id,'Новый гость в группе '||coalesce(rec.source_data->>'groupTitle',''),coalesce(private.crm_guest_data(g,v)->>'name','Гость'),jsonb_build_object('guestId',g.id,'groupId',(rule.config->>'groupId')::bigint,'ruleVersion',rule.version))then n:=n+1;end if;
   end loop;
  end if;
 end if;return n;
end $$;

create or replace function public.crm_guest_save_rules(p_venue uuid,p_version integer,p_config jsonb,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);old private.crm_guest_rules;source private.crm_guest_sources;actor text;rid uuid;k text;begin
 if not public.is_account_owner(a) then raise exception 'Правила гостей изменяет владелец';end if;
 if p_config is null or jsonb_typeof(p_config)<>'object' or not(p_config?&array['autoRead','intervalMinutes','birthdayToday','birthdayUpcoming','leadDays','groupTransitions','groupId','birthdayHour','birthdayMinute','groupHour','groupMinute']) or p_config-array['autoRead','intervalMinutes','birthdayToday','birthdayUpcoming','leadDays','groupTransitions','groupId','birthdayHour','birthdayMinute','groupHour','groupMinute']<>'{}' or p_reason is null or length(trim(p_reason))not between 1 and 1000 then raise exception 'Проверьте правила гостей и основание';end if;
 foreach k in array array['autoRead','birthdayToday','birthdayUpcoming','groupTransitions']loop if jsonb_typeof(p_config->k)is distinct from 'boolean'then raise exception 'Проверьте включение правил гостей';end if;end loop;
 foreach k in array array['intervalMinutes','leadDays','groupId','birthdayHour','birthdayMinute','groupHour','groupMinute']loop if jsonb_typeof(p_config->k)is distinct from 'number'or(p_config->>k)!~'^\d+$'then raise exception 'Проверьте параметры правил гостей';end if;end loop;
 if(p_config->>'intervalMinutes')::integer not between 15 and 1440 or(p_config->>'leadDays')::integer not between 1 and 60 or(p_config->>'groupId')::bigint<1 or(p_config->>'birthdayHour')::integer not between 0 and 23 or(p_config->>'groupHour')::integer not between 0 and 23 or(p_config->>'birthdayMinute')::integer not between 0 and 59 or(p_config->>'groupMinute')::integer not between 0 and 59 then raise exception 'Проверьте интервал, время и группу гостей';end if;
 if not(p_config->>'autoRead')::boolean and((p_config->>'birthdayToday')::boolean or(p_config->>'birthdayUpcoming')::boolean or(p_config->>'groupTransitions')::boolean)then raise exception 'Для уведомлений включите обновление источника';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-rules:'||p_venue,0));
 select * into old from private.crm_guest_rules where venue_id=p_venue order by version desc limit 1;
 if old.config=p_config and old.reason=trim(p_reason) and old.actor_id=auth.uid()then return old.id;end if;
 if p_version is distinct from coalesce(old.version,0)then raise exception 'Правила изменились. Обновите страницу';end if;
 select * into source from private.crm_guest_sources where venue_id=p_venue and account_id=a;
 if(p_config->>'groupTransitions')::boolean and not exists(select 1 from jsonb_array_elements(coalesce(source.groups,'[]'))g where g->>'id'=p_config->>'groupId')then raise exception 'Выберите группу из проверенного Quick Resto';end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь')into actor from public.profiles where id=auth.uid();
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_id,actor_name)values(a,p_venue,coalesce(old.version,0)+1,p_config,trim(p_reason),auth.uid(),coalesce(actor,'Пользователь'))returning id into rid;
 -- Activating/changing a target establishes a baseline, never an archive blast.
 if(p_config->>'groupTransitions')::boolean and(not coalesce((old.config->>'groupTransitions')::boolean,false)or old.config->>'groupId'is distinct from p_config->>'groupId')then
  insert into private.crm_guest_seen_groups(account_id,venue_id,provider,group_id,qr_id,origin)
   select a,p_venue,source.provider,(p_config->>'groupId')::bigint,l.qr_id,'activation'from private.crm_guest_links l where l.account_id=a and l.venue_id=p_venue and l.source_data->>'groupId'=p_config->>'groupId' and not l.missing on conflict do nothing;
 end if;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)values(a,p_venue,auth.uid(),'crm.guest.rules_saved','venue',p_venue,jsonb_build_object('version',coalesce(old.version,0)+1,'reason',trim(p_reason)));
 return rid;
end $$;

-- Фото гостя видно из любого заведения аккаунта (папка заведения в пути больше не
-- ограничивает чтение); новые загрузки — в общую папку аккаунта <аккаунт>/guests/.
alter policy crm_guest_photo_read on storage.objects using(bucket_id='crm-guest-photos' and (storage.foldername(name))[1]=(select public.get_active_account_id())::text and(select public.has_permission('crm.view_guests')));
alter policy crm_guest_photo_insert on storage.objects with check(bucket_id='crm-guest-photos' and (storage.foldername(name))[1]=(select public.get_active_account_id())::text and (storage.foldername(name))[2]='guests' and(select public.has_permission('crm.view_guests')) and(select public.has_permission('crm.view_guest_details')) and(select public.has_permission('crm.manage_guests')));

-- 6. Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_search(uuid,text)','public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean)','public.crm_guest_detail(uuid,uuid,bigint)','public.crm_guest_command(uuid,text,uuid,integer,uuid,jsonb,text)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['public.crm_guest_publish(uuid,uuid,jsonb,text,jsonb,jsonb)','public.crm_guest_publish_next(uuid,uuid,boolean)','public.crm_guest_fail(uuid,uuid,text,integer)','public.crm_guest_import_legacy(uuid,text,uuid,jsonb,jsonb)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_phone_key(text)','private.crm_first_phone_key(text)','private.crm_guest_data(private.crm_guests,uuid)','private.crm_guest_projection(private.crm_guests,uuid,boolean)','private.crm_guest_phone_of(uuid)','private.crm_guest_name(private.crm_guests,uuid)','private.crm_guest_set_key(uuid,uuid,boolean,boolean)','private.crm_guest_note_conflict(uuid,uuid,uuid,text)','private.crm_guest_phone_lock(uuid,text)','private.crm_guest_access(uuid,text[])',
  'private.crm_guest_source(private.crm_guests,uuid)','private.crm_hall_clock(uuid)','private.crm_business_date(timestamp with time zone,text,integer)','private.crm_venue_today(uuid)','public.crm_guest_find_or_create(uuid,text,text,text,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
 -- Политики фото, которые меняет миграция, остаются только для authenticated.
 if exists(select 1 from pg_policies where schemaname='storage' and tablename='objects' and policyname in('crm_guest_photo_read','crm_guest_photo_insert') and roles<>'{authenticated}'::name[])
  or(select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname in('crm_guest_photo_read','crm_guest_photo_insert'))<>2 then
  raise exception 'Политики фото гостей должны быть только для authenticated';end if;
 if has_table_privilege('anon','private.crm_guest_links','select') or has_table_privilege('authenticated','private.crm_guest_links','select') or has_table_privilege('service_role','private.crm_guest_links','select') then raise exception 'Ссылки гостей на Quick Resto доступны снаружи';end if;
end $$;
commit;
