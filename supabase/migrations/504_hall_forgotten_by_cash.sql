-- 504. «Резервы»: забытые «Ждём» разбираются по кассе (часть 5; дизайн
-- 2026-12-03-hall-cashier-seating-design.md, §1).
--
-- После конца рабочего дня, когда чеки дня прочитаны (есть успешная загрузка продаж,
-- завершённая после конца дня, и у всех чеков прочитаны стол и время), резерв «ждём» за
-- последние 7 рабочих дней становится «Пришли» (по чеку) или «Не пришли (автоматически)».
-- Оба исхода помечены reservations.cash_resolved. Авто-неявка гостю не считается.
-- Человек может исправить (crm_reservation_correct) — отметка снимается, касса больше не трогает.
-- Резерв на столе без связи с Quick Resto остаётся «ждём».
--
-- Пересозданы: private.crm_guest_stats_many (тело 489), public.crm_guest_check_times_next
-- (тело 480: дни с одними «ждём» тоже читаются, их пустые чеки — повтор через час),
-- public.crm_hall_day (тело 486 + cashResolved), public.crm_guest_visits (тело 449 + cashResolved).
--
-- Прод: под supabase_admin, файл целиком в одной транзакции, затем строка в реестр:
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 504_hall_forgotten_by_cash.sql
--   insert into supabase_migrations.schema_migrations(version,name) values('504','hall_forgotten_by_cash');
-- Сначала миграция, потом приложение: прежнее приложение новых функций не зовёт.
-- Разбор запускает только новое приложение (cron «Смен»).

set local lock_timeout='5s';

alter table public.reservations
 add column cash_resolved boolean not null default false,
 add constraint reservations_cash_resolved check(not cash_resolved or state in('finished','no_show'));
comment on column public.reservations.cash_resolved is 'Исход забытого резерва заполнен по чекам кассы, а не человеком';
grant select(cash_resolved) on public.reservations to authenticated;

-- Чеки рабочего дня прочитаны: продажи дня загружены уже после его конца, и ни один чек не
-- ждёт стола и времени (пустой после трёх повторов не ждём).
create function private.crm_hall_cash_ready(p_venue uuid,p_day date,p_end timestamptz) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.sales_sync_jobs j where j.venue_id=p_venue and j.business_date=p_day and j.status='success' and j.finished_at>=p_end)
  -- Чеки пишутся отдельным шагом после публикации задачи и могут не записаться: без них
  -- «чека нет» означало бы неявку всем.
  and not exists(select 1 from private.crm_guest_check_rows((select j.id from public.sales_sync_jobs j
    where j.venue_id=p_venue and j.business_date=p_day and j.status='success' order by j.created_at desc,j.id desc limit 1)) w
   where w.valid and not exists(select 1 from private.crm_guest_checks c where c.venue_id=p_venue and c.order_id=w.order_id))
  and not exists(select 1 from private.crm_guest_checks c where c.venue_id=p_venue and c.business_date=p_day and not c.staff
   and(c.times_read_at is null or(c.opened_at is null and c.closed_at is null and c.qr_table_id is null and c.times_attempts<3)))
$$;

-- Все текущие столы резерва связаны с Quick Resto.
create function private.crm_hall_cash_tables(p_reservation uuid) returns boolean language sql stable set search_path='' as $$
 select coalesce(bool_and(t.quickresto_table_id is not null),false)
 from public.reservation_tables x join public.venue_tables t on t.id=x.table_id
 where x.reservation_id=p_reservation and x.released_at is null
$$;

-- Резерв стал «пришли» или «не пришли»: состояние, столы и их отрезки. p_tables — столы
-- (null — не меняются).
create function private.crm_hall_cash_apply(p_id uuid,p_came boolean,p_arrived timestamptz,p_left timestamptz,p_tables uuid[],p_auto boolean)
returns public.reservations language plpgsql set search_path=public,pg_catalog as $$
declare r public.reservations;begin
 update public.reservations set state=case when p_came then 'finished' else 'no_show' end,
  arrived_at=case when p_came then p_arrived end,finished_at=case when p_came then p_left end,late_min=null,auto_finished=false,
  cash_resolved=p_auto,revision=revision+1,updated_at=now() where id=p_id returning * into r;
 if p_tables is not null then
  delete from public.reservation_tables where reservation_id=r.id and released_at is null and table_id<>all(p_tables);
  insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
   select r.account_id,r.id,t,tstzrange(r.starts_at,r.starts_at+make_interval(mins=>r.duration_min)),p_came from unnest(p_tables)t
   where not exists(select 1 from public.reservation_tables o where o.reservation_id=r.id and o.table_id=t and o.released_at is null);
 end if;
 if p_came then
  update public.reservation_tables x set active=true,period=p.period
   from(select y.id,tstzrange(b.lo,b.hi) period from public.reservation_tables y
    cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
    where y.reservation_id=r.id and y.released_at is null)p
   where x.id=p.id;
 else
  update public.reservation_tables set active=false where reservation_id=r.id and active;
 end if;
 return r;
end $$;

create function private.crm_hall_cash_log(r public.reservations,p_code text,p_user uuid,p_extra jsonb default '{}') returns void
language plpgsql set search_path=public,pg_catalog as $$
declare tz text;begin
 select c.tz into tz from private.crm_hall_clock(r.venue_id)c;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(r.account_id,r.venue_id,p_user,p_code,'reservation',r.id,jsonb_build_object('revision',r.revision,'state',r.state,'date',r.business_date,
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.released_at is null),
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),
   'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'arrived',to_char(r.arrived_at at time zone tz,'HH24:MI'),'left',to_char(r.finished_at at time zone tz,'HH24:MI'),
   'guest',(select private.crm_guest_name(g,r.venue_id) from private.crm_guests g where g.id=r.guest_id))||p_extra);
end $$;

-- «Пришли» по чекам p_orders (первый — главный: по нему стол).
create function private.crm_hall_cash_came(p_id uuid,p_orders bigint[]) returns void language plpgsql set search_path=public,pg_catalog as $$
declare r public.reservations;arrived timestamptz;gone timestamptz;tid uuid;tables uuid[];planned uuid[];cnt integer;begin
 select * into r from public.reservations where id=p_id;
 select min(coalesce(c.opened_at,c.closed_at)),max(coalesce(c.closed_at,c.opened_at)) into arrived,gone
  from private.crm_guest_checks c where c.venue_id=r.venue_id and c.order_id=any(p_orders);
 select count(*) into cnt from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null;
 -- Стол из чека; у мероприятия остаются его столы.
 if not private.crm_reservation_is_event(r.channel,cnt) then
  select t.id into tid from private.crm_guest_checks c
   join public.venue_tables t on t.account_id=c.account_id and t.venue_id=c.venue_id and t.quickresto_table_id=c.qr_table_id
   where c.venue_id=r.venue_id and c.order_id=p_orders[1]
   order by(t.archived_at is null) desc,exists(select 1 from public.reservation_tables x where x.reservation_id=r.id and x.table_id=t.id) desc,t.id limit 1;
  if tid is not null then
   planned:=array(select x.table_id from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null);
   tables:=array[tid];
  end if;
 end if;
 r:=private.crm_hall_cash_apply(r.id,true,arrived,greatest(gone,arrived),tables,true);
 update private.crm_guest_checks set reservation_id=r.id,updated_at=now()
  where venue_id=r.venue_id and order_id=any(p_orders) and qr_id is null and reservation_id is null;
 perform private.crm_hall_cash_log(r,'crm.reservation.cash_came',null,
  case when planned is not null and planned<>tables then jsonb_build_object('plannedTables',to_jsonb(planned)) else '{}' end);
end $$;

create function public.crm_hall_resolve_forgotten() returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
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
     and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=x.id and k.kind='order_match' and k.order_id=c.order_id)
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
      and not exists(select 1 from private.crm_hall_alert_acks k where k.reservation_id=x.id and k.kind='order_match' and k.order_id=c.order_id)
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

-- Исправление человеком того, что заполнила касса: «Гости не приходили» / «Гости приходили».
create function public.crm_reservation_correct(p_venue uuid,p_id uuid,p_revision integer,p_came boolean,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;tz text;dsh integer;arrived timestamptz;gone timestamptz;tables uuid[];day_start timestamptz;day_end timestamptz;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue and not voided for update;
 if not found then raise exception 'Резерв не найден. Обновите зал';end if;
 if r.revision is distinct from p_revision then raise exception 'Резерв уже изменён. Обновите зал';end if;
 if not r.cash_resolved or p_came is null or r.state<>(case when p_came then 'no_show' else 'finished' end) then
  raise exception 'Исправить можно только резерв, заполненный по кассе';end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 if r.business_date<private.crm_business_date(now(),tz,dsh)-7 then raise exception 'Исправить можно только за последние 7 дней';end if;
 if p_came then
  begin
   arrived:=(p_input->>'arrivedAt')::timestamptz;gone:=(p_input->>'finishedAt')::timestamptz;
   tables:=array(select distinct e::uuid from jsonb_array_elements_text(p_input->'tableIds')e);
  exception when others then raise exception 'Проверьте стол и время';end;
  if arrived is null or gone is null or coalesce(cardinality(tables),0) not between 1 and 20
   or(select count(*) from public.venue_tables t where t.account_id=a and t.venue_id=p_venue and t.id=any(tables))<>cardinality(tables) then
   raise exception 'Проверьте стол и время';end if;
  day_end:=private.crm_business_day_end(r.business_date,tz,dsh);day_start:=private.crm_business_day_end(r.business_date-1,tz,dsh);
  if arrived<day_start or arrived>=day_end or gone>=day_end then raise exception 'Приход и уход — в рабочий день резерва';end if;
  if gone<arrived then raise exception 'Время ухода раньше времени прихода';end if;
  r:=private.crm_hall_cash_apply(r.id,true,arrived,gone,tables,false);
 else
  -- Касса пересадила резерв на стол чека — «не приходили» возвращает плановый.
  select array(select t.id from jsonb_array_elements_text(l.details->'plannedTables')e join public.venue_tables t on t.id=e::uuid and t.account_id=a)
   into tables from public.audit_logs l where l.account_id=a and l.entity_id=r.id and l.action_code='crm.reservation.cash_came'
   order by l.created_at desc limit 1;
  r:=private.crm_hall_cash_apply(r.id,false,null,null,nullif(tables,'{}'),false);
  update private.crm_guest_checks set reservation_id=null,updated_at=now() where account_id=a and reservation_id=r.id;
 end if;
 perform private.crm_hall_cash_log(r,'crm.reservation.corrected',auth.uid(),jsonb_build_object('came',p_came));
 return jsonb_build_object('id',r.id,'revision',r.revision);
end $$;

create or replace function private.crm_guest_stats_many(p_account uuid,p_guests uuid[]) returns table(guest_id uuid,stats jsonb) language sql stable set search_path='' as $$
 select g.id,jsonb_build_object(
  'visits',coalesce(r.visits,0),'late',coalesce(r.late,0),'avgLate',coalesce(r.avg_late,0),
  'noshow',coalesce(r.noshow,0),'cancel',coalesce(r.cancel,0),'lastVisit',coalesce(s.last_visit,r.last_visit),
  'isNew',coalesce(s.is_new,true),'status',st.status,'brief',st.brief)
 from(select distinct x.id from unnest(p_guests)x(id) where x.id is not null)g
 left join(select r.guest_id,
   count(*)filter(where r.state in('seated','finished')) visits,
   count(*)filter(where r.state in('seated','finished') and r.late_min>0) late,
   coalesce(round(avg(r.late_min)filter(where r.state in('seated','finished') and r.late_min>0))::integer,0) avg_late,
   count(*)filter(where r.state='no_show' and not r.cash_resolved) noshow,
   count(*)filter(where r.state='cancelled') cancel,
   max(r.business_date)filter(where r.state in('seated','finished')) last_visit
  from public.reservations r where r.account_id=p_account and r.guest_id=any(p_guests) and not r.voided group by r.guest_id)r on r.guest_id=g.id
 left join private.crm_guest_seen(p_account,p_guests,public.get_active_venue_id())s on s.guest_id=g.id
 left join private.crm_guest_status_read(public.get_active_venue_id(),p_guests)st on st.guest_id=g.id
$$;

create or replace function public.crm_guest_check_times_next(p_venue uuid,p_limit integer) returns bigint[] language sql stable security definer set search_path='' as $$
 with lim as (select least(greatest(coalesce(p_limit,0),0),200) n),
 res_days as (
  select distinct r.business_date from public.reservations r
  where r.account_id=(select v.account_id from public.venues v where v.id=p_venue) and r.venue_id=p_venue
   and r.state in('seated','finished') and not r.voided
  union
  -- 504: дни с забытыми «Ждём» последней недели — без их чеков резерв не разобрать.
  select r.business_date from public.reservations r
  where r.account_id=(select v.account_id from public.venues v where v.id=p_venue) and r.venue_id=p_venue
   and r.state='booked' and not r.voided and r.business_date between current_date-9 and current_date
 ),
 wait_days as (
  select distinct r.business_date from public.reservations r
  where r.account_id=(select v.account_id from public.venues v where v.id=p_venue) and r.venue_id=p_venue
   and r.state='booked' and not r.voided and r.business_date between current_date-9 and current_date
   -- День закончился и его продажи загружены: ждёт только чтения чеков.
   and exists(select 1 from public.sales_sync_jobs j cross join lateral private.crm_hall_clock(p_venue)c
    where j.venue_id=p_venue and j.business_date=r.business_date and j.status='success'
     and j.finished_at>=private.crm_business_day_end(r.business_date,c.tz,c.day_start))
 ),
 q as (
  -- По дню резервов — поиск по crm_guest_checks_times_unread: читаются только
  -- непрочитанные чеки этих дней, а не все чеки дней с резервами.
  (select 1 g,d.business_date,c.order_id,null::timestamptz read_at from res_days d
   cross join lateral (select c.order_id from private.crm_guest_checks c
    where c.venue_id=p_venue and c.business_date=d.business_date and c.times_read_at is null and not c.staff
    order by c.order_id desc limit (select n from lim)) c
   order by d.business_date desc,c.order_id desc limit (select n from lim))
  union all
  (select 2,c.business_date,c.order_id,null from private.crm_guest_checks c
   where c.venue_id=p_venue and c.times_read_at is null and c.qr_id is not null and not c.staff
    and not exists(select 1 from res_days d where d.business_date=c.business_date)
   order by c.business_date desc,c.order_id desc limit (select n from lim))
  union all
  (select 3,c.business_date,c.order_id,c.times_read_at from private.crm_guest_checks c
   where c.venue_id=p_venue and c.times_read_at is not null and c.qr_table_id is null and c.opened_at is null and c.closed_at is null
    and c.times_attempts<3 and not c.staff
    and (c.times_read_at<now()-interval '7 days'
     or(c.times_read_at<now()-interval '1 hour' and exists(select 1 from wait_days w where w.business_date=c.business_date)))
    and (c.qr_id is not null or exists(select 1 from res_days d where d.business_date=c.business_date))
   order by c.times_read_at,c.order_id limit (select n from lim))
 )
 select coalesce(array(
  select q.order_id from q order by q.g,q.read_at nulls first,q.business_date desc,q.order_id desc limit (select n from lim)
 ),'{}')
$$;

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
    'total',trim_scale(o.total),'guests',o.guests,'waiter',o.waiter) order by o.opened_at,o.table_id),'[]') into orders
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
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'autoFinished',rs.auto_finished,'cashResolved',rs.cash_resolved,'channel',rs.channel,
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

create or replace function public.crm_guest_visits(p_venue uuid,p_id uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;begin
 if p_id is null or not exists(select 1 from private.crm_guests g where g.account_id=a and g.id=p_id) then raise exception 'Гость недоступен';end if;
 if not public.has_permission('crm.view_reservations') then
  return jsonb_build_object('canView',false,'visits','[]'::jsonb);
 end if;
 select coalesce(jsonb_agg(v order by v->>'startsAt' desc),'[]') into rows from(
  select jsonb_build_object(
   'id',r.id,'venueId',r.venue_id,'venueName',ven.name,'businessDate',r.business_date,'startsAt',r.starts_at,
   'time',to_char(r.starts_at at time zone c.tz,'HH24:MI'),'durationMin',r.duration_min,'partySize',r.party_size,
   'state',r.state,'cashResolved',r.cash_resolved,'confirmed',r.confirmed,'lateMin',r.late_min,'channel',r.channel,'wishes',r.wishes,
   'wants',r.wants,'hookah',r.hookah,'deposit',(r.deposit->>'final')::numeric,
   'tables',coalesce((select jsonb_agg(t.name order by t.sort_order,t.code) from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.active and x.released_at is null),'[]'::jsonb)
  ) v
  from public.reservations r
  join public.venues ven on ven.id=r.venue_id and ven.account_id=a
  cross join lateral private.crm_hall_clock(r.venue_id) c
  where r.account_id=a and r.guest_id=p_id and not r.voided
   and public.has_venue_permission(r.venue_id,'crm.view_reservations')
  order by r.starts_at desc limit 500)q;
 return jsonb_build_object('canView',true,'visits',rows,'today',private.crm_venue_today(p_venue));
end $$;

-- Права и владельцы: функции — того же владельца, что и команда резервов.
revoke all on function private.crm_hall_cash_ready(uuid,date,timestamptz) from public,anon,authenticated,service_role;
revoke all on function private.crm_hall_cash_tables(uuid) from public,anon,authenticated,service_role;
revoke all on function private.crm_hall_cash_apply(uuid,boolean,timestamptz,timestamptz,uuid[],boolean) from public,anon,authenticated,service_role;
revoke all on function private.crm_hall_cash_log(public.reservations,text,uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function private.crm_hall_cash_came(uuid,bigint[]) from public,anon,authenticated,service_role;
revoke all on function public.crm_hall_resolve_forgotten() from public,anon,authenticated;
grant execute on function public.crm_hall_resolve_forgotten() to service_role;
revoke all on function public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb) from public,anon,service_role;
grant execute on function public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb) to authenticated;

do $$declare o text:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure);f text;begin
 foreach f in array array['private.crm_hall_cash_ready(uuid,date,timestamptz)','private.crm_hall_cash_tables(uuid)',
  'private.crm_hall_cash_apply(uuid,boolean,timestamptz,timestamptz,uuid[],boolean)','private.crm_hall_cash_log(public.reservations,text,uuid,jsonb)',
  'private.crm_hall_cash_came(uuid,bigint[])','public.crm_hall_resolve_forgotten()','public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb)'] loop
  execute format('alter function %s owner to %I',f,o);
 end loop;
 foreach f in array array['private.crm_guest_checks_link_core(uuid,date,date,bigint[])','private.crm_guest_checks_lock(uuid,date[])','private.crm_guest_check_rows(uuid)','private.crm_reservation_is_event(text,integer)'] loop
  if not has_function_privilege(o,f,'execute') then raise exception 'Владелец функций резервов (%) не может выполнять %',o,f;end if;
 end loop;
 if not has_table_privilege(o,'private.crm_guest_checks','update') or not has_table_privilege(o,'private.crm_hall_alert_acks','select')
  or not has_table_privilege(o,'public.sales_sync_jobs','select') then raise exception 'Владельцу функций резервов (%) не хватает прав на таблицы',o;end if;
end $$;

do $$declare f text;begin
 if has_function_privilege('anon','public.crm_hall_resolve_forgotten()','execute')
  or has_function_privilege('authenticated','public.crm_hall_resolve_forgotten()','execute')
  or not has_function_privilege('service_role','public.crm_hall_resolve_forgotten()','execute')
  or has_function_privilege('anon','public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb)','execute')
  or has_function_privilege('service_role','public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_correct(uuid,uuid,integer,boolean,jsonb)','execute') then
  raise exception 'Права на разбор забытых резервов не применились';end if;
 foreach f in array array['private.crm_hall_cash_apply(uuid,boolean,timestamptz,timestamptz,uuid[],boolean)','private.crm_hall_cash_came(uuid,bigint[])',
  'private.crm_guest_stats_many(uuid,uuid[])'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Внутренняя функция доступна снаружи: %',f;end if;
 end loop;
 if not has_column_privilege('authenticated','public.reservations','cash_resolved','select') then raise exception 'Нет права на колонку cash_resolved';end if;
 if has_function_privilege('anon','public.crm_hall_day(uuid,date)','execute') or not has_function_privilege('authenticated','public.crm_hall_day(uuid,date)','execute') then
  raise exception 'Права на crm_hall_day изменились';end if;
 if has_function_privilege('anon','public.crm_guest_visits(uuid,uuid)','execute') or not has_function_privilege('authenticated','public.crm_guest_visits(uuid,uuid)','execute') then
  raise exception 'Права на визиты гостя изменились';end if;
 if has_function_privilege('authenticated','public.crm_guest_check_times_next(uuid,integer)','execute')
  or not has_function_privilege('service_role','public.crm_guest_check_times_next(uuid,integer)','execute') then
  raise exception 'Права на очередь чеков изменились';end if;
end $$;
