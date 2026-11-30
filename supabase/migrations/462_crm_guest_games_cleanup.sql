begin;
-- Гости: игры в анкете, удаление отметок Notion, без разбора дублей и переноса из Notion.
-- Решения владельца (30.11.2026):
-- * Пары «Разбора дублей» не разбираем: гости остаются раздельными, уточнят при следующем
--   визите. Таблица пар и функции разбора (460) уходят; слияние с карточки гостя остаётся —
--   crm_guest_merge_core пересоздаётся из 460 без перевода пар.
-- * Перенос из Notion выполнен (461): сервисные функции переноса и снимка уходят. Источники
--   гостя (crm_guest_origins) и «С нами с» (459) остаются как есть.
-- * «Настольные игры» и «Игры PlayStation» — поля анкеты boardGames и consoleGames (списки
--   строк, сотрудник добавляет новые варианты сам; подсказки — crm_guest_option_values).
--   Значения со страниц Notion переносятся в эти поля один раз здесь же и из блока
--   «Из Notion» уходят.
-- * Остальные отметки «Из Notion» — только чтение, но устаревшее значение или всю строку
--   можно удалить (crm_guest_notion_pref_remove).

-- 1. Слияние без перевода пар (тело — из 460 без шага «Пары на разбор дублей»). До удаления
-- таблицы пар: прежнее тело к ней обращается.
create or replace function private.crm_guest_merge_core(a uuid,v uuid,p_keep uuid,p_drop uuid,p_actor uuid,p_reason text) returns void language plpgsql set search_path='' as $$
declare k private.crm_guests;d private.crm_guests;keep_name text;drop_name text;drop_data jsonb;drop_frozen jsonb;kv jsonb;dv jsonb;merged jsonb;eff jsonb;patch jsonb:='{}';fld text;
 drop_legacy_id text;drop_legacy_data jsonb;passes jsonb;actor text;extra text:=coalesce('. '||nullif(trim(p_reason),''),'');cn text;
 -- Группа и скидка — свои у каждого заведения (связь Quick Resto), в анкету не склеиваются.
 per_venue constant text[]:=array['groupId','groupTitle','discountPercent','issues','sourceMissing'];
 birth constant text[]:=array['day','month','year'];begin
 if a is null or p_keep is null or p_drop is null then raise exception 'Выберите карточки для объединения';end if;
 if p_keep=p_drop then raise exception 'Нельзя объединить карточку гостя саму с собой';end if;
 perform private.crm_guest_phone_lock(a,null);
 perform 1 from private.crm_guests where id in(p_keep,p_drop) order by id for no key update;
 select * into k from private.crm_guests where id=p_keep;
 select * into d from private.crm_guests where id=p_drop;
 -- Гость другого аккаунта (в том числе пара из разных аккаунтов) — как несуществующий.
 if k.id is null or d.id is null or k.account_id is distinct from a or d.account_id is distinct from a then raise exception 'Гость недоступен';end if;
 if d.merged_into is not null then raise exception 'Гость уже объединён с другой карточкой';end if;
 if k.archived_at is not null or d.archived_at is not null then raise exception 'Гость в архиве — сначала восстановите карточку';end if;
 if exists(select 1 from private.crm_guest_links x join private.crm_guest_links y on y.venue_id=x.venue_id and y.account_id=x.account_id
   where x.account_id=a and x.guest_id=p_keep and y.guest_id=p_drop) then
  raise exception 'У обоих гостей есть карта Quick Resto в этом заведении — объединить нельзя';
 end if;
 keep_name:=private.crm_guest_name(k,v);drop_name:=private.crm_guest_name(d,v);
 drop_data:=private.crm_guest_data(d,v);
 -- До переноса связей: что показывает каждая карточка (без полей заведения).
 kv:=((private.crm_guest_source(k,v)||k.local_data)-per_venue)||jsonb_build_object('logins',k.logins,'cars',to_jsonb(k.cars));
 drop_frozen:=(private.crm_guest_source(d,v)||d.local_data)-per_venue;
 dv:=drop_frozen||jsonb_build_object('logins',d.logins,'cars',to_jsonb(d.cars));
 merged:=private.crm_guest_merge_data(kv,dv);
 drop_legacy_id:=d.legacy_id;drop_legacy_data:=d.legacy_data;

 -- Резервы. Смена гостя сбрасывает «пропуск заказан» (446), но человек тот же:
 -- отметку возвращаем отдельным обновлением, которое триггер не трогает.
 select jsonb_agg(jsonb_build_object('id',id,'at',pass_ordered_at,'by',pass_ordered_by)) into passes
  from public.reservations where account_id=a and guest_id=p_drop and pass_ordered_at is not null;
 update public.reservations set guest_id=p_keep,revision=revision+1,updated_at=now() where account_id=a and guest_id=p_drop;
 update public.reservations r set pass_ordered_at=(p->>'at')::timestamptz,pass_ordered_by=(p->>'by')::uuid
  from jsonb_array_elements(coalesce(passes,'[]'))p where r.account_id=a and r.id=(p->>'id')::uuid;
 update private.crm_guest_links set guest_id=p_keep where account_id=a and guest_id=p_drop;
 update private.crm_guest_notes set guest_id=p_keep where account_id=a and guest_id=p_drop;
 -- Знакомые второго становятся знакомыми оставляемого; пара «оставляемый — второй» исчезает.
 insert into private.crm_guest_friends(account_id,guest_a,guest_b,created_by,created_at)
  select a,least(p_keep,f.o),greatest(p_keep,f.o),f.created_by,f.created_at
  from(select case when guest_a=p_drop then guest_b else guest_a end o,created_by,created_at from private.crm_guest_friends
   where account_id=a and(guest_a=p_drop or guest_b=p_drop))f
  where f.o<>p_keep on conflict do nothing;
 delete from private.crm_guest_friends where account_id=a and(guest_a=p_drop or guest_b=p_drop);
 update private.crm_guest_origins set guest_id=p_keep where account_id=a and guest_id=p_drop;
 -- События: ключ дня рождения содержит id гостя (crm_guest_notify_due, 431). Ключ переводим
 -- на оставляемого, чтобы уведомление не пришло второй раз; если у него такое событие
 -- уже есть — ключ второго остаётся (уведомление по нему уже было).
 update private.crm_guest_events e set guest_id=p_keep,
  event_key=case when not exists(select 1 from private.crm_guest_events x where x.venue_id=e.venue_id and x.event_key=replace(e.event_key,':'||p_drop||':',':'||p_keep||':'))
   then replace(e.event_key,':'||p_drop||':',':'||p_keep||':') else e.event_key end,
  payload=case when e.payload?'guestId' then jsonb_set(e.payload,'{guestId}',to_jsonb(p_keep)) else e.payload end
  where e.account_id=a and e.guest_id=p_drop;
 -- Гости, раньше объединённые во второго, теперь указывают на оставляемого.
 update private.crm_guests set merged_into=p_keep where account_id=a and merged_into=p_drop;

 -- Сначала второй: в архиве и без ключа телефона, чтобы номер мог перейти к оставляемому.
 -- Его анкета фиксируется вместе с данными Quick Resto: связи ушли, а архивная карточка
 -- должна показывать то же имя. Перенос Glide переходит к оставляемому, если у того нет своего.
 update private.crm_guests set local_data=drop_frozen,archived_at=now(),merged_into=p_keep,phone_key=null,
  legacy_id=case when k.legacy_id is null then null else drop_legacy_id end,legacy_data=case when k.legacy_id is null and drop_legacy_id is not null then '{}' else drop_legacy_data end,
  revision=revision+1,updated_at=now() where id=p_drop returning * into d;
 -- Что оставляемый показывает после переноса связей; разница с итогом склейки — в local_data.
 -- День, месяц и год пишутся вместе (null перекрывает год из Quick Resto).
 -- Контакты: если у второго есть строки, которых у оставляемого нет, в local_data ложится весь
 -- склеенный текст — вместе с номерами из Quick Resto. Карточка дальше показывает его, и
 -- последующие правки контактов в Quick Resto его не перекрывают (так и задумано: строки
 -- второго не должны пропасть при следующей синхронизации; в справке это сказано).
 eff:=(private.crm_guest_source(k,v)||k.local_data)-per_venue;
 for fld in select x from jsonb_object_keys(merged)x where x<>all(array['logins','cars']||birth) loop
  if merged->fld is distinct from eff->fld then patch:=patch||jsonb_build_object(fld,merged->fld);end if;
 end loop;
 if exists(select 1 from unnest(birth)b where merged->b is distinct from eff->b) then
  patch:=patch||jsonb_build_object('day',merged->'day','month',merged->'month','year',merged->'year');
 end if;
 -- Логины, машины и Face ID — у любой карточки; правила — более раннее согласие.
 update private.crm_guests set local_data=local_data||patch,
  logins=case when jsonb_typeof(merged->'logins')='array' then merged->'logins' else '[]' end,
  cars=case when jsonb_typeof(merged->'cars')='array' then array(select jsonb_array_elements_text(merged->'cars')) else '{}' end,
  face_id=k.face_id or d.face_id,rules_ack_at=least(k.rules_ack_at,d.rules_ack_at),venue_id=coalesce(k.venue_id,d.venue_id),
  legacy_id=coalesce(k.legacy_id,drop_legacy_id),legacy_data=case when k.legacy_id is null and drop_legacy_id is not null then drop_legacy_data else k.legacy_data end,
  revision=revision+1,updated_at=now() where id=p_keep;
 -- Ключ телефона: set_key сам берёт блокировку номера (locked=false).
 perform private.crm_guest_set_key(p_keep,v,false,false);
 select * into k from private.crm_guests where id=p_keep;

 actor:=case when p_actor is null then 'Система' else coalesce((select nullif(trim(concat_ws(' ',first_name,last_name)),'') from public.profiles where id=p_actor),'Пользователь') end;
 insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason) values
  (k.id,a,v,'merged_from',k.revision,drop_data,private.crm_guest_data(k,v),p_actor,actor,'Объединена с карточкой «'||drop_name||'»'||extra),
  (d.id,a,v,'merged_into',d.revision,drop_data,private.crm_guest_data(d,v),p_actor,actor,'Объединена с карточкой «'||keep_name||'»'||extra);
exception when unique_violation then
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Гость с таким телефоном уже есть';end if;
 raise;
end $$;
revoke all on function private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

-- 2. Разбор дублей и перенос из Notion. Функции — до таблицы: пары читают и пишут только они.
drop function if exists public.crm_guest_dup_list(uuid);
drop function if exists public.crm_guest_dup_count(uuid);
drop function if exists public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid);
drop function if exists public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb);
drop function if exists public.crm_guest_import_snapshot(uuid);
drop function if exists private.crm_guest_dup_seed_phones();
drop function if exists private.crm_guest_dup_seed_account(uuid);
drop function if exists private.crm_iso_ts(text);
drop table if exists private.crm_guest_dup_reviews;

-- 3. Склейка анкеты (тело — из 458): игры объединяются как остальные списки, но не больше 50
-- (первые по порядку) — иначе следующее сохранение анкеты не пройдёт проверку (п. 4).
create or replace function private.crm_guest_merge_data(keep jsonb,other jsonb) returns jsonb language plpgsql immutable set search_path='' as $$
declare r jsonb:=coalesce(keep,'{}');o jsonb:=coalesce(other,'{}');k text;x jsonb;y jsonb;extra text;
 lists constant text[]:=array['personality','hobbies','channels','benefits','logins','cars','boardGames','consoleGames'];
 birth constant text[]:=array['day','month','year'];begin
 for k,y in select key,value from jsonb_each(o) loop
  continue when k=any(birth) or private.crm_json_blank(y);
  x:=r->k;
  if private.crm_json_blank(x) then
   r:=r||jsonb_build_object(k,y);
  elsif k in('regular','recognized') and jsonb_typeof(x)='boolean' and jsonb_typeof(y)='boolean' then
   -- Признаки «постоянный» и «узнаём в лицо» — у любой из карточек (как Face ID).
   r:=r||jsonb_build_object(k,(x::text)::boolean or(y::text)::boolean);
  elsif k=any(lists) and jsonb_typeof(x)='array' and jsonb_typeof(y)='array' then
   r:=r||jsonb_build_object(k,(select jsonb_agg(q.e order by q.n) from(select t.e,min(t.n) n from jsonb_array_elements(x||y)with ordinality t(e,n) group by t.e
    order by min(t.n) limit case when k in('boardGames','consoleGames') then 50 end)q));
  elsif k='contacts' and jsonb_typeof(x)='string' and jsonb_typeof(y)='string' then
   select string_agg(trim(l.s),E'\n' order by l.n) into extra
   from regexp_split_to_table(y#>>'{}',E'\r?\n')with ordinality l(s,n)
   where trim(l.s)<>'' and not exists(select 1 from regexp_split_to_table(x#>>'{}',E'\r?\n')m(s)
    where lower(trim(m.s))=lower(trim(l.s)) or private.crm_first_phone_key(m.s)=private.crm_first_phone_key(l.s));
   if extra is not null then r:=r||jsonb_build_object(k,(x#>>'{}')||E'\n'||extra);end if;
  end if;
 end loop;
 if not exists(select 1 from unnest(birth)b where not private.crm_json_blank(r->b))
  and exists(select 1 from unnest(birth)b where not private.crm_json_blank(o->b)) then
  r:=(r-birth)||(select jsonb_object_agg(b,o->b) from unnest(birth)b where not private.crm_json_blank(o->b));
 end if;
 return r;
end $$;

-- 4. Проверка правки карточки (тело — из 441): игры — до 50 значений по 1–100 знаков, без
-- пробелов по краям и без повторов (интерфейс присылает значения уже очищенными).
create or replace function private.crm_validate_guest_patch(p jsonb,a uuid,v uuid) returns void language plpgsql set search_path='' as $$
declare k text;x jsonb;begin
 -- «Исключения из правил» (сервисный сбор, кальяны, время) меняет только владелец:
 -- хостес с правом править гостей их видит, но не трогает. Перенос из прежней базы
 -- (crm_guest_import_legacy) идёт сервисом без пользователя и проверяет владельца сам.
 if p ? 'benefits' and auth.uid() is not null and not public.is_account_owner(a) then raise exception 'Исключения из правил меняет только владелец';end if;
 if p is null or jsonb_typeof(p)<>'object' or octet_length(p::text)>50000 or p-array['name','contacts','instagram','gender','groupTitle','discountPercent','day','month','year','regular','recognized','sociability','personality','hobbies','work','alcohol','channels','benefits','mobility','note','photoPath','logins','cars','faceId','boardGames','consoleGames']<>'{}' then raise exception 'Проверьте поля карточки гостя';end if;
 for k,x in select key,value from jsonb_each(p) loop
  if x='null'::jsonb then continue;end if;
  if k in ('day','month','year','discountPercent') then
   if jsonb_typeof(x)<>'number' or (k<>'discountPercent' and (x::text)::numeric<>trunc((x::text)::numeric)) or (k='day' and (x::text)::integer not between 1 and 31) or(k='month' and (x::text)::integer not between 1 and 12) or(k='year' and (x::text)::integer not between 1900 and 2100) or(k='discountPercent' and (x::text)::numeric not between 0 and 100) then raise exception 'Проверьте дату рождения и размер скидки';end if;
  elsif k in ('regular','recognized','faceId') then
   if jsonb_typeof(x)<>'boolean' then raise exception 'Проверьте признаки гостя';end if;
  elsif k in ('personality','hobbies','channels','benefits') then
   if jsonb_typeof(x)<>'array' or jsonb_array_length(x)>50 or exists(select 1 from jsonb_array_elements(x)e where jsonb_typeof(e)<>'string' or length(e#>>'{}')>500) then raise exception 'Проверьте список предпочтений гостя';end if;
  elsif k in ('boardGames','consoleGames') then
   -- Вложенные проверки: элементы массива разбираются, только когда это массив.
   if jsonb_typeof(x)<>'array' then raise exception 'Проверьте список игр гостя';end if;
   if jsonb_array_length(x)>50 or exists(select 1 from jsonb_array_elements(x)e where jsonb_typeof(e)<>'string') then raise exception 'Проверьте список игр гостя';end if;
   if exists(select 1 from jsonb_array_elements_text(x)e where e<>trim(e) or length(e) not between 1 and 100)
    or(select count(*)<>count(distinct e) from jsonb_array_elements_text(x)e) then raise exception 'Проверьте список игр гостя';end if;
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

-- 5. Проекция карточки (тело — из 459): игры без права на подробности не видны, как остальная анкета.
create or replace function private.crm_guest_projection(g private.crm_guests,v uuid,detailed boolean) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',g.id,'revision',g.revision,'qrId',(select l.qr_id from private.crm_guest_links l where l.account_id=g.account_id and l.guest_id=g.id and l.venue_id=v order by l.missing,l.updated_at desc,l.qr_id limit 1),'legacyId',g.legacy_id,'archived',g.archived_at is not null,'createdAt',g.created_at,'updatedAt',g.updated_at,
  'since',(private.crm_guest_since(g) at time zone (select c.tz from private.crm_hall_clock(v) c))::date,
  'data',case when detailed then d else d-array['contacts','instagram','gender','sociability','personality','hobbies','work','alcohol','channels','benefits','mobility','note','logins','cars','boardGames','consoleGames'] end)
 from(select private.crm_guest_data(g,v)d)x
$$;

-- 6. Значение свойства страницы Notion — одно правило для блока «Из Notion» и удаления отметки:
-- строка и число — без пробелов по краям, галочка «да» — «Да», остальное — не значение.
create function private.crm_notion_value(e jsonb) returns text language sql immutable set search_path='' as $$
 select trim(case jsonb_typeof(e) when 'string' then e#>>'{}' when 'number' then e#>>'{}' when 'boolean' then case when e='true' then 'Да' end end)
$$;
revoke all on function private.crm_notion_value(jsonb) from public,anon,authenticated,service_role;

-- Кальянные предпочтения из Notion (тело — из 461) без игр: они теперь в анкете; значение — по
-- правилу crm_notion_value (то же, что было в 461).
create or replace function private.crm_guest_notion_prefs(acc uuid,gid uuid) returns jsonb language sql stable set search_path='' as $$
 with pages as(
  select o.source_created_at,o.external_id,p.n,p.fields from private.crm_guest_origins o
  cross join lateral(select 0::bigint n,o.data->'fields' fields
   union all select d.n,d.x->'fields' from jsonb_array_elements(case when jsonb_typeof(o.data->'duplicates')='array' then o.data->'duplicates' else '[]' end) with ordinality d(x,n))p
  where o.account_id=acc and o.guest_id=gid and o.source='notion' and jsonb_typeof(p.fields)='object'
 ),vals as(
  select k.k,private.crm_notion_value(e.x) v,
   row_number()over(partition by k.k order by p.source_created_at nulls last,p.external_id,p.n,e.n) pos
  from unnest(array['Крепость','Миксы','Любит','Не любит','Фрукты','Премиум','Любимые зоны','Время посещения'])k(k)
  join pages p on p.fields?k.k
  cross join lateral jsonb_array_elements(case when jsonb_typeof(p.fields->k.k)='array' then p.fields->k.k else jsonb_build_array(p.fields->k.k) end) with ordinality e(x,n)
 ),firsts as(select distinct on(k,v) k,v,pos from vals where v<>'' order by k,v,pos)
 select coalesce(jsonb_object_agg(k,list),'{}') from(select k,jsonb_agg(v order by pos) list from firsts group by k)q
$$;

-- 7. Игры со страниц Notion — в анкету. По всем гостям за один проход: значения «Настольные
-- игры» / «Игры PlayStation» всех страниц гостя (fields и fields дублей; строка, список или
-- null) — без пробелов по краям, без пустых и длиннее 100 знаков; дописываются к уже
-- записанным в boardGames / consoleGames по порядку страниц (раньше созданная — первой, как в
-- блоке «Из Notion»), без повторов, не больше 50. Меняются только гости, у которых список
-- правда стал другим (ревизия +1); повтор ничего не меняет. Истории гостя нет: это перенос
-- полей, а не правка сотрудника. Журнал — одна строка на аккаунт с числом гостей; заведение —
-- то, где заведено большинство этих гостей, а если у них заведение не записано — первое живое
-- заведение аккаунта (иначе любое): строка видна в журнале с фильтром по заведению.
-- Ответ — сколько гостей изменилось.
create function private.crm_guest_notion_games_move() returns integer language plpgsql set search_path='' as $$
declare n integer;begin
 with pages as(
  select o.guest_id,o.source_created_at,o.external_id,p.n,p.fields from private.crm_guest_origins o
  cross join lateral(select 0::bigint n,o.data->'fields' fields
   union all select d.n,d.x->'fields' from jsonb_array_elements(case when jsonb_typeof(o.data->'duplicates')='array' then o.data->'duplicates' else '[]' end) with ordinality d(x,n))p
  where o.source='notion' and jsonb_typeof(p.fields)='object' and p.fields?|array['Настольные игры','Игры PlayStation']
 ),vals as(
  select p.guest_id,k.f,trim(case jsonb_typeof(e.x) when 'string' then e.x#>>'{}' when 'number' then e.x#>>'{}' end) v,
   row_number()over(partition by p.guest_id,k.f order by p.source_created_at nulls last,p.external_id,p.n,e.n) pos
  from pages p cross join(values('Настольные игры','boardGames'),('Игры PlayStation','consoleGames'))k(nk,f)
  cross join lateral jsonb_array_elements(case when jsonb_typeof(p.fields->k.nk)='array' then p.fields->k.nk else jsonb_build_array(p.fields->k.nk) end) with ordinality e(x,n)
  where p.fields?k.nk
 ),fresh as(
  -- Новые — после уже записанных: их порядок начинается дальше любого списка анкеты.
  select guest_id,f,v,1000000+min(pos) o from vals where length(v) between 1 and 100 group by guest_id,f,v
 ),saved as(
  select g.id guest_id,k.f,t.e v,t.n o from private.crm_guests g cross join(values('boardGames'),('consoleGames'))k(f)
  cross join lateral jsonb_array_elements_text(case when jsonb_typeof(g.local_data->k.f)='array' then g.local_data->k.f else '[]' end) with ordinality t(e,n)
  where g.id in(select guest_id from fresh)
 ),ranked as(
  select guest_id,f,v,o,row_number()over(partition by guest_id,f order by o) rn
  from(select guest_id,f,v,min(o) o from(select * from saved union all select * from fresh)u group by guest_id,f,v)q
 ),lists as(
  select guest_id,f,jsonb_agg(v order by o) list from ranked where rn<=50 group by guest_id,f
 ),patches as(
  select l.guest_id,jsonb_object_agg(l.f,l.list) patch from lists l join private.crm_guests g on g.id=l.guest_id
  where l.list is distinct from g.local_data->l.f group by l.guest_id
 ),moved as(
  update private.crm_guests g set local_data=g.local_data||p.patch,revision=g.revision+1,updated_at=now()
  from patches p where g.id=p.guest_id returning g.account_id,g.venue_id
 ),logged as(
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  select account_id,venue,null,'crm.guest.notion_games_moved','venue',venue,jsonb_build_object('guests',guests)
  from(select m.account_id,count(*) guests,coalesce(mode()within group(order by m.venue_id),
    (select v.id from public.venues v where v.account_id=m.account_id order by v.archived_at is not null,v.created_at,v.id limit 1)) venue
   from moved m group by m.account_id)q
  returning (details->>'guests')::integer c
 )select coalesce(sum(c),0) into n from logged;
 return n;
end $$;
revoke all on function private.crm_guest_notion_games_move() from public,anon,authenticated,service_role;
select private.crm_guest_notion_games_move();

-- 8. Подсказки к полю-списку анкеты: различные значения поля у живых гостей аккаунта, по
-- алфавиту без учёта регистра, не больше 500. Новый вариант появляется, как только его
-- записали гостю. Доступ — как к карточке с подробностями.
create function public.crm_guest_option_values(p_venue uuid,p_key text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);begin
 if p_key is null or p_key not in('boardGames','consoleGames') then raise exception 'Неизвестное поле анкеты';end if;
 return(select coalesce(jsonb_agg(q.v order by lower(q.v),q.v),'[]') from(
  select e.v from private.crm_guests g
  cross join lateral jsonb_array_elements_text(case when jsonb_typeof(g.local_data->p_key)='array' then g.local_data->p_key else '[]' end)e(v)
  where g.account_id=a and g.archived_at is null and trim(e.v)<>''
  group by e.v order by lower(e.v),e.v limit 500)q);
end $$;
revoke all on function public.crm_guest_option_values(uuid,text) from public,anon,service_role;
grant execute on function public.crm_guest_option_values(uuid,text) to authenticated;

-- 9. Удаление отметки «Из Notion» (значение свойства — private.crm_notion_value, п. 6).
-- Свойства одной страницы без значения val ключа k (val null — без всего ключа). Из списка уходят
-- совпавшие элементы, а если не осталось ни одного значения — ключ целиком; строка, совпавшая
-- со значением, — ключ целиком. Не объект, ключа нет или значение не нашлось — как было.
create function private.crm_notion_field_drop(f jsonb,k text,val text) returns jsonb language plpgsql immutable set search_path='' as $$
declare rest jsonb;begin
 if jsonb_typeof(f) is distinct from 'object' or not f?k then return f;end if;
 if val is null then return f-k;end if;
 if jsonb_typeof(f->k)='array' then
  if not exists(select 1 from jsonb_array_elements(f->k)e where private.crm_notion_value(e)=val) then return f;end if;
  select jsonb_agg(t.e order by t.n) into rest from jsonb_array_elements(f->k) with ordinality t(e,n) where private.crm_notion_value(t.e) is distinct from val;
  if rest is null or not exists(select 1 from jsonb_array_elements(rest)e where coalesce(private.crm_notion_value(e),'')<>'') then return f-k;end if;
  return f||jsonb_build_object(k,rest);
 end if;
 if private.crm_notion_value(f->k) is not distinct from val then return f-k;end if;
 return f;
end $$;
revoke all on function private.crm_notion_field_drop(jsonb,text,text) from public,anon,authenticated,service_role;

-- Убрать значение p_value (null — всю строку) отметки p_key со всех страниц Notion гостя
-- (fields и fields дублей). Право — менять гостей и подробности. Ответ {removed: n} — сколько
-- страниц изменилось; 0 — нечего убирать (повтор безопасен): без истории и журнала. Иначе —
-- строка истории гостя (ревизия анкеты не меняется: отметки Notion — не анкета) и одна строка журнала.
-- Блокировка — строка гостя (no key update, как у слияния, которое переносит источники второго
-- гостя), затем его источники.
create function public.crm_guest_notion_pref_remove(p_venue uuid,p_guest uuid,p_key text,p_value text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);g private.crm_guests;val text:=trim(p_value);o record;nd jsonb;nf jsonb;dups jsonb;dn integer;removed integer:=0;n integer;actor text;
 pref_keys constant text[]:=array['Крепость','Миксы','Любит','Не любит','Фрукты','Премиум','Любимые зоны','Время посещения'];begin
 if p_key is null or p_key<>all(pref_keys) then raise exception 'Неизвестная отметка Notion';end if;
 if p_value is not null and val='' then raise exception 'Укажите значение отметки Notion';end if;
 select * into g from private.crm_guests where account_id=a and id=p_guest for no key update;
 if not found then raise exception 'Гость недоступен';end if;
 if g.archived_at is not null then raise exception 'Гость в архиве — сначала восстановите карточку';end if;
 for o in select external_id,data from private.crm_guest_origins where account_id=a and guest_id=g.id and source='notion' order by external_id for update loop
  nd:=o.data;n:=0;
  nf:=private.crm_notion_field_drop(nd->'fields',p_key,val);
  if nf is distinct from nd->'fields' then nd:=nd||jsonb_build_object('fields',nf);n:=1;end if;
  if jsonb_typeof(nd->'duplicates')='array' then
   select count(*)filter(where q.nf is distinct from q.x->'fields'),
    jsonb_agg(case when q.nf is distinct from q.x->'fields' then q.x||jsonb_build_object('fields',q.nf) else q.x end order by q.i)
    into dn,dups from(select t.x,t.i,private.crm_notion_field_drop(t.x->'fields',p_key,val) nf from jsonb_array_elements(nd->'duplicates') with ordinality t(x,i))q;
   if dn>0 then nd:=nd||jsonb_build_object('duplicates',dups);n:=n+dn;end if;
  end if;
  if n>0 then
   update private.crm_guest_origins set data=nd where account_id=a and source='notion' and external_id=o.external_id;
   removed:=removed+n;
  end if;
 end loop;
 if removed>0 then
  select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь') into actor from public.profiles where id=auth.uid();
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason)
   values(g.id,a,p_venue,'notion_pref_removed',g.revision,null,null,auth.uid(),coalesce(actor,'Пользователь'),p_key||coalesce(': '||val,''));
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
   values(a,p_venue,auth.uid(),'crm.guest.notion_pref_removed','guest',g.id,jsonb_build_object('name',private.crm_guest_name(g,p_venue),'key',p_key,'value',val));
 end if;
 return jsonb_build_object('removed',removed);
end $$;
revoke all on function public.crm_guest_notion_pref_remove(uuid,uuid,text,text) from public,anon,service_role;
grant execute on function public.crm_guest_notion_pref_remove(uuid,uuid,text,text) to authenticated;

-- 10. Проверки: удалённое удалено; REVOKE/GRANT от не-владельца объекта молча не меняют ничего,
-- create or replace сохраняет прежние права — проверяем, что внутренние функции закрыты, а
-- команды открыты только authenticated; у пересозданных функций search_path сохранён.
do $$declare f text;begin
 if to_regclass('private.crm_guest_dup_reviews') is not null then raise exception 'Пары на разбор дублей не удалены';end if;
 foreach f in array array['public.crm_guest_dup_list(uuid)','public.crm_guest_dup_count(uuid)','public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid)',
   'public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb)','public.crm_guest_import_snapshot(uuid)','private.crm_guest_dup_seed_phones()',
   'private.crm_guest_dup_seed_account(uuid)','private.crm_iso_ts(text)'] loop
  if to_regprocedure(f) is not null then raise exception 'Функция не удалена: %',f;end if;
 end loop;
 foreach f in array array['public.crm_guest_option_values(uuid,text)','public.crm_guest_notion_pref_remove(uuid,uuid,text,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text)','private.crm_guest_merge_data(jsonb,jsonb)','private.crm_validate_guest_patch(jsonb,uuid,uuid)',
   'private.crm_guest_projection(private.crm_guests,uuid,boolean)','private.crm_guest_notion_prefs(uuid,uuid)','private.crm_guest_notion_games_move()',
   'private.crm_notion_value(jsonb)','private.crm_notion_field_drop(jsonb,text,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
  if not exists(select 1 from pg_proc p where p.oid=to_regprocedure(f) and array_to_string(p.proconfig,',') like '%search_path=""%') then raise exception 'Функция без search_path: %',f;end if;
 end loop;
end $$;
commit;
