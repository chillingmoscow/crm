begin;
-- Гости: пары на разбор дублей.
-- Владелец решает по паре карточек, похожих на одного человека: «один человек» —
-- карточки объединяются (crm_guest_merge_core, 458), «разные гости» — пара закрывается
-- и больше не предлагается. Пары приходят из переноса Notion (source='notion') и из
-- совпадений телефона (source='phone_conflict'): у гостя ключ телефона снят, потому что
-- номер уже записан у другого живого гостя (crm_guest_set_key, 431).
-- Пара хранится по порядку id (guest_a<guest_b), одна на аккаунт и двух гостей: решение
-- «разные гости» не пропадает при повторном заполнении. Слияние (и из «Разбора дублей»,
-- и с карточки гостя) переводит открытые пары второго гостя на оставляемого —
-- crm_guest_merge_core пересоздаётся из 458 с этим шагом.

-- 1. Пары.
create table private.crm_guest_dup_reviews(
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 guest_a uuid not null,
 guest_b uuid not null,
 source text not null check(source in('notion','phone_conflict')),
 status text not null default 'open' check(status in('open','merged','kept')),
 decided_by uuid,
 decided_at timestamptz,
 created_at timestamptz not null default now(),
 check(guest_a<guest_b),
 constraint crm_guest_dup_reviews_pair unique(account_id,guest_a,guest_b),
 foreign key(account_id,guest_a) references private.crm_guests(account_id,id) on delete cascade,
 foreign key(account_id,guest_b) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_guest_dup_reviews_status on private.crm_guest_dup_reviews(account_id,status);
create index crm_guest_dup_reviews_guest_b on private.crm_guest_dup_reviews(account_id,guest_b);
alter table private.crm_guest_dup_reviews enable row level security;
revoke all on private.crm_guest_dup_reviews from public,anon,authenticated,service_role;

-- 2. Пары из совпадений телефона: живой гость без ключа, чей номер — ключ другого живого
-- гостя. Повторный вызов не дублирует пары и не открывает решённые.
-- Номер больше чем у 10 живых гостей аккаунта (с ключом или без) — заглушка вроде
-- «+7 000…»: пар по нему нет, как и в плане переноса Notion (PHONE_CLUSTERS_MAX в
-- src/lib/guests/notion-import.ts — тот же предел).
-- По аккаунту — под исключительной блокировкой телефонов аккаунта (как чтение Quick Resto):
-- слияние и правка карточки берут её разделяемой, поэтому заполнение их дожидается, а
-- вставка (новый снимок после блокировки) уже не видит гостей, ушедших в архив слиянием.
create function private.crm_guest_dup_seed_phones() returns integer language plpgsql set search_path='' as $$
declare acc uuid;n integer;total integer:=0;crowded_max constant integer:=10;begin
 for acc in select distinct account_id from private.crm_guests where phone_key is null and archived_at is null order by account_id loop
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
  get diagnostics n=row_count;total:=total+n;
 end loop;
 return total;
end $$;
revoke all on function private.crm_guest_dup_seed_phones() from public,anon,authenticated,service_role;
select private.crm_guest_dup_seed_phones();

-- 3. Слияние переводит пары второго гостя на оставляемого (тело — из 458).
create or replace function private.crm_guest_merge_core(a uuid,v uuid,p_keep uuid,p_drop uuid,p_actor uuid,p_reason text) returns void language plpgsql set search_path='' as $$
declare k private.crm_guests;d private.crm_guests;keep_name text;drop_name text;drop_data jsonb;drop_frozen jsonb;kv jsonb;dv jsonb;merged jsonb;eff jsonb;patch jsonb:='{}';fld text;
 drop_legacy_id text;drop_legacy_data jsonb;passes jsonb;actor text;extra text:=coalesce('. '||nullif(trim(p_reason),''),'');cn text;
 dup private.crm_guest_dup_reviews;other uuid;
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
 -- Пары на разбор дублей (460): открытые пары второго переходят на оставляемого. Пара с ним
 -- самим и повтор пары, которая у оставляемого уже есть (в любом статусе), закрываются как merged.
 for dup in select * from private.crm_guest_dup_reviews where account_id=a and status='open' and p_drop in(guest_a,guest_b) order by id for update loop
  other:=case when dup.guest_a=p_drop then dup.guest_b else dup.guest_a end;
  if other=p_keep or exists(select 1 from private.crm_guest_dup_reviews x where x.account_id=a and x.guest_a=least(p_keep,other) and x.guest_b=greatest(p_keep,other)) then
   update private.crm_guest_dup_reviews set status='merged',decided_by=p_actor,decided_at=now() where id=dup.id;
  else
   -- Параллельное слияние могло только что перевести в ту же пару другую (её ещё не видно
   -- в проверке выше): тогда эта — повтор и закрывается так же.
   begin
    update private.crm_guest_dup_reviews set guest_a=least(p_keep,other),guest_b=greatest(p_keep,other) where id=dup.id;
   exception when unique_violation then
    get stacked diagnostics cn=constraint_name;
    if cn<>'crm_guest_dup_reviews_pair' then raise;end if;
    update private.crm_guest_dup_reviews set status='merged',decided_by=p_actor,decided_at=now() where id=dup.id;
   end;
  end if;
 end loop;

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

-- 4. Открытые пары, где оба гостя живы, — с подробностями для сравнения: проекция карточки
-- (группа Quick Resto, «С нами с», анкета) и число визитов (резервы seated/finished, без
-- отменённых — как в crm_guest_visit_extras, 443). Не больше 200 пар за раз; open — сколько всего.
create function public.crm_guest_dup_list(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);n bigint;rows jsonb;begin
 if not public.is_account_owner(a) then raise exception 'Разбирать дубли гостей может только владелец аккаунта';end if;
 with live as(
  select r.id,r.source,r.created_at,ga,gb from private.crm_guest_dup_reviews r
  join private.crm_guests ga on ga.account_id=r.account_id and ga.id=r.guest_a
  join private.crm_guests gb on gb.account_id=r.account_id and gb.id=r.guest_b
  where r.account_id=a and r.status='open' and ga.archived_at is null and gb.archived_at is null
 ),page as(select * from live order by created_at,id limit 200)
 select(select count(*) from live),(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'source',p.source,'createdAt',p.created_at,
   'a',private.crm_guest_projection(p.ga,p_venue,true)||jsonb_build_object('visits',(select count(*) from public.reservations x where x.account_id=a and x.guest_id=(p.ga).id and not x.voided and x.state in('seated','finished'))),
   'b',private.crm_guest_projection(p.gb,p_venue,true)||jsonb_build_object('visits',(select count(*) from public.reservations x where x.account_id=a and x.guest_id=(p.gb).id and not x.voided and x.state in('seated','finished'))))
  order by p.created_at,p.id),'[]') from page p) into n,rows;
 return jsonb_build_object('open',n,'rows',rows);
end $$;
revoke all on function public.crm_guest_dup_list(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_dup_list(uuid) to authenticated;

-- Сколько пар ждёт разбора — для кнопки в списке гостей: те же условия, что у списка
-- (открыта, оба гостя живы), без проекций и подсчёта визитов.
create function public.crm_guest_dup_count(p_venue uuid) returns integer language plpgsql stable security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);begin
 if not public.is_account_owner(a) then raise exception 'Разбирать дубли гостей может только владелец аккаунта';end if;
 return(select count(*) from private.crm_guest_dup_reviews r
  join private.crm_guests ga on ga.account_id=r.account_id and ga.id=r.guest_a
  join private.crm_guests gb on gb.account_id=r.account_id and gb.id=r.guest_b
  where r.account_id=a and r.status='open' and ga.archived_at is null and gb.archived_at is null);
end $$;
revoke all on function public.crm_guest_dup_count(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_dup_count(uuid) to authenticated;

-- 5. Решение по паре: 'merge' — p_keep остаётся, второй гость объединяется в него;
-- 'keep' — разные гости (p_keep необязателен: чья карточка в журнале). p_other — второй гость,
-- которого видел владелец: если пару успело перевести слияние, решение не применится к другим
-- карточкам («Пара изменилась»). p_keep и p_other передаются вместе. Повтор с тем же
-- ключом запроса — тот же ответ. Журнал — одна строка на команду: crm.guest.merged
-- (core журнал не пишет) или crm.guest.dup_kept.
-- Блокировки — как у слияния: аккаунт, строки гостей по id, затем пара (перевод пар в
-- crm_guest_merge_core берёт пары после гостей тем же порядком).
create function public.crm_guest_dup_decide(p_venue uuid,p_id uuid,p_action text,p_keep uuid,p_other uuid,p_request uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);prior private.crm_guest_requests;hash text;result jsonb;p private.crm_guest_dup_reviews;
 ga uuid;gb uuid;keep_id uuid;other_id uuid;keep_name text;other_name text;k private.crm_guests;begin
 if not public.is_account_owner(a) then raise exception 'Разбирать дубли гостей может только владелец аккаунта';end if;
 if p_action is null or p_action not in('merge','keep') then raise exception 'Неизвестное решение по паре';end if;
 if p_id is null or p_request is null then raise exception 'Выберите пару гостей';end if;
 hash:=md5(jsonb_build_object('action','dup_'||p_action,'id',p_id,'keep',p_keep,'other',p_other)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-request:'||p_request,0));
 select * into prior from private.crm_guest_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id is distinct from p_venue or prior.actor_id is distinct from auth.uid() or prior.input_hash<>hash then raise exception 'Запрос уже использован для другого изменения';end if;
  return prior.result;
 end if;
 select guest_a,guest_b into ga,gb from private.crm_guest_dup_reviews where id=p_id and account_id=a;
 if not found then raise exception 'Пара недоступна';end if;
 perform private.crm_guest_phone_lock(a,null);
 perform 1 from private.crm_guests where id in(ga,gb) order by id for no key update;
 select * into p from private.crm_guest_dup_reviews where id=p_id and account_id=a for update;
 if not found then raise exception 'Пара недоступна';end if;
 if p.status<>'open' then raise exception 'Пара уже разобрана';end if;
 -- Пока ждали блокировку, пару могло перевести слияние — гости другие.
 if p.guest_a<>ga or p.guest_b<>gb then raise exception 'Пара изменилась — обновите список';end if;
 if p_action='merge' and p_keep is null then raise exception 'Оставить можно только одну из карточек пары';end if;
 if (p_keep is null)<>(p_other is null) or p_keep=p_other then raise exception 'Выберите пару гостей';end if;
 -- Владелец решал по паре {p_keep, p_other}; теперь в ней другие гости — решение не применяем.
 if p_keep is not null and(least(p_keep,p_other)<>p.guest_a or greatest(p_keep,p_other)<>p.guest_b) then raise exception 'Пара изменилась — обновите список';end if;
 keep_id:=coalesce(p_keep,p.guest_a);other_id:=case when keep_id=p.guest_a then p.guest_b else p.guest_a end;
 -- Имя второго — до слияния: после него связи Quick Resto (и имя из них) уже у оставляемого.
 select private.crm_guest_name(g,p_venue) into other_name from private.crm_guests g where g.id=other_id;
 if p_action='merge' then
  perform private.crm_guest_merge_core(a,p_venue,keep_id,other_id,auth.uid(),'Разбор дублей');
  -- Сама пара закрыта переводом пар в core (пара оставляемого с самим собой); здесь — на случай, если нет.
  update private.crm_guest_dup_reviews set status='merged',decided_by=auth.uid(),decided_at=now() where id=p_id and status='open';
  select * into k from private.crm_guests where id=keep_id;
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
   values(a,p_venue,auth.uid(),'crm.guest.merged','guest',keep_id,jsonb_build_object('name',private.crm_guest_name(k,p_venue),'mergedId',other_id,'mergedName',other_name,'source','dup_review'));
  result:=jsonb_build_object('status','merged');
 else
  update private.crm_guest_dup_reviews set status='kept',decided_by=auth.uid(),decided_at=now() where id=p_id;
  select private.crm_guest_name(g,p_venue) into keep_name from private.crm_guests g where g.id=keep_id;
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
   values(a,p_venue,auth.uid(),'crm.guest.dup_kept','guest',keep_id,jsonb_build_object('name',keep_name,'otherId',other_id,'otherName',other_name));
  result:=jsonb_build_object('status','kept');
 end if;
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result) values(p_request,a,p_venue,auth.uid(),hash,result);
 return result;
end $$;
revoke all on function public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid) to authenticated;

-- 6. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего;
-- create or replace сохраняет прежние права core — проверяем, что они закрыты.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_dup_list(uuid)','public.crm_guest_dup_count(uuid)','public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_dup_seed_phones()','private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
 if has_table_privilege('anon','private.crm_guest_dup_reviews','select') or has_table_privilege('authenticated','private.crm_guest_dup_reviews','select') or has_table_privilege('service_role','private.crm_guest_dup_reviews','select') then
  raise exception 'Пары на разбор дублей доступны снаружи';
 end if;
end $$;
commit;
