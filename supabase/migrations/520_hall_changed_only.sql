-- 520. «Резервы»: «Список» за период и разбор гостей из кассы — только то, что изменилось.
--
-- public.crm_hall_period_stamps — отметка содержимого каждой даты периода: экран перечитывает
-- лишь даты с новой отметкой, а не весь период на каждое событие.
-- private.crm_hall_cash_todo — посадки, где разбору гостей есть что менять; пересоздана
-- private.crm_hall_cash_guests (тело 515, изменён только перебор посадок).
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение: без неё «Список» читается целиком, как раньше.

set local lock_timeout='5s';

create function public.crm_hall_period_stamps(p_venue uuid,p_from date,p_to date) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');res jsonb;begin
 if p_from is null or p_to is null or p_from>p_to or p_to-p_from>61 then raise exception 'Проверьте период: не больше 62 дней';end if;
 -- Всё, что видно в строке «Списка» (public.crm_hall_day): сам резерв, столы, гости с их
 -- карточками и визитами, кальян, касса. Новое поле строки — добавить и сюда.
 with st as materialized(
  select * from private.crm_guest_stats_many(a,array(select distinct r.guest_id from public.reservations r
   where r.account_id=a and r.venue_id=p_venue and r.business_date between p_from and p_to and not r.voided and r.guest_id is not null))
 )
 select coalesce(jsonb_object_agg(d.business_date,d.stamp),'{}') into res from(
  select r.business_date,md5(string_agg(md5(concat_ws('|',r::text,
    (select string_agg(concat_ws(':',x::text,t::text),',' order by x.id) from public.reservation_tables x
      join public.venue_tables t on t.id=x.table_id where x.account_id=a and x.reservation_id=r.id),
    (select string_agg(m::text,',' order by m.guest_id) from private.crm_reservation_companions m where m.reservation_id=r.id),
    (select string_agg(g::text,',' order by g.id) from private.crm_guests g where g.account_id=a
      and g.id in(select r.guest_id union all select m.guest_id from private.crm_reservation_companions m where m.reservation_id=r.id)),
    st.stats::text,
    (select string_agg(k::text,',' order by k.id) from private.crm_hall_alert_acks k where k.reservation_id=r.id and k.kind='hookah'),
    (select k::text from private.crm_cash_records k where k.reservation_id=r.id),
    exists(select 1 from private.crm_reservation_orders l where l.reservation_id=r.id)::text
   )),'' order by r.id)) stamp
  from public.reservations r left join st on st.guest_id=r.guest_id
  where r.account_id=a and r.venue_id=p_venue and r.business_date between p_from and p_to and not r.voided
  group by r.business_date)d;
 return res;
end $$;
revoke all on function public.crm_hall_period_stamps(uuid,date,date) from public,anon,service_role;
grant execute on function public.crm_hall_period_stamps(uuid,date,date) to authenticated;

-- Те же правила, что в private.crm_hall_cash_guests, одним запросом на все посадки: появился
-- гость, которого нет в списке; записанный кассой пропал из заказов; записанный по имени
-- расплатился. Лишняя посадка здесь безвредна (разбор ничего в ней не изменит), пропущенная —
-- нет: меняя правила разбора, меняйте и этот отбор.
create function private.crm_hall_cash_todo(p_account uuid,p_venue uuid,p_today date) returns setof uuid
language sql stable set search_path=public,pg_catalog as $$
 with rs as materialized(
  select x.id,x.guest_id,x.state from public.reservations x
  where x.account_id=p_account and x.venue_id=p_venue and not x.voided and x.state in('seated','finished') and x.business_date>=p_today-1
   and exists(select 1 from private.crm_reservation_orders l where l.reservation_id=x.id)
 ),list as materialized(
  select rs.id,rs.guest_id from rs where rs.guest_id is not null
  union all
  select m.reservation_id,m.guest_id from rs join private.crm_reservation_companions m on m.reservation_id=rs.id
 ),orders as materialized(
  select o.reservation_id id,o.venue_id,o.table_id,o.opened_at from rs join private.crm_reservation_orders o on o.reservation_id=rs.id
 ),names as materialized(
  select o.id,coalesce(g.merged_into,g.id) guest_id from orders o
  join private.crm_order_numbers k on k.venue_id=o.venue_id and k.table_id=o.table_id and k.opened_at=o.opened_at
  cross join lateral unnest(k.carried||k.clients)u(guest)
  join private.crm_guests g on g.account_id=p_account and g.id=u.guest
 ),payers as materialized(
  select o.id,gl.guest_id from orders o
  join public.venue_tables t on t.id=o.table_id
  join private.crm_guest_checks ch on ch.venue_id=o.venue_id and ch.qr_table_id=t.quickresto_table_id
   and ch.opened_at=o.opened_at and not ch.staff and ch.qr_id is not null
  join private.crm_guest_links gl on gl.venue_id=o.venue_id and gl.qr_id=ch.qr_id and private.crm_name_key(gl.source_data->>'groupTitle')<>'staff'
 ),known as(
  -- Все истории заказов посадки прочитаны — только тогда из неё убирают.
  select o.id from orders o left join private.crm_order_numbers k
    on k.venue_id=o.venue_id and k.table_id=o.table_id and k.opened_at=o.opened_at
  group by o.id having bool_and(k.venue_id is not null and k.clients is not null)
 )
 select c.id from(
   select n.id,n.guest_id from names n join rs on rs.id=n.id and rs.state='seated'
   union all
   select p.id,p.guest_id from payers p
  )c join private.crm_guests g on g.account_id=p_account and g.id=c.guest_id and g.archived_at is null
  where not exists(select 1 from list l where l.id=c.id and l.guest_id=c.guest_id)
   and not exists(select 1 from private.crm_reservation_removed_guests x where x.reservation_id=c.id and x.guest_id=c.guest_id)
 union
 select l.id from list l
  join private.crm_reservation_cash_guests m on m.reservation_id=l.id and m.guest_id=l.guest_id
  join known on known.id=l.id
  where not exists(select 1 from names n where n.id=l.id and n.guest_id=l.guest_id)
   and not exists(select 1 from payers p where p.id=l.id and p.guest_id=l.guest_id)
 union
 select l.id from list l
  join private.crm_reservation_cash_guests m on m.reservation_id=l.id and m.guest_id=l.guest_id and not m.paid
  join payers p on p.id=l.id and p.guest_id=l.guest_id
$$;
revoke all on function private.crm_hall_cash_todo(uuid,uuid,date) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.crm_hall_cash_guests(p_account uuid, p_venue uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare today date;rid uuid;r public.reservations;c record;known boolean;names uuid[];payers uuid[];
 list uuid[];was uuid[];mine uuid[];gone uuid[];dropped uuid[];by_name uuid[];by_card uuid[];added uuid[];removed uuid[];
 changed uuid[]:='{}';nm text;same uuid;rev integer;undo boolean;begin
 select private.crm_business_date(now(),k.tz,k.day_start) into today from private.crm_hall_clock(p_venue)k;
 -- 520: только посадки, где есть что менять.
 for rid in select t from private.crm_hall_cash_todo(p_account,p_venue,today)t loop
  begin
   -- Сначала считаем без блокировки; есть что менять — блокируем резерв и считаем заново.
   for attempt in 1..2 loop
    select * into r from public.reservations where id=rid and not voided and state in('seated','finished');
    exit when not found;
    list:=case when r.guest_id is null then '{}'::uuid[] else array[r.guest_id] end
     ||array(select m.guest_id from private.crm_reservation_companions m where m.reservation_id=r.id order by m.position,m.guest_id);
    was:=list;
    mine:=array(select x.guest_id from private.crm_reservation_cash_guests x where x.reservation_id=r.id);
    -- Все истории заказов посадки прочитаны — тогда можно и убирать.
    select coalesce(bool_and(exists(select 1 from private.crm_order_numbers k where k.venue_id=o.venue_id and k.table_id=o.table_id and k.opened_at=o.opened_at)
      and not exists(select 1 from private.crm_order_numbers k where k.venue_id=o.venue_id and k.table_id=o.table_id and k.opened_at=o.opened_at and k.clients is null)),false)
     into known from private.crm_reservation_orders o where o.reservation_id=r.id;
    names:=array(select coalesce(g.merged_into,g.id) from private.crm_reservation_orders o
      join private.crm_order_numbers k on k.venue_id=o.venue_id and k.table_id=o.table_id and k.opened_at=o.opened_at
      cross join lateral unnest(k.carried||k.clients)with ordinality u(id,n)
      join private.crm_guests g on g.account_id=p_account and g.id=u.id
     where o.reservation_id=r.id order by o.opened_at,u.n);
    payers:=array(select gl.guest_id from private.crm_reservation_orders o
      join public.venue_tables t on t.id=o.table_id
      join private.crm_guest_checks ch on ch.venue_id=o.venue_id and ch.qr_table_id=t.quickresto_table_id
       and ch.opened_at=o.opened_at and not ch.staff and ch.qr_id is not null
      join private.crm_guest_links gl on gl.venue_id=o.venue_id and gl.qr_id=ch.qr_id and private.crm_name_key(gl.source_data->>'groupTitle')<>'staff'
     where o.reservation_id=r.id order by ch.closed_at,ch.order_id);
    gone:='{}';dropped:='{}';by_name:='{}';by_card:='{}';
    if known then
     gone:=array(select x from unnest(list)x where x=any(mine) and x<>all(names) and x<>all(payers));
     list:=array(select x from unnest(list)with ordinality u(x,n) where x<>all(gone) order by n);
    end if;
    -- Сначала по имени из открытых заказов (только сидящим), затем плательщики.
    for c in select s.id,s.paid from(
       select u.id,false paid,u.n ord from unnest(names)with ordinality u(id,n) where r.state='seated'
       union all select p.id,true,p.n from unnest(payers)with ordinality p(id,n)
      )s join private.crm_guests g on g.account_id=p_account and g.id=s.id and g.archived_at is null
      order by s.paid,s.ord loop
     if c.id=any(list) then
      if c.paid and c.id=any(mine) then by_card:=by_card||c.id;end if;
      continue;
     end if;
     continue when exists(select 1 from private.crm_reservation_removed_guests x where x.reservation_id=r.id and x.guest_id=c.id) or c.id=any(dropped);
     select private.crm_name_key(private.crm_guest_name(g,p_venue)) into nm from private.crm_guests g where g.id=c.id;
     same:=null;
     if c.paid then
      -- Подвязанный по имени тёзка плательщика (сам не плативший) заменяется на плательщика.
      select g.id into same from private.crm_guests g
       where g.id=any(list) and g.id<>all(payers) and private.crm_name_key(private.crm_guest_name(g,p_venue))=nm
        and(g.id=any(by_name) or exists(select 1 from private.crm_reservation_cash_guests x where x.reservation_id=r.id and x.guest_id=g.id and not x.paid))
       limit 1;
     end if;
     if same is not null then
      list:=array_replace(list,same,c.id);dropped:=dropped||same;by_card:=by_card||c.id;
      continue;
     end if;
     -- Уже записана карточка с тем же именем без Quick Resto — это тот же человек.
     continue when exists(select 1 from private.crm_guests g where g.id=any(list) and private.crm_name_key(private.crm_guest_name(g,p_venue))=nm
       and not exists(select 1 from private.crm_guest_links gl where gl.venue_id=p_venue and gl.guest_id=g.id));
     continue when cardinality(list)>=20;
     list:=list||c.id;
     if c.paid then by_card:=by_card||c.id;else by_name:=by_name||c.id;end if;
    end loop;
    exit when list=was and not exists(select 1 from private.crm_reservation_cash_guests x
      where x.reservation_id=r.id and x.guest_id=any(by_card) and not x.paid);
    if attempt=1 then
     perform 1 from public.reservations where id=rid for update skip locked;
     exit when not found;
     continue;
    end if;
    added:=array(select x from unnest(list)x where x<>all(was));
    removed:=array(select x from unnest(was)x where x<>all(list));
    delete from private.crm_reservation_companions where reservation_id=r.id and guest_id=any(removed);
    if list[1] is distinct from r.guest_id then update public.reservations set guest_id=list[1] where id=r.id;end if;
    insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position)
     select p_account,r.id,x.id,coalesce((select max(m.position) from private.crm_reservation_companions m where m.reservation_id=r.id),0)+x.n
     from unnest(list[2:])with ordinality x(id,n)
     where not exists(select 1 from private.crm_reservation_companions m where m.reservation_id=r.id and m.guest_id=x.id);
    delete from private.crm_reservation_cash_guests where reservation_id=r.id and guest_id=any(removed);
    insert into private.crm_reservation_cash_guests(account_id,reservation_id,guest_id,paid)
     select p_account,r.id,x,x=any(by_card) from unnest(added)x on conflict do nothing;
    update private.crm_reservation_cash_guests set paid=true where reservation_id=r.id and guest_id=any(by_card);
    -- Замененный тёзка не возвращается, даже когда плательщика потом уберут.
    insert into private.crm_reservation_removed_guests(account_id,reservation_id,guest_id)
     select p_account,r.id,x from unnest(dropped)x on conflict do nothing;
    exit when list=was;
    if r.state='seated' then
     -- Ревизия растёт: открытая у сотрудника форма не должна молча стереть записанного кассой.
     -- Но пока посадку можно «Отменить», не растёт — иначе отмена откажет.
     undo:=exists(select 1 from private.crm_reservation_requests q where q.reservation_id=r.id and q.reverted_at is null
       and q.action in('create','walk_in','seat') and q.created_at>now()-interval '5 minutes');
     if undo then
      update public.reservations set updated_at=now() where id=r.id;
     else
      update public.reservations set revision=revision+1,updated_at=now() where id=r.id returning revision into rev;
      update private.crm_cash_records set revision=rev where reservation_id=r.id and revision=rev-1;
     end if;
    else
     update public.reservations set updated_at=now() where id=r.id;
    end if;
    perform private.crm_hall_cash_audit(r.id,'updated',jsonb_build_object('action','companions',
     'added',(select coalesce(jsonb_agg(private.crm_guest_name(g,p_venue)),'[]') from private.crm_guests g where g.id=any(added)),
     'removed',(select coalesce(jsonb_agg(private.crm_guest_name(g,p_venue)),'[]') from private.crm_guests g where g.id=any(removed))));
    changed:=changed||added||removed;
   end loop;
  -- Один резерв не должен останавливать гостей остальных.
  exception when others then raise warning 'Гости из кассы, резерв %: %',rid,sqlerrm;
  end;
 end loop;
 if cardinality(changed)>0 then
  begin perform public.crm_guest_metrics_refresh(p_venue,changed);
  exception when others then raise warning 'Статусы гостей из кассы, заведение %: %',p_venue,sqlerrm;
  end;
 end if;
end $function$;

-- Владельцам функций, которые зовут разбор, — доступ к отбору (на проде это один supabase_admin).
do $$declare o name;begin
 for o in select distinct pg_get_userbyid(p.proowner) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in('public','private') and p.proname in('crm_open_orders_save','crm_hall_cash_sync','crm_hall_cash_guests')
    and pg_get_userbyid(p.proowner)<>current_user loop
  execute format('grant execute on function private.crm_hall_cash_todo(uuid,uuid,date) to %I',o);
 end loop;
end $$;

do $$declare o name;begin
 if not has_function_privilege('authenticated','public.crm_hall_period_stamps(uuid,date,date)','execute')
  or has_function_privilege('anon','public.crm_hall_period_stamps(uuid,date,date)','execute')
  or has_function_privilege('authenticated','private.crm_hall_cash_todo(uuid,uuid,date)','execute') then
  raise exception 'Права отметок периода и отбора гостей не выставлены';
 end if;
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)'::regprocedure;
 if not has_function_privilege(o,'private.crm_hall_cash_todo(uuid,uuid,date)','execute') then
  raise exception 'Опрос кассы не может вызвать отбор гостей';
 end if;
end $$;
