-- Анкета гостя: «Исключения из правил» (поле benefits; в базе Notion — «Лояльность»)
-- меняет только владелец аккаунта — как настройки гостей (canConfigure). Остальную
-- анкету правит тот, у кого crm.manage_guests. Проверка — в общей проверке правки
-- карточки (crm_validate_guest_patch, 431), её вызывает crm_guest_command при создании и
-- изменении (и перенос из прежней базы — его запускает сервис без пользователя, проверка
-- его пропускает); правка без benefits в патче не затрагивается. Тело функции — как в 431,
-- плюс одна проверка; search_path = '' сохранён.

create or replace function private.crm_validate_guest_patch(p jsonb,a uuid,v uuid) returns void language plpgsql set search_path='' as $$
declare k text;x jsonb;begin
 -- «Исключения из правил» (сервисный сбор, кальяны, время) меняет только владелец:
 -- хостес с правом править гостей их видит, но не трогает. Перенос из прежней базы
 -- (crm_guest_import_legacy) идёт сервисом без пользователя и проверяет владельца сам.
 if p ? 'benefits' and auth.uid() is not null and not public.is_account_owner(a) then raise exception 'Исключения из правил меняет только владелец';end if;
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

do $$begin
 if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='private' and p.proname='crm_validate_guest_patch' and pg_get_functiondef(p.oid) like '%Исключения из правил меняет только владелец%'
   and array_to_string(p.proconfig,',') like '%search_path=""%') then
  raise exception 'crm_validate_guest_patch не обновилась';
 end if;
end $$;
