-- 511. «Резервы»: исправления по ревью кассы.
--
-- • Чек новых гостей не записывается за теми, кто уже рассчитался (в том числе после позднего
--   закрытия стола): открытый после расчёта достаётся компании только после «Ещё сидят».
-- • «Отменить» посадку отвязывает чек; «Отменить» после переезда по кассе отказывает.
-- • «Нет» на «Это он?» учитывает ночной разбор (по столу и времени: номер открытого заказа и
--   номер чека у кассы разные).
-- • «Это он?» — только пока время резерва не вышло.
-- • Непрочитанная история переноса перечитывается и глушит «стол рассчитан» не дольше 10 минут.
--
-- Пересозданы: private.crm_orders_autolink, public.crm_open_orders_save и
-- crm_open_orders_history (тела 509), private.crm_hall_paid, public.crm_hall_day,
-- crm_hall_alerts и crm_hall_alert_ack (тела 510), public.crm_hall_resolve_forgotten (тело 504).
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение.

set local lock_timeout='5s';

alter table private.crm_order_numbers add column tried_at timestamptz;
alter table private.crm_hall_alert_acks add column table_id uuid, add column opened_at timestamptz;
update private.crm_hall_alert_acks k set table_id=o.table_id,opened_at=o.opened_at
 from public.venue_table_orders o where k.kind='order_match' and o.venue_id=k.venue_id and o.order_id=k.order_id;

-- Связь чека — только с резервом того же аккаунта.
delete from private.crm_reservation_orders l using public.reservations r
 where r.id=l.reservation_id and(r.voided or r.state in('booked','cancelled','no_show'));
alter table private.crm_reservation_orders drop constraint crm_reservation_orders_reservation_id_fkey;
alter table private.crm_reservation_orders add constraint crm_reservation_orders_reservation_fkey
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade;
create index crm_reservation_orders_account_reservation on private.crm_reservation_orders(account_id,reservation_id);

create function private.crm_reservation_orders_release() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 delete from private.crm_reservation_orders where reservation_id=new.id;
 return null;
end $$;
revoke all on function private.crm_reservation_orders_release() from public,anon,authenticated,service_role;
create trigger crm_reservation_orders_release after update of state,voided on public.reservations
 for each row when((new.voided and not old.voided)
  or(new.state is distinct from old.state and new.state in('booked','cancelled','no_show')))
 execute function private.crm_reservation_orders_release();

-- Все чеки компании ушли с кассы раньше, чем открылся этот: он уже не их.
create function private.crm_hall_checks_gone(p_res uuid,p_opened timestamptz) returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from private.crm_reservation_orders l where l.reservation_id=p_res)
  and not exists(select 1 from private.crm_reservation_orders l
   left join private.crm_order_numbers k on k.venue_id=l.venue_id and k.table_id=l.table_id and k.opened_at=l.opened_at
   where l.reservation_id=p_res and(k.number is null or p_opened<=k.seen_at+interval '1 minute'))
$$;
revoke all on function private.crm_hall_checks_gone(uuid,timestamptz) from public,anon,authenticated,service_role;

-- Ответили «Нет» именно про этот чек: тот же стол и то же время открытия.
create function private.crm_hall_said_no(p_res uuid,p_venue uuid,p_qr_table bigint,p_opened timestamptz) returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from private.crm_hall_alert_acks k join public.venue_tables t on t.id=k.table_id
  where k.reservation_id=p_res and k.kind='order_match' and t.venue_id=p_venue and t.quickresto_table_id=p_qr_table
   and k.opened_at between p_opened-interval '2 minutes' and p_opened+interval '2 minutes')
$$;
revoke all on function private.crm_hall_said_no(uuid,uuid,bigint,timestamptz) from public,anon,authenticated,service_role;

create or replace function private.crm_orders_autolink(p_account uuid,p_venues uuid[]) returns void
language sql set search_path=public,pg_catalog as $$
 -- «Отменить» посадку и опрос кассы могли пройти одновременно: чек не держат те, кто не сидел.
 delete from private.crm_reservation_orders l using public.reservations r
  where r.id=l.reservation_id and l.account_id=p_account and l.venue_id=any(p_venues)
   and(r.voided or r.state in('booked','cancelled','no_show'));
 with seated as(
  select r.venue_id,x.table_id,r.id rid,
   -- С какого времени чек может быть их: пересаженные — с пересадки, без резерва — с прихода.
   case when x.since>r.arrived_at+interval '1 minute' then x.since-interval '5 minutes'
    when r.channel='walk_in' then r.arrived_at-interval '10 minutes'
    else least(r.arrived_at,r.starts_at)-interval '30 minutes' end since,
   (select count(*) from public.reservation_tables y where y.reservation_id=r.id and y.released_at is null) tables
  from public.reservations r join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null and x.active
  where r.account_id=p_account and r.venue_id=any(p_venues) and r.state='seated' and not r.voided
   and r.business_date=private.crm_venue_today(r.venue_id)
 ),linked as(
  select l.venue_id,l.table_id,l.reservation_id,l.opened_at,
   exists(select 1 from public.venue_table_orders o where o.venue_id=l.venue_id and o.table_id=l.table_id and o.opened_at=l.opened_at) live
  from private.crm_reservation_orders l where l.venue_id=any(p_venues)
 ),free as(
  select o.venue_id,o.table_id,o.opened_at,o.order_id from public.venue_table_orders o
  where o.venue_id=any(p_venues) and not exists(select 1 from private.crm_reservation_orders l
   where l.venue_id=o.venue_id and l.table_id=o.table_id and l.opened_at=o.opened_at)
 ),one as(
  select s.venue_id,s.table_id,s.rid,s.since,
   -- До какого чека ответили «Ещё сидят» (пока после него ничего не записано).
   (select a.starts_at from private.crm_hall_alert_acks a where a.reservation_id=s.rid and a.kind='paid'
     and a.starts_at>=(select max(l.opened_at) from linked l where l.reservation_id=s.rid)) kept
  from seated s
  where(select count(*) from seated z where z.venue_id=s.venue_id and z.table_id=s.table_id)=1
   and not exists(select 1 from linked l where l.reservation_id=s.rid and l.live and(l.table_id=s.table_id or s.tables=1))
 )
 insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
 select p_account,s.venue_id,s.rid,s.table_id,f.opened_at from one s
 join free f on f.venue_id=s.venue_id and f.table_id=s.table_id and f.opened_at>=s.since
 -- Один ничей чек на столе; после «Ещё сидят» — все, открытые позже оплаченного.
 where(f.opened_at>s.kept or(select count(*) from free z where z.venue_id=s.venue_id and z.table_id=s.table_id)=1)
  -- Первый чек компании; или открытый ещё при её чеке (раздельный счёт), когда нет заказа с
  -- непрочитанной историей (возможного переезда); или после «Ещё сидят». Открытый после
  -- расчёта сам не записывается: это могут быть уже другие гости.
  and(s.kept is not null
   or not exists(select 1 from linked l where l.reservation_id=s.rid)
   or(not private.crm_hall_checks_gone(s.rid,f.opened_at) and not exists(
     select 1 from private.crm_order_numbers u join public.venue_table_orders uo
       on uo.venue_id=u.venue_id and uo.table_id=u.table_id and uo.opened_at=u.opened_at
     where u.venue_id=s.venue_id and not u.checked and u.opened_at>now()-interval '10 minutes')))
  and exists(select 1 from private.crm_order_numbers k where k.venue_id=s.venue_id and k.table_id=s.table_id
   and k.opened_at=f.opened_at and k.checked and not k.transferred)
  and not exists(select 1 from private.crm_hall_alert_acks a where a.reservation_id=s.rid and a.kind='order_match'
   and(a.order_id=f.order_id or(a.table_id=f.table_id and a.opened_at=f.opened_at)))
  and not exists(select 1 from public.reservation_tables px join public.reservations p on p.id=px.reservation_id
   where px.table_id=s.table_id and p.id<>s.rid and not p.voided and p.state in('seated','finished')
    and p.business_date=private.crm_venue_today(s.venue_id) and coalesce(px.released_at,p.finished_at,now())>=f.opened_at
    and not private.crm_hall_checks_gone(p.id,f.opened_at))
 on conflict do nothing
$$;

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
  attempts=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.attempts else 0 end,
  tried_at=case when(k.table_id,k.opened_at)=(excluded.table_id,excluded.opened_at) then k.tried_at end;
 perform private.crm_orders_autolink(p_account,vs);
 select coalesce(jsonb_agg(jsonb_build_object('venueId',k.venue_id,'number',k.number) order by k.opened_at desc),'[]') into pending
  from private.crm_order_numbers k join public.venue_table_orders o on o.venue_id=k.venue_id and o.table_id=k.table_id and o.opened_at=k.opened_at
  where k.venue_id=any(vs) and not k.checked
   -- Пять раз подряд, дальше раз в пять минут: касса могла быть занята.
   and(k.attempts<5 or(k.attempts<20 and k.tried_at<now()-interval '5 minutes'));
 -- Конец сбоя — пульс (пометка «касса не отвечает» уходит с экрана).
 for v in select s.venue_id from private.crm_open_orders_state s where s.venue_id=any(vs) and s.down_since is not null loop
  perform private.station_pulse_send(v,'orders');
 end loop;
 insert into private.crm_open_orders_state(venue_id,account_id,ok_at,down_since)
  select u,p_account,now(),null from unnest(vs)u
 on conflict(venue_id) do update set ok_at=now(),down_since=null,account_id=excluded.account_id;
 return jsonb_build_object('changed',n,'pending',pending);
end $$;

create or replace function public.crm_open_orders_history(p_account uuid,p_venue uuid,p_number text,p_from text,p_ok boolean) returns text
language plpgsql security definer set search_path=public,pg_catalog as $$
declare n private.crm_order_numbers;o private.crm_order_numbers;rid uuid;r public.reservations;
 tz text;before jsonb;after jsonb;split boolean;begin
 perform pg_advisory_xact_lock(hashtextextended('crm_open_orders:'||p_account::text,0));
 select * into n from private.crm_order_numbers k where k.account_id=p_account and k.venue_id=p_venue and k.number=p_number;
 if not found or n.checked then return 'skip';end if;
 if not coalesce(p_ok,false) then
  update private.crm_order_numbers set attempts=attempts+1,tried_at=now() where venue_id=p_venue and number=p_number;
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
 update private.crm_hall_alert_acks k set order_id=n.order_id,table_id=n.table_id,opened_at=n.opened_at
  where k.venue_id=p_venue and k.kind='order_match' and(k.order_id=o.order_id or(k.table_id=o.table_id and k.opened_at=o.opened_at))
  and not exists(select 1 from private.crm_hall_alert_acks z where z.reservation_id=k.reservation_id and z.kind='order_match' and z.order_id=n.order_id and z.id<>k.id);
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
 -- «Отменить» действие, сделанное до переезда, вернуло бы резерв уже на новый стол.
 update private.crm_reservation_requests set reverted_at=now() where reservation_id=rid and reverted_at is null;
 select c.tz into tz from private.crm_hall_clock(p_venue)c;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(p_account,p_venue,null,'crm.reservation.moved','reservation',rid,jsonb_build_object('revision',r.revision,'action','move',
   'fromCash',true,'state',r.state,'date',r.business_date,'tables',after,'tablesBefore',before,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'guest',(select private.crm_guest_name(g,p_venue) from private.crm_guests g where g.id=r.guest_id)));
 perform private.station_pulse_send(p_venue,'orders');
 return 'moved';
end $$;

create or replace function private.crm_hall_paid(p_account uuid,p_venue uuid) returns table(reservation_id uuid,mark timestamptz)
language sql stable security definer set search_path=public,pg_catalog as $$
 select r.id,max(l.opened_at)
 from public.reservations r join private.crm_reservation_orders l on l.reservation_id=r.id
 where r.account_id=p_account and r.venue_id=p_venue and r.state='seated' and not r.voided
  and r.business_date=private.crm_venue_today(p_venue)
  and not exists(select 1 from private.crm_reservation_orders z join public.venue_table_orders o
    on o.venue_id=z.venue_id and o.table_id=z.table_id and o.opened_at=z.opened_at where z.reservation_id=r.id)
  and not exists(select 1 from public.reservation_tables x join public.venue_table_orders o
     on o.venue_id=p_venue and o.table_id=x.table_id
   where x.reservation_id=r.id and x.released_at is null and not exists(select 1 from private.crm_reservation_orders z
     where z.venue_id=o.venue_id and z.table_id=o.table_id and z.opened_at=o.opened_at)
    -- 511: открытый уже после расчёта — других гостей, вопрос остаётся.
    and not private.crm_hall_checks_gone(r.id,o.opened_at))
  -- Опрос выключен — заказы и состояние удалены (486): пустота не значит «оплачено».
  and exists(select 1 from private.crm_open_orders_state s where s.venue_id=p_venue and s.ok_at is not null)
 group by r.id
 having not exists(select 1 from private.crm_hall_alert_acks a
   where a.reservation_id=r.id and a.kind='paid' and a.starts_at>=max(l.opened_at))
  -- Заказ новее чека с непрочитанной историей может быть этим же чеком после переезда.
  and not exists(select 1 from private.crm_order_numbers k join public.venue_table_orders o
     on o.venue_id=k.venue_id and o.table_id=k.table_id and o.opened_at=k.opened_at
   where k.venue_id=p_venue and not k.checked and k.opened_at>max(l.opened_at) and k.opened_at>now()-interval '10 minutes')
$$;

create or replace function public.crm_hall_day(p_venue uuid,p_date date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;dsh integer;d date;details boolean:=public.has_permission('crm.view_guest_details');
 device boolean:=private.crm_hall_device_allowed(p_venue);rows jsonb;carry jsonb;tbls jsonb;halls jsonb;today date;unclosed jsonb;
 orders jsonb:='[]';down timestamptz;paid uuid[]:='{}';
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
        and not private.crm_hall_checks_gone(f.id,o.opened_at) limit 1))) order by o.opened_at,o.table_id),'[]') into orders
  from public.venue_table_orders o where o.account_id=a and o.venue_id=p_venue;
  -- Опрос давно не приходил (обработчик стоит, пауза после 429) — тоже сбой: с последнего
  -- ответа, которому поверили.
  select coalesce(s.down_since,case when s.ok_at<now()-interval '5 minutes' then s.ok_at end) into down
  from private.crm_open_orders_state s where s.venue_id=p_venue;
 end if;
 -- 510: компании, чьи чеки на кассе все оплачены, — вопрос «Стол рассчитан. Закрыть?».
 if d=today then paid:=array(select p.reservation_id from private.crm_hall_paid(a,p_venue)p);end if;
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
  where g.account_id=a and g.id in(select guest_id from rs)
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
   'paid',rs.id=any(paid),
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
    'cars',case when details then to_jsonb(gs.cars) else '[]' end) end)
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
end $$;

create or replace function public.crm_hall_alerts(p_venue uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;d date;hookah jsonb;matches jsonb;paid jsonb;begin
 select c.tz into tz from private.crm_hall_clock(p_venue)c;
 d:=private.crm_venue_today(p_venue);
 select coalesce(jsonb_agg(jsonb_build_object(
   'reservationId',r.id,
   'time',to_char(r.starts_at at time zone tz,'HH24:MI'),
   'guest',(select nullif(trim(private.crm_guest_data(g,p_venue)->>'name'),'') from private.crm_guests g where g.id=r.guest_id),
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null),
   'mix',nullif(trim(r.hookah->>'mix'),''))
  order by r.starts_at,r.id),'[]') into hookah
 from public.reservations r
 where r.account_id=a and r.venue_id=p_venue and r.business_date between d-1 and d+1 and r.state='booked' and not r.voided
  and r.hookah->>'prepare'='true'
  and now()>=r.starts_at-interval '15 minutes' and now()<r.starts_at+make_interval(mins=>r.duration_min)
  and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=r.id and k.kind='hookah' and k.starts_at=r.starts_at);

 -- 487: «это резерв?» — пары «заказ на текущем столе резерва — резерв» в окне, без «Нет».
 with pairs as(
  select r.id rid,r.revision,r.starts_at,r.guest_id,o.order_id,o.opened_at,t.code table_code
  from public.reservations r
  join public.reservation_tables x on x.reservation_id=r.id and x.released_at is null
  join public.venue_table_orders o on o.account_id=a and o.venue_id=p_venue and o.table_id=x.table_id
  join public.venue_tables t on t.id=o.table_id
  where r.account_id=a and r.venue_id=p_venue and r.business_date between d-1 and d+1 and r.state='booked' and not r.voided
   and o.opened_at>=r.starts_at-interval '30 minutes' and o.opened_at<r.starts_at+make_interval(mins=>r.duration_min)
   -- 511: время резерва вышло — посадить его уже нельзя.
   and now()<r.starts_at+make_interval(mins=>r.duration_min)
   and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=r.id and k.kind='order_match'
     and(k.order_id=o.order_id or(k.table_id=o.table_id and k.opened_at=o.opened_at)))
   -- 505: чек, уже записанный в посадку, резерву не предлагается.
   and not exists(select 1 from private.crm_reservation_orders l join public.reservations lr on lr.id=l.reservation_id
     where l.account_id=a and l.venue_id=p_venue and l.table_id=o.table_id and l.opened_at=o.opened_at
      and not lr.voided and lr.state in('seated','finished'))
   -- 505: чек компании, стол которой уже закрыли, — тоже не резерву (как в crm_hall_day).
   and not exists(select 1 from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
     where fx.account_id=a and fx.table_id=o.table_id and f.account_id=a and f.venue_id=p_venue and f.id<>r.id and f.business_date=d and f.state='finished' and not f.voided
      and(fx.released_at is null or o.opened_at<=fx.released_at)
      and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at
      and not private.crm_hall_checks_gone(f.id,o.opened_at))
   -- 499: за столом уже сидят — заказ, открытый при них (или за 15 минут до отметки), их, а не
   -- резерва. Только сегодняшние: забытые вчерашние посадки подсказку не глушат.
   and not exists(select 1 from public.reservation_tables sx join public.reservations s on s.id=sx.reservation_id
     where sx.account_id=a and sx.table_id=o.table_id and sx.released_at is null and sx.active
      and s.account_id=a and s.venue_id=p_venue and s.state='seated' and not s.voided
      and s.business_date=d and o.opened_at>=s.arrived_at-interval '15 minutes'
      and not private.crm_hall_checks_gone(s.id,o.opened_at))),
 -- Один заказ — ближайшему по началу резерву.
 by_order as(
  select distinct on(order_id) * from pairs
  order by order_id,abs(extract(epoch from opened_at-starts_at)),starts_at,rid),
 -- Одна подсказка на резерв — по самому раннему заказу.
 by_res as(
  select distinct on(rid) * from by_order order by rid,opened_at,order_id)
 select coalesce(jsonb_agg(jsonb_build_object(
   'reservationId',m.rid,
   'revision',m.revision,
   'orderId',m.order_id,
   'guest',nullif(trim(gd->>'name'),''),
   'gender',case lower(trim(gd->>'gender')) when 'мужской' then 'male' when 'женский' then 'female' end,
   'time',to_char(m.starts_at at time zone tz,'HH24:MI'),
   'startsAt',m.starts_at,
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=m.rid and x.released_at is null),
   'tableCode',m.table_code)
  order by m.opened_at,m.rid),'[]') into matches
 from by_res m
 left join lateral(select private.crm_guest_data(g,p_venue) gd from private.crm_guests g where g.id=m.guest_id) g on true;

 -- 510: «стол рассчитан».
 select coalesce(jsonb_agg(jsonb_build_object(
   'reservationId',r.id,
   'revision',r.revision,
   'guest',(select nullif(trim(private.crm_guest_data(g,p_venue)->>'name'),'') from private.crm_guests g where g.id=r.guest_id),
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null))
  order by r.arrived_at,r.id),'[]') into paid
 from private.crm_hall_paid(a,p_venue)p join public.reservations r on r.id=p.reservation_id;

 -- now — «сейчас» базы: вопрос об опоздании на станции считается по нему, не по часам устройства.
 return jsonb_build_object('hookah',hookah,'matches',matches,'paid',paid,'now',now());
end $$;

create or replace function public.crm_hall_alert_ack(p_venue uuid,p_reservation uuid,p_kind text,p_order bigint default null) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.manage_reservations');st timestamptz;r record;tid uuid;opened timestamptz;begin
 if p_kind is null or p_kind not in('hookah','order_match','paid') or (p_kind in('hookah','paid'))<>(p_order is null) then
  raise exception 'Неизвестное напоминание';end if;
 select starts_at,state,voided,hookah into r from public.reservations where id=p_reservation and account_id=a and venue_id=p_venue;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 st:=r.starts_at;
 -- Устаревшая вкладка: резерв отменили или кальян выключили — отметке не к чему относиться.
 if r.state='cancelled' or r.voided then raise exception 'Резерв отменён. Обновите зал';end if;
 if p_kind='hookah' and coalesce(r.hookah->>'prepare','')<>'true' then raise exception 'В резерве нет кальяна к приходу. Обновите зал';end if;
 if p_kind='paid' then
  if r.state<>'seated' then raise exception 'Стол уже закрыт. Обновите зал';end if;
  select max(l.opened_at) into st from private.crm_reservation_orders l where l.reservation_id=p_reservation;
  if st is null then raise exception 'За столом нет чека. Обновите зал';end if;
 end if;
 -- 511: стол и время заказа — по ним «Нет» узнаёт ночной разбор (номера заказов у чека другие).
 if p_kind='order_match' then
  select o.table_id,o.opened_at into tid,opened from public.venue_table_orders o
   where o.account_id=a and o.venue_id=p_venue and o.order_id=p_order
   order by exists(select 1 from public.reservation_tables x where x.reservation_id=p_reservation and x.released_at is null and x.table_id=o.table_id) desc,o.opened_at desc limit 1;
 end if;
 -- Повтор на то же начало — без изменений; после переноса (или нового чека) — новое подтверждение.
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id,starts_at,acked_by,table_id,opened_at)
  values(a,p_venue,p_reservation,p_kind,p_order,case when p_kind<>'order_match' then st end,auth.uid(),tid,opened)
  on conflict(reservation_id,kind,coalesce(order_id,0)) do update
   set starts_at=excluded.starts_at,acked_by=excluded.acked_by,acked_at=now()
   where crm_hall_alert_acks.starts_at is distinct from excluded.starts_at;
 perform private.station_pulse_send(p_venue,'reservations');
end $$;

create or replace function public.crm_hall_resolve_forgotten() returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare v record;tz text;dsh integer;today date;d date;r record;came integer:=0;absent integer:=0;waiting integer:=0;n integer;ids uuid[];orders bigint[];companies integer;errors integer:=0;day_came integer;day_absent integer;day_waiting integer;
begin
 for v in select distinct x.account_id,x.venue_id from public.reservations x
   where x.state='booked' and not x.voided and x.business_date>=current_date-9 loop
  select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(v.venue_id)c;
  today:=private.crm_business_date(now(),tz,dsh);
  for d in select distinct x.business_date from public.reservations x
    where x.account_id=v.account_id and x.venue_id=v.venue_id and x.state='booked' and not x.voided
     and x.business_date between today-7 and today-1 order by 1 loop
   -- Сбой одного дня откатывает только его: остальные дни и заведения разбираются.
   day_came:=came;day_absent:=absent;day_waiting:=waiting;
   begin
   select count(*) into n from public.reservations x
    where x.account_id=v.account_id and x.venue_id=v.venue_id and x.business_date=d and x.state='booked' and not x.voided;
   if not private.crm_hall_cash_ready(v.venue_id,d,private.crm_business_day_end(d,tz,dsh)) then
    waiting:=waiting+n;continue;
   end if;
   select coalesce(array_agg(q.id),'{}') into ids from(select x.id from public.reservations x
     where x.account_id=v.account_id and x.venue_id=v.venue_id and x.business_date=d and x.state='booked' and not x.voided
     for update skip locked)q;
   -- Хотя бы один резерв дня сейчас правят — разбираем день целиком в следующий раз: иначе
   -- чек занятого резерва достался бы соседнему.
   if cardinality(ids)<>n then waiting:=waiting+n;continue;end if;
   ids:=array(select i.id from unnest(ids)i(id) where private.crm_hall_cash_tables(i.id));
   waiting:=waiting+n-cardinality(ids);
   if cardinality(ids)=0 then continue;end if;
   perform private.crm_guest_checks_lock(v.venue_id,array[d]);
   perform private.crm_guest_checks_link_core(v.venue_id,d,d,null);

   loop
    -- 0. У гостя за этот день уже есть посадка — этот резерв лишний.
    for r in select x.id from public.reservations x where x.id=any(ids) and x.state='booked' and x.guest_id is not null
      and exists(select 1 from public.reservations o where o.account_id=x.account_id and o.venue_id=x.venue_id and o.business_date=x.business_date
       and o.guest_id=x.guest_id and o.id<>x.id and o.state in('seated','finished') and not o.voided) loop
     perform private.crm_hall_cash_log(private.crm_hall_cash_apply(r.id,false,null,null,null,true),'crm.reservation.cash_absent',null);
     absent:=absent+1;
    end loop;
    -- 1. Чек по карте гостя, на любом столе: ближайшая по времени пара «резерв — чек».
    select x.id,c.order_id,c.opened_at,c.closed_at,x.guest_id into r
    from public.reservations x
    join private.crm_guest_links l on l.account_id=x.account_id and l.venue_id=x.venue_id and l.guest_id=x.guest_id
    join private.crm_guest_checks c on c.account_id=x.account_id and c.venue_id=x.venue_id and c.business_date=d and c.qr_id=l.qr_id and not c.staff
     and coalesce(c.opened_at,c.closed_at) is not null
    where x.id=any(ids) and x.state='booked'
     and not private.crm_hall_said_no(x.id,c.venue_id,c.qr_table_id,c.opened_at)
    order by abs(extract(epoch from coalesce(c.opened_at,c.closed_at)-x.starts_at)),x.starts_at,x.id,c.order_id limit 1;
    exit when not found;
    -- Раздельный счёт: все чеки гостя, пересекающиеся с найденным.
    select array_prepend(r.order_id,coalesce(array_agg(c.order_id),'{}')) into orders
    from private.crm_guest_links l join private.crm_guest_checks c on c.account_id=l.account_id and c.venue_id=l.venue_id and c.qr_id=l.qr_id
    where l.account_id=v.account_id and l.venue_id=v.venue_id and l.guest_id=r.guest_id and c.business_date=d and not c.staff and c.order_id<>r.order_id
     and tstzrange(coalesce(c.opened_at,c.closed_at),greatest(c.closed_at,c.opened_at),'[]')
      && tstzrange(coalesce(r.opened_at,r.closed_at),greatest(r.closed_at,r.opened_at),'[]');
    perform private.crm_hall_cash_came(r.id,orders);
    came:=came+1;
   end loop;

   -- 2 и 3. Чеки без карты на столах резерва; один чек — ближайшему по началу резерву.
   -- Пары считаются до изменений: порядок разбора не влияет, кому достался чек.
   for r in
    with pairs as(
     select x.id rid,x.starts_at,c.order_id,coalesce(c.opened_at,c.closed_at) lo,greatest(c.closed_at,c.opened_at) hi
     from public.reservations x
     join public.reservation_tables rt on rt.reservation_id=x.id and rt.released_at is null
     join public.venue_tables t on t.id=rt.table_id
     join private.crm_guest_checks c on c.account_id=x.account_id and c.venue_id=x.venue_id and c.business_date=d and c.qr_table_id=t.quickresto_table_id
      and c.qr_id is null and not c.staff and c.reservation_id is null
     where x.id=any(ids) and x.state='booked'
      and c.opened_at>=x.starts_at-interval '30 minutes' and c.opened_at<x.starts_at+make_interval(mins=>x.duration_min)
      and not private.crm_hall_said_no(x.id,c.venue_id,c.qr_table_id,c.opened_at)
      -- Чек, пересекающийся с чьей-то посадкой за этим столом, уже занят (в том числе двумя).
      and not exists(select 1 from public.reservations o
        join public.reservation_tables ot on ot.reservation_id=o.id and ot.table_id=t.id
        where o.account_id=x.account_id and o.venue_id=x.venue_id and o.business_date between d-1 and d+1 and o.state in('seated','finished') and not o.voided
         and tstzrange(least(coalesce(ot.since,lower(ot.period)),coalesce(ot.released_at,upper(ot.period))),
           greatest(coalesce(ot.since,lower(ot.period)),coalesce(ot.released_at,upper(ot.period))),'[)')
          && tstzrange(coalesce(c.opened_at,c.closed_at),greatest(c.closed_at,c.opened_at),'[]'))),
    mine as(select distinct on(order_id) * from pairs order by order_id,abs(extract(epoch from lo-starts_at)),starts_at,rid),
    -- Компании: пересекающиеся по времени чеки — одна.
    marked as(select m.*,case when m.lo<=max(m.hi) over(partition by m.rid order by m.lo,m.order_id rows between unbounded preceding and 1 preceding) then 0 else 1 end fresh from mine m),
    agg as(select rid,sum(fresh) companies,array_agg(order_id order by lo,order_id) orders from marked group by rid)
    select x.id,x.guest_id,x.account_id,x.venue_id,
     -- У мероприятия чеки всех его столов — одна компания.
     case when agg.companies>0 and private.crm_reservation_is_event(x.channel,(select count(*)::integer from public.reservation_tables t
       where t.reservation_id=x.id and t.released_at is null)) then 1 else agg.companies end companies,agg.orders
    from public.reservations x left join agg on agg.rid=x.id
    where x.id=any(ids) and x.state='booked' order by x.starts_at,x.id
   loop
    if r.companies=1 and not exists(select 1 from public.reservations o where o.account_id=r.account_id and o.venue_id=r.venue_id
      and o.business_date=d and o.guest_id=r.guest_id and o.id<>r.id and o.state in('seated','finished') and not o.voided) then
     perform private.crm_hall_cash_came(r.id,r.orders);came:=came+1;
    else
     perform private.crm_hall_cash_log(private.crm_hall_cash_apply(r.id,false,null,null,null,true),'crm.reservation.cash_absent',null);
     absent:=absent+1;
    end if;
   end loop;
   exception when others then
    came:=day_came;absent:=day_absent;waiting:=day_waiting;errors:=errors+1;
    raise warning 'Разбор забытых резервов: заведение %, день %: %',v.venue_id,d,sqlerrm;
   end;
  end loop;
 end loop;
 return jsonb_build_object('came',came,'absent',absent,'waiting',waiting,'errors',errors);
end $$;

do $$declare o text:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.crm_hall_day(uuid,date)'::regprocedure);f text;begin
 foreach f in array array['private.crm_reservation_orders_release()','private.crm_hall_checks_gone(uuid,timestamptz)',
   'private.crm_hall_said_no(uuid,uuid,bigint,timestamptz)'] loop
  execute format('alter function %s owner to %I',f,o);
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') then raise exception '% открыта снаружи',f;end if;
 end loop;
 foreach f in array array['public.crm_hall_day(uuid,date)','public.crm_hall_alerts(uuid)','public.crm_hall_alert_ack(uuid,uuid,text,bigint)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
 foreach f in array array['public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','public.crm_open_orders_history(uuid,uuid,text,text,boolean)',
   'public.crm_hall_resolve_forgotten()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
   or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
end $$;

notify pgrst,'reload schema';
