begin;
-- Гости: источники гостя и слияние двух карточек одного человека.
--
-- 1. Источники (private.crm_guest_origins): у гостя может быть несколько внешних
--    происхождений сразу — Glide, Notion, позже бот (Telegram id). Одного legacy_id мало:
--    строка на (аккаунт, источник, внешний id) с датами в источнике и снимком данных.
--    Glide переносится из crm_guests.legacy_id (дата создания там неизвестна).
-- 2. Слияние: всё, что связано со вторым гостем (резервы, связи Quick Resto, заметки,
--    знакомые, источники, события), переходит к оставляемому; анкеты склеиваются
--    правилом crm_guest_merge_data; второй гость уходит в архив с merged_into и больше не
--    восстанавливается. crm_guest_merge_core — общий перенос (команда владельца ниже и
--    решение по паре из «Разбора дублей»); журнал пишет вызывающая команда — одна строка
--    на команду.

-- 1. Источники гостя.
create table private.crm_guest_origins(
 account_id uuid not null,
 guest_id uuid not null,
 source text not null check(source in('glide','notion','bot')),
 external_id text not null check(length(external_id) between 1 and 200),
 source_created_at timestamptz,
 source_updated_at timestamptz,
 data jsonb not null default '{}' check(jsonb_typeof(data)='object'),
 created_at timestamptz not null default now(),
 primary key(account_id,source,external_id),
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_guest_origins_guest on private.crm_guest_origins(account_id,guest_id);
alter table private.crm_guest_origins enable row level security;
revoke all on private.crm_guest_origins from public,anon,authenticated,service_role;
insert into private.crm_guest_origins(account_id,guest_id,source,external_id,data)
 select account_id,id,'glide',legacy_id,legacy_data from private.crm_guests where length(legacy_id) between 1 and 200;
-- Слишком длинный или пустой id Glide не переносится (ограничение external_id), а не валит миграцию.

-- 2. Куда объединён гость. Удаление оставшегося гостя снимает ссылку, не архив.
alter table private.crm_guests add column merged_into uuid,
 add constraint crm_guests_merged_into_fkey foreign key(account_id,merged_into) references private.crm_guests(account_id,id) on delete set null(merged_into);
create index crm_guests_merged_into on private.crm_guests(account_id,merged_into);

-- Объединённого гостя нельзя вернуть из архива: его резервы, связи и анкета уже у другого.
create function private.crm_guest_merged_guard() returns trigger language plpgsql set search_path='' as $$
begin
 if old.merged_into is not null and new.archived_at is null then raise exception 'Гость объединён с другой карточкой — восстановить нельзя';end if;
 return new;
end $$;
revoke all on function private.crm_guest_merged_guard() from public,anon,authenticated,service_role;
create trigger crm_guests_merged_guard before update on private.crm_guests for each row execute function private.crm_guest_merged_guard();

-- 3. Склейка анкеты (ключи local_data; логины и машины вызывающий кладёт туда же).
-- Пустое — null, "", строка из пробелов, [].
create function private.crm_json_blank(x jsonb) returns boolean language sql immutable set search_path='' as $$
 select x is null or x='null'::jsonb or x='[]'::jsonb or(jsonb_typeof(x)='string' and trim(x#>>'{}')='')
$$;
revoke all on function private.crm_json_blank(jsonb) from public,anon,authenticated,service_role;
-- Заполненное у оставляемого не перетирается, пустое берётся у второго; списки
-- объединяются без повторов в порядке «сначала свои»; признаки regular и recognized —
-- «или» (true у любой карточки); день, месяц и год рождения —
-- одной группой (иначе склеится чужая дата). Контакты — свободный текст: строки второго,
-- которых нет у оставляемого (тот же текст или тот же номер), дописываются ниже, чтобы
-- телефон второй карточки не потерялся.
create function private.crm_guest_merge_data(keep jsonb,other jsonb) returns jsonb language plpgsql immutable set search_path='' as $$
declare r jsonb:=coalesce(keep,'{}');o jsonb:=coalesce(other,'{}');k text;x jsonb;y jsonb;extra text;
 lists constant text[]:=array['personality','hobbies','channels','benefits','logins','cars'];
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
   r:=r||jsonb_build_object(k,(select jsonb_agg(q.e order by q.n) from(select t.e,min(t.n) n from jsonb_array_elements(x||y)with ordinality t(e,n) group by t.e)q));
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
revoke all on function private.crm_guest_merge_data(jsonb,jsonb) from public,anon,authenticated,service_role;

-- 4. Перенос второго гостя (p_drop) в оставляемого (p_keep) в аккаунте a; v — заведение,
-- от имени которого показываются имена и пишется история (может быть null). p_actor —
-- пользователь (null — система: перенос, сервисные задания); p_reason дописывается к
-- причине в истории. Блокировки — как у карточки: аккаунт, затем строки гостей по id
-- (no key update: проверки FK резервов и заметок берут key share и не ждут), затем номер.
-- Анкеты склеиваются по тому, что карточка показывает (данные Quick Resto + свои):
-- имя, контакты и дата рождения из Quick Resto у оставляемого не перетираются чужими
-- своими. В local_data пишутся только поля, которые после переноса показывались бы иначе.
create function private.crm_guest_merge_core(a uuid,v uuid,p_keep uuid,p_drop uuid,p_actor uuid,p_reason text) returns void language plpgsql set search_path='' as $$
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

-- 5. Команда владельца: объединить p_drop в p_keep. Повтор с тем же ключом запроса —
-- тот же ответ (crm_guest_requests, как у карточки).
create function public.crm_guest_merge(p_venue uuid,p_keep uuid,p_drop uuid,p_request uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);prior private.crm_guest_requests;hash text;result jsonb;k private.crm_guests;drop_name text;begin
 if not public.is_account_owner(a) then raise exception 'Объединять карточки гостей может только владелец аккаунта';end if;
 if p_request is null then raise exception 'Выберите карточки для объединения';end if;
 hash:=md5(jsonb_build_object('action','merge','keep',p_keep,'drop',p_drop)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-request:'||p_request,0));
 select * into prior from private.crm_guest_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id is distinct from p_venue or prior.actor_id is distinct from auth.uid() or prior.input_hash<>hash then raise exception 'Запрос уже использован для другого изменения';end if;
  return prior.result;
 end if;
 -- Имя второго — до переноса: после него связи Quick Resto (и имя из них) уже у оставляемого.
 select private.crm_guest_name(g,p_venue) into drop_name from private.crm_guests g where g.account_id=a and g.id=p_drop;
 perform private.crm_guest_merge_core(a,p_venue,p_keep,p_drop,auth.uid(),null);
 select * into k from private.crm_guests where id=p_keep;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,auth.uid(),'crm.guest.merged','guest',k.id,jsonb_build_object('name',private.crm_guest_name(k,p_venue),'mergedId',p_drop,'mergedName',drop_name));
 result:=jsonb_build_object('id',k.id,'revision',k.revision);
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result) values(p_request,a,p_venue,auth.uid(),hash,result);
 return result;
end $$;
revoke all on function public.crm_guest_merge(uuid,uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_merge(uuid,uuid,uuid,uuid) to authenticated;

-- 6. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего.
do $$declare f text;begin
 if has_function_privilege('anon','public.crm_guest_merge(uuid,uuid,uuid,uuid)','execute') or not has_function_privilege('authenticated','public.crm_guest_merge(uuid,uuid,uuid,uuid)','execute') then
  raise exception 'Права на crm_guest_merge не применились';
 end if;
 foreach f in array array['private.crm_guest_merged_guard()','private.crm_json_blank(jsonb)','private.crm_guest_merge_data(jsonb,jsonb)','private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
 if has_table_privilege('anon','private.crm_guest_origins','select') or has_table_privilege('authenticated','private.crm_guest_origins','select') or has_table_privilege('service_role','private.crm_guest_origins','select') then
  raise exception 'Источники гостей доступны снаружи';
 end if;
end $$;
commit;
