begin;
-- Гости: «Совпадения телефона» показывают двойников с двумя картами Quick Resto.
-- Решение владельца (11.12.2026): такие карточки не объединяем (объединение их и так
-- отклоняет — 458/514), а подсвечиваем; потом лишняя карта удаляется отдельным шагом.
--
-- 1. Пары без записанного номера. До сих пор пара — гость с ключом телефона и гость без
-- ключа с тем же номером (465). Если номер не записан ни у кого (ключ снят у обоих, например
-- оба пришли из Quick Resto, а прежний владелец номера ушёл в архив), пары не было, и такие
-- двойники на экран не попадали. Теперь для номера без живого владельца пара — самый ранний
-- гость без ключа (по созданию, затем id) с каждым остальным. Предел заглушки тот же:
-- номер больше чем у 10 живых гостей пар не даёт. Как и у пар с владельцем номера (465), пары
-- строятся только от опоры: если опору отметили «Разные люди» с обоими остальными, пара этих
-- двоих не показывается (их можно найти по номеру в списке гостей).
-- 2. crm_guest_phone_matches: у стороны пары — карта Quick Resto этого заведения
-- (qrCard: номер клиента, чеки, оборот, рабочая дата последнего чека), у пары — bothCards:
-- «объединить нельзя» тем же условием, что в crm_guest_merge_core (514): у обоих есть связь
-- с Quick Resto в одном заведении аккаунта, в том числе пропавшая из Quick Resto. Такие пары
-- идут первыми, в ответе — их число (bothCards). Карта считается только для страницы.
-- Тело — из 514.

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
  -- Номер без живого владельца: первый гость без ключа — опора пары.
  select b.id,b.k,first_value(b.id) over(partition by b.k order by b.created_at,b.id) head from keyless b
  where b.k is not null
   and not exists(select 1 from private.crm_guests o where o.account_id=a and o.phone_key=b.k and o.archived_at is null)
 ),pairs as(
  select id ga,bid gb from keyed
  union all
  select head,id from orphan where id<>head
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
  select * from pairs order by two desc,(ga).created_at,(ga).id,(gb).created_at,(gb).id limit 200)q)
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
