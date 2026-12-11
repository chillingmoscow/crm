begin;
-- Гости: «Совпадения телефона» показывают двойников с двумя картами Quick Resto.
-- Решение владельца (11.12.2026): такие карточки не объединяем (объединение их и так
-- отклоняет — 458/514), а подсвечиваем; потом лишняя карта удаляется отдельным шагом.
--
-- 1. Пары без записанного номера. До сих пор пара — гость с ключом телефона и гость без
-- ключа с тем же номером (465). Если номер не записан ни у кого (ключ снят у обоих, например
-- оба пришли из Quick Resto, а прежний владелец номера ушёл в архив), пары не было, и такие
-- двойники на экран не попадали. Теперь для номера без живого владельца пара — каждые двое
-- гостей без ключа (слева — созданный раньше): опоры по смыслу тут нет, и «Разные люди» с одним
-- не прячет пару двух других. Предел заглушки тот же: номер больше чем у 10 живых гостей пар
-- не даёт (без владельца — не больше 45 пар на номер).
-- 2. crm_guest_phone_matches: у стороны пары — карта Quick Resto этого заведения
-- (qrCard: номер клиента, чеки, оборот, рабочая дата последнего чека), у пары — bothCards:
-- «объединить нельзя» тем же условием, что в crm_guest_merge_core (514): у обоих есть связь
-- с Quick Resto в одном заведении аккаунта, в том числе пропавшая из Quick Resto. Такие пары
-- идут первыми, но на странице их не больше 50: остальные 150 мест — парам, которые можно
-- решить (пары с двумя картами кнопкой не закрываются, и иначе ими могла бы забиться вся
-- страница). В ответе — их число (bothCards). Карта считается только для страницы.
-- Тело — из 514.
-- 3. crm_guest_merge_core: текст отказа «…в одном заведении» вместо «…в этом заведении» —
-- условие и раньше было «в любом общем заведении аккаунта». Тело — из 514, иначе без изменений.

create or replace function private.crm_guest_phone_pairs(a uuid) returns table(guest_a uuid,guest_b uuid) language sql stable set search_path='' as $$
 with keyless as materialized(
  select g.id,g.created_at,private.crm_guest_phone_of(g.id) k from private.crm_guests g
  where g.account_id=a and g.archived_at is null and g.phone_key is null
 ),crowded as(
  -- Живых гостей с номером: без ключа — n, с ключом — не больше одного (уникальный индекс).
  select l.k from keyless l where l.k is not null group by l.k
  having count(*)+(case when exists(select 1 from private.crm_guests o where o.account_id=a and o.phone_key=l.k and o.archived_at is null) then 1 else 0 end)>10
 ),keyed as(
  select o.id,b.id bid from keyless b
  join private.crm_guests o on o.account_id=a and o.phone_key=b.k and o.archived_at is null
  where b.k is not null
 ),orphan as(
  -- Номер без живого владельца: каждые двое гостей без ключа, слева — созданный раньше.
  select x.id ga,y.id gb from keyless x
  join keyless y on y.k=x.k and (x.created_at,x.id)<(y.created_at,y.id)
  where x.k is not null
   and not exists(select 1 from private.crm_guests o where o.account_id=a and o.phone_key=x.k and o.archived_at is null)
 ),pairs as(
  select id ga,bid gb from keyed
  union all
  select ga,gb from orphan
 )
 select p.ga,p.gb from pairs p
 where not exists(select 1 from crowded c join keyless b on b.k=c.k where b.id=p.gb)
  and not exists(select 1 from private.crm_guest_not_duplicates x where x.account_id=a and x.guest_a=least(p.ga,p.gb) and x.guest_b=greatest(p.ga,p.gb))
$$;
revoke all on function private.crm_guest_phone_pairs(uuid) from public,anon,authenticated,service_role;

-- Карта Quick Resto гостя в заведении: связь (живая, не пропавшая из Quick Resto) и
-- накопления. У гостя одна связь на заведение; если их вдруг несколько — с большим оборотом.
create or replace function private.crm_guest_qr_card(v uuid,g uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('qrId',l.qr_id,'checks',coalesce(s.checks,0),'turnover',coalesce(s.turnover,0),
  'lastCheckAt',case when s.last_check_at is null then null else
   (select private.crm_business_date(s.last_check_at,c.tz,c.day_start) from private.crm_hall_clock(v) c) end)
 from private.crm_guest_links l
 left join private.crm_guest_qr_stats s on s.venue_id=l.venue_id and s.qr_id=l.qr_id
 where l.venue_id=v and l.guest_id=g and not l.missing
 order by coalesce(s.turnover,0) desc,l.qr_id limit 1
$$;
revoke all on function private.crm_guest_qr_card(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.crm_guest_phone_matches(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);n bigint;both_n bigint;rows jsonb;begin
 if not public.is_account_owner(a) then raise exception 'Совпадения телефона разбирает только владелец аккаунта';end if;
 with pairs as materialized(
  select ga,gb,exists(select 1 from private.crm_guest_links x join private.crm_guest_links y on y.venue_id=x.venue_id and y.account_id=x.account_id
    where x.account_id=a and x.guest_id=ga.id and y.guest_id=gb.id) two
  from private.crm_guest_phone_pairs(a) p
  join private.crm_guests ga on ga.id=p.guest_a
  join private.crm_guests gb on gb.id=p.guest_b
 ),page as(select ga,gb,two,private.crm_guest_qr_card(p_venue,(ga).id) ca,private.crm_guest_qr_card(p_venue,(gb).id) cb from(
  select ga,gb,two from(
   select *,row_number() over(partition by two order by (ga).created_at,(ga).id,(gb).created_at,(gb).id) rn from pairs)r
  where not two or rn<=50
  order by two desc,(ga).created_at,(ga).id,(gb).created_at,(gb).id limit 200)q)
 select(select count(*) from pairs),(select count(*) from pairs where two),
  (select coalesce(jsonb_agg(jsonb_build_object(
   'bothCards',p.two,
   'a',private.crm_guest_projection(p.ga,p_venue,true)||jsonb_build_object('qrCard',p.ca,'visits',(select count(*) from private.crm_guest_reservations x where x.account_id=a and x.guest_id=(p.ga).id and not x.voided and x.state in('seated','finished'))),
   'b',private.crm_guest_projection(p.gb,p_venue,true)||jsonb_build_object('qrCard',p.cb,'visits',(select count(*) from private.crm_guest_reservations x where x.account_id=a and x.guest_id=(p.gb).id and not x.voided and x.state in('seated','finished'))))
  order by p.two desc,(p.ga).created_at,(p.ga).id,(p.gb).created_at,(p.gb).id),'[]') from page p) into n,both_n,rows;
 return jsonb_build_object('open',n,'bothCards',both_n,'rows',rows);
end $$;
revoke all on function public.crm_guest_phone_matches(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_phone_matches(uuid) to authenticated;

-- Текст отказа: условие — любое общее заведение аккаунта (см. 3 в шапке).
CREATE OR REPLACE FUNCTION private.crm_guest_merge_core(a uuid, v uuid, p_keep uuid, p_drop uuid, p_actor uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  raise exception 'У обоих гостей есть карта Quick Resto в одном заведении — объединить нельзя';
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
 -- 514: «сидел вместе». Где оставляемый уже записан (главным или рядом), второй просто уходит.
 update public.reservations r set revision=r.revision+1,updated_at=now()
  where r.account_id=a and r.id in(select c.reservation_id from private.crm_reservation_companions c where c.account_id=a and c.guest_id=p_drop);
 delete from private.crm_reservation_companions c where c.account_id=a and c.guest_id=p_drop
  and(exists(select 1 from public.reservations r where r.account_id=a and r.id=c.reservation_id and r.guest_id=p_keep)
   or exists(select 1 from private.crm_reservation_companions kc where kc.reservation_id=c.reservation_id and kc.guest_id=p_keep));
 update private.crm_reservation_companions set guest_id=p_keep where account_id=a and guest_id=p_drop;
 update private.crm_guest_links set guest_id=p_keep where account_id=a and guest_id=p_drop;
 update private.crm_guest_notes set guest_id=p_keep where account_id=a and guest_id=p_drop;
 -- Знакомые второго становятся знакомыми оставляемого; пара «оставляемый — второй» исчезает.
 insert into private.crm_guest_friends(account_id,guest_a,guest_b,created_by,created_at)
  select a,least(p_keep,f.o),greatest(p_keep,f.o),f.created_by,f.created_at
  from(select case when guest_a=p_drop then guest_b else guest_a end o,created_by,created_at from private.crm_guest_friends
   where account_id=a and(guest_a=p_drop or guest_b=p_drop))f
  where f.o<>p_keep on conflict do nothing;
 delete from private.crm_guest_friends where account_id=a and(guest_a=p_drop or guest_b=p_drop);
 -- Отметки «Разные люди» второго переходят к оставляемому (пара — по порядку id); пара
 -- «оставляемый — второй» исчезает, уже отмеченная у оставляемого пара остаётся как была.
 insert into private.crm_guest_not_duplicates(account_id,guest_a,guest_b,decided_by,decided_at)
  select a,least(p_keep,x.o),greatest(p_keep,x.o),x.decided_by,x.decided_at
  from(select case when guest_a=p_drop then guest_b else guest_a end o,decided_by,decided_at from private.crm_guest_not_duplicates
   where account_id=a and(guest_a=p_drop or guest_b=p_drop))x
  where x.o<>p_keep on conflict do nothing;
 delete from private.crm_guest_not_duplicates where account_id=a and(guest_a=p_drop or guest_b=p_drop);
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
end $function$;


-- Владельцу «Совпадений телефона», если это не тот, кто накатывает миграцию (на проде —
-- один supabase_admin), нужно право на новую внутреннюю функцию (как в 515, 520).
do $$declare o name;begin
 for o in select distinct pg_get_userbyid(p.proowner) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname='crm_guest_phone_matches' and pg_get_userbyid(p.proowner)<>current_user loop
  execute format('grant execute on function private.crm_guest_qr_card(uuid,uuid) to %I',o);
 end loop;
end $$;

-- Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего.
do $$declare f text;o name;begin
 if has_function_privilege('anon','public.crm_guest_phone_matches(uuid)','execute') or not has_function_privilege('authenticated','public.crm_guest_phone_matches(uuid)','execute') then
  raise exception 'Права на функцию гостей не применились: public.crm_guest_phone_matches(uuid)';
 end if;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.crm_guest_phone_matches(uuid)'::regprocedure;
 if not has_function_privilege(o,'private.crm_guest_qr_card(uuid,uuid)','execute') then
  raise exception '«Совпадения телефона» не могут прочитать карту Quick Resto';
 end if;
 foreach f in array array['private.crm_guest_phone_pairs(uuid)','private.crm_guest_qr_card(uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция гостей доступна снаружи: %',f;
  end if;
 end loop;
end $$;
commit;
