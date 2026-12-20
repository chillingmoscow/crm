begin;
-- Новые таблица и функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости, этап 3: связь с ботом — база (миграция 522).
--
-- Номер: проверен по origin/main — последняя там 521 (521_medical_book_two_states);
-- открытые PR 522 не занимают. Перепроверить прямо перед мержем.
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 1. От supabase_admin — владельца функций гостей. У файла свои begin/commit — подавать
--    через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 522_crm_guest_bot_link.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('522','crm_guest_bot_link');
-- 3. Порядок: миграция, потом приложение. Прежнее приложение новых таблицы и функций не зовёт.
--
-- Что делает:
-- * public.crm_bot_connections — подключение аккаунта к боту: заведение CRM (по нему ищутся
--   карты Quick Resto и пишется история), заведение бота (по нему выбирается карта снимка),
--   адрес, ключ (зашифрован приложением), курсор журнала бота и состояние опроса. RLS без
--   политик и без прав у пользователей: читает и пишет только сервер (service_role).
-- * public.crm_bot_apply — одна порция ответа бота «Изменения гостей» (спека
--   2026-12-10-guest-bot-link-design, «Контракт» и «Сопоставление гостей в CRM»). Порция
--   принимается, только если курсор подключения не сдвинулся (p_after), и сдвигает его на
--   p_cursor в той же транзакции: сбой посреди прохода оставляет курсор на месте.
--   Сопоставление: уже связанный ключ бота (объединённый гость — по merged_into до
--   оставшегося; живого нет — снимок пропускается) → карта заведения бота в связях Quick
--   Resto заведения подключения → подтверждённый телефон ровно одного живого гостя → новый
--   гость. Гость карты или телефона, у которого уже живой снимок другого ключа бота, не
--   склеивается: новый гость без ключа телефона и конфликт. Неподтверждённый телефон не
--   склеивает; подтверждённый позже ставит ключ телефона связанному гостю. Снимок — целиком в
--   crm_guest_origins (source 'bot'); анкету связанного гостя не перезаписываем, дополняем
--   только пустые имя и дату рождения. Обновление снимка истории не пишет.
--   Ключ из removed: снимок заменяется отметкой {"removed":true,"removedAt":…}, строка
--   (связь ключа бота с гостем) остаётся — вернувшийся в боте гость обновит ту же карточку.
-- * public.crm_guest_bot_profile — блок «Из бота» карточки: вкус, миксы, избранное, есть ли
--   Telegram; только с правом на подробности гостя, иначе null (и у удалённого ботом снимка).

-- 1. Подключение к боту.
create table if not exists public.crm_bot_connections(
 account_id uuid primary key references public.accounts(id) on delete cascade,
 venue_id uuid not null,
 bot_venue_id integer not null default 1 check(bot_venue_id>0),
 -- Только https; http — лишь для локального бота (127.0.0.1, localhost). Без «@» (иначе
 -- http://localhost:80@evil.com ушёл бы на evil.com) и без пробелов.
 base_url text not null constraint crm_bot_connections_base_url_check check(base_url ~ '^(https://[^[:space:]/@]|http://(127\.0\.0\.1|localhost)([:/]|$))[^[:space:]@]*$' and length(base_url)<=500),
 key_encrypted text not null,
 key_iv text not null,
 key_tag text not null,
 enabled boolean not null default true,
 cursor text check(length(cursor)<=200),
 next_sync_at timestamptz not null default now(),
 sync_started_at timestamptz,
 last_ok_at timestamptz,
 last_error text,
 last_error_at timestamptz,
 last_result jsonb,
 created_by uuid references public.profiles(id) on delete set null,
 updated_at timestamptz not null default now(),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
create index if not exists crm_bot_connections_venue on public.crm_bot_connections(account_id,venue_id);
create index if not exists crm_bot_connections_creator on public.crm_bot_connections(created_by);
alter table public.crm_bot_connections enable row level security;
revoke all on public.crm_bot_connections from public,anon,authenticated;
grant select,insert,update,delete on public.crm_bot_connections to service_role;

-- 2. Разбор полей снимка: кривое значение — null, а не ошибка всей порции.
create or replace function private.crm_bot_ts(t text) returns timestamptz language plpgsql stable set search_path='' as $$
begin
 if t is null or t!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then return null;end if;
 return t::timestamptz;
exception when others then return null;
end $$;
create or replace function private.crm_bot_date(t text) returns date language plpgsql immutable set search_path='' as $$
begin
 if t is null or t!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return null;end if;
 return make_date(substr(t,1,4)::integer,substr(t,6,2)::integer,substr(t,9,2)::integer);
exception when others then return null;
end $$;
revoke all on function private.crm_bot_ts(text) from public,anon,authenticated,service_role;
-- Живой гость по ссылке: идём по merged_into (не больше 20 шагов) до карточки не в архиве и
-- не объединённой; нет такой — пустая строка (id null).
create or replace function private.crm_bot_live_guest(a uuid,gid uuid) returns private.crm_guests language plpgsql stable set search_path='' as $$
declare g private.crm_guests;hops integer:=0;begin
 loop
  select * into g from private.crm_guests where account_id=a and id=gid;
  if not found then return null;end if;
  if g.merged_into is null then exit;end if;
  if hops>=20 then return null;end if;
  gid:=g.merged_into;hops:=hops+1;
 end loop;
 if g.archived_at is not null then return null;end if;
 return g;
end $$;
revoke all on function private.crm_bot_live_guest(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.crm_bot_date(text) from public,anon,authenticated,service_role;

-- 3. Порция снимков бота.
create or replace function public.crm_bot_apply(p_account uuid,p_guests jsonb,p_removed jsonb,p_after text,p_cursor text) returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.crm_bot_connections;r jsonb;bot text;phone text;verified boolean;nm text;bd date;gender text;qr bigint;
 o private.crm_guest_origins;g private.crm_guests;gid uuid;other uuid;before_data jsonb;eff jsonb;patch jsonb;how text;conflict text;
 created_n integer:=0;linked_n integer:=0;updated_n integer:=0;removed_n integer:=0;skipped_n integer:=0;begin
 select * into c from public.crm_bot_connections where account_id=p_account for update;
 if not found then raise exception 'Подключение к боту не найдено';end if;
 if c.cursor is distinct from p_after then raise exception 'Курсор бота изменился — порция пропущена';end if;
 if jsonb_typeof(p_guests) is distinct from 'array' or jsonb_typeof(p_removed) is distinct from 'array'
  or jsonb_array_length(p_guests)>1000 or jsonb_array_length(p_removed)>1000 then raise exception 'Некорректная порция бота';end if;
 if p_cursor is null or length(p_cursor) not between 1 and 200 then raise exception 'Некорректный курсор бота';end if;
 perform 1 from public.venues where id=c.venue_id and account_id=p_account and archived_at is null for share;
 if not found then raise exception 'Заведение подключения к боту недоступно';end if;
 -- Телефоны аккаунта — как у чтения Quick Resto (467): одна блокировка на порцию.
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||p_account,0));

 for r in select x from jsonb_array_elements(p_guests)x loop
  -- Ключи отметки удаления («removed», «removedAt») — наши: из снимка бота их не берём, иначе
  -- снимок сам спрятал бы профиль гостя.
  if jsonb_typeof(r)='object' then r:=r-'removed'-'removedAt';end if;
  -- Невалидный снимок (нет ключа, телефон не из 10 цифр) пропускается, порция идёт дальше.
  bot:=case when jsonb_typeof(r)='object' and jsonb_typeof(r->'botId') in('string','number') then trim(r->>'botId') end;
  phone:=case when jsonb_typeof(r->'phone')='string' then r->>'phone' end;
  if bot is null or length(bot) not between 1 and 200 or (r->'phone' is not null and r->'phone'<>'null' and coalesce(phone,'')!~'^[0-9]{10}$') then
   skipped_n:=skipped_n+1;continue;
  end if;
  verified:=phone is not null and r->'phoneVerified'='true';

  select * into o from private.crm_guest_origins where account_id=p_account and source='bot' and external_id=bot for update;
  if found then
   -- Ключ уже связан: снимок обновляется у гостя, а у объединённого — у оставшегося.
   -- Удалённый ботом снимок (отметка «removed») так же возвращается в свою карточку.
   -- Живого гостя в конце цепочки нет (архив, обрыв, слишком длинная цепочка) — снимок
   -- пропускается, не цепляется к архивной карточке.
   g:=private.crm_bot_live_guest(p_account,o.guest_id);
   if g.id is null then skipped_n:=skipped_n+1;continue;end if;
   gid:=g.id;
   if o.data is distinct from r or o.guest_id<>gid then
    update private.crm_guest_origins set guest_id=gid,data=r,source_created_at=private.crm_bot_ts(r->>'registeredAt'),source_updated_at=private.crm_bot_ts(r->>'changedAt')
     where account_id=p_account and source='bot' and external_id=bot;
    updated_n:=updated_n+1;
   end if;
   -- Телефон подтвердили в боте позже: ключ телефона ставится, как при правке контактов
   -- (занят другим живым гостем — конфликт, а не склейка), и только если телефон анкеты —
   -- тот же подтверждённый номер: set_key берёт номер из контактов гостя, а другой номер
   -- подтверждение бота не делает подтверждённым.
   if verified and g.phone_key is null and private.crm_guest_phone_of(gid) is not distinct from phone then
    perform private.crm_guest_set_key(gid,c.venue_id,false,true);
   end if;
   continue;
  end if;

  nm:=left(trim(concat_ws(' ',nullif(trim(case when jsonb_typeof(r->'firstName')='string' then r->>'firstName' end),''),
   nullif(trim(case when jsonb_typeof(r->'lastName')='string' then r->>'lastName' end),''))),500);
  bd:=private.crm_bot_date(case when jsonb_typeof(r->'birthDate')='string' then r->>'birthDate' end);
  if bd is not null and (extract(year from bd)<1900 or extract(year from bd)>2100) then bd:=null;end if;
  gender:=case r->>'sex' when 'm' then 'Мужской' when 'f' then 'Женский' end;
  g:=null;how:=null;other:=null;conflict:=null;

  -- Карта заведения бота в связях Quick Resto заведения подключения.
  select (x->>'qrId')::bigint into qr from jsonb_array_elements(case when jsonb_typeof(r->'cards')='array' then r->'cards' else '[]' end)x
   where jsonb_typeof(x)='object' and x->'venueId'=to_jsonb(c.bot_venue_id) and jsonb_typeof(x->'qrId')='number' and (x->>'qrId')~'^[0-9]{1,18}$' and (x->>'qrId')::bigint>0
   limit 1;
  if qr is not null then
   select l.guest_id into gid from private.crm_guest_links l where l.venue_id=c.venue_id and l.qr_id=qr and l.account_id=p_account;
   if found then
    g:=private.crm_bot_live_guest(p_account,gid);
    -- Карта ведёт в архив — снимок пропускается, как у связанного ключа.
    if g.id is null then skipped_n:=skipped_n+1;continue;end if;
    perform 1 from private.crm_guests where id=g.id for update;
    -- У гостя карты уже живой снимок другого ключа бота — не склеиваем, новый гость и конфликт.
    -- Снимок, удалённый ботом (отметка «removed»), не мешает: гость перерегистрировался в
    -- боте с новым ключом — это он же, карточка та же.
    if exists(select 1 from private.crm_guest_origins x where x.account_id=p_account and x.guest_id=g.id and x.source='bot'
      and x.data->'removed' is distinct from 'true'::jsonb) then
     other:=g.id;g:=null;conflict:='Эта карта Quick Resto уже связана с другим гостем бота. Карточки не объединены — проверьте';
    else how:='Гость бота с той же картой Quick Resto';end if;
   end if;
  end if;

  -- Подтверждённый телефон: ровно один живой гость, у которого ещё нет живого снимка бота
  -- (иначе два гостя бота с одним номером склеились бы в одного; удалённый ботом не в счёт).
  if how is null and conflict is null and verified then
   select * into g from private.crm_guests where account_id=p_account and phone_key=phone and archived_at is null and merged_into is null for update;
   if found then
    if exists(select 1 from private.crm_guest_origins x where x.account_id=p_account and x.guest_id=g.id and x.source='bot'
      and x.data->'removed' is distinct from 'true'::jsonb) then other:=g.id;g:=null;
    else how:='Гость бота с тем же подтверждённым телефоном';end if;
   else g:=null;end if;
  end if;

  if how is not null then
   -- Анкету связанного гостя не перезаписываем: только пустые имя и дата рождения.
   before_data:=private.crm_guest_data(g,c.venue_id);
   eff:=before_data;patch:='{}';
   if nm<>'' and nullif(trim(eff->>'name'),'') is null then patch:=patch||jsonb_build_object('name',nm);end if;
   if bd is not null and private.crm_json_blank(eff->'day') and private.crm_json_blank(eff->'month') then
    patch:=patch||jsonb_build_object('day',extract(day from bd)::integer,'month',extract(month from bd)::integer,'year',extract(year from bd)::integer);
   end if;
   insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at,data)
    values(p_account,g.id,'bot',bot,private.crm_bot_ts(r->>'registeredAt'),private.crm_bot_ts(r->>'changedAt'),r);
   update private.crm_guests set local_data=local_data||patch,revision=revision+1,updated_at=now() where id=g.id returning * into g;
   insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason)
    values(g.id,p_account,c.venue_id,'source_linked',g.revision,before_data,private.crm_guest_data(g,c.venue_id),'Бот',how);
   linked_n:=linked_n+1;
  else
   -- Новый гость. Ключ телефона — только у подтверждённого номера, если он свободен.
   if verified and other is null and conflict is null then
    select id into other from private.crm_guests where account_id=p_account and phone_key=phone and archived_at is null limit 1;
   end if;
   patch:='{}';
   if nm<>'' then patch:=patch||jsonb_build_object('name',nm);end if;
   if phone is not null then patch:=patch||jsonb_build_object('contacts','+7'||phone);end if;
   if bd is not null then patch:=patch||jsonb_build_object('day',extract(day from bd)::integer,'month',extract(month from bd)::integer,'year',extract(year from bd)::integer);end if;
   if gender is not null then patch:=patch||jsonb_build_object('gender',gender);end if;
   insert into private.crm_guests(account_id,venue_id,local_data,phone_key) values(p_account,c.venue_id,patch,case when verified and other is null and conflict is null then phone end) returning * into g;
   insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at,data)
    values(p_account,g.id,'bot',bot,private.crm_bot_ts(r->>'registeredAt'),private.crm_bot_ts(r->>'changedAt'),r);
   insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_name,reason)
    values(g.id,p_account,c.venue_id,'source_created',g.revision,private.crm_guest_data(g,c.venue_id),'Бот','Гость из бота');
   -- Подтверждённый номер уже у другого гостя — пару покажут «Совпадения телефона».
   if conflict is not null then perform private.crm_guest_note_conflict(g.id,c.venue_id,other,conflict);
   elsif verified and other is not null then perform private.crm_guest_note_conflict(g.id,c.venue_id,other);end if;
   created_n:=created_n+1;
  end if;
 end loop;

 -- Бот больше не отдаёт гостя — снимок заменяется отметкой «удалён» (данные бота не храним),
 -- гостя не трогаем. Строка и связь ключа бота с гостем остаются: если бот вернёт гостя,
 -- снимок вернётся в ту же карточку, а не в новую. Уже удалённый не считается. Ключ, который
 -- в этой же порции пришёл снимком, не удаляется (контракт так не делает, но свежий снимок
 -- важнее).
 update private.crm_guest_origins set data=jsonb_build_object('removed',true,'removedAt',now())
  where account_id=p_account and source='bot' and data->'removed' is distinct from 'true'::jsonb
   and external_id in(select x#>>'{}' from jsonb_array_elements(p_removed)x where jsonb_typeof(x) in('string','number'))
   and not exists(select 1 from jsonb_array_elements(p_guests)y
    where jsonb_typeof(y)='object' and jsonb_typeof(y->'botId') in('string','number') and trim(y->>'botId')=external_id);
 get diagnostics removed_n=row_count;

 update public.crm_bot_connections set cursor=p_cursor where account_id=p_account;
 return jsonb_build_object('created',created_n,'linked',linked_n,'updated',updated_n,'removed',removed_n,'skipped',skipped_n);
end $$;
revoke all on function public.crm_bot_apply(uuid,jsonb,jsonb,text,text) from public,anon,authenticated;
grant execute on function public.crm_bot_apply(uuid,jsonb,jsonb,text,text) to service_role;

-- 4. Блок «Из бота» карточки гостя. Телефон и дату рождения не отдаёт — они уже в анкете.
-- Удалённый ботом снимок не показывается: нет живого снимка — null (и бейджа «В боте» нет).
create or replace function public.crm_guest_bot_profile(p_venue uuid,p_guest uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare a uuid;d jsonb;begin
 if not public.has_permission('crm.view_guest_details') then return null;end if;
 a:=private.crm_guest_scope(p_venue);
 select o.data into d from private.crm_guest_origins o where o.account_id=a and o.guest_id=p_guest and o.source='bot'
   and o.data->'removed' is distinct from 'true'::jsonb
  order by o.source_updated_at desc nulls last,o.external_id limit 1;
 if d is null then return null;end if;
 return jsonb_build_object('changedAt',d->'changedAt',
  'telegram',coalesce(jsonb_typeof(d->'telegramId') in('string','number'),false),
  'taste',case when jsonb_typeof(d->'taste')='object' then d->'taste' end,
  'mixes',case when jsonb_typeof(d->'mixes')='array' then d->'mixes' else '[]' end,
  'favorites',case when jsonb_typeof(d->'favorites')='array' then d->'favorites' else '[]' end,
  -- Пояс заведения (то же правило, что «Резервы»): даты снимка экран показывает днями по нему.
  'tz',(select c.tz from private.crm_hall_clock(p_venue) c));
end $$;
revoke all on function public.crm_guest_bot_profile(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.crm_guest_bot_profile(uuid,uuid) to authenticated;

-- 5. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего.
do $$declare f text;o oid;begin
 f:='public.crm_bot_apply(uuid,jsonb,jsonb,text,text)';
 if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then
  raise exception 'Права на функцию бота не применились: %',f;end if;
 f:='public.crm_guest_bot_profile(uuid,uuid)';
 if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
  raise exception 'Права на функцию бота не применились: %',f;end if;
 foreach f in array array['private.crm_bot_ts(text)','private.crm_bot_date(text)','private.crm_bot_live_guest(uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция бота доступна снаружи: %',f;end if;
 end loop;
 if has_table_privilege('anon','public.crm_bot_connections','select') or has_table_privilege('authenticated','public.crm_bot_connections','select')
  or has_table_privilege('anon','public.crm_bot_connections','update') or has_table_privilege('authenticated','public.crm_bot_connections','update')
  or has_table_privilege('anon','public.crm_bot_connections','insert') or has_table_privilege('authenticated','public.crm_bot_connections','insert')
  or has_table_privilege('anon','public.crm_bot_connections','delete') or has_table_privilege('authenticated','public.crm_bot_connections','delete')
  or not has_table_privilege('service_role','public.crm_bot_connections','select') or not has_table_privilege('service_role','public.crm_bot_connections','update') then
  raise exception 'Права на таблицу подключений к боту не применились';end if;
 -- Владелец функций пишет гостей, источники и историю — иначе накатывать от supabase_admin.
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname='public' and p.proname in('crm_bot_apply','crm_guest_bot_profile') loop
  if not has_table_privilege(o,'private.crm_guests','insert') or not has_table_privilege(o,'private.crm_guest_origins','update')
   or not has_table_privilege(o,'private.crm_guest_history','insert') or not has_table_privilege(o,'public.crm_bot_connections','update') then
   raise exception 'Владелец % функций бота не пишет гостей — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
