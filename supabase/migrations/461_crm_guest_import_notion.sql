begin;
-- Гости: перенос базы гостей из Notion (заведение CHILLING). Скрипт переноса читает
-- выгрузку Notion, сопоставляет страницы с гостями базы (снимок ниже) и шлёт пакеты
-- строк сервисным ключом от имени владельца аккаунта. Только для сервиса: у anon и
-- authenticated права нет.
--
-- 1. crm_guest_import_snapshot — живые гости аккаунта с ключом телефона, именем и признаком
--    фото: по ним скрипт находит, к какой карточке относится страница Notion.
-- 2. crm_guest_import_notion — пакет до 1000 строк. Страница, уже перенесённая
--    (crm_guest_origins, source='notion'), пропускается — повтор пакета безопасен; если
--    перенесена только часть страниц строки (дубли страницы в Notion), недостающие
--    привязываются к той же карточке со своими свойствами и новыми заметками. Строка
--    с guestId дополняет карточку по правилу склейки (crm_guest_merge_data, 458) так же,
--    как слияние: имя, контакты и дата рождения из Quick Resto не перекрываются; без
--    guestId — новый гость заведения. Заметки Notion — заметки без автора. Затем знакомые
--    и пары на разбор дублей по страницам Notion, и пары по совпадению телефона (460) —
--    в той же транзакции. Журнал — одна строка на пакет.
-- 3. Заполнение пар по телефону — по одному аккаунту (crm_guest_dup_seed_account):
--    перенос держит блокировку телефонов своего аккаунта и не ждёт чужие.
-- 4. Кальянные предпочтения из Notion (crm_guest_notion_prefs) — в карточке гостя
--    (crm_guest_detail пересоздаётся из 459) с правом на подробности, только чтение.

-- 1. Пары по совпадению телефона в одном аккаунте (тело — из 460, crm_guest_dup_seed_phones).
-- Под исключительной блокировкой телефонов аккаунта; повторная в той же транзакции не ждёт.
-- Номер больше чем у 10 живых гостей аккаунта — заглушка, пар по нему нет (как в 460).
create function private.crm_guest_dup_seed_account(acc uuid) returns integer language plpgsql set search_path='' as $$
declare n integer;crowded_max constant integer:=10;begin
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||acc,0));
 with eff as(
  select g.id,g.phone_key,coalesce(g.phone_key,private.crm_guest_phone_of(g.id)) k
  from private.crm_guests g where g.account_id=acc and g.archived_at is null
 ),crowded as(select k from eff where k is not null group by k having count(*)>crowded_max)
 insert into private.crm_guest_dup_reviews(account_id,guest_a,guest_b,source)
 select acc,least(g.id,o.id),greatest(g.id,o.id),'phone_conflict'
 from eff g join eff o on o.phone_key=g.k and o.id<>g.id
 where g.phone_key is null and g.k is not null and not exists(select 1 from crowded c where c.k=g.k)
 on conflict do nothing;
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function private.crm_guest_dup_seed_account(uuid) from public,anon,authenticated,service_role;
create or replace function private.crm_guest_dup_seed_phones() returns integer language plpgsql set search_path='' as $$
declare acc uuid;total integer:=0;begin
 for acc in select distinct account_id from private.crm_guests where phone_key is null and archived_at is null order by account_id loop
  total:=total+private.crm_guest_dup_seed_account(acc);
 end loop;
 return total;
end $$;
revoke all on function private.crm_guest_dup_seed_phones() from public,anon,authenticated,service_role;

-- 2. Дата из Notion (ISO с поясом) или null, если строка не дата: без исключения и без
-- английского текста Postgres, как у «2021-02-30T00:00Z».
-- Проверки — по шагам: make_date вызывается, только когда год и месяц уже проверены.
create function private.crm_iso_ts(t text) returns timestamptz language plpgsql stable set search_path='' as $$
declare m text[];begin
 m:=regexp_match(t,'^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-](\d{2})(?::?(\d{2}))?)$');
 if m is null then return null;end if;
 if m[1]::integer not between 1900 and 2100 or m[2]::integer not between 1 and 12 or m[3]::integer<1
  or m[4]::integer>23 or m[5]::integer>59 or coalesce(m[6]::integer,0)>59 or coalesce(m[8]::integer,0)>14 or coalesce(m[9]::integer,0)>59 then return null;end if;
 if m[3]::integer>extract(day from make_date(m[1]::integer,m[2]::integer,1)+interval '1 month'-interval '1 day') then return null;end if;
 return t::timestamptz;
end $$;
revoke all on function private.crm_iso_ts(text) from public,anon,authenticated,service_role;

-- 3. Снимок гостей для сопоставления: [{id, name, phoneKey, hasPhoto}]. Ключ — записанный или
-- первый номер в контактах (у гостя, чей номер совпал с другим, ключ снят). hasPhoto — у
-- карточки уже есть фото (пустота — как у склейки, 458): скрипт тогда не загружает фото из
-- Notion, склейка его всё равно не возьмёт.
create function public.crm_guest_import_snapshot(p_venue uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;begin
 select account_id into a from public.venues where id=p_venue and archived_at is null;
 if a is null then raise exception 'Заведение недоступно';end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'phoneKey',s.k,'hasPhoto',s.photo) order by s.id),'[]')
  from(select g.id,private.crm_guest_name(g,p_venue) name,coalesce(g.phone_key,private.crm_guest_phone_of(g.id)) k,
    not private.crm_json_blank(private.crm_guest_data(g,p_venue)->'photoPath') photo
   from private.crm_guests g where g.account_id=a and g.archived_at is null)s where s.k is not null);
end $$;
revoke all on function public.crm_guest_import_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.crm_guest_import_snapshot(uuid) to service_role;

-- 4. Пакет переноса. Строка:
--  {notionIds: [id страницы и её дублей в Notion, 1..20], createdAt, updatedAt (ISO, дата
--   первой страницы), guestId: гость базы или null, patch: анкета (без группы, скидки,
--   логинов, машин и Face ID), cars: [номера], faceId: true/false/null,
--   notes: [{body, createdAt}] до 50, legacyData: свойства страницы Notion}.
-- p_friends: [{a, b}] — id страниц Notion; p_reviews: [{notionId, otherNotionId | guestId}].
-- Неизвестная страница или гость в знакомых и парах — пропуск (строка могла не перенестись).
-- Даты — не позже завтрашнего дня. phoneConflicts — новые пары по телефону с гостями пакета.
create function public.crm_guest_import_notion(p_venue uuid,p_actor uuid,p_rows jsonb,p_friends jsonb,p_reviews jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid;owner uuid;actor text;r jsonb;patch jsonb;dups jsonb;g private.crm_guests;gid uuid;before_data jsonb;after_data jsonb;eff jsonb;merged jsonb;lpatch jsonb;fld text;
 new_cars text[];car text;ids text[];missing text[];found_guests uuid[];touched uuid[]:='{}';phones_before integer;partial_n integer:=0;last_day integer;created_n integer:=0;enriched_n integer:=0;skipped_n integer:=0;notes_n integer:=0;friends_n integer:=0;reviews_n integer:=0;phones_n integer;n integer;res jsonb;
 uuid_re constant text:='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
 row_keys constant text[]:=array['notionIds','createdAt','updatedAt','guestId','patch','cars','faceId','notes','legacyData'];
 -- Группа и скидка — свои у каждого заведения (связь Quick Resto), в анкету не склеиваются.
 per_venue constant text[]:=array['groupId','groupTitle','discountPercent','issues','sourceMissing'];
 birth constant text[]:=array['day','month','year'];begin
 select v.account_id,ac.owner_id into a,owner from public.venues v join public.accounts ac on ac.id=v.account_id where v.id=p_venue and v.archived_at is null for share of v;
 if a is null or p_actor is null or p_actor is distinct from owner then raise exception 'Не подтверждены заведение и владелец переноса гостей';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>1000 or jsonb_typeof(p_friends) is distinct from 'array' or jsonb_array_length(p_friends)>20000
  or jsonb_typeof(p_reviews) is distinct from 'array' or jsonb_array_length(p_reviews)>20000 or octet_length(p_rows::text)+octet_length(p_friends::text)+octet_length(p_reviews::text)>20000000 then
  raise exception 'Проверьте состав переноса гостей';
 end if;
 -- Строка — объект ровно с нужными ключами (CASE: вычитание ключей из не-объекта — ошибка).
 if exists(select 1 from jsonb_array_elements(p_rows)x where case when jsonb_typeof(x)<>'object' then true else not(x?&row_keys) or x-row_keys<>'{}'
   or jsonb_typeof(x->'notionIds') is distinct from 'array' or jsonb_typeof(x->'patch') is distinct from 'object' or jsonb_typeof(x->'cars') is distinct from 'array'
   or jsonb_typeof(x->'notes') is distinct from 'array' or jsonb_typeof(x->'legacyData') is distinct from 'object' end) then
  raise exception 'Проверьте строку переноса гостя';
 end if;
 if(select count(i)<>count(distinct i) from jsonb_array_elements(p_rows)x cross join jsonb_array_elements_text(x->'notionIds')i) then raise exception 'Повторные страницы Notion в переносе';end if;
 if exists(select 1 from jsonb_array_elements(p_friends)x where case when jsonb_typeof(x)<>'object' then true else not(x?&array['a','b']) or x-array['a','b']<>'{}'
   or jsonb_typeof(x->'a') is distinct from 'string' or jsonb_typeof(x->'b') is distinct from 'string' end)
  or exists(select 1 from jsonb_array_elements(p_reviews)x where case when jsonb_typeof(x)<>'object' then true else not(x?'notionId') or x-array['notionId','otherNotionId','guestId']<>'{}'
   or jsonb_typeof(x->'notionId') is distinct from 'string' or (x?'otherNotionId')=(x?'guestId')
   or(x?'otherNotionId' and jsonb_typeof(x->'otherNotionId') is distinct from 'string') or(x?'guestId' and(jsonb_typeof(x->'guestId') is distinct from 'string' or (x->>'guestId')!~uuid_re)) end) then
  raise exception 'Проверьте пары переноса гостей';
 end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Владелец') into actor from public.profiles where id=p_actor;
 -- Блокировки — как у переноса из Glide (crm_guest_import_legacy, 431): чтение Quick Resto
 -- заведения, затем исключительная на телефоны аккаунта (её же берёт заполнение пар ниже).
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||p_venue,0));
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||a,0));

 for r in select value from jsonb_array_elements(p_rows) loop
  ids:=array(select jsonb_array_elements_text(r->'notionIds'));
  if cardinality(ids) not between 1 and 20 or exists(select 1 from jsonb_array_elements(r->'notionIds')e where jsonb_typeof(e)<>'string' or length(e#>>'{}') not between 1 and 200)
   or jsonb_typeof(r->'createdAt') is distinct from 'string' or coalesce(private.crm_iso_ts(r->>'createdAt')>now()+interval '1 day',true)
   or jsonb_typeof(r->'updatedAt') is distinct from 'string' or coalesce(private.crm_iso_ts(r->>'updatedAt')>now()+interval '1 day',true)
   or(r->'guestId'<>'null' and(jsonb_typeof(r->'guestId')<>'string' or (r->>'guestId')!~uuid_re))
   or(r->'faceId'<>'null' and jsonb_typeof(r->'faceId')<>'boolean')
   or jsonb_array_length(r->'notes')>50 or exists(select 1 from jsonb_array_elements(r->'notes')e where case when jsonb_typeof(e)<>'object' then true else not(e?&array['body','createdAt']) or e-array['body','createdAt']<>'{}'
    or jsonb_typeof(e->'body') is distinct from 'string' or length(trim(e->>'body')) not between 1 and 1000 or jsonb_typeof(e->'createdAt') is distinct from 'string' or coalesce(private.crm_iso_ts(e->>'createdAt')>now()+interval '1 day',true) end) then
   raise exception 'Проверьте строку переноса гостя';
  end if;
  patch:=r->'patch';
  if patch?|array['groupTitle','discountPercent','logins','cars','faceId'] then raise exception 'Проверьте строку переноса гостя';end if;
  perform private.crm_validate_guest_patch(patch,a,p_venue);
  -- Машины проверяются тем же правилом, что в карточке.
  perform private.crm_validate_guest_patch(jsonb_build_object('cars',r->'cars'),a,p_venue);
  -- Уже перенесённые страницы строки: все — пропуск; часть — недостающие привязываются к той
  -- же карточке (иначе их знакомые и пары потеряются) со своими свойствами и заметками,
  -- анкета не трогается; разные карточки — отказ.
  select array_agg(distinct guest_id) into found_guests from private.crm_guest_origins where account_id=a and source='notion' and external_id=any(ids);
  if cardinality(found_guests)>1 then raise exception 'Страницы Notion уже перенесены в разные карточки';end if;
  if cardinality(found_guests)=1 then
   missing:=array(select i from unnest(ids)i where not exists(select 1 from private.crm_guest_origins o where o.account_id=a and o.source='notion' and o.external_id=i));
   if cardinality(missing)=0 then skipped_n:=skipped_n+1;continue;end if;
   -- Свойства — как при полном переносе, но только новых страниц: первая страница строки
   -- несёт legacyData со свойствами дублей среди новых; новый дубль при уже перенесённой
   -- первой — свои свойства из legacyData.duplicates.
   dups:=case when jsonb_typeof(r->'legacyData'->'duplicates')='array' then r->'legacyData'->'duplicates' else '[]' end;
   insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at,data)
    select a,found_guests[1],'notion',i,private.crm_iso_ts(r->>'createdAt'),private.crm_iso_ts(r->>'updatedAt'),
     case when i=ids[1] then((r->'legacyData')-'duplicates')||coalesce((select case when count(*)>0 then jsonb_build_object('duplicates',jsonb_agg(d.x order by d.n)) end
       from jsonb_array_elements(dups) with ordinality d(x,n) where d.x->>'notionId'=any(missing)),'{}')
      when ids[1]=any(missing) then '{}'
      else coalesce((select jsonb_build_object('fields',d.x->'fields') from jsonb_array_elements(dups) with ordinality d(x,n) where d.x->>'notionId'=i order by d.n limit 1),'{}') end
    from unnest(missing)i;
   -- Заметки строки, которых у карточки ещё нет (без автора, тот же текст и дата): заметки
   -- уже перенесённых страниц не повторяются. Повтор пакета сюда не доходит — все страницы
   -- строки уже привязаны, строка пропускается.
   insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,author_id,created_at)
    select a,found_guests[1],p_venue,trim(e->>'body'),null,private.crm_iso_ts(e->>'createdAt') from jsonb_array_elements(r->'notes')e
    where not exists(select 1 from private.crm_guest_notes x where x.account_id=a and x.guest_id=found_guests[1] and x.author_id is null
     and x.body=trim(e->>'body') and x.created_at=private.crm_iso_ts(e->>'createdAt'));
   get diagnostics n=row_count;notes_n:=notes_n+n;
   partial_n:=partial_n+1;continue;
  end if;

  if r->'guestId'<>'null' then
   select * into g from private.crm_guests where account_id=a and id=(r->>'guestId')::uuid for update;
   -- Гостя успели объединить с другой карточкой — дополняем ту, в которую объединили.
   if found and g.archived_at is not null and g.merged_into is not null then
    gid:=g.merged_into;select * into g from private.crm_guests where account_id=a and id=gid for update;
   end if;
   if not found or g.archived_at is not null then raise exception 'Гость для переноса недоступен — обновите снимок гостей';end if;
   before_data:=private.crm_guest_data(g,p_venue);
   -- Как слияние (crm_guest_merge_core, 458): склеивается то, что показывает карточка (Quick
   -- Resto + свои), в local_data — только поля, которые после склейки показывались бы иначе;
   -- день, месяц и год — вместе. Контакты с новыми строками из Notion ложатся в local_data
   -- целиком, вместе с номерами из Quick Resto, — дальше их не перекрывают правки контактов в
   -- Quick Resto (как у слияния, 460).
   eff:=(private.crm_guest_source(g,p_venue)||g.local_data)-per_venue;
   merged:=private.crm_guest_merge_data(eff,patch);
   lpatch:='{}';
   for fld in select x from jsonb_object_keys(merged)x where x<>all(birth) loop
    if merged->fld is distinct from eff->fld then lpatch:=lpatch||jsonb_build_object(fld,merged->fld);end if;
   end loop;
   if exists(select 1 from unnest(birth)b where merged->b is distinct from eff->b) then
    lpatch:=lpatch||jsonb_build_object('day',merged->'day','month',merged->'month','year',merged->'year');
   end if;
   new_cars:=g.cars;
  else
   if trim(coalesce(patch->>'name',''))='' then raise exception 'Не указано имя гостя из Notion';end if;
   before_data:=null;lpatch:=patch;new_cars:='{}';
  end if;
  -- Машины — без повторов без учёта регистра, не больше 20 (как машины из резерва, 442).
  foreach car in array array(select trim(e) from jsonb_array_elements_text(r->'cars')e) loop
   if cardinality(new_cars)<20 and upper(car)<>all(array(select upper(c) from unnest(new_cars)c)) then new_cars:=new_cars||car;end if;
  end loop;
  if r->'guestId'<>'null' then
   update private.crm_guests set local_data=local_data||lpatch,cars=new_cars,face_id=face_id or coalesce((r->>'faceId')::boolean,false),revision=revision+1,updated_at=now()
    where id=g.id returning * into g;
   enriched_n:=enriched_n+1;
  else
   insert into private.crm_guests(account_id,venue_id,local_data,cars,face_id,created_by)
    values(a,p_venue,lpatch,new_cars,coalesce((r->>'faceId')::boolean,false),p_actor) returning * into g;
   created_n:=created_n+1;
  end if;
  -- Дата рождения из Notion целиком: день и месяц вместе, день есть в месяце (без года — как
  -- в високосный). Дату, которую перенос не менял (например, из Quick Resto), не проверяем.
  after_data:=private.crm_guest_data(g,p_venue);
  if lpatch?|birth and(after_data->>'day' is null) is distinct from(after_data->>'month' is null) then raise exception 'Проверьте дату рождения гостя';end if;
  if lpatch?|birth and after_data->>'day' is not null then
   last_day:=extract(day from make_date(coalesce((after_data->>'year')::integer,2000),(after_data->>'month')::integer,1)+interval '1 month'-interval '1 day');
   if (after_data->>'day')::integer>last_day then raise exception 'Проверьте дату рождения гостя';end if;
  end if;
  insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at,data)
   select a,g.id,'notion',i.id,private.crm_iso_ts(r->>'createdAt'),private.crm_iso_ts(r->>'updatedAt'),case when i.n=1 then r->'legacyData' else '{}' end
   from unnest(ids) with ordinality i(id,n);
  insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,author_id,created_at)
   select a,g.id,p_venue,trim(e->>'body'),null,private.crm_iso_ts(e->>'createdAt') from jsonb_array_elements(r->'notes')e;
  get diagnostics n=row_count;notes_n:=notes_n+n;
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason)
   values(g.id,a,p_venue,'notion_imported',g.revision,before_data,after_data,p_actor,coalesce(actor,'Владелец'),'');
  perform private.crm_guest_set_key(g.id,p_venue,false,true);
  touched:=touched||g.id;
 end loop;

 -- Знакомые: пара по страницам Notion, гость — живой; повтор не дублирует.
 insert into private.crm_guest_friends(account_id,guest_a,guest_b,created_by)
  select distinct a,least(x.guest_id,y.guest_id),greatest(x.guest_id,y.guest_id),p_actor
  from jsonb_array_elements(p_friends)f
  join private.crm_guest_origins x on x.account_id=a and x.source='notion' and x.external_id=f->>'a'
  join private.crm_guest_origins y on y.account_id=a and y.source='notion' and y.external_id=f->>'b'
  join private.crm_guests gx on gx.id=x.guest_id and gx.archived_at is null
  join private.crm_guests gy on gy.id=y.guest_id and gy.archived_at is null
  where x.guest_id<>y.guest_id
  on conflict do nothing;
 get diagnostics friends_n=row_count;
 -- Пары на разбор дублей: страница Notion и другая страница или гость базы. Решённая пара
 -- не открывается заново.
 insert into private.crm_guest_dup_reviews(account_id,guest_a,guest_b,source)
  select distinct a,least(x.guest_id,y.id),greatest(x.guest_id,y.id),'notion'
  from jsonb_array_elements(p_reviews)v
  join private.crm_guest_origins x on x.account_id=a and x.source='notion' and x.external_id=v->>'notionId'
  join private.crm_guests y on y.account_id=a and y.archived_at is null and y.id=coalesce(
   (select o.guest_id from private.crm_guest_origins o where o.account_id=a and o.source='notion' and o.external_id=v->>'otherNotionId'),(v->>'guestId')::uuid)
  join private.crm_guests gx on gx.id=x.guest_id and gx.archived_at is null
  where x.guest_id<>y.id
  on conflict do nothing;
 get diagnostics reviews_n=row_count;
 -- Номера, совпавшие с другими гостями, — сразу на разбор (под уже взятой блокировкой аккаунта).
 -- Заполнение идёт по всему аккаунту; в ответ и журнал — только новые пары с гостями пакета.
 select count(*) into phones_before from private.crm_guest_dup_reviews where account_id=a and source='phone_conflict' and(guest_a=any(touched) or guest_b=any(touched));
 perform private.crm_guest_dup_seed_account(a);
 select count(*)-phones_before into phones_n from private.crm_guest_dup_reviews where account_id=a and source='phone_conflict' and(guest_a=any(touched) or guest_b=any(touched));

 res:=jsonb_build_object('created',created_n,'enriched',enriched_n,'skipped',skipped_n,'partial',partial_n,'notes',notes_n,'friends',friends_n,'reviews',reviews_n,'phoneConflicts',phones_n);
 if created_n+enriched_n+partial_n+notes_n+friends_n+reviews_n+phones_n>0 then
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)values(a,p_venue,p_actor,'crm.guest.notion_imported','venue',p_venue,res);
 end if;
 return res;
end $$;
revoke all on function public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb) to service_role;

-- 5. Кальянные предпочтения из Notion: свойства страниц гостя (legacyData.fields первой страницы
-- строки и fields её дублей в legacyData.duplicates) с ключами ниже. Значение — строка, список
-- строк или null; в ответе — непустые строки без повторов, по порядку страниц Notion (раньше
-- созданная — первой); у объединённых гостей — страницы обоих. Галочка «да» — «Да».
-- Порядок ключей в карточке задаёт интерфейс. {} — свойств нет.
create function private.crm_guest_notion_prefs(acc uuid,gid uuid) returns jsonb language sql stable set search_path='' as $$
 with pages as(
  select o.source_created_at,o.external_id,p.n,p.fields from private.crm_guest_origins o
  cross join lateral(select 0::bigint n,o.data->'fields' fields
   union all select d.n,d.x->'fields' from jsonb_array_elements(case when jsonb_typeof(o.data->'duplicates')='array' then o.data->'duplicates' else '[]' end) with ordinality d(x,n))p
  where o.account_id=acc and o.guest_id=gid and o.source='notion' and jsonb_typeof(p.fields)='object'
 ),vals as(
  select k.k,trim(case jsonb_typeof(e.x) when 'string' then e.x#>>'{}' when 'number' then e.x#>>'{}' when 'boolean' then case when e.x='true' then 'Да' end end) v,
   row_number()over(partition by k.k order by p.source_created_at nulls last,p.external_id,p.n,e.n) pos
  from unnest(array['Крепость','Миксы','Любит','Не любит','Фрукты','Премиум','Любимые зоны','Время посещения','Настольные игры','Игры PlayStation'])k(k)
  join pages p on p.fields?k.k
  cross join lateral jsonb_array_elements(case when jsonb_typeof(p.fields->k.k)='array' then p.fields->k.k else jsonb_build_array(p.fields->k.k) end) with ordinality e(x,n)
 ),firsts as(select distinct on(k,v) k,v,pos from vals where v<>'' order by k,v,pos)
 select coalesce(jsonb_object_agg(k,list),'{}') from(select k,jsonb_agg(v order by pos) list from firsts group by k)q
$$;
revoke all on function private.crm_guest_notion_prefs(uuid,uuid) from public,anon,authenticated,service_role;

-- 6. Карточка гостя — тело из 459, с правом на подробности добавлены notionPrefs.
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
  ||case when detailed then jsonb_build_object('origins',origins,'notionPrefs',private.crm_guest_notion_prefs(a,g.id)) else '{}'::jsonb end;
end $$;

-- 7. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего; create or replace
-- сохраняет прежние права карточки гостя — проверяем, что они те же, что в 459.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_import_snapshot(uuid)','public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 if has_function_privilege('anon','public.crm_guest_detail(uuid,uuid,bigint)','execute') or not has_function_privilege('authenticated','public.crm_guest_detail(uuid,uuid,bigint)','execute') then
  raise exception 'Права на функцию гостей не применились: public.crm_guest_detail(uuid,uuid,bigint)';
 end if;
 foreach f in array array['private.crm_guest_dup_seed_account(uuid)','private.crm_guest_dup_seed_phones()','private.crm_iso_ts(text)','private.crm_guest_notion_prefs(uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
end $$;
commit;
