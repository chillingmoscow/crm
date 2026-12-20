-- 512. «Резервы»: полная синхронизация с кассой (дизайн 2026-12-07-hall-cash-auto-design.md).
--
-- В конце каждого опроса открытых заказов и чтения истории переноса private.crm_hall_cash_sync:
-- закрывает столы, чьи чеки ушли с кассы две проверки подряд; отдаёт новый чек сидящей компании;
-- отмечает приход по ждущему резерву; на свободном столе записывает посадку без резерва.
-- Вопросы «Это он?» и «Стол рассчитан» отменяются.
--
-- Пересозданы: public.crm_open_orders_save, crm_open_orders_history, crm_hall_day, crm_hall_alerts
-- (тела 511), crm_hall_cash_seat (тело 505). Удалены private.crm_orders_autolink, crm_hall_paid и
-- crm_hall_checks_gone (вместо неё crm_hall_left_before).
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение.

set local lock_timeout='5s';

alter table private.crm_reservation_orders add column missed integer not null default 0,add column gone_at timestamptz,
 -- версия резерва после закрытия стола кассой: чек вернулся — касса откроет стол снова.
 add column closed_revision integer;
-- Когда чек впервые пришёл в опросе (часы сервера): от этого, а не от открытия на терминале,
-- считаются ожидание истории переноса и «открыт после того, как прежние ушли».
alter table public.venue_table_orders add column first_seen timestamptz not null default now();
-- Чеки, оплаченные до этой миграции: ушли не позже, чем их последний раз видели.
update private.crm_reservation_orders l set missed=1,gone_at=coalesce(
  (select k.seen_at from private.crm_order_numbers k where k.venue_id=l.venue_id and k.table_id=l.table_id and k.opened_at=l.opened_at limit 1),
  l.opened_at)
 where not exists(select 1 from public.venue_table_orders v where v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at);

-- Все чеки компании ушли с кассы не позже, чем появился тот, о котором спрашиваем.
create function private.crm_hall_left_before(p_res uuid,p_seen timestamptz) returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from private.crm_reservation_orders l where l.reservation_id=p_res)
  and not exists(select 1 from private.crm_reservation_orders l where l.reservation_id=p_res and(l.gone_at is null or l.gone_at>p_seen))
$$;

-- Вернули гостей за стол («Отменить» закрытие): оплаченные чеки забываются, иначе касса
-- закрыла бы стол снова.
create function private.crm_hall_reseated() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 delete from private.crm_reservation_orders where reservation_id=new.id and missed>0;
 return null;
end $$;
create trigger crm_hall_reseated after update of state on public.reservations
 for each row when(old.state='finished' and new.state='seated')
 execute function private.crm_hall_reseated();

-- Посадки, которые касса сделала сама. revision — версия резерва после кассы: другая значит,
-- что посадку трогал человек.
create table private.crm_cash_records(
 reservation_id uuid primary key,
 account_id uuid not null,
 venue_id uuid not null,
 kind text not null check(kind in('walk_in','arrival')),
 revision integer not null,
 moved boolean not null default false,
 guests_unknown boolean not null default false,
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade
);
create index crm_cash_records_reservation on private.crm_cash_records(account_id,reservation_id);
alter table private.crm_cash_records enable row level security;

-- Чеки, которые касса сама не записывает: shared — открыт, когда за столом было несколько
-- компаний (сидящим не отдаётся, на свободном столе записывается); иначе посадку удалили.
-- Без внешних ключей: пишет триггер удаления резерва, в том числе при каскаде заведения.
create table private.crm_ignored_orders(
 venue_id uuid not null,
 table_id uuid not null,
 opened_at timestamptz not null,
 shared boolean not null default false,
 primary key(venue_id,table_id,opened_at)
);
alter table private.crm_ignored_orders enable row level security;

create function private.crm_reservation_orders_ignore() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 insert into private.crm_ignored_orders(venue_id,table_id,opened_at)
  select l.venue_id,l.table_id,l.opened_at from private.crm_reservation_orders l where l.reservation_id=old.id
  on conflict(venue_id,table_id,opened_at) do update set shared=false;
 return old;
end $$;
create trigger crm_reservation_orders_ignore before delete on public.reservations
 for each row execute function private.crm_reservation_orders_ignore();

-- Вернули в «Ждём» (человек отменил приход, «Это другие гости»): по открытым сейчас чекам
-- столов этот резерв сам не отмечается.
create function private.crm_hall_unseated_no() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id,acked_by,table_id,opened_at)
  select new.account_id,new.venue_id,new.id,'order_match',o.order_id,auth.uid(),o.table_id,o.opened_at
  from public.reservation_tables x join public.venue_table_orders o on o.venue_id=new.venue_id and o.table_id=x.table_id
  where x.reservation_id=new.id and x.released_at is null
  on conflict(reservation_id,kind,coalesce(order_id,0)) do update set table_id=excluded.table_id,opened_at=excluded.opened_at;
 return null;
end $$;
create trigger crm_hall_unseated_no after update of state on public.reservations
 for each row when(old.state in('seated','finished') and new.state='booked')
 execute function private.crm_hall_unseated_no();

-- Периоды открытых столов резерва — по его состоянию и временам.
create function private.crm_hall_periods_sync(p_id uuid) returns void
language sql set search_path=public,pg_catalog as $$
 update public.reservation_tables x set period=p.period,active=p.act
  from(select y.id,tstzrange(b.lo,b.hi) period,r.state in('booked','seated','finished') and not r.voided act
   from public.reservation_tables y join public.reservations r on r.id=y.reservation_id
   cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
   where y.reservation_id=p_id and y.released_at is null)p
  where x.id=p.id and(x.period,x.active) is distinct from(p.period,p.act)
$$;

-- Запись журнала от кассы (без пользователя).
create function private.crm_hall_cash_audit(p_id uuid,p_verb text,p_extra jsonb default '{}') returns void
language sql set search_path=public,pg_catalog as $$
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  select r.account_id,r.venue_id,auth.uid(),'crm.reservation.'||p_verb,'reservation',r.id,
   jsonb_build_object('revision',r.revision,'fromCash',true,'state',r.state,'date',r.business_date,
    'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
      join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null),
    'start',to_char(r.starts_at at time zone c.tz,'HH24:MI'),
    'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone c.tz,'HH24:MI'),
    'guest',(select private.crm_guest_name(g,r.venue_id) from private.crm_guests g where g.id=r.guest_id))||p_extra
  from public.reservations r cross join lateral private.crm_hall_clock(r.venue_id)c where r.id=p_id
$$;

-- lock_timeout короче deadlock_timeout: при встрече с действием хостес уступает опрос (весь
-- разбор заведения повторится через полминуты), а не человек.
create function private.crm_hall_cash_sync(p_account uuid,p_venue uuid) returns void
language plpgsql set search_path=public,pg_catalog set lock_timeout='300ms' as $$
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
     and k.opened_at>(select max(l.opened_at) from private.crm_reservation_orders l where l.reservation_id=r.id));
  -- Открыт чек, про который неясно, чей он (за столом было несколько компаний).
  continue when exists(select 1 from public.reservation_tables x
     join public.venue_table_orders v on v.venue_id=p_venue and v.table_id=x.table_id
     join private.crm_ignored_orders g on g.venue_id=v.venue_id and g.table_id=v.table_id and g.opened_at=v.opened_at and g.shared
    where x.reservation_id=r.id and x.released_at is null
     and not exists(select 1 from private.crm_reservation_orders l where l.venue_id=v.venue_id and l.table_id=v.table_id and l.opened_at=v.opened_at)
     and not private.crm_hall_left_before(r.id,v.first_seen));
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
     and s.state='seated' and not s.voided and s.business_date=today);
  if cardinality(ids)>=2 then
   insert into private.crm_ignored_orders(venue_id,table_id,opened_at,shared) values(p_venue,o.table_id,o.opened_at,true) on conflict do nothing;
   continue;
  end if;
  if cardinality(ids)=1 then
   continue when o.shared;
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
   end if;
   continue;
  end if;
  -- Открыт при компании, стол которой уже закрыли, — не новые гости.
  continue when exists(select 1 from public.reservation_tables fx join public.reservations f on f.id=fx.reservation_id
    where fx.table_id=o.table_id and f.account_id=p_account and f.venue_id=p_venue and f.business_date=today and f.state='finished' and not f.voided
     and(fx.released_at is null or o.opened_at<=fx.released_at)
     and o.opened_at>=least(f.arrived_at,f.starts_at)-interval '30 minutes' and o.opened_at<=f.finished_at
     and not private.crm_hall_left_before(f.id,o.first_seen));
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
end $$;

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
-- 512: сколько проверок подряд записанного чека нет на кассе.
 update private.crm_reservation_orders l set missed=0,gone_at=null where l.venue_id=any(vs) and l.missed>0
  and exists(select 1 from public.venue_table_orders v where v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at);
 update private.crm_reservation_orders l set missed=l.missed+1,gone_at=coalesce(l.gone_at,now()) where l.venue_id=any(vs) and l.missed<2
  and not exists(select 1 from public.venue_table_orders v where v.venue_id=l.venue_id and v.table_id=l.table_id and v.opened_at=l.opened_at);
 delete from private.crm_ignored_orders g where g.venue_id=any(vs) and g.opened_at<now()-interval '3 days';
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
 -- 512: сбой разбора одного заведения не должен останавливать опрос кассы.
 foreach v in array vs loop
  begin
   perform private.crm_hall_cash_sync(p_account,v);
  exception when others then raise warning 'Синхронизация резервов с кассой, заведение %: %',v,sqlerrm;
  end;
 end loop;
 return jsonb_build_object('changed',n,'pending',pending);
end $$;

create function private.crm_hall_order_moved(p_account uuid,p_venue uuid,p_number text,p_from text,p_ok boolean) returns text
language plpgsql set search_path=public,pg_catalog as $$
declare n private.crm_order_numbers;o private.crm_order_numbers;rid uuid;r public.reservations;
 tz text;before jsonb;after jsonb;split boolean;begin
 perform pg_advisory_xact_lock(hashtextextended('crm_open_orders:'||p_account::text,0));
 -- Встретились с действием хостес — уступаем: история перечитается.
 perform set_config('lock_timeout','300ms',true);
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
 -- 512: удалённая посадка и «неясно чей» переезжают вместе с чеком.
 insert into private.crm_ignored_orders(venue_id,table_id,opened_at,shared)
  select p_venue,n.table_id,n.opened_at,g.shared from private.crm_ignored_orders g
  where g.venue_id=p_venue and g.table_id=o.table_id and g.opened_at=o.opened_at on conflict do nothing;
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
 if split then
  update private.crm_cash_records set moved=true where reservation_id=rid;
  return 'split';
 end if;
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
 update private.crm_cash_records set revision=case when revision=r.revision-1 then r.revision else revision end,moved=true
  where reservation_id=rid;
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

create or replace function public.crm_open_orders_history(p_account uuid,p_venue uuid,p_number text,p_from text,p_ok boolean) returns text
language plpgsql security definer set search_path=public,pg_catalog as $$
declare res text;begin
 res:=private.crm_hall_order_moved(p_account,p_venue,p_number,p_from,p_ok);
 if res not in('skip','retry') then
  begin
   perform private.crm_hall_cash_sync(p_account,p_venue);
  exception when others then raise warning 'Синхронизация резервов с кассой, заведение %: %',p_venue,sqlerrm;
  end;
 end if;
 return res;
end $$;

create or replace function public.crm_hall_day(p_venue uuid,p_date date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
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
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;d date;hookah jsonb;begin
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

 -- 512: «это резерв?» и «стол рассчитан» касса решает сама. Поля — для прежней сборки.
 return jsonb_build_object('hookah',hookah,'matches','[]'::jsonb,'paid','[]'::jsonb,'now',now());
end $$;

create or replace function public.crm_hall_cash_seat(p_venue uuid,p_request uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare i jsonb:=coalesce(p_input,'{}');a uuid;prior private.crm_reservation_requests;tid uuid;opened timestamptz[];first timestamptz;
 tz text;dsh integer;today date;dur integer;result jsonb;r public.reservations;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 if p_request is null or jsonb_typeof(i)<>'object' or i-array['tableId','openedAt','partySize','durationMin','guest']<>'{}' then
  raise exception 'Проверьте посадку по кассе';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-reservation-request:'||p_request,0));
 -- Повтор (ответ потерялся): посадка уже есть, второй не создаём.
 select * into prior from private.crm_reservation_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from auth.uid() or prior.action<>'walk_in' then
   raise exception 'Запрос уже использован для другого изменения';end if;
  -- Ввод успели поправить — говорим, что записано прежнее (правило 479).
  select * into r from public.reservations where id=(prior.result->>'id')::uuid;
  if found and(r.party_size::text is distinct from i->>'partySize' or r.duration_min::text is distinct from i->>'durationMin'
    or r.guest_id::text is distinct from i#>>'{guest,id}') then
   return prior.result||jsonb_build_object('repeated',true);end if;
  return prior.result;
 end if;
 begin
  tid:=(i->>'tableId')::uuid;
  opened:=array(select distinct e::timestamptz from jsonb_array_elements_text(i->'openedAt')e);
 exception when others then raise exception 'Проверьте посадку по кассе';end;
 if tid is null or coalesce(cardinality(opened),0) not between 1 and 20 then raise exception 'Проверьте посадку по кассе';end if;
 dur:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность резерва');
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 -- Два устройства с одним чеком ждут друг друга здесь.
 perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||tid::text,0));
 -- 512: чеки можно отделить у сидящих («Это другие гости»), но не все до одного.
 if exists(select 1 from private.crm_reservation_orders l join public.reservations lr on lr.id=l.reservation_id
   where l.venue_id=p_venue and l.table_id=tid and l.opened_at=any(opened) and not lr.voided and lr.state<>'seated') then
  raise exception 'Этот чек уже записан — обновите зал';end if;
 if exists(select 1 from private.crm_reservation_orders l where l.venue_id=p_venue and l.table_id=tid and l.opened_at=any(opened)
   and not exists(select 1 from private.crm_reservation_orders z where z.reservation_id=l.reservation_id
     and not(z.table_id=tid and z.opened_at=any(opened)))) then
  raise exception 'Оставьте прежним гостям хотя бы один чек';end if;
 if(select count(*) from public.venue_table_orders o where o.account_id=a and o.venue_id=p_venue and o.table_id=tid
   and o.opened_at=any(opened) and private.crm_business_date(o.opened_at,tz,dsh)=today)<>cardinality(opened) then
  raise exception 'Чек на кассе уже закрыт. Обновите зал';end if;
 first:=(select min(e) from unnest(opened)e);
 result:=public.crm_reservation_command(p_venue,'walk_in',null,0,p_request,
  jsonb_build_object('partySize',i->'partySize','tableIds',jsonb_build_array(tid))
  ||case when jsonb_typeof(i->'guest')='object' then jsonb_build_object('guest',i->'guest') else '{}' end);
 -- Команда записала посадку «с этой минуты» — переносим на открытие чека.
 update public.reservations set starts_at=first,arrived_at=first,duration_min=dur,business_date=today
  where id=(result->>'id')::uuid returning * into r;
 update public.reservation_tables x set period=p.period
  from(select y.id,tstzrange(b.lo,b.hi) period from public.reservation_tables y
   cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
   where y.reservation_id=r.id and y.released_at is null)p
  where x.id=p.id;
 update public.reservations set deposit=private.crm_reservation_deposit(null,r.id,r.starts_at,r.duration_min) where id=r.id;
 delete from private.crm_ignored_orders g where g.venue_id=p_venue and g.table_id=tid and g.opened_at=any(opened);
 delete from private.crm_reservation_orders l where l.venue_id=p_venue and l.table_id=tid and l.opened_at=any(opened);
 insert into private.crm_reservation_orders(account_id,venue_id,reservation_id,table_id,opened_at)
  select a,p_venue,r.id,tid,e from unnest(opened)e;
 update public.audit_logs set details=details
   ||case when jsonb_typeof(details->'after')='object' then jsonb_build_object('after',(details->'after')
     ||jsonb_build_object('starts_at',r.starts_at,'arrived_at',r.arrived_at,'duration_min',r.duration_min)) else '{}' end
   ||jsonb_build_object('fromCash',true,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'))
  where account_id=a and entity_id=r.id and action_code='crm.reservation.seated';
 return result;
end $$;

-- «Это другие гости»: касса отметила приход не тому — резерв снова ждёт, чеки и время уходят
-- в посадку без резерва.
create function public.crm_hall_cash_split(p_venue uuid,p_id uuid,p_revision integer) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;w public.reservations;today date;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 today:=private.crm_venue_today(p_venue);
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found or r.voided then raise exception 'Резерв недоступен. Обновите зал';end if;
 if r.revision is distinct from p_revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 if r.state not in('seated','finished') or r.business_date<>today
   or not exists(select 1 from private.crm_cash_records k where k.reservation_id=r.id and k.kind='arrival') then
  raise exception 'Этот приход отметила не касса. Обновите зал';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||x.table_id::text,0))
  from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null order by x.table_id;
 insert into public.reservations(account_id,venue_id,business_date,starts_at,duration_min,party_size,state,confirmed,arrived_at,finished_at,late_min,channel,created_by)
  values(a,p_venue,r.business_date,r.arrived_at,r.duration_min,least(60,r.party_size),r.state,true,r.arrived_at,r.finished_at,0,'walk_in',auth.uid()) returning * into w;
 insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
  select a,w.id,x.table_id,w.arrived_at,tstzrange(b.lo,b.hi),true from public.reservation_tables x
  cross join lateral private.crm_hall_table_bounds(w.state,w.starts_at,w.duration_min,w.arrived_at,w.finished_at,w.arrived_at)b
  where x.reservation_id=r.id and x.released_at is null;
 -- «Нет» по этим чекам — и ночному разбору, и кассе.
 insert into private.crm_hall_alert_acks(account_id,venue_id,reservation_id,kind,order_id,acked_by,table_id,opened_at)
  select a,p_venue,r.id,'order_match',-1-(hashtextextended(l.table_id::text||l.opened_at::text,0)&9223372036854775807),auth.uid(),l.table_id,l.opened_at
  from private.crm_reservation_orders l where l.reservation_id=r.id
  on conflict(reservation_id,kind,coalesce(order_id,0)) do nothing;
 update private.crm_reservation_orders set reservation_id=w.id where reservation_id=r.id;
 begin
  update public.reservations set state='booked',arrived_at=null,finished_at=null,late_min=null,auto_finished=false,revision=revision+1,updated_at=now()
   where id=r.id returning * into r;
  perform private.crm_hall_periods_sync(r.id);
 exception when exclusion_violation then
  raise exception 'Стол на это время уже занят другим резервом';
 end;
 delete from private.crm_cash_records where reservation_id=r.id;
 insert into private.crm_cash_records(reservation_id,account_id,venue_id,kind,revision) values(w.id,a,p_venue,'walk_in',w.revision);
 perform private.crm_hall_cash_audit(r.id,'reverted','{"reverted":"seat","otherGuests":true}');
 perform private.crm_hall_cash_audit(w.id,'seated','{"walkIn":true}');
 return jsonb_build_object('id',r.id,'revision',r.revision,'walkInId',w.id);
end $$;

-- «Это они же»: посаженные человеком забирают нетронутую посадку, записанную кассой.
create function public.crm_hall_cash_merge(p_venue uuid,p_keep uuid,p_cash uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;k public.reservations;w public.reservations;arrived timestamptz;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 select * into w from public.reservations where id=p_cash and account_id=a and venue_id=p_venue for update;
 -- Уже объединили (повтор после потерянного ответа).
 if not found then return jsonb_build_object('merged',false);end if;
 select * into k from public.reservations where id=p_keep and account_id=a and venue_id=p_venue for update;
 if not found or k.voided or k.state<>'seated' or k.id=w.id or k.business_date<>w.business_date then
  raise exception 'Резерв недоступен. Обновите зал';end if;
 if w.voided or w.state<>'seated' or not exists(select 1 from private.crm_cash_records c where c.reservation_id=w.id and c.kind='walk_in' and c.revision=w.revision)
   or not exists(select 1 from public.reservation_tables x join public.reservation_tables y on y.table_id=x.table_id and y.released_at is null
     where x.reservation_id=w.id and x.released_at is null and y.reservation_id=k.id) then
  raise exception 'Посадку по кассе уже изменили — проверьте стол';end if;
 update private.crm_reservation_orders set reservation_id=k.id where reservation_id=w.id;
 arrived:=least(k.arrived_at,w.arrived_at);
 delete from public.reservations where id=w.id;
 -- Приход раньше отметки — по кассе, опоздание по такому времени не пишем.
 update public.reservations set arrived_at=arrived,late_min=case when arrived<k.arrived_at then null else late_min end,
   revision=revision+1,updated_at=now() where id=k.id returning * into k;
 perform private.crm_hall_periods_sync(k.id);
 perform private.crm_hall_cash_audit(k.id,'updated','{"action":"merge"}');
 return jsonb_build_object('merged',true,'id',k.id,'revision',k.revision);
end $$;

drop function private.crm_orders_autolink(uuid,uuid[]);
drop function private.crm_hall_paid(uuid,uuid);
drop function private.crm_hall_checks_gone(uuid,timestamptz);

revoke all on function public.crm_hall_cash_split(uuid,uuid,integer),public.crm_hall_cash_merge(uuid,uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_hall_cash_split(uuid,uuid,integer),public.crm_hall_cash_merge(uuid,uuid,uuid) to authenticated;
revoke all on function private.crm_reservation_orders_ignore(),private.crm_hall_unseated_no(),private.crm_hall_periods_sync(uuid),
 private.crm_hall_cash_audit(uuid,text,jsonb),private.crm_hall_cash_sync(uuid,uuid),
 private.crm_hall_order_moved(uuid,uuid,text,text,boolean),private.crm_hall_left_before(uuid,timestamptz),private.crm_hall_reseated()
 from public,anon,authenticated,service_role;

-- Новые функции и таблицы — у применяющего (на проде supabase_admin). Прежним функциям,
-- у которых владелец может быть другим (опрос кассы вызывает разбор от своего имени),
-- выдаются права на новое.
do $$declare o text;f text;begin
 for o in select distinct pg_get_userbyid(proowner) from pg_proc
   where oid in('public.crm_hall_day(uuid,date)'::regprocedure,'public.crm_hall_cash_seat(uuid,uuid,jsonb)'::regprocedure,
    'public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)'::regprocedure,'public.crm_open_orders_history(uuid,uuid,text,text,boolean)'::regprocedure) loop
  if o<>current_user then
   execute format('grant select,insert,update,delete on private.crm_cash_records,private.crm_ignored_orders to %I',o);
   execute format('grant execute on function private.crm_hall_periods_sync(uuid),private.crm_hall_cash_audit(uuid,text,jsonb),
    private.crm_hall_cash_sync(uuid,uuid),private.crm_hall_order_moved(uuid,uuid,text,text,boolean),private.crm_hall_left_before(uuid,timestamptz) to %I',o);
  end if;
  if not has_table_privilege(o,'private.crm_cash_records','insert') or not has_table_privilege(o,'private.crm_ignored_orders','delete')
    or not has_function_privilege(o,'private.crm_hall_cash_sync(uuid,uuid)','execute')
    or not has_function_privilege(o,'private.crm_hall_left_before(uuid,timestamptz)','execute') then
   raise exception 'Владельцу функций резервов (%) не хватает прав',o;end if;
 end loop;
 foreach f in array array['private.crm_reservation_orders_ignore()','private.crm_hall_unseated_no()','private.crm_hall_periods_sync(uuid)',
   'private.crm_hall_cash_audit(uuid,text,jsonb)','private.crm_hall_cash_sync(uuid,uuid)','private.crm_hall_order_moved(uuid,uuid,text,text,boolean)',
   'private.crm_hall_left_before(uuid,timestamptz)','private.crm_hall_reseated()'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') then raise exception '% открыта снаружи',f;end if;
 end loop;
 foreach f in array array['public.crm_hall_day(uuid,date)','public.crm_hall_alerts(uuid)','public.crm_hall_cash_seat(uuid,uuid,jsonb)',
   'public.crm_hall_cash_split(uuid,uuid,integer)','public.crm_hall_cash_merge(uuid,uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
 foreach f in array array['public.crm_open_orders_save(uuid,uuid[],jsonb,boolean)','public.crm_open_orders_history(uuid,uuid,text,text,boolean)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
   or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на % не применились',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.crm_cash_records','select') then raise exception 'Отметки кассы доступны снаружи';end if;
end $$;

notify pgrst,'reload schema';
