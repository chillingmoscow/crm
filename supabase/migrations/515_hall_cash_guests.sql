-- 515. «Резервы»: гости из кассы в посадке (дизайн 2026-12-08-hall-table-guests-design.md, часть 3).
--
-- Авторизованных в открытом заказе сервер читает из его истории («Авторизованы гости <имя>
-- (<группа> N%)») и передаёт сюда: клиент ищется по имени и группе, подходит ровно один. После
-- расчёта по оплаченному чеку добавляется тот, чьей картой платили (чек совпадает с открытым
-- заказом по столу и времени открытия).
-- Касса отвечает только за тех, кого записала сама (crm_reservation_cash_guests): переавторизовали,
-- унесли чек или вернули резерв в «Ждём» — они уходят. Убранного человеком не возвращает.
-- Пересозданы из тел прода: private.crm_hall_cash_sync (шаг 4), public.crm_open_orders_save
-- (перечитывание историй); public.crm_open_orders_history получает шестой аргумент.
-- Заодно по ревью: рассчитавшийся стол ждёт только заказ, появившийся рядом с уходом его чеков
-- (нечитаемая история любого нового заказа держала все столы); число сбоев разбора — в ответе
-- опроса; public.crm_hall_day берёт гостей дня по индексу.
-- Решения владельца 09.12.2026: компания, час после прихода без единого чека, следующий заказ
-- не получает (он — отдельной компании); оплатившая все свои чеки закрывается и при «ничьём»
-- чеке — он достаётся единственной оставшейся, а на освободившемся столе становится новой посадкой.
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение: прежнее приложение клиентов не передаёт (аргумент по умолчанию).

set local lock_timeout='5s';

-- clients: null — историю ещё не читали. carried — клиенты прежнего номера перенесённого заказа:
-- в истории нового номера их авторизации может не быть.
alter table private.crm_order_numbers add column read_at timestamptz,add column clients uuid[],
 add column carried uuid[] not null default '{}';
create index crm_order_numbers_order on private.crm_order_numbers(venue_id,table_id,opened_at);
create index crm_guest_checks_table_opened on private.crm_guest_checks(venue_id,qr_table_id,opened_at);

-- Кого в посадку записала касса: только за них она отвечает. paid — по оплаченному чеку.
create table private.crm_reservation_cash_guests(
 account_id uuid not null,
 reservation_id uuid not null,
 guest_id uuid not null,
 paid boolean not null default false,
 primary key(reservation_id,guest_id),
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_reservation_cash_guests_reservation on private.crm_reservation_cash_guests(account_id,reservation_id);
create index crm_reservation_cash_guests_guest on private.crm_reservation_cash_guests(account_id,guest_id);
-- Кого человек убрал из посадки: касса его в эту посадку не возвращает.
create table private.crm_reservation_removed_guests(
 account_id uuid not null,
 reservation_id uuid not null,
 guest_id uuid not null,
 primary key(reservation_id,guest_id),
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_reservation_removed_guests_reservation on private.crm_reservation_removed_guests(account_id,reservation_id);
create index crm_reservation_removed_guests_guest on private.crm_reservation_removed_guests(account_id,guest_id);
alter table private.crm_reservation_cash_guests enable row level security;
alter table private.crm_reservation_removed_guests enable row level security;
revoke all on table private.crm_reservation_cash_guests,private.crm_reservation_removed_guests from public,anon,authenticated,service_role;

-- «Убрал человек» — только у сидящих и ушедших последних дней (дальше касса не пишет) и только
-- когда пишет пользователь (касса — без него). Ставший главным не убран.
create function private.crm_reservation_guest_gone(p_res uuid,p_guest uuid) returns void
language plpgsql set search_path=public,pg_catalog as $$
begin
 if auth.uid() is null or not exists(select 1 from public.reservations r where r.id=p_res and r.state in('seated','finished')
    and r.business_date>=current_date-3 and r.guest_id is distinct from p_guest)
   or not exists(select 1 from private.crm_guests g where g.id=p_guest) then return;end if;
 insert into private.crm_reservation_removed_guests(account_id,reservation_id,guest_id)
  select r.account_id,r.id,p_guest from public.reservations r where r.id=p_res on conflict do nothing;
 delete from private.crm_reservation_cash_guests where reservation_id=p_res and guest_id=p_guest;
end $$;
create function private.crm_reservation_companion_removed() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if tg_op='INSERT' then
  -- Записал человек — это его гость: касса его не уберёт и не заменит.
  if auth.uid() is not null then
   delete from private.crm_reservation_removed_guests where reservation_id=new.reservation_id and guest_id=new.guest_id;
   delete from private.crm_reservation_cash_guests where reservation_id=new.reservation_id and guest_id=new.guest_id;
  end if;
 else perform private.crm_reservation_guest_gone(old.reservation_id,old.guest_id);
 end if;
 return null;
end $$;
create trigger crm_reservation_companion_removed after insert or delete on private.crm_reservation_companions
 for each row execute function private.crm_reservation_companion_removed();
-- Имя триггера — после crm_reservation_companions_main: тот убирает нового главного из списка.
create function private.crm_reservation_main_removed() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if new.guest_id is not null then
  delete from private.crm_reservation_removed_guests where reservation_id=new.id and guest_id=new.guest_id;
 end if;
 if old.guest_id is not null then perform private.crm_reservation_guest_gone(new.id,old.guest_id);end if;
 return null;
end $$;
create trigger crm_reservation_main_removed after update of guest_id on public.reservations
 for each row when(old.guest_id is distinct from new.guest_id)
 execute function private.crm_reservation_main_removed();
-- Резерв вернулся в «Ждём» (отмена прихода, «Это другие гости», открыли по ошибке): записанные
-- кассой в него не переезжают.
create function private.crm_reservation_cash_unseated() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if new.guest_id is not distinct from old.guest_id
   and exists(select 1 from private.crm_reservation_cash_guests c where c.reservation_id=new.id and c.guest_id=old.guest_id) then
  new.guest_id:=null;
  update private.crm_guest_metrics_runs set refreshed_at=now()-interval '1 day' where venue_id=new.venue_id;
 end if;
 delete from private.crm_reservation_companions m where m.reservation_id=new.id
  and exists(select 1 from private.crm_reservation_cash_guests c where c.reservation_id=new.id and c.guest_id=m.guest_id);
 delete from private.crm_reservation_cash_guests where reservation_id=new.id;
 delete from private.crm_reservation_removed_guests where reservation_id=new.id;
 return new;
end $$;
create trigger crm_reservation_cash_unseated before update of state on public.reservations
 for each row when(old.state in('seated','finished') and new.state='booked')
 execute function private.crm_reservation_cash_unseated();
-- Объединили карточки — отметки переезжают к оставшейся.
create function private.crm_guest_cash_merged() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 insert into private.crm_reservation_removed_guests(account_id,reservation_id,guest_id)
  select x.account_id,x.reservation_id,new.merged_into from private.crm_reservation_removed_guests x where x.guest_id=new.id
   and not exists(select 1 from public.reservations r where r.id=x.reservation_id and r.guest_id=new.merged_into)
   and not exists(select 1 from private.crm_reservation_companions m where m.reservation_id=x.reservation_id and m.guest_id=new.merged_into)
  on conflict do nothing;
 insert into private.crm_reservation_cash_guests(account_id,reservation_id,guest_id,paid)
  select x.account_id,x.reservation_id,new.merged_into,x.paid from private.crm_reservation_cash_guests x where x.guest_id=new.id
  on conflict do nothing;
 delete from private.crm_reservation_removed_guests where guest_id=new.id;
 delete from private.crm_reservation_cash_guests where guest_id=new.id;
 return null;
end $$;
create trigger crm_guest_cash_merged after update of merged_into on private.crm_guests
 for each row when(new.merged_into is not null and old.merged_into is distinct from new.merged_into)
 execute function private.crm_guest_cash_merged();

create function private.crm_name_key(t text) returns text language sql immutable set search_path='' as $$
 select lower(regexp_replace(btrim(coalesce(t,'')),'\s+',' ','g'))
$$;

-- Клиент по строке кассы «<имя> (<группа> N%)»: ровно один гость заведения, иначе никого.
-- Группа не вырезается из строки — в названиях групп бывают скобки; после неё только скидка.
create function private.crm_cash_client(p_venue uuid,p_label text) returns uuid language sql stable set search_path='' as $$
 with s as(select private.crm_name_key(p_label) l),
 hit as(
  select distinct l.guest_id from s,private.crm_guest_links l
  join private.crm_guests g on g.account_id=l.account_id and g.id=l.guest_id and g.archived_at is null
  cross join lateral(select private.crm_name_key(l.source_data->>'name')||' ('||private.crm_name_key(l.source_data->>'groupTitle') head,
    private.crm_name_key(l.source_data->>'name') n,private.crm_name_key(l.source_data->>'groupTitle') gr)k
  where l.venue_id=p_venue and not l.missing and k.n<>'' and k.gr not in('','staff')
   and left(s.l,length(k.head))=k.head and substr(s.l,length(k.head)+1)~'^( -?[0-9]+([.,][0-9]+)? ?%)?\)$'
 )
 select case when(select count(*) from hit)=1 then(select guest_id from hit) end
$$;

-- Посадки: авторизованные в её открытых заказах и плательщики оплаченных чеков — в список;
-- записанные кассой, которых в заказах посадки больше нет, — из списка.
create function private.crm_hall_cash_guests(p_account uuid,p_venue uuid) returns void
language plpgsql set search_path=public,pg_catalog as $$
declare today date;rid uuid;r public.reservations;c record;known boolean;names uuid[];payers uuid[];
 list uuid[];was uuid[];mine uuid[];gone uuid[];dropped uuid[];by_name uuid[];by_card uuid[];added uuid[];removed uuid[];
 changed uuid[]:='{}';nm text;same uuid;rev integer;undo boolean;begin
 select private.crm_business_date(now(),k.tz,k.day_start) into today from private.crm_hall_clock(p_venue)k;
 for rid in select x.id from public.reservations x
   where x.account_id=p_account and x.venue_id=p_venue and not x.voided and x.state in('seated','finished') and x.business_date>=today-1
    and exists(select 1 from private.crm_reservation_orders l where l.reservation_id=x.id) loop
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
end $$;

-- Стол рассчитан, а касса записала не того: кого она записала и крестик. Сегодня и вчера.
create function public.crm_hall_cash_added(p_venue uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then return '[]';end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',private.crm_guest_name(g,p_venue)) order by p.n),'[]')
  from public.reservations r
  cross join lateral(select r.guest_id id,0 n where r.guest_id is not null
    union all select m.guest_id,m.position from private.crm_reservation_companions m where m.reservation_id=r.id)p
  join private.crm_reservation_cash_guests x on x.reservation_id=r.id and x.guest_id=p.id
  join private.crm_guests g on g.account_id=a and g.id=p.id
  where r.id=p_id and r.account_id=a and r.venue_id=p_venue and not r.voided and r.state='finished'
   and r.business_date>=private.crm_venue_today(p_venue)-1);
end $$;
create function public.crm_hall_cash_remove(p_venue uuid,p_id uuid,p_guest uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;nm text;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found or r.voided then raise exception 'Резерв недоступен. Обновите зал';end if;
 if r.state<>'finished' or r.business_date<private.crm_venue_today(p_venue)-1 then
  raise exception 'Так гостя убирают только после расчёта, за сегодня и вчера. Обновите зал';end if;
 -- Уже убран (повтор после потерянного ответа или второе устройство).
 if r.guest_id is distinct from p_guest and not exists(select 1 from private.crm_reservation_companions m where m.reservation_id=r.id and m.guest_id=p_guest) then
  return jsonb_build_object('changed','[]'::jsonb);end if;
 if not exists(select 1 from private.crm_reservation_cash_guests x where x.reservation_id=r.id and x.guest_id=p_guest) then
  raise exception 'Этого гостя записала не касса';end if;
 select private.crm_guest_name(g,p_venue) into nm from private.crm_guests g where g.id=p_guest;
 if r.guest_id=p_guest then
  update public.reservations set guest_id=(select m.guest_id from private.crm_reservation_companions m
    where m.reservation_id=r.id order by m.position,m.guest_id limit 1),updated_at=now() where id=r.id;
 else
  delete from private.crm_reservation_companions where reservation_id=r.id and guest_id=p_guest;
  update public.reservations set updated_at=now() where id=r.id;
 end if;
 delete from private.crm_reservation_cash_guests where reservation_id=r.id and guest_id=p_guest;
 insert into private.crm_reservation_removed_guests(account_id,reservation_id,guest_id) values(a,r.id,p_guest) on conflict do nothing;
 perform private.crm_hall_cash_audit(r.id,'updated',jsonb_build_object('action','companions','fromCash',false,
  'added','[]'::jsonb,'removed',jsonb_build_array(nm)));
 return jsonb_build_object('changed',jsonb_build_array(p_guest));
end $$;
revoke all on function public.crm_hall_cash_added(uuid,uuid),public.crm_hall_cash_remove(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_hall_cash_added(uuid,uuid),public.crm_hall_cash_remove(uuid,uuid,uuid) to authenticated;

CREATE OR REPLACE FUNCTION private.crm_hall_cash_sync(p_account uuid, p_venue uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
 SET lock_timeout TO '300ms'
AS $function$
declare tz text;dsh integer;today date;r public.reservations;c private.crm_cash_records;o record;ids uuid[];
 since timestamptz;gone timestamptz;left_at timestamptz;nxt timestamptz;dur integer;
begin
 -- «Отменить» посадку и опрос кассы могли пройти одновременно: чек не держат те, кто не сидел.
 delete from private.crm_reservation_orders l using public.reservations x
  where x.id=l.reservation_id and l.account_id=p_account and l.venue_id=p_venue and(x.voided or x.state in('booked','cancelled','no_show'));
 -- Касса не отвечает — ничего не закрываем и не создаём.
 if not exists(select 1 from private.crm_open_orders_state s where s.venue_id=p_venue and s.ok_at is not null and s.down_since is null) then return;end if;
 select k.tz,k.day_start into tz,dsh from private.crm_hall_clock(p_venue)k;
 today:=private.crm_business_date(now(),tz,dsh);

 -- 0. Стол закрыла касса, а чек снова на ней (пропадал по сбою): гости всё ещё за столом.
 for r in select x.* from public.reservations x
   where x.account_id=p_account and x.venue_id=p_venue and x.state='finished' and not x.voided and x.business_date=today
    and exists(select 1 from private.crm_reservation_orders l where l.reservation_id=x.id and l.closed_revision=x.revision and l.missed=0)
   for update skip locked loop
  begin
   update public.reservations set state='seated',finished_at=null,revision=revision+1,updated_at=now() where id=r.id returning * into r;
   perform private.crm_hall_periods_sync(r.id);
   -- Нетронутая до закрытия посадка кассы остаётся нетронутой.
   update private.crm_cash_records set revision=r.revision where reservation_id=r.id and revision=r.revision-2;
   update private.crm_reservation_orders set closed_revision=null where reservation_id=r.id;
   perform private.crm_hall_cash_audit(r.id,'reverted','{"reverted":"finish"}');
  exception when exclusion_violation then null;
  end;
 end loop;

 -- 1. Все чеки компании ушли с кассы две проверки подряд.
 for r in select x.* from public.reservations x
   where x.account_id=p_account and x.venue_id=p_venue and x.state='seated' and not x.voided and x.business_date=today
    and exists(select 1 from private.crm_reservation_orders l where l.reservation_id=x.id)
    and not exists(select 1 from private.crm_reservation_orders l where l.reservation_id=x.id and l.missed<2)
   for update skip locked loop
  -- Новый заказ с непрочитанной историей может быть этим же чеком после переезда.
  continue when exists(select 1 from private.crm_order_numbers k join public.venue_table_orders v
     on v.venue_id=k.venue_id and v.table_id=k.table_id and v.opened_at=k.opened_at
    where k.venue_id=p_venue and not k.checked and v.first_seen>now()-interval '10 minutes'
     and k.opened_at>(select max(l.opened_at) from private.crm_reservation_orders l where l.reservation_id=r.id)
     and exists(select 1 from private.crm_reservation_orders l where l.reservation_id=r.id
       and v.first_seen between l.gone_at-interval '2 minutes' and l.gone_at+interval '2 minutes'));
  select max(l.gone_at) into gone from private.crm_reservation_orders l where l.reservation_id=r.id;
  select * into c from private.crm_cash_records k where k.reservation_id=r.id;
  -- Открыли по ошибке: касса записала, человек не трогал, прошло меньше 10 минут.
  if c.reservation_id is not null and c.revision=r.revision and not c.moved and gone-r.arrived_at<interval '10 minutes' then
   if c.kind='walk_in' then
    perform private.crm_hall_cash_audit(r.id,'deleted','{"reason":"Заказ на кассе удалён сразу после открытия"}');
    -- Сначала связи: иначе триггер удаления запомнит эти чеки как «больше не записывать».
    delete from private.crm_reservation_orders where reservation_id=r.id;
    delete from public.reservations where id=r.id;
    continue;
   end if;
   begin
    update public.reservations set state='booked',arrived_at=null,late_min=null,revision=revision+1,updated_at=now() where id=r.id;
    perform private.crm_hall_periods_sync(r.id);
    delete from private.crm_cash_records where reservation_id=r.id;
    perform private.crm_hall_cash_audit(r.id,'reverted','{"reverted":"seat"}');
    continue;
   exception when exclusion_violation then null; -- стол уже держит другой резерв — просто закрываем
   end;
  end if;
  left_at:=greatest(least(coalesce(gone,now()),now()),r.arrived_at,
   (select max(x.since) from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null));
  update public.reservations set state='finished',finished_at=left_at,revision=revision+1,updated_at=now() where id=r.id returning * into r;
  perform private.crm_hall_periods_sync(r.id);
  update private.crm_reservation_orders set closed_revision=r.revision where reservation_id=r.id;
  -- «Отменить» действие, сделанное до расчёта, вернуло бы уже ушедших.
  update private.crm_reservation_requests set reverted_at=now() where reservation_id=r.id and reverted_at is null;
  perform private.crm_hall_cash_audit(r.id,'finished');
 end loop;

 -- 2. Ничьи чеки сегодняшнего дня. Новый номер ждёт чтения истории (переезд?) не дольше 3 минут
 -- с появления в опросе; более поздний чек того же стола ждёт вместе с ним — историю читают по
 -- одному, а записывать их надо по порядку открытия.
 for o in select v.table_id,v.opened_at,v.first_seen,v.guests,t.quickresto_table_id qr,coalesce(g.shared,false) shared
   from public.venue_table_orders v join public.venue_tables t on t.id=v.table_id
   left join private.crm_ignored_orders g on g.venue_id=v.venue_id and g.table_id=v.table_id and g.opened_at=v.opened_at
   where v.account_id=p_account and v.venue_id=p_venue and private.crm_business_date(v.opened_at,tz,dsh)=today
    and(g.venue_id is null or g.shared)
    and not exists(select 1 from private.crm_reservation_orders l where l.venue_id=v.venue_id and l.table_id=v.table_id and l.opened_at=v.opened_at)
    and not exists(select 1 from private.crm_order_numbers k join public.venue_table_orders w
       on w.venue_id=k.venue_id and w.table_id=k.table_id and w.opened_at=k.opened_at
      where k.venue_id=v.venue_id and k.table_id=v.table_id and k.opened_at<=v.opened_at
       and not k.checked and w.first_seen>now()-interval '3 minutes')
   order by v.opened_at,v.table_id loop
  perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||o.table_id::text,0));
  ids:=array(select x.reservation_id from public.reservation_tables x join public.reservations s on s.id=x.reservation_id
    where x.table_id=o.table_id and x.released_at is null and x.active and s.account_id=p_account and s.venue_id=p_venue
     and s.state='seated' and not s.voided and s.business_date=today
     and not(o.opened_at>s.arrived_at+interval '1 hour'
      and not exists(select 1 from private.crm_reservation_orders l where l.reservation_id=s.id)));
  if cardinality(ids)>=2 then
   insert into private.crm_ignored_orders(venue_id,table_id,opened_at,shared) values(p_venue,o.table_id,o.opened_at,true) on conflict do nothing;
   continue;
  end if;
  if cardinality(ids)=1 then
   continue when o.shared and exists(select 1 from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
     where fx.table_id=o.table_id and f.account_id=p_account and f.venue_id=p_venue and f.business_date=today and f.state='finished' and not f.voided
      and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at
      and not(o.opened_at>f.arrived_at+interval '1 hour'
      and not exists(select 1 from private.crm_reservation_orders l where l.reservation_id=f.id))
      and not private.crm_hall_left_before(f.id,f.finished_at));
   select * into r from public.reservations where id=ids[1];
   -- С какого времени чек может быть их: пересаженные — с пересадки, без резерва — с прихода.
   select case when x.since>r.arrived_at+interval '1 minute' then x.since-interval '5 minutes'
      when r.channel='walk_in' then r.arrived_at-interval '10 minutes'
      else least(r.arrived_at,r.starts_at)-interval '30 minutes' end into since
    from public.reservation_tables x where x.reservation_id=r.id and x.table_id=o.table_id and x.released_at is null;
   -- Первый чек или раздельный счёт; открытый после расчёта — уже следующих гостей.
   if o.opened_at>=since and not private.crm_hall_left_before(r.id,o.first_seen)
     and not private.crm_hall_said_no(r.id,p_venue,o.qr,o.opened_at) then
    insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
     values(p_account,p_venue,r.id,o.table_id,o.opened_at) on conflict do nothing;
    delete from private.crm_ignored_orders g where g.venue_id=p_venue and g.table_id=o.table_id and g.opened_at=o.opened_at;
   end if;
   continue;
  end if;
  -- Открыт при компании, стол которой уже закрыли, — не новые гости.
  continue when exists(select 1 from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
    where fx.table_id=o.table_id and f.account_id=p_account and f.venue_id=p_venue and f.business_date=today and f.state='finished' and not f.voided
     and(fx.released_at is null or o.opened_at<=fx.released_at)
     and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at
     and not private.crm_hall_left_before(f.id,o.first_seen)
     and not(o.opened_at>f.arrived_at+interval '1 hour'
      and not exists(select 1 from private.crm_reservation_orders l where l.reservation_id=f.id))
     and not(o.shared and private.crm_hall_left_before(f.id,f.finished_at)));
  select b.* into r from public.reservations b join public.reservation_tables x on x.reservation_id=b.id and x.released_at is null
   where x.table_id=o.table_id and b.account_id=p_account and b.venue_id=p_venue and b.state='booked' and not b.voided and b.business_date=today
    and o.opened_at>=b.starts_at-interval '30 minutes' and o.opened_at<b.starts_at+make_interval(mins=>b.duration_min)
    and now()<b.starts_at+make_interval(mins=>b.duration_min)
    and not private.crm_hall_said_no(b.id,p_venue,o.qr,o.opened_at)
   order by abs(extract(epoch from o.opened_at-b.starts_at)),b.starts_at,b.id limit 1 for update of b;
  if found then
   -- Приход по кассе: время открытия чека, опоздание не пишется.
   update public.reservations set state='seated',arrived_at=o.opened_at,late_min=null,revision=revision+1,updated_at=now()
    where id=r.id returning * into r;
   perform private.crm_hall_periods_sync(r.id);
   update private.crm_reservation_requests set reverted_at=now() where reservation_id=r.id and reverted_at is null;
   insert into private.crm_cash_records(reservation_id,account_id,venue_id,kind,revision)
    values(r.id,p_account,p_venue,'arrival',r.revision)
    on conflict(reservation_id) do update set kind='arrival',revision=excluded.revision,moved=false,guests_unknown=false;
   perform private.crm_hall_cash_audit(r.id,'seated');
  else
   select min(lower(x.period)) into nxt from public.reservation_tables x where x.table_id=o.table_id and x.active and x.holds and lower(x.period)>o.opened_at;
   dur:=greatest(30,least(180,coalesce(floor(extract(epoch from nxt-o.opened_at)/60)::integer,180)));
   if o.opened_at+make_interval(mins=>dur)<=now() then
    dur:=least(900,(ceil(extract(epoch from now()-o.opened_at)/1800)::integer+1)*30);
   end if;
   insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,state,confirmed,arrived_at,late_min,channel,created_by)
    values(p_account,p_venue,today,o.opened_at,dur,greatest(1,least(60,o.guests)),'seated',true,o.opened_at,0,'walk_in',null) returning * into r;
   insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
    select p_account,r.id,o.table_id,o.opened_at,tstzrange(b.lo,b.hi),true
    from private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,o.opened_at)b;
   update public.reservations set deposit=private.crm_reservation_deposit(null,r.id,r.starts_at,r.duration_min) where id=r.id;
   insert into private.crm_cash_records(reservation_id,account_id,venue_id,kind,revision,guests_unknown)
    values(r.id,p_account,p_venue,'walk_in',r.revision,o.guests<=0);
   perform private.crm_hall_cash_audit(r.id,'seated','{"walkIn":true}');
  end if;
  insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
   values(p_account,p_venue,r.id,o.table_id,o.opened_at) on conflict do nothing;
  delete from private.crm_ignored_orders g where g.venue_id=p_venue and g.table_id=o.table_id and g.opened_at=o.opened_at;
 end loop;

 -- 3. Число гостей посадки без резерва повторяет кассу, пока её не трогал человек.
 for o in select x.id,least(60,sum(v.guests))::integer guests,x.party_size,k.guests_unknown unknown
   from private.crm_cash_records k join public.reservations x on x.id=k.reservation_id
   join private.crm_reservation_orders l on l.reservation_id=x.id
   left join public.venue_table_orders v on v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at
   where k.venue_id=p_venue and k.kind='walk_in' and k.revision=x.revision and x.state='seated' and not x.voided and x.business_date=today
   group by x.id,k.guests_unknown having bool_and(v.table_id is not null) and sum(v.guests)>0 loop
  continue when o.guests=o.party_size and not o.unknown;
  -- Ревизия не растёт: открытое у хостес действие не должно отклоняться из-за кассы
  -- («Изменить» шлёт только то, что поменял человек).
  update public.reservations set party_size=o.guests,updated_at=now() where id=o.id;
  update private.crm_cash_records set guests_unknown=false where reservation_id=o.id;
 end loop;

 -- 4. Авторизованные на кассе и плательщики — в посадку (515). Сбой здесь не отменяет посадки.
 begin
  perform private.crm_hall_cash_guests(p_account,p_venue);
 exception when others then raise warning 'Гости из кассы, заведение %: %',p_venue,sqlerrm;
 end;
end $function$;

CREATE OR REPLACE FUNCTION public.crm_open_orders_save(p_account uuid, p_venues uuid[], p_rows jsonb, p_ok boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare vs uuid[];n integer:=0;v uuid;pending jsonb;failed integer:=0;begin
 if p_account is null or p_ok is null then raise exception 'Не указан аккаунт или итог опроса';end if;
 select coalesce(array_agg(x.id order by x.id),'{}') into vs from public.venues x
  where x.account_id=p_account and x.id=any(coalesce(p_venues,'{}'::uuid[]));
 if cardinality(vs)=0 then return jsonb_build_object('changed',0,'pending','[]'::jsonb);end if;
 -- Два опроса одного аккаунта (наложившиеся тики) пишут по очереди.
 perform pg_advisory_xact_lock(hashtextextended('crm_open_orders:'||p_account::text,0));
 if not p_ok then
  -- Начало сбоя — пульс: экран узнаёт о нём без опроса.
  for v in select u from unnest(vs)u where not exists(
    select 1 from private.crm_open_orders_state s where s.venue_id=u and s.down_since is not null) loop
   perform private.station_pulse_send(v,'orders');
  end loop;
  insert into private.crm_open_orders_state(venue_id,account_id,ok_at,down_since)
   select u,p_account,null,now() from unnest(vs)u
  on conflict(venue_id) do update set down_since=coalesce(crm_open_orders_state.down_since,now()),account_id=excluded.account_id;
  return jsonb_build_object('changed',0,'pending','[]'::jsonb);
 end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'Заказы — массив';end if;
 with src as(
  -- Два заказа на одном столе с одним временем открытия — один заказ экрана: суммы и гости
  -- складываются, а не теряются.
  select t.account_id,t.venue_id,t.id table_id,max(r."orderId") order_id,r."openedAt" opened_at,
   round(greatest(least(sum(coalesce(r.total,0)),9999999999),-9999999999),2) total,
   greatest(0,least(sum(coalesce(r.guests,0)),500))::integer guests,
   left(min(nullif(trim(r.waiter),'')),120) waiter
  from jsonb_to_recordset(p_rows) r("venueId" uuid,"tableId" uuid,"orderId" bigint,"openedAt" timestamptz,total numeric,guests integer,waiter text)
  join public.venue_tables t on t.id=r."tableId" and t.venue_id=r."venueId" and t.account_id=p_account and t.archived_at is null
  where r."venueId"=any(vs) and r."orderId" is not null and r."openedAt" is not null
  group by t.account_id,t.venue_id,t.id,r."openedAt"
 ),del as(
  delete from public.venue_table_orders o where o.account_id=p_account and o.venue_id=any(vs)
   and not exists(select 1 from src s where s.venue_id=o.venue_id and s.table_id=o.table_id and s.opened_at=o.opened_at)
  returning 1
 ),ins as(
  insert into public.venue_table_orders as o(account_id,venue_id,table_id,order_id,opened_at,total,guests,waiter)
  select account_id,venue_id,table_id,order_id,opened_at,total,guests,waiter from src
  on conflict(venue_id,table_id,opened_at) do update set total=excluded.total,guests=excluded.guests,
   waiter=excluded.waiter,account_id=excluded.account_id,updated_at=now()
  where(o.total,o.guests,o.waiter,o.account_id) is distinct from(excluded.total,excluded.guests,excluded.waiter,excluded.account_id)
  returning 1
 )
 select(select count(*) from del)+(select count(*) from ins) into n;
 -- 509: номера на терминале и где стоит каждый заказ — по ним узнаётся перенос. Номер на
 -- другом месте — другой заказ: историю читаем заново.
 delete from private.crm_order_numbers k where k.venue_id=any(vs) and k.seen_at<now()-interval '2 days';
 insert into private.crm_order_numbers as k(account_id,venue_id,number,table_id,opened_at,order_id)
  select distinct on(t.venue_id,r.number) t.account_id,t.venue_id,r.number,t.id,r."openedAt",v.order_id
  from jsonb_to_recordset(p_rows) r("venueId" uuid,"tableId" uuid,"openedAt" timestamptz,number text)
  join public.venue_tables t on t.id=r."tableId" and t.venue_id=r."venueId" and t.account_id=p_account and t.archived_at is null
  join public.venue_table_orders v on v.venue_id=t.venue_id and v.table_id=t.id and v.opened_at=r."openedAt"
  where r."venueId"=any(vs) and length(r.number) between 1 and 32
  order by t.venue_id,r.number,r."openedAt" desc
 on conflict(venue_id,number) do update set table_id=excluded.table_id,opened_at=excluded.opened_at,order_id=excluded.order_id,seen_at=now(),
  checked=k.checked and(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at),
  transferred=k.transferred and(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at),
  attempts=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.attempts else 0 end,
  read_at=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.read_at end,
  clients=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.clients end,
  tried_at=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.tried_at end;
-- 512: сколько проверок подряд записанного чека нет на кассе.
 update private.crm_reservation_orders l set missed=0,gone_at=null where l.venue_id=any(vs) and l.missed>0
  and exists(select 1 from public.venue_table_orders v where v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at);
 update private.crm_reservation_orders l set missed=l.missed+1,gone_at=coalesce(l.gone_at,now()) where l.venue_id=any(vs) and l.missed<2
  and not exists(select 1 from public.venue_table_orders v where v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at);
 delete from private.crm_ignored_orders g where g.venue_id=any(vs) and g.opened_at<now()-interval '3 days';
 select coalesce(jsonb_agg(jsonb_build_object('venueId',q.venue_id,'number',q.number,'again',q.again)
   order by q.again,q.read_at nulls first,q.opened_at desc),'[]') into pending
 from(
 select k.venue_id,k.number,k.read_at,k.opened_at,k.checked again,
   row_number() over(partition by k.checked order by k.read_at nulls first,k.opened_at desc) pos
  from private.crm_order_numbers k join public.venue_table_orders o on o.venue_id=k.venue_id and o.table_id=k.table_id and o.opened_at=k.opened_at
  where k.venue_id=any(vs) and(
   -- Пять раз подряд, дальше раз в пять минут: касса могла быть занята.
   (not k.checked and(k.attempts<5 or(k.attempts<20 and k.tried_at<now()-interval '5 minutes')))
   -- 515: заказы сидящих перечитываем — гостей авторизуют не сразу. Не больше двух за опрос.
   or(k.checked and(k.read_at is null or k.read_at<now()-case when o.updated_at>k.read_at then interval '1 minute'
      when o.first_seen>now()-interval '20 minutes' then interval '2 minutes' else interval '5 minutes' end)
    and exists(select 1 from private.crm_reservation_orders l join public.reservations x on x.id=l.reservation_id
      where l.venue_id=k.venue_id and l.table_id=k.table_id and l.opened_at=k.opened_at and x.state='seated' and not x.voided)))
 )q where not q.again or q.pos<=2;
 -- Конец сбоя — пульс (пометка «касса не отвечает» уходит с экрана).
 for v in select s.venue_id from private.crm_open_orders_state s where s.venue_id=any(vs) and s.down_since is not null loop
  perform private.station_pulse_send(v,'orders');
 end loop;
 insert into private.crm_open_orders_state(venue_id,account_id,ok_at,down_since)
  select u,p_account,now(),null from unnest(vs)u
 on conflict(venue_id) do update set ok_at=now(),down_since=null,account_id=excluded.account_id;
 -- 512: сбой разбора одного заведения не должен останавливать опрос кассы.
 foreach v in array vs loop
  begin
   perform private.crm_hall_cash_sync(p_account,v);
  exception when others then failed:=failed+1;raise warning 'Синхронизация резервов с кассой, заведение %: %',v,sqlerrm;
  end;
 end loop;
 return jsonb_build_object('changed',n,'pending',pending,'failed',failed);
end $function$;

CREATE OR REPLACE FUNCTION public.crm_hall_day(p_venue uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;dsh integer;d date;details boolean:=public.has_permission('crm.view_guest_details');
 device boolean:=private.crm_hall_device_allowed(p_venue);rows jsonb;carry jsonb;tbls jsonb;halls jsonb;today date;unclosed jsonb;
 orders jsonb:='[]';down timestamptz;
 can_manage boolean:=public.has_permission('crm.manage_reservations');can_cancel boolean:=public.has_permission('crm.cancel_reservation');begin
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 d:=coalesce(p_date,today);
 -- Незакрытое с прошлых дней — строка на сегодняшнем экране: брони «ждём» за 7 рабочих
 -- дней (закрыть — право отмены) и гости, которые ещё сидят с любого прошлого дня
 -- (crm_hall_open_seats; закрыть стол — право менять брони). Только тем, кто может их
 -- закрыть; переход — на самый ранний такой день.
 if d=today and device and(can_manage or can_cancel) then
  select case when count(*)>0 then jsonb_build_object('count',count(*),'firstDate',min(r.business_date)) end into unclosed
  from public.reservations r where r.account_id=a and r.venue_id=p_venue and r.business_date<d and not r.voided
   and((r.state='booked' and can_cancel and r.business_date>=d-7)
    or(can_manage and r.id in(select o.reservation_id from private.crm_hall_open_seats(a,p_venue)o)));
 end if;
 -- 486: открытые заказы Quick Resto («Занят по кассе») и начало сбоя опроса — только
 -- на сегодняшнем экране.
 if d=today then
  select coalesce(jsonb_agg(jsonb_build_object('tableId',o.table_id,'orderId',o.order_id,'openedAt',o.opened_at,
    'total',trim_scale(o.total),'guests',o.guests,'waiter',o.waiter,
    -- 505: чек уже записан в посадку — или открыт при компании, стол которой уже закрыли.
    'reservationId',coalesce(
     (select l.reservation_id from private.crm_reservation_orders l join public.reservations lr on lr.id=l.reservation_id
       where l.account_id=a and l.venue_id=p_venue and l.table_id=o.table_id and l.opened_at=o.opened_at
        and not lr.voided and lr.state in('seated','finished')),
     (select f.id from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
       where fx.account_id=a and fx.table_id=o.table_id and f.account_id=a and f.venue_id=p_venue and f.business_date=today and f.state='finished' and not f.voided
        and(fx.released_at is null or o.opened_at<=fx.released_at)
        and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at
        -- 511: открытый после их расчёта — не их, даже если стол закрыли позже.
        and not private.crm_hall_left_before(f.id,o.first_seen) limit 1))) order by o.opened_at,o.table_id),'[]') into orders
  from public.venue_table_orders o where o.account_id=a and o.venue_id=p_venue;
  -- Опрос давно не приходил (обработчик стоит, пауза после 429) — тоже сбой: с последнего
  -- ответа, которому поверили.
  select coalesce(s.down_since,case when s.ok_at<now()-interval '5 minutes' then s.ok_at end) into down
  from private.crm_open_orders_state s where s.venue_id=p_venue;
 end if;
 -- Брони дня (carry=false) и, на сегодняшнем экране, гости прошлых дней, которые ещё
 -- сидят (carry=true, crm_hall_open_seats, без ограничения давности): их стол занят и
 -- сегодня. Отдаются отдельным массивом carryOver — в брони дня они не входят.
 with rs as(
  select r.*,false carry from public.reservations r where r.account_id=a and r.venue_id=p_venue and r.business_date=d and not r.voided
  union all
  select r.*,true from public.reservations r where d=today and r.account_id=a and r.venue_id=p_venue and r.business_date<d
   and r.id in(select o.reservation_id from private.crm_hall_open_seats(a,p_venue)o)
 ),tabs as(
  -- Текущие столы брони: строки, закрытые пересадкой, — история, не стол гостей.
  -- stints — занятость столов, как её держит ограничение базы (сидят — с прихода,
  -- ушли — до ухода, прежний стол — до пересадки): клиент проверяет столы по ним.
  -- Текущий стол — по тому же правилу (crm_hall_table_bounds); сидящие держат его и
  -- после конца брони — до «сейчас» (как «ещё занят», crm_hall_occupied), такой отрезок
  -- помечен overstay: клиент не выводит его из своих часов. tableSince — с какого
  -- момента бронь держит каждый текущий стол (и с пустым периодом): «Изменить»
  -- считает оставшиеся столы от него, как база (crm_hall_table_periods).
  select x.reservation_id,
   coalesce(jsonb_agg(x.table_id order by t.sort_order,t.code)filter(where x.released_at is null),'[]') ids,
   coalesce(jsonb_object_agg(x.table_id,x.since)filter(where x.released_at is null),'{}') since,
   coalesce(jsonb_agg(jsonb_build_object('tableId',x.table_id,'from',s.lo,'to',s.hi,'current',x.released_at is null,'overstay',s.overstay) order by s.lo)
    filter(where x.active and(s.lo<s.hi or s.overstay)),'[]') stints
  from public.reservation_tables x join public.venue_tables t on t.id=x.table_id join rs on rs.id=x.reservation_id
  cross join lateral private.crm_hall_table_bounds(rs.state,rs.starts_at,rs.duration_min,rs.arrived_at,rs.finished_at,x.since)b
  cross join lateral(select x.released_at is null and rs.state='seated' and b.hi<=now() overstay)o
  cross join lateral(select case when x.released_at is null then b.lo else lower(x.period) end lo,
   case when x.released_at is not null then upper(x.period) when o.overstay then now() else b.hi end hi,o.overstay)s
  where x.account_id=a
  group by x.reservation_id
 ),gs as(
  select g.id,g.phone_key,g.face_id,g.cars,g.rules_ack_at,private.crm_guest_data(g,p_venue) data from private.crm_guests g
  where g.account_id=a and g.id=any(array(select guest_id from rs where guest_id is not null))
 ),st as(
  select * from private.crm_guest_stats_many(a,array(select distinct guest_id from rs where guest_id is not null))
 ),fav as(
  select * from private.crm_guest_fav_tables(a,p_venue,array(select distinct guest_id from rs where guest_id is not null))
 )
 select coalesce(jsonb_agg(o.j order by o.s,o.id)filter(where not o.carry),'[]'),coalesce(jsonb_agg(o.j order by o.s,o.id)filter(where o.carry),'[]') into rows,carry
 from(select rs.carry,rs.starts_at s,rs.id,jsonb_build_object(
   'id',rs.id,'revision',rs.revision,'tableIds',coalesce(tabs.ids,'[]'),'stints',coalesce(tabs.stints,'[]'),'tableSince',coalesce(tabs.since,'{}'),'guestId',rs.guest_id,'startsAt',rs.starts_at,'durationMin',rs.duration_min,
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'autoFinished',rs.auto_finished,'cashResolved',rs.cash_resolved,
   'fromCash',exists(select 1 from private.crm_reservation_orders l where l.reservation_id=rs.id),'channel',rs.channel,
   -- 512: сделано кассой; untouched — человек посадку не менял. paid — для прежней сборки.
   'paid',false,
   'cash',(select jsonb_build_object('kind',k.kind,'untouched',k.revision=rs.revision,'guestsUnknown',k.guests_unknown and k.revision=rs.revision)
     from private.crm_cash_records k where k.reservation_id=rs.id),
   'wishes',rs.wishes,'wants',rs.wants,'cars',case when details then to_jsonb(rs.cars) else '[]' end,
   -- «Кальян к приходу» + handed: мастер отметил «Передал(а)» (485) к нынешнему началу резерва —
   -- отметка на карточке стола гаснет; перенос резерва — снова не передан.
   'hookah',case when jsonb_typeof(rs.hookah)='object' then rs.hookah||jsonb_build_object('handed',exists(select 1 from private.crm_hall_alert_acks k
    where k.reservation_id=rs.id and k.kind='hookah' and k.starts_at=rs.starts_at)) end,
   'rulesAck',rs.rules_ack,
   'deposit',rs.deposit-'changedById','createdAt',rs.created_at,
   -- 482: «Условия» мероприятия (без id автора).
   'eventTerms',rs.event_terms-'changedById',
   -- Пропуск на парковку: в резерве записан автомобиль (сами номера — с правом на
   -- подробности); отметка «Пропуск заказан» — кто и когда.
   'needsPass',cardinality(rs.cars)>0,
   'pass',case when rs.pass_ordered_at is not null then jsonb_build_object('orderedAt',rs.pass_ordered_at,
    'by',(select coalesce(nullif(trim(concat_ws(' ',p.first_name,p.last_name)),''),'Пользователь') from public.profiles p where p.id=rs.pass_ordered_by)) end,
   'guest',case when gs.id is not null then jsonb_build_object(
    'id',gs.id,'name',coalesce(nullif(trim(gs.data->>'name'),''),'без имени'),
    'phone',case when details and gs.phone_key is not null then '+7'||gs.phone_key end,
    'flags',jsonb_build_object('regular',coalesce((gs.data->>'regular')::boolean,false),'faceId',gs.face_id,
     'birthdayToday',coalesce((gs.data->>'day')::integer=extract(day from d)::integer and(gs.data->>'month')::integer=extract(month from d)::integer,false),
     'rulesAck',gs.rules_ack_at is not null),
    'stats',coalesce(st.stats,'{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'),
    'note',case when details then nullif(trim(gs.data->>'note'),'') end,
    -- Анкета по группам (характер, увлечения, напитки, перемещения) — метки «Что важно знать».
    'prefs',case when details then(select coalesce(jsonb_agg(jsonb_build_object('kind',q.k,'values',q.vals) order by q.src),'[]') from(
      select p.src,p.k,jsonb_agg(trim(p.v) order by p.o) vals from(
       select 1 src,'personality' k,e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(gs.data->'personality')='array' then gs.data->'personality' else '[]' end)with ordinality e(v,o)
       union all select 2,'hobbies',e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(gs.data->'hobbies')='array' then gs.data->'hobbies' else '[]' end)with ordinality e(v,o)
       union all select 3,'alcohol',1,gs.data->>'alcohol' union all select 4,'mobility',1,gs.data->>'mobility')p
      where nullif(trim(p.v),'') is not null group by p.src,p.k)q) else '[]' end,
    'group',gs.data->>'groupTitle','discount',gs.data->'discountPercent',
    'favTables',coalesce(fav.ids,'[]'),
    'cars',case when details then to_jsonb(gs.cars) else '[]' end) end,
   -- 514: кто сидит вместе с главным гостем — в порядке добавления.
   'companions',(select coalesce(jsonb_agg(jsonb_build_object('id',g.id,
      'name',coalesce(nullif(trim(private.crm_guest_data(g,p_venue)->>'name'),''),'без имени')) order by c.position),'[]')
     from private.crm_reservation_companions c join private.crm_guests g on g.account_id=c.account_id and g.id=c.guest_id
     where c.reservation_id=rs.id))
   -- Гость с прошлого дня: его рабочая дата — экран открывает бронь в том дне.
   ||case when rs.carry then jsonb_build_object('businessDate',rs.business_date) else '{}' end j
  from rs left join tabs on tabs.reservation_id=rs.id left join gs on gs.id=rs.guest_id left join st on st.guest_id=rs.guest_id left join fav on fav.guest_id=rs.guest_id)o;
 -- Столы: живые и архивные, на которых есть брони этого дня (и гости с прошлых дней).
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'hallId',t.hall_id,'code',t.code,'name',t.name,'minGuests',t.min_guests,'maxGuests',t.max_guests,
   'comfortGuests',coalesce(t.comfort_guests,t.max_guests),'seatingNote',t.seating_note,'description',t.description,
   'console',t.console,'isVip',t.is_vip,'vipHourPrice',trim_scale(t.vip_hour_price),'sortOrder',t.sort_order,'closedOn',t.closed_on,
   'closedToday',t.closed_on is not distinct from d,'closedReason',case when t.closed_on is not distinct from d then t.closed_reason end,'archived',t.archived_at is not null) order by h.sort_order,h.created_at,t.sort_order,t.code),'[]') into tbls
 from public.venue_tables t join public.venue_halls h on h.id=t.hall_id
 where t.account_id=a and t.venue_id=p_venue and(t.archived_at is null or t.id in(
  select x.table_id from public.reservation_tables x join public.reservations r on r.id=x.reservation_id where r.account_id=a and r.venue_id=p_venue and r.business_date=d and not r.voided)
  or(d=today and t.id in(select o.table_id from private.crm_hall_open_seats(a,p_venue)o)));
 select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'sortOrder',h.sort_order) order by h.sort_order,h.created_at),'[]') into halls from public.venue_halls h where h.venue_id=p_venue;
 return jsonb_build_object('venueId',p_venue,'now',now(),'businessDate',d,'timezone',tz,'dayStartHour',dsh,'halls',halls,'tables',tbls,'reservations',rows,'carryOver',carry,
  'canManage',device and can_manage,'canCancel',device and can_cancel,'canSeeDetails',details,'unclosed',unclosed,
  'openOrders',orders,'ordersDownSince',down);
end $function$;

drop function public.crm_open_orders_history(uuid,uuid,text,text,boolean);
create function public.crm_open_orders_history(p_account uuid,p_venue uuid,p_number text,p_from text,p_ok boolean,p_clients jsonb default null) returns text
language plpgsql security definer set search_path=public,pg_catalog as $$
declare res text;ids uuid[];origin uuid[];fresh boolean:=false;begin
 -- Перенесли весь заказ (прежний закрылся) — его клиенты переезжают с ним.
 select k.carried||coalesce(k.clients,'{}') into origin from private.crm_order_numbers k
  where k.account_id=p_account and k.venue_id=p_venue and k.number=p_from
   and not exists(select 1 from public.venue_table_orders v where v.venue_id=p_venue and v.table_id=k.table_id and v.opened_at=k.opened_at);
 res:=private.crm_hall_order_moved(p_account,p_venue,p_number,p_from,p_ok);
 if res not in('skip','retry') and cardinality(origin)>0 then
  update private.crm_order_numbers set carried=origin where account_id=p_account and venue_id=p_venue and number=p_number;
 end if;
 -- 515: когда читали (и при сбое — следующий срок) и кто авторизован.
 update private.crm_order_numbers set read_at=now() where account_id=p_account and venue_id=p_venue and number=p_number;
 if coalesce(p_ok,false) and jsonb_typeof(p_clients)='array' then
  ids:=array(select q.g from(select private.crm_cash_client(p_venue,c.v) g,min(c.o) o
    from jsonb_array_elements_text(p_clients)with ordinality c(v,o) group by 1)q where q.g is not null order by q.o);
  update private.crm_order_numbers set clients=ids where account_id=p_account and venue_id=p_venue and number=p_number and clients is distinct from ids;
  fresh:=found;
 end if;
 if res not in('skip','retry') or fresh then
  begin
   perform private.crm_hall_cash_sync(p_account,p_venue);
  exception when others then raise warning 'Синхронизация резервов с кассой, заведение %: %',p_venue,sqlerrm;
  end;
 end if;
 return res;
end $$;
revoke all on function public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb) to service_role;
revoke all on function private.crm_reservation_guest_gone(uuid,uuid),private.crm_reservation_companion_removed(),
 private.crm_reservation_main_removed(),private.crm_reservation_cash_unseated(),private.crm_guest_cash_merged(),private.crm_name_key(text),private.crm_cash_client(uuid,text),
 private.crm_hall_cash_guests(uuid,uuid) from public,anon,authenticated,service_role;

-- Владельцам прежних функций — доступ к новому (на проде это один supabase_admin).
do $$declare o name;begin
 for o in select distinct pg_get_userbyid(p.proowner) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in('public','private') and p.proname in('crm_open_orders_save','crm_hall_cash_sync','crm_reservation_companions_set',
    'crm_reservation_command','crm_guest_merge','crm_reservation_delete')
    and pg_get_userbyid(p.proowner)<>current_user loop
  execute format('grant select,insert,update,delete on private.crm_reservation_cash_guests,private.crm_reservation_removed_guests to %I',o);
  execute format('grant execute on function private.crm_hall_cash_guests(uuid,uuid),private.crm_name_key(text),private.crm_cash_client(uuid,text),private.crm_reservation_guest_gone(uuid,uuid) to %I',o);
 end loop;
end $$;

do $$begin
 if not has_function_privilege('service_role','public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb)','execute')
  or has_function_privilege('authenticated','public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb)','execute')
  or has_function_privilege('anon','public.crm_open_orders_history(uuid,uuid,text,text,boolean,jsonb)','execute')
  or not has_function_privilege('service_role','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute')
  or has_function_privilege('authenticated','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute') then
  raise exception 'Права чтения кассы не выставлены';
 end if;
 if not has_function_privilege('authenticated','public.crm_hall_cash_remove(uuid,uuid,uuid)','execute')
  or has_function_privilege('anon','public.crm_hall_cash_remove(uuid,uuid,uuid)','execute')
  or has_function_privilege('anon','public.crm_hall_cash_added(uuid,uuid)','execute') then
  raise exception 'Права исправления гостей кассы не выставлены';
 end if;
 if has_table_privilege('authenticated','private.crm_reservation_cash_guests','select')
  or has_table_privilege('authenticated','private.crm_reservation_removed_guests','select') then
  raise exception 'Гости из кассы открыты напрямую';
 end if;
end $$;
