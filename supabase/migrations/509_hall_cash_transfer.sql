-- 509. «Резервы»: гости переезжают вместе с чеком (дизайн 2026-12-07-hall-cash-transfer-design.md).
--
-- При переносе на кассе заказ получает новый номер и время открытия. Откуда он перенесён,
-- знает только история заказа Quick Resto: сервер читает её у новых номеров и передаёт сюда.
-- Пересоздана public.crm_open_orders_save (тело 486): номера заказов, автопривязка чека,
-- список номеров без прочитанной истории; id заказа не перезаписывается (касса отдаёт разные,
-- из-за этого ответ «Нет» на «Это он?» не держался). Временная проба 506 убирается.
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение: прежнее приложение номеров не передаёт и ничего не переносит.

set local lock_timeout='5s';

drop function if exists public.crm_open_orders_probe(uuid,jsonb);
drop table if exists private.crm_open_orders_probe;

create table private.crm_order_numbers(
 account_id uuid not null,
 venue_id uuid not null,
 number text not null,
 table_id uuid not null,
 opened_at timestamptz not null,
 -- id строки venue_table_orders: по нему записаны ответы «Нет».
 order_id bigint not null,
 checked boolean not null default false,
 attempts integer not null default 0,
 -- Заказ получен переносом: сам он ни за кем не записывается.
 transferred boolean not null default false,
 seen_at timestamptz not null default now(),
 primary key(venue_id,number),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,table_id) references public.venue_tables(account_id,id) on delete cascade
);
create index crm_order_numbers_venue on private.crm_order_numbers(account_id,venue_id);
create index crm_order_numbers_table on private.crm_order_numbers(account_id,table_id);
alter table private.crm_order_numbers enable row level security;
revoke all on table private.crm_order_numbers from public,anon,authenticated,service_role;

-- Чек сам записывается за компанией, когда на столе одна сидящая компания без чека и один
-- ничей чек, открытый не раньше чем за 30 минут до неё. Пока история чека не прочитана, он
-- может оказаться перенесённым — не привязываем; перенесённый тоже. Не привязываем и тот,
-- про который ответили «Нет», и тот, при котором за столом была другая компания.
create function private.crm_orders_autolink(p_account uuid,p_venues uuid[]) returns void
language sql set search_path=public,pg_catalog as $$
 with seated as(
  select r.venue_id,x.table_id,r.id rid,least(r.arrived_at,r.starts_at) since,
   (select count(*) from public.reservation_tables y where y.reservation_id=r.id and y.released_at is null) tables
  from public.reservations r join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null and x.active
  where r.account_id=p_account and r.venue_id=any(p_venues) and r.state='seated' and not r.voided
   and r.business_date=private.crm_venue_today(r.venue_id)
 ),linked as(
  select l.venue_id,l.table_id,l.reservation_id,l.opened_at from private.crm_reservation_orders l
  join public.venue_table_orders o on o.venue_id=l.venue_id and o.table_id=l.table_id and o.opened_at=l.opened_at
  where l.venue_id=any(p_venues)
 ),free as(
  select o.venue_id,o.table_id,o.opened_at,o.order_id from public.venue_table_orders o
  where o.venue_id=any(p_venues) and not exists(select 1 from private.crm_reservation_orders l
   where l.venue_id=o.venue_id and l.table_id=o.table_id and l.opened_at=o.opened_at)
 ),one as(
  select s.venue_id,s.table_id,s.rid,s.since from seated s
  where(select count(*) from seated z where z.venue_id=s.venue_id and z.table_id=s.table_id)=1
   and not exists(select 1 from linked l where l.reservation_id=s.rid and(l.table_id=s.table_id or s.tables=1))
 )
 insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
 select p_account,s.venue_id,s.rid,s.table_id,f.opened_at from one s
 join free f on f.venue_id=s.venue_id and f.table_id=s.table_id and f.opened_at>=s.since-interval '30 minutes'
 where(select count(*) from free z where z.venue_id=s.venue_id and z.table_id=s.table_id)=1
  and exists(select 1 from private.crm_order_numbers k where k.venue_id=s.venue_id and k.table_id=s.table_id
   and k.opened_at=f.opened_at and k.checked and not k.transferred)
  and not exists(select 1 from private.crm_hall_alert_acks a where a.reservation_id=s.rid and a.kind='order_match' and a.order_id=f.order_id)
  and not exists(select 1 from public.reservation_tables px join public.reservations p on p.id=px.reservation_id
   where px.table_id=s.table_id and p.id<>s.rid and not p.voided and p.state in('seated','finished')
    and p.business_date=private.crm_venue_today(s.venue_id) and coalesce(px.released_at,p.finished_at,now())>=f.opened_at)
 on conflict do nothing
$$;
revoke all on function private.crm_orders_autolink(uuid,uuid[]) from public,anon,authenticated,service_role;

create or replace function public.crm_open_orders_save(p_account uuid,p_venues uuid[],p_rows jsonb,p_ok boolean) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare vs uuid[];n integer:=0;v uuid;pending jsonb;begin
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
  attempts=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.attempts else 0 end;
 perform private.crm_orders_autolink(p_account,vs);
 select coalesce(jsonb_agg(jsonb_build_object('venueId',k.venue_id,'number',k.number) order by k.opened_at desc),'[]') into pending
  from private.crm_order_numbers k join public.venue_table_orders o on o.venue_id=k.venue_id and o.table_id=k.table_id and o.opened_at=k.opened_at
  where k.venue_id=any(vs) and not k.checked and k.attempts<5;
 -- Конец сбоя — пульс (пометка «касса не отвечает» уходит с экрана).
 for v in select s.venue_id from private.crm_open_orders_state s where s.venue_id=any(vs) and s.down_since is not null loop
  perform private.station_pulse_send(v,'orders');
 end loop;
 insert into private.crm_open_orders_state(venue_id,account_id,ok_at,down_since)
  select u,p_account,now(),null from unnest(vs)u
 on conflict(venue_id) do update set ok_at=now(),down_since=null,account_id=excluded.account_id;
 return jsonb_build_object('changed',n,'pending',pending);
end $$;

-- История номера прочитана (p_ok) или нет. p_from — номер, из которого перенесён заказ.
-- Сомневаемся — никого не двигаем.
create function public.crm_open_orders_history(p_account uuid,p_venue uuid,p_number text,p_from text,p_ok boolean) returns text
language plpgsql security definer set search_path=public,pg_catalog as $$
declare n private.crm_order_numbers;o private.crm_order_numbers;rid uuid;r public.reservations;
 tz text;before jsonb;after jsonb;split boolean;begin
 perform pg_advisory_xact_lock(hashtextextended('crm_open_orders:'||p_account::text,0));
 select * into n from private.crm_order_numbers k where k.account_id=p_account and k.venue_id=p_venue and k.number=p_number;
 if not found or n.checked then return 'skip';end if;
 if not coalesce(p_ok,false) then
  update private.crm_order_numbers set attempts=attempts+1 where venue_id=p_venue and number=p_number;
  return 'retry';
 end if;
 update private.crm_order_numbers set checked=true,transferred=p_from is not null where venue_id=p_venue and number=p_number;
 select * into o from private.crm_order_numbers k where k.account_id=p_account and k.venue_id=p_venue and k.number=p_from;
 if not found then return 'none';end if;
 -- Прежний заказ ещё открыт — перенесли часть гостей.
 if exists(select 1 from public.venue_table_orders v where v.venue_id=p_venue and v.table_id=o.table_id and v.opened_at=o.opened_at) then
  return 'partial';end if;
 if not exists(select 1 from public.venue_table_orders v where v.venue_id=p_venue and v.table_id=n.table_id and v.opened_at=n.opened_at) then return 'none';end if;
 -- Ответ «Нет» на «Это он?» переезжает с чеком (id прежней строки хранится в её подтверждениях).
 update private.crm_hall_alert_acks k set order_id=n.order_id where k.venue_id=p_venue and k.kind='order_match' and k.order_id=o.order_id
  and not exists(select 1 from private.crm_hall_alert_acks z where z.reservation_id=k.reservation_id and z.kind='order_match' and z.order_id=n.order_id);
 select l.reservation_id into rid from private.crm_reservation_orders l
  where l.venue_id=p_venue and l.table_id=o.table_id and l.opened_at=o.opened_at;
 if not found then return 'none';end if;
 if exists(select 1 from private.crm_reservation_orders l where l.venue_id=p_venue and l.table_id=n.table_id and l.opened_at=n.opened_at) then
  return 'taken';end if;
 select * into r from public.reservations x where x.id=rid for update;
 perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||t::text,0)) from unnest(array[o.table_id,n.table_id])t order by t;
 -- Раздельный счёт: на прежнем столе остался другой чек компании.
 split:=exists(select 1 from private.crm_reservation_orders l join public.venue_table_orders v
   on v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at
  where l.venue_id=p_venue and l.reservation_id=rid and l.table_id=o.table_id and l.opened_at<>o.opened_at);
 delete from private.crm_reservation_orders l where l.venue_id=p_venue and l.table_id=o.table_id and l.opened_at=o.opened_at;
 if split then return 'split';end if;
 insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
  values(p_account,p_venue,rid,n.table_id,n.opened_at);
 if r.state<>'seated' or r.voided then return 'closed';end if;
 -- Компанию уже пересадили в приложении — остаётся там.
 if not exists(select 1 from public.reservation_tables x where x.reservation_id=rid and x.released_at is null and x.table_id=o.table_id)
  or exists(select 1 from public.reservation_tables x where x.reservation_id=rid and x.released_at is null and x.table_id=n.table_id) then
  return 'kept';end if;
 select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') into before from public.reservation_tables x
  join public.venue_tables t on t.id=x.table_id where x.reservation_id=rid and x.released_at is null;
 update public.reservation_tables set released_at=now(),period=period*tstzrange(null,now())
  where reservation_id=rid and released_at is null and table_id=o.table_id;
 delete from public.reservation_tables where reservation_id=rid and released_at is not null and isempty(period);
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  select p_account,rid,n.table_id,now(),tstzrange(b.lo,b.hi),true
  from private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,now())b;
 update public.reservations set revision=revision+1,updated_at=now(),
   deposit=case when private.crm_reservation_is_event(channel,(select count(*)::integer from public.reservation_tables x where x.reservation_id=rid and x.released_at is null))
    then null else private.crm_reservation_deposit(deposit,id,starts_at,duration_min) end
  where id=rid returning * into r;
 select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') into after from public.reservation_tables x
  join public.venue_tables t on t.id=x.table_id where x.reservation_id=rid and x.released_at is null;
 select c.tz into tz from private.crm_hall_clock(p_venue)c;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(p_account,p_venue,null,'crm.reservation.moved','reservation',rid,jsonb_build_object('revision',r.revision,'action','move',
   'fromCash',true,'state',r.state,'date',r.business_date,'tables',after,'tablesBefore',before,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'guest',(select private.crm_guest_name(g,p_venue) from private.crm_guests g where g.id=r.guest_id)));
 perform private.station_pulse_send(p_venue,'orders');
 return 'moved';
end $$;
revoke all on function public.crm_open_orders_history(uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.crm_open_orders_history(uuid,uuid,text,text,boolean) to service_role;

do $$begin
 if has_function_privilege('anon','public.crm_open_orders_history(uuid,uuid,text,text,boolean)','execute')
  or has_function_privilege('authenticated','public.crm_open_orders_history(uuid,uuid,text,text,boolean)','execute')
  or not has_function_privilege('service_role','public.crm_open_orders_history(uuid,uuid,text,text,boolean)','execute')
  or has_function_privilege('authenticated','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute')
  or not has_function_privilege('service_role','public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','execute') then
  raise exception 'Права функций открытых заказов не выставлены';
 end if;
end$$;
