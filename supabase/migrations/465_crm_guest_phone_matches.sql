begin;
-- Гости: «Совпадения телефона» — экран владельца для двойных карточек одного человека.
-- Решение владельца (30.11.2026): экран объединения возвращается постоянным, кнопка
-- объединения — на странице гостя (crm_guest_merge, 458, без изменений).
-- Пара считается на лету, а не хранится (как было в 460): живой гость без ключа телефона,
-- чей номер (private.crm_guest_phone_of) — ключ другого живого гостя того же аккаунта.
-- Ключ снимается, когда номер уже записан у другого гостя (crm_guest_set_key, 431), —
-- поэтому экран сам подхватывает совпадения после каждой синхронизации Quick Resto.
-- Номер, записанный больше чем у 10 живых гостей, — заглушка вроде «+7 000…»: пар по
-- нему нет (тот же предел, что в 460).
-- «Разные люди» запоминается в private.crm_guest_not_duplicates — такая пара больше не
-- показывается. Объединение — существующий public.crm_guest_merge.

-- 1. Пары, которые владелец отметил «Разные люди». Пара хранится по порядку id.
create table private.crm_guest_not_duplicates(
 account_id uuid not null,
 guest_a uuid not null,
 guest_b uuid not null,
 decided_by uuid,
 decided_at timestamptz not null default now(),
 primary key(account_id,guest_a,guest_b),
 check(guest_a<guest_b),
 foreign key(account_id,guest_a) references private.crm_guests(account_id,id) on delete cascade,
 foreign key(account_id,guest_b) references private.crm_guests(account_id,id) on delete cascade
);
-- FK по guest_a покрыт первичным ключом (account_id, guest_a, …).
create index crm_guest_not_duplicates_guest_b on private.crm_guest_not_duplicates(account_id,guest_b);
alter table private.crm_guest_not_duplicates enable row level security;
revoke all on private.crm_guest_not_duplicates from public,anon,authenticated,service_role;

-- 2. Пары аккаунта: guest_a — гость с ключом телефона, guest_b — без ключа с тем же номером.
-- Номер считается только у гостей без ключа (у остальных он и есть ключ): их немного.
create function private.crm_guest_phone_pairs(a uuid) returns table(guest_a uuid,guest_b uuid) language sql stable set search_path='' as $$
 with keyless as materialized(
  select g.id,private.crm_guest_phone_of(g.id) k from private.crm_guests g
  where g.account_id=a and g.archived_at is null and g.phone_key is null
 ),crowded as(
  -- Живых гостей с номером: без ключа — n, с ключом — не больше одного (уникальный индекс).
  select k from keyless where k is not null group by k having count(*)+1>10
 )
 select o.id,b.id from keyless b
 join private.crm_guests o on o.account_id=a and o.phone_key=b.k and o.archived_at is null
 where b.k is not null
  and not exists(select 1 from crowded c where c.k=b.k)
  and not exists(select 1 from private.crm_guest_not_duplicates x where x.account_id=a and x.guest_a=least(o.id,b.id) and x.guest_b=greatest(o.id,b.id))
$$;
revoke all on function private.crm_guest_phone_pairs(uuid) from public,anon,authenticated,service_role;

-- 3. Пары с подробностями для сравнения: проекция карточки (группа Quick Resto, «С нами с»,
-- анкета) и число визитов (резервы seated/finished, без отменённых — как в 460). Не больше
-- 200 пар; open — сколько всего. Порядок — по гостю с ключом, затем по второму.
create function public.crm_guest_phone_matches(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);n bigint;rows jsonb;begin
 if not public.is_account_owner(a) then raise exception 'Совпадения телефона разбирает только владелец аккаунта';end if;
 with pairs as materialized(
  select ga,gb from private.crm_guest_phone_pairs(a) p
  join private.crm_guests ga on ga.id=p.guest_a
  join private.crm_guests gb on gb.id=p.guest_b
 ),page as(select * from pairs order by (ga).created_at,(ga).id,(gb).created_at,(gb).id limit 200)
 select(select count(*) from pairs),(select coalesce(jsonb_agg(jsonb_build_object(
   'a',private.crm_guest_projection(p.ga,p_venue,true)||jsonb_build_object('visits',(select count(*) from public.reservations x where x.account_id=a and x.guest_id=(p.ga).id and not x.voided and x.state in('seated','finished'))),
   'b',private.crm_guest_projection(p.gb,p_venue,true)||jsonb_build_object('visits',(select count(*) from public.reservations x where x.account_id=a and x.guest_id=(p.gb).id and not x.voided and x.state in('seated','finished'))))
  order by (p.ga).created_at,(p.ga).id,(p.gb).created_at,(p.gb).id),'[]') from page p) into n,rows;
 return jsonb_build_object('open',n,'rows',rows);
end $$;
revoke all on function public.crm_guest_phone_matches(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_phone_matches(uuid) to authenticated;

-- Сколько пар — для кнопки в списке гостей: те же пары, без проекций и визитов.
create function public.crm_guest_phone_match_count(p_venue uuid) returns integer language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);begin
 if not public.is_account_owner(a) then raise exception 'Совпадения телефона разбирает только владелец аккаунта';end if;
 return(select count(*) from private.crm_guest_phone_pairs(a));
end $$;
revoke all on function public.crm_guest_phone_match_count(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_phone_match_count(uuid) to authenticated;

-- 4. «Разные люди»: пара запоминается и больше не показывается. Повтор безопасен:
-- уже отмеченная пара — {"changed":false}, без второй строки журнала. Отметить можно только
-- пару, которая сейчас и правда совпадение телефона (crm_guest_phone_pairs, в любом порядке
-- гостей): если одного объединили, у гостя появился свой номер или номер стал заглушкой —
-- «Пара изменилась».
-- Журнал — crm.guest.dup_kept по гостю слева (p_a), вторая карточка — в подробностях.
create function public.crm_guest_not_duplicate(p_venue uuid,p_a uuid,p_b uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);ga private.crm_guests;gb private.crm_guests;n integer;begin
 if not public.is_account_owner(a) then raise exception 'Совпадения телефона разбирает только владелец аккаунта';end if;
 if p_a is null or p_b is null or p_a=p_b then raise exception 'Выберите пару гостей';end if;
 select * into ga from private.crm_guests where account_id=a and id=p_a;
 select * into gb from private.crm_guests where account_id=a and id=p_b;
 if ga.id is null or gb.id is null then raise exception 'Гость недоступен';end if;
 if exists(select 1 from private.crm_guest_not_duplicates where account_id=a and guest_a=least(p_a,p_b) and guest_b=greatest(p_a,p_b)) then
  return jsonb_build_object('changed',false);
 end if;
 if not exists(select 1 from private.crm_guest_phone_pairs(a) p where(p.guest_a=p_a and p.guest_b=p_b) or(p.guest_a=p_b and p.guest_b=p_a)) then
  raise exception 'Пара изменилась — обновите список';
 end if;
 insert into private.crm_guest_not_duplicates(account_id,guest_a,guest_b,decided_by)
  values(a,least(p_a,p_b),greatest(p_a,p_b),auth.uid()) on conflict do nothing;
 get diagnostics n=row_count;
 if n=0 then return jsonb_build_object('changed',false);end if;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,auth.uid(),'crm.guest.dup_kept','guest',p_a,jsonb_build_object('name',private.crm_guest_name(ga,p_venue),'otherId',p_b,'otherName',private.crm_guest_name(gb,p_venue)));
 return jsonb_build_object('changed',true);
end $$;
revoke all on function public.crm_guest_not_duplicate(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_not_duplicate(uuid,uuid,uuid) to authenticated;

-- 5. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_phone_matches(uuid)','public.crm_guest_phone_match_count(uuid)','public.crm_guest_not_duplicate(uuid,uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 if has_function_privilege('anon','private.crm_guest_phone_pairs(uuid)','execute') or has_function_privilege('authenticated','private.crm_guest_phone_pairs(uuid)','execute') or has_function_privilege('service_role','private.crm_guest_phone_pairs(uuid)','execute') then
  raise exception 'Внутренняя функция гостей доступна снаружи: private.crm_guest_phone_pairs(uuid)';
 end if;
 if has_table_privilege('anon','private.crm_guest_not_duplicates','select') or has_table_privilege('authenticated','private.crm_guest_not_duplicates','select') or has_table_privilege('service_role','private.crm_guest_not_duplicates','select') then
  raise exception 'Пары «Разные люди» доступны снаружи';
 end if;
end $$;
commit;
