begin;
-- Правятся две функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- «Резервы»: любимые столы одним правилом и сведения о госте в новом резерве (миграция 498).
--
-- Что было не так: «любимые столы» считались двумя правилами. Панель резерва, поиск гостя и
-- список столов брали их только из резервов за всё время (432), а портрет гостя и подсказка
-- «Любимый стол» — из чеков и резервов за окно (493). Гость, который ходил без резервов, в
-- новом резерве оставался без любимых столов. И поиск гостя не отдавал заметку команды и
-- анкету, поэтому после выбора гостя их не было видно.
--
-- Что делает:
-- 1. private.crm_guest_fav_tables — те же источники и окно, что столы портрета (493): чеки
--    Quick Resto гостя и резервы seated/finished по рабочим дням; стол чека — по номеру стола
--    Quick Resto (не архивный — первым), стол, освобождённый пересадкой, не считается; окно —
--    6 месяцев, если в нём 3 дня и больше, иначе 12. Дальше — только действующие столы с
--    двумя визитами и больше, до трёх, чаще — первыми, при равенстве — по номеру. Сигнатура
--    прежняя: crm_hall_day и crm_guest_search не меняют вызов.
-- 2. public.crm_guest_search отдаёт note и prefs, как crm_hall_day, — только с правом
--    crm.view_guest_details. Тело — из 432 (позже функция не менялась ни в main, ни в
--    открытых PR).
-- Выжимка портрета (brief.table) остаётся в базе, но экран «Резервов» её стол больше не
-- показывает: любимые столы он берёт только из favTables.
--
-- Новые зависимости crm_guest_fav_tables (чеки, гости) выполняются от имени владельца
-- вызывающих security definer функций — миграция проверяет его права и иначе падает.
-- Накат на прод: от supabase_admin, без psql -1 (свои begin/commit), затем строка в реестр:
--   insert into supabase_migrations.schema_migrations(version,name) values('498','guest_fav_tables_one_rule');
-- Порядок: сначала миграция, потом приложение (старое приложение лишние поля не читает).

create or replace function private.crm_guest_fav_tables(p_account uuid,p_venue uuid,p_guests uuid[]) returns table(guest_id uuid,ids jsonb)
language sql stable set search_path='' as $$
 with
 clk as (
  select c.tz,c.day_start ds,private.crm_business_date(now(),c.tz,c.day_start) today from private.crm_hall_clock(p_venue) c
 ),
 who as (
  select unnest(p_guests) id
  union
  select g.id from private.crm_guests g where g.account_id=p_account and g.merged_into=any(p_guests)
 ),
 -- Раньше года окно не заходит — старую историю не читаем.
 qt as (
  select distinct on(t.quickresto_table_id) t.quickresto_table_id qid,t.id
  from public.venue_tables t
  where t.account_id=p_account and t.venue_id=p_venue and t.quickresto_table_id is not null
  order by t.quickresto_table_id,t.archived_at nulls first,t.updated_at desc
 ),
 -- Столы по дням: из чеков (без стола в схеме — тоже визит за столом, он входит в окно) и резервов.
 tday as (
  select o.guest_id,c.business_date d,q.id table_id,coalesce(q.id::text,'qr:'||lower(c.table_title)) k
  from private.crm_guest_check_owner(p_account,p_venue,p_guests) o
  join private.crm_guest_checks c on c.venue_id=p_venue and c.order_id=o.order_id
   and c.business_date>(select (k.today-interval '1 year')::date from clk k)
  left join qt q on q.qid=c.qr_table_id
  where q.id is not null or c.table_title is not null
  union
  select coalesce(g.merged_into,g.id),r.business_date,rt.table_id,rt.table_id::text
  from public.reservations r
  join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
  join public.reservation_tables rt on rt.account_id=r.account_id and rt.reservation_id=r.id and rt.released_at is null
  where r.account_id=p_account and r.venue_id=p_venue and r.guest_id in(select w.id from who w)
   and r.state in('seated','finished') and not r.voided
   and r.business_date>(select (k.today-interval '1 year')::date from clk k)
 ),
 win as (
  select y.guest_id,case when count(distinct y.d) filter(where y.d>(k.today-interval '6 months')::date)>=3
    then (k.today-interval '6 months')::date else (k.today-interval '1 year')::date end f
  from tday y cross join clk k group by y.guest_id,k.today
 ),
 ranked as (
  select x.guest_id,t.id,row_number() over(partition by x.guest_id order by count(distinct x.d) desc,t.code,t.id) rn
  from tday x join win w on w.guest_id=x.guest_id and x.d>w.f
  join public.venue_tables t on t.id=x.table_id and t.account_id=p_account and t.venue_id=p_venue and t.archived_at is null
  group by x.guest_id,t.id,t.code
  having count(distinct x.d)>=2
 )
 -- Визиты объединённой карточки считаются у оставшегося гостя; по id самой объединённой
 -- ничего не отдаётся (экраны её не называют: резервы переносит объединение).
 select r.guest_id,jsonb_agg(r.id order by r.rn) from ranked r
 where r.rn<=3 and r.guest_id=any(p_guests) group by r.guest_id
$$;
revoke all on function private.crm_guest_fav_tables(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;

create or replace function public.crm_guest_search(p_venue uuid,p_query text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_access(p_venue,array['crm.view_guests','crm.view_reservations','crm.manage_reservations']);q text:=lower(trim(coalesce(p_query,'')));d text;lq text;exact text;gid uuid;today date;details boolean:=public.has_permission('crm.view_guest_details');rows jsonb;pre uuid[];begin
 if length(q)>120 then raise exception 'Слишком длинный запрос';end if;
 if q='' then return '[]';end if;
 d:=regexp_replace(q,'[^0-9]','','g');lq:=ltrim(q,'@');exact:=private.crm_phone_key(q);
 if q~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then gid:=q::uuid;end if;
 -- «Сегодня» — рабочая дата заведения, как в crm_hall_day.
 today:=private.crm_venue_today(p_venue);
 -- Сначала дешёвый отбор по полям гостя и имени в любой ссылке Quick Resto — с запасом;
 -- данные гостя (представляющая ссылка + свои поля) собираются только для отобранных,
 -- а точное условие ниже проверяет уже их.
 if gid is not null then pre:=array[gid];
 else
  select coalesce(array_agg(g.id),'{}') into pre from private.crm_guests g where g.account_id=a and g.archived_at is null and(
   position(q in lower(coalesce(g.local_data->>'name','')))>0
   or g.id in(select l.guest_id from private.crm_guest_links l where l.account_id=a and position(q in lower(coalesce(l.source_data->>'name','')))>0)
   or(details and length(d)>=2 and g.phone_key is not null and(position(d in g.phone_key)>0 or(d~'^[78]' and length(d) between 4 and 11 and left(g.phone_key,length(d)-1)=substr(d,2))))
   or(not details and exact is not null and g.phone_key=exact)
   or(lq<>'' and exists(select 1 from jsonb_array_elements(g.logins)e where position(lq in lower(ltrim(e->>'value','@')))>0)));
 end if;
 with c as(
  select g.id,g.phone_key,g.face_id,g.logins,g.cars,g.rules_ack_at,private.crm_guest_source(g,p_venue)||g.local_data data from private.crm_guests g
  where g.account_id=a and g.archived_at is null and g.id=any(pre)
 ),m as(
  select *,case when id=gid or(exact is not null and phone_key=exact) then 0 when left(lower(coalesce(data->>'name','')),length(q))=q then 1 else 2 end rank from c
  where case when gid is not null then id=gid else position(q in lower(coalesce(data->>'name','')))>0
   -- Без права на подробности — только полный номер или логин целиком: по частям
   -- цифр и логина иначе можно перебрать телефоны гостей.
   or(details and length(d)>=2 and phone_key is not null and(position(d in phone_key)>0 or(d~'^[78]' and length(d) between 4 and 11 and left(phone_key,length(d)-1)=substr(d,2))))
   or(not details and exact is not null and phone_key=exact)
   or(details and length(lq)>=2 and exists(select 1 from jsonb_array_elements(c.logins)e where position(lq in lower(ltrim(e->>'value','@')))>0))
   or(not details and lq<>'' and exists(select 1 from jsonb_array_elements(c.logins)e where lower(ltrim(e->>'value','@'))=lq)) end
  order by rank,lower(data->>'name'),id limit 6
 ),st as(select * from private.crm_guest_stats_many(a,array(select id from m)))
 select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.data->>'name','phone',case when details and m.phone_key is not null then '+7'||m.phone_key end,'group',m.data->>'groupTitle','discount',m.data->'discountPercent',
  'flags',jsonb_build_object('regular',coalesce((m.data->>'regular')::boolean,false),'faceId',m.face_id,'birthdayToday',coalesce((m.data->>'day')::integer=extract(day from today)::integer and(m.data->>'month')::integer=extract(month from today)::integer,false)),
  'stats',coalesce(st.stats,'{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'::jsonb),
  'note',case when details then nullif(trim(m.data->>'note'),'') end,
  -- Анкета по группам — те же метки «Что важно знать», что в дне «Резервов».
  'prefs',case when details then(select coalesce(jsonb_agg(jsonb_build_object('kind',q.k,'values',q.vals) order by q.src),'[]') from(
    select p.src,p.k,jsonb_agg(trim(p.v) order by p.o) vals from(
     select 1 src,'personality' k,e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(m.data->'personality')='array' then m.data->'personality' else '[]' end)with ordinality e(v,o)
     union all select 2,'hobbies',e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(m.data->'hobbies')='array' then m.data->'hobbies' else '[]' end)with ordinality e(v,o)
     union all select 3,'alcohol',1,m.data->>'alcohol' union all select 4,'mobility',1,m.data->>'mobility')p
    where nullif(trim(p.v),'') is not null group by p.src,p.k)q) else '[]' end,
  'hasPhone',m.phone_key is not null,'rulesAckAt',m.rules_ack_at,'cars',case when details then to_jsonb(m.cars) else '[]'::jsonb end,
  'favTables',coalesce(fv.ids,'[]'::jsonb))
  order by m.rank,lower(m.data->>'name'),m.id),'[]') into rows from m left join st on st.guest_id=m.id
  left join private.crm_guest_fav_tables(a,p_venue,array(select id from m))fv on fv.guest_id=m.id;
 return rows;
end $$;

revoke all on function public.crm_guest_search(uuid,text) from public,anon,service_role;
grant execute on function public.crm_guest_search(uuid,text) to authenticated;

do $$
declare o record;f text;t text;begin
 for o in select distinct r.rolname from pg_proc p join pg_roles r on r.oid=p.proowner
  where p.oid in('public.crm_hall_day(uuid,date)'::regprocedure,'public.crm_hall_period(uuid,date,date)'::regprocedure,
   'public.crm_guest_search(uuid,text)'::regprocedure) and not r.rolsuper loop
  foreach f in array array['private.crm_guest_fav_tables(uuid,uuid,uuid[])','private.crm_guest_check_owner(uuid,uuid,uuid[])',
   'private.crm_hall_clock(uuid)','private.crm_business_date(timestamptz,text,integer)'] loop
   if not has_function_privilege(o.rolname,f,'execute') then
    raise exception 'Миграция 498: у % нет права на % — alter function … owner to supabase_admin',o.rolname,f;end if;
  end loop;
  foreach t in array array['private.crm_guest_checks','private.crm_guests','public.reservations','public.reservation_tables','public.venue_tables'] loop
   if not has_table_privilege(o.rolname,t,'select') then
    raise exception 'Миграция 498: у % нет права читать %',o.rolname,t;end if;
  end loop;
 end loop;
 if has_function_privilege('authenticated','private.crm_guest_fav_tables(uuid,uuid,uuid[])','execute')
  or has_function_privilege('anon','public.crm_guest_search(uuid,text)','execute')
  or has_function_privilege('service_role','public.crm_guest_search(uuid,text)','execute')
  or not has_function_privilege('authenticated','public.crm_guest_search(uuid,text)','execute') then
  raise exception 'Миграция 498: права функций выданы неверно';
 end if;
end $$;
commit;
