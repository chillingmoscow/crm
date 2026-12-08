-- 514. «Резервы»: в посадке — не одно имя. Главный гость остаётся в reservations.guest_id,
-- остальные («с ним за столом») — в private.crm_reservation_companions. Дизайн —
-- docs/superpowers/specs/2026-12-08-hall-table-guests-design.md.
--
-- Визит, последний визит и любимые столы получает каждый из списка, неявки и опоздания —
-- только главный: всё это читается из private.crm_guest_reservations (колонка main).
-- Чеки «по столу» (crm_guest_check_owner) по-прежнему идут главному. Тела функций — с прода
-- на 08.12.2026 (реестр 513), изменены только места, где считается гость резерва.
--
-- Прод: под supabase_admin, одной транзакцией, затем строка в реестр. Сначала миграция,
-- потом приложение.

set local lock_timeout='5s';

create table private.crm_reservation_companions(
 account_id uuid not null,
 reservation_id uuid not null,
 guest_id uuid not null,
 position integer not null,
 added_by uuid,
 added_at timestamptz not null default now(),
 primary key(reservation_id,guest_id),
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index crm_reservation_companions_reservation on private.crm_reservation_companions(account_id,reservation_id);
create index crm_reservation_companions_guest on private.crm_reservation_companions(account_id,guest_id);
alter table private.crm_reservation_companions enable row level security;
revoke all on private.crm_reservation_companions from public,anon,authenticated,service_role;

-- Резерв глазами гостя: свои (main) и те, где он сидел вместе с главным.
create view private.crm_guest_reservations as
 select r.id,r.account_id,r.venue_id,r.guest_id,r.business_date,r.starts_at,r.arrived_at,r.state,r.voided,r.late_min,r.cash_resolved,
  r.duration_min,r.party_size,r.confirmed,r.channel,r.wishes,r.wants,r.hookah,r.deposit,true main
 from public.reservations r
 union all
 select r.id,r.account_id,r.venue_id,c.guest_id,r.business_date,r.starts_at,r.arrived_at,r.state,r.voided,r.late_min,r.cash_resolved,
  r.duration_min,r.party_size,r.confirmed,r.channel,r.wishes,r.wants,r.hookah,r.deposit,false
 from private.crm_reservation_companions c join public.reservations r on r.account_id=c.account_id and r.id=c.reservation_id;
revoke all on private.crm_guest_reservations from public,anon,authenticated,service_role;

-- Главным стал тот, кто сидел рядом, — из списка он уходит. Без главного списка не бывает, и в
-- ждущий резерв («Отменить Пришли», «Это другие гости») записанные за столом не переезжают.
-- Убранным так статусы пересчитает ближайший проход заведения (crm_guest_metrics_due).
create function private.crm_reservation_companions_main() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
declare n integer;begin
 if new.guest_id is null or(old.state='seated' and new.state='booked') then
  delete from private.crm_reservation_companions c where c.reservation_id=new.id;
  get diagnostics n=row_count;
  if n>0 then
   update private.crm_guest_metrics_runs set refreshed_at=now()-interval '1 day' where venue_id=new.venue_id;
  end if;
 else
  delete from private.crm_reservation_companions c where c.reservation_id=new.id and c.guest_id=new.guest_id;
 end if;
 return null;
end $$;
revoke all on function private.crm_reservation_companions_main() from public,anon,authenticated,service_role;
create trigger crm_reservation_companions_main after update of guest_id,state on public.reservations
 for each row when(old.guest_id is distinct from new.guest_id or(old.state='seated' and new.state='booked'))
 execute function private.crm_reservation_companions_main();

CREATE OR REPLACE FUNCTION private.crm_guest_seen(p_account uuid, p_guests uuid[], p_venue uuid DEFAULT NULL::uuid, p_before date DEFAULT NULL::date)
 RETURNS TABLE(guest_id uuid, visit_date date, check_at timestamp with time zone, notion_at timestamp with time zone, last_visit date, is_new boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select x.id,x.d,x.ct,x.nt,case when x.tz is not null then greatest(x.d,private.crm_business_date(x.ct,x.tz,x.day_start),private.crm_business_date(x.nt,x.tz,x.day_start)) end,x.is_new
 from(
  select g.id,r.d,c.tz,c.day_start,
   -- Последний чек раньше границы: агрегат, если он сам раньше; иначе — по операциям.
   case when p_before is null or q.t<b.ts then q.t else qb.t end ct,
   case when p_before is null or o.t<b.ts then o.t end nt,
   r.n is null and q.t is null and not coalesce(q.checked,false) and o.t is null is_new
  from(select distinct x.id from unnest(p_guests)x(id) where x.id is not null)g
  left join private.crm_hall_clock(p_venue) c on p_venue is not null
  -- Начало рабочего дня p_before — граница для чеков и Notion.
  left join lateral(select (p_before+make_interval(hours=>c.day_start)) at time zone c.tz ts)b on true
  left join(select r.guest_id,max(r.business_date)filter(where p_before is null or r.business_date<p_before)d,count(*)n from private.crm_guest_reservations r
    where r.account_id=p_account and r.guest_id=any(p_guests) and r.state in('seated','finished') and not r.voided group by r.guest_id)r on r.guest_id=g.id
  left join(select l.guest_id,max(s.last_check_at)t,bool_or(s.ever_checked or s.checks>0)checked from private.crm_guest_links l
    join private.crm_guest_qr_stats s on s.account_id=l.account_id and s.venue_id=l.venue_id and s.qr_id=l.qr_id
    where l.account_id=p_account and l.guest_id=any(p_guests) group by l.guest_id)q on q.guest_id=g.id
  left join lateral(select max(z.t)t from(select min(k.reg_time)filter(where k.approved)t from private.crm_guest_links l
    join private.crm_guest_qr_checks k on k.venue_id=l.venue_id and k.qr_id=l.qr_id and k.account_id=l.account_id
    where p_before is not null and q.t>=b.ts and l.account_id=p_account and l.guest_id=g.id
    group by k.venue_id,k.order_id having bool_or(k.approved))z where z.t<b.ts)qb on true
  left join(select o.guest_id,max(o.last_visit_at)t from private.crm_guest_origins o
    where o.account_id=p_account and o.guest_id=any(p_guests) and o.last_visit_at is not null group by o.guest_id)o on o.guest_id=g.id
 )x
$function$;

CREATE OR REPLACE FUNCTION private.crm_guest_fav_tables(p_account uuid, p_venue uuid, p_guests uuid[])
 RETURNS TABLE(guest_id uuid, ids jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with
 clk as (
  select c.tz,c.day_start ds,private.crm_business_date(now(),c.tz,c.day_start) today from private.crm_hall_clock(p_venue) c
 ),
 who as (
  select unnest(p_guests) id
  union
  select g.id from private.crm_guests g where g.account_id=p_account and g.merged_into=any(p_guests)
 ),
 -- Раньше года окно не заходит — старую историю не читаем.
 qt as (
  select distinct on(t.quickresto_table_id) t.quickresto_table_id qid,t.id
  from public.venue_tables t
  where t.account_id=p_account and t.venue_id=p_venue and t.quickresto_table_id is not null
  order by t.quickresto_table_id,t.archived_at nulls first,t.updated_at desc
 ),
 -- Столы по дням: из чеков (без стола в схеме — тоже визит за столом, он входит в окно) и резервов.
 tday as (
  select o.guest_id,c.business_date d,q.id table_id,coalesce(q.id::text,'qr:'||lower(c.table_title)) k
  from private.crm_guest_check_owner(p_account,p_venue,p_guests) o
  join private.crm_guest_checks c on c.venue_id=p_venue and c.order_id=o.order_id
   and c.business_date>(select (k.today-interval '1 year')::date from clk k)
  left join qt q on q.qid=c.qr_table_id
  where q.id is not null or c.table_title is not null
  union
  select coalesce(g.merged_into,g.id),r.business_date,rt.table_id,rt.table_id::text
  from private.crm_guest_reservations r
  join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
  join public.reservation_tables rt on rt.account_id=r.account_id and rt.reservation_id=r.id and rt.released_at is null
  where r.account_id=p_account and r.venue_id=p_venue and r.guest_id in(select w.id from who w)
   and r.state in('seated','finished') and not r.voided
   and r.business_date>(select (k.today-interval '1 year')::date from clk k)
 ),
 win as (
  select y.guest_id,case when count(distinct y.d) filter(where y.d>(k.today-interval '6 months')::date)>=3
    then (k.today-interval '6 months')::date else (k.today-interval '1 year')::date end f
  from tday y cross join clk k group by y.guest_id,k.today
 ),
 ranked as (
  select x.guest_id,t.id,row_number() over(partition by x.guest_id order by count(distinct x.d) desc,t.code,t.id) rn
  from tday x join win w on w.guest_id=x.guest_id and x.d>w.f
  join public.venue_tables t on t.id=x.table_id and t.account_id=p_account and t.venue_id=p_venue and t.archived_at is null
  group by x.guest_id,t.id,t.code
  having count(distinct x.d)>=2
 )
 -- Визиты объединённой карточки считаются у оставшегося гостя; по id самой объединённой
 -- ничего не отдаётся (экраны её не называют: резервы переносит объединение).
 select r.guest_id,jsonb_agg(r.id order by r.rn) from ranked r
 where r.rn<=3 and r.guest_id=any(p_guests) group by r.guest_id
$function$;

CREATE OR REPLACE FUNCTION private.crm_guest_stats_many(p_account uuid, p_guests uuid[])
 RETURNS TABLE(guest_id uuid, stats jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select g.id,jsonb_build_object(
  'visits',coalesce(r.visits,0),'late',coalesce(r.late,0),'avgLate',coalesce(r.avg_late,0),
  'noshow',coalesce(r.noshow,0),'cancel',coalesce(r.cancel,0),'lastVisit',coalesce(s.last_visit,r.last_visit),
  'isNew',coalesce(s.is_new,true),'status',st.status,'brief',st.brief)
 from(select distinct x.id from unnest(p_guests)x(id) where x.id is not null)g
 left join(select r.guest_id,
   count(*)filter(where r.state in('seated','finished')) visits,
   count(*)filter(where r.main and r.state in('seated','finished') and r.late_min>0) late,
   coalesce(round(avg(r.late_min)filter(where r.main and r.state in('seated','finished') and r.late_min>0))::integer,0) avg_late,
   count(*)filter(where r.main and r.state='no_show' and not r.cash_resolved) noshow,
   count(*)filter(where r.main and r.state='cancelled') cancel,
   max(r.business_date)filter(where r.state in('seated','finished')) last_visit
  from private.crm_guest_reservations r where r.account_id=p_account and r.guest_id=any(p_guests) and not r.voided group by r.guest_id)r on r.guest_id=g.id
 left join private.crm_guest_seen(p_account,p_guests,public.get_active_venue_id())s on s.guest_id=g.id
 left join private.crm_guest_status_read(public.get_active_venue_id(),p_guests)st on st.guest_id=g.id
$function$;

CREATE OR REPLACE FUNCTION public.crm_guest_visits(p_venue uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;begin
 if p_id is null or not exists(select 1 from private.crm_guests g where g.account_id=a and g.id=p_id) then raise exception 'Гость недоступен';end if;
 if not public.has_permission('crm.view_reservations') then
  return jsonb_build_object('canView',false,'visits','[]'::jsonb);
 end if;
 select coalesce(jsonb_agg(v order by v->>'startsAt' desc),'[]') into rows from(
  select jsonb_build_object(
   'id',r.id,'venueId',r.venue_id,'venueName',ven.name,'businessDate',r.business_date,'startsAt',r.starts_at,
   'time',to_char(r.starts_at at time zone c.tz,'HH24:MI'),'durationMin',r.duration_min,'partySize',r.party_size,
   'state',r.state,'cashResolved',r.cash_resolved,'confirmed',r.confirmed,'lateMin',case when r.main then r.late_min end,'channel',r.channel,'wishes',r.wishes,
   'wants',r.wants,'hookah',r.hookah,'deposit',(r.deposit->>'final')::numeric,
   'tables',coalesce((select jsonb_agg(t.name order by t.sort_order,t.code) from public.reservation_tables x
     join public.venue_tables t on t.id=x.table_id where x.reservation_id=r.id and x.active and x.released_at is null),'[]'::jsonb)
  ) v
  from private.crm_guest_reservations r
  join public.venues ven on ven.id=r.venue_id and ven.account_id=a
  cross join lateral private.crm_hall_clock(r.venue_id) c
  where r.account_id=a and r.guest_id=p_id and not r.voided and(r.main or r.state not in('cancelled','no_show'))
   and public.has_venue_permission(r.venue_id,'crm.view_reservations')
  order by r.starts_at desc limit 500)q;
 return jsonb_build_object('canView',true,'visits',rows,'today',private.crm_venue_today(p_venue));
end $function$;

CREATE OR REPLACE FUNCTION public.crm_guest_visit_extras(p_venue uuid, p_guests uuid[], p_before date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare a uuid:=public.get_active_account_id();photos boolean:=public.has_permission('crm.view_guests');
 details boolean:=public.has_permission('crm.view_guest_details');tz text;dsh integer;today date;rows jsonb;begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к гостям';end if;
 if p_venue is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=p_venue and account_id=a and archived_at is null) then
  raise exception 'Заведение изменилось. Обновите страницу';
 end if;
 if not(photos or public.has_permission('crm.view_reservations')) then raise exception 'Нет доступа к гостям';end if;
 if coalesce(cardinality(p_guests),0)>2000 then raise exception 'Слишком много гостей в запросе';end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,
   'photoPath',case when photos then nullif(trim(private.crm_guest_data(g,p_venue)->>'photoPath'),'') end,
   'lastVisit',sn.last_visit,
   -- Приходы за полгода в этом заведении: [день недели рабочей даты 1–7, минуты от начала рабочего дня].
   -- Привычки и знакомые — подробности гостя: без права на них не отдаём.
   'arrivals',case when details then(select coalesce(jsonb_agg(jsonb_build_array(x.dow,x.m)),'[]') from(
     select extract(isodow from r.business_date)::integer dow,
      greatest(0,floor(extract(epoch from coalesce(r.arrived_at,r.starts_at)-((r.business_date::timestamp+make_interval(hours=>dsh)) at time zone tz))/60))::integer m
     from private.crm_guest_reservations r
     where r.account_id=a and r.venue_id=p_venue and r.guest_id=g.id and not r.voided and r.state in('seated','finished')
      and r.business_date>=today-183
     order by r.business_date desc limit 60)x) else '[]' end,
   'friends',case when details then(select coalesce(jsonb_agg(o.id),'[]')
     from private.crm_guest_friends f join private.crm_guests o on o.account_id=f.account_id and o.id=case when f.guest_a=g.id then f.guest_b else f.guest_a end
     where f.account_id=a and(f.guest_a=g.id or f.guest_b=g.id) and o.archived_at is null) else '[]' end)),'[]') into rows
 from private.crm_guests g left join private.crm_guest_seen(a,p_guests,p_venue,coalesce(p_before,today)) sn on sn.guest_id=g.id
 where g.account_id=a and g.id=any(coalesce(p_guests,'{}'));
 return jsonb_build_object('today',today,'dayStart',dsh,'guests',rows);
end $function$;

CREATE OR REPLACE FUNCTION public.crm_guest_metrics_refresh(p_venue uuid, p_guests uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a uuid;tz text;ds integer;today date;rules jsonb;td integer;y1 date;ids uuid[];scope uuid[];t0 timestamptz;n integer;begin
 if p_venue is null then raise exception 'Укажите заведение';end if;
 select v.account_id into a from public.venues v where v.id=p_venue;
 if a is null then raise exception 'Заведение не найдено';end if;
 -- Пересчёты одного заведения — по очереди (суточный ход и пересчёт после события).
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-metrics:'||p_venue,0));
 select c.tz,c.day_start into tz,ds from private.crm_hall_clock(p_venue) c;
 today:=private.crm_business_date(now(),tz,ds);
 rules:=private.crm_guest_status_rules(p_venue);
 td:=(rules->>'trendDays')::integer;
 y1:=(today-interval '1 year')::date;
 -- Метка этого прохода: строки, которых он не коснулся, — устаревшие (в одной транзакции
 -- бывает несколько пересчётов, now() у них общий).
 t0:=clock_timestamp();
 if p_guests is not null then
  -- Живые гости набора (объединённая карточка — оставшийся) и карточки, объединённые в них.
  -- 514: событие резерва, названное по главному гостю, касается и тех, кто сидит с ним.
  select array_agg(distinct coalesce(g.merged_into,g.id)) into ids from private.crm_guests g where g.account_id=a and(g.id=any(p_guests)
   or g.id in(select c.guest_id from private.crm_reservation_companions c join public.reservations r on r.account_id=c.account_id and r.id=c.reservation_id
    where r.account_id=a and r.venue_id=p_venue and r.business_date>=today-1 and r.guest_id=any(p_guests)));
  ids:=coalesce(ids,'{}');
  select array_agg(distinct x) into scope from(
   select unnest(ids) x union all select g.id from private.crm_guests g where g.account_id=a and g.merged_into=any(ids)
  ) t where x is not null;
  scope:=coalesce(scope,'{}');
 end if;
 with
 -- Связи с картой Quick Resto в заведении → живой гость.
 card as (
  select l.qr_id,coalesce(g.merged_into,g.id) guest_id
  from private.crm_guest_links l join private.crm_guests g on g.account_id=l.account_id and g.id=l.guest_id
  where l.account_id=a and l.venue_id=p_venue and (scope is null or l.guest_id=any(scope))
 ),
 v as (
  -- Чеки 480 (гость — по карте или по столу; сотрудники уже исключены).
  select o.guest_id,c.business_date d,c.total amt
  from private.crm_guest_check_owner(a,p_venue,ids) o
  join private.crm_guest_checks c on c.venue_id=p_venue and c.order_id=o.order_id
  union all
  -- Подтверждённые чеки накоплений, которых нет среди чеков 480.
  select k.guest_id,private.crm_business_date(k.t,tz,ds),null
  from(select c.guest_id,q.order_id,min(q.reg_time) filter(where q.approved) t
   from card c join private.crm_guest_qr_checks q on q.venue_id=p_venue and q.qr_id=c.qr_id and q.account_id=a
   where not exists(select 1 from private.crm_guest_checks x where x.venue_id=p_venue and x.order_id=q.order_id)
   group by c.guest_id,q.order_id) k
  where k.t is not null
  union all
  -- Резервы seated/finished.
  select coalesce(g.merged_into,g.id),r.business_date,null
  from private.crm_guest_reservations r join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
  where r.account_id=a and r.venue_id=p_venue and r.state in('seated','finished') and not r.voided
   and (scope is null or r.guest_id=any(scope))
 ),
 days as (select v.guest_id,v.d,sum(v.amt) amt from v group by v.guest_id,v.d),
 gaps as (
  select x.guest_id,x.d,x.amt,x.d-lag(x.d) over(partition by x.guest_id order by x.d) gap,
   row_number() over(partition by x.guest_id order by x.d desc) rn
  from days x
 ),
 agg as (
  select x.guest_id,count(*)::integer n,min(x.d) f,max(x.d) l,
   count(*) filter(where x.d>y1)::integer v12,
   count(*) filter(where x.d>today-td)::integer v90,
   count(*) filter(where x.d>today-2*td and x.d<=today-td)::integer vp,
   count(x.gap) filter(where x.d-x.gap>y1) g12,
   percentile_cont(0.5) within group(order by x.gap) filter(where x.d-x.gap>y1) m12,
   percentile_cont(0.5) within group(order by x.gap) mall,
   max(x.gap) filter(where x.rn=1) lg,
   avg(x.amt) filter(where x.d>y1) a12,
   avg(x.amt) filter(where x.d>today-90) a90
  from gaps x group by x.guest_id
 ),
 -- «Последний визит» Notion (рабочая дата заведения). Известное ограничение: источники
 -- Notion — на аккаунт, не на заведение, поэтому дата применяется к метрикам каждого
 -- заведения аккаунта, где гость бывал (сейчас заведение одно).
 nt as (
  select coalesce(g.merged_into,g.id) guest_id,private.crm_business_date(max(o.last_visit_at),tz,ds) nd
  from private.crm_guest_origins o join private.crm_guests g on g.account_id=o.account_id and g.id=o.guest_id
  where o.account_id=a and o.last_visit_at is not null and (scope is null or o.guest_id=any(scope))
  group by 1
 ),
 base as (
  select coalesce(x.guest_id,y.guest_id) guest_id,x.n,x.f,x.l,x.v12,x.v90,x.vp,x.g12,x.m12,x.mall,x.lg,x.a12,x.a90,y.nd
  from agg x full join nt y on y.guest_id=x.guest_id
  -- Гость только с датой Notion — если его карточка заведена в этом заведении.
  where x.guest_id is not null
   or exists(select 1 from private.crm_guests h where h.account_id=a and h.id=y.guest_id and h.venue_id=p_venue)
 ),
 r as (
  select b.guest_id,
   coalesce(b.n,0)+case when b.nd is not null and (b.f is null or b.nd<b.f) then 1 else 0 end total,
   coalesce(b.v12,0) v12,coalesce(b.v90,0) v90,coalesce(b.vp,0) vp,
   least(b.f,b.nd) first_visit,greatest(b.l,b.nd) last_visit,
   (case when b.g12>=2 then b.m12 else b.mall end)::numeric interval_days,
   b.lg last_gap,round(b.a12,2) a12,round(b.a90,2) a90
  from base b
 ),
 -- Выжимка портрета: та же функция, что у карточки (без прихода и последних визитов);
 -- весь набор гостей — одним проходом.
 pt as (select p.guest_id,private.crm_guest_portrait_brief(p.portrait) brief from private.crm_guest_portrait(a,p_venue,ids,true) p),
 ins as (
  insert into private.crm_guest_metrics as m(account_id,venue_id,guest_id,visits_total,visits_12m,visits_90d,visits_prev_90d,
   first_visit,last_visit,interval_days,last_gap_days,avg_check_12m,avg_check_90d,status,status_since,brief,computed_at)
  select a,p_venue,r.guest_id,r.total,r.v12,r.v90,r.vp,r.first_visit,r.last_visit,r.interval_days,r.last_gap,r.a12,r.a90,
   private.crm_guest_status(r.total,today-r.last_visit,r.interval_days,r.last_gap,r.v90,r.vp,rules),today,pt.brief,t0
  from r join private.crm_guests g on g.account_id=a and g.id=r.guest_id and g.merged_into is null
  left join pt on pt.guest_id=r.guest_id
  on conflict(venue_id,guest_id) do update set
   account_id=excluded.account_id,visits_total=excluded.visits_total,visits_12m=excluded.visits_12m,
   visits_90d=excluded.visits_90d,visits_prev_90d=excluded.visits_prev_90d,first_visit=excluded.first_visit,
   last_visit=excluded.last_visit,interval_days=excluded.interval_days,last_gap_days=excluded.last_gap_days,
   avg_check_12m=excluded.avg_check_12m,avg_check_90d=excluded.avg_check_90d,status=excluded.status,
   status_since=case when m.status is distinct from excluded.status then excluded.status_since else m.status_since end,
   brief=excluded.brief,computed_at=excluded.computed_at
  returning 1
 )
 select count(*) into n from ins;
 -- Строки, которых проход не коснулся: гость без визитов, объединённый, удалённая связь.
 delete from private.crm_guest_metrics m where m.venue_id=p_venue and m.computed_at is distinct from t0
  and (p_guests is null or m.guest_id=any(p_guests) or m.guest_id=any(scope));
 if p_guests is null then
  insert into private.crm_guest_metrics_runs as x(venue_id,refreshed_at,first_refreshed_at) values(p_venue,now(),now())
  on conflict(venue_id) do update set refreshed_at=excluded.refreshed_at,
   first_refreshed_at=coalesce(x.first_refreshed_at,excluded.first_refreshed_at),failed_at=null,last_error=null;
 end if;
 return n;
end $function$;

CREATE OR REPLACE FUNCTION private.crm_guest_portrait(p_account uuid, p_venue uuid, p_guests uuid[], p_brief boolean)
 RETURNS TABLE(guest_id uuid, portrait jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare tz text;ds integer;today date;y1 date;d90 date;m6 date;ids uuid[];begin
 select c.tz,c.day_start into tz,ds from private.crm_hall_clock(p_venue) c;
 today:=private.crm_business_date(now(),tz,ds);
 y1:=(today-interval '1 year')::date;d90:=today-90;m6:=(today-interval '6 months')::date;
 if p_guests is not null then
  select array_agg(distinct x) into ids from(
   select unnest(p_guests) x union all select g.id from private.crm_guests g where g.account_id=p_account and g.merged_into=any(p_guests)
  ) t where x is not null;
  if ids is null then return;end if;
 end if;
 return query
 with
 chk as (
  select o.guest_id,c.order_id,c.business_date d,c.opened_at,c.qr_table_id,c.table_title,c.total,c.lines
  from private.crm_guest_check_owner(p_account,p_venue,p_guests) o
  join private.crm_guest_checks c on c.venue_id=p_venue and c.order_id=o.order_id
 ),
 res as (
  select coalesce(g.merged_into,g.id) guest_id,r.id,r.business_date d,coalesce(r.arrived_at,r.starts_at) t
  from private.crm_guest_reservations r join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
  where r.account_id=p_account and r.venue_id=p_venue and r.state in('seated','finished') and not r.voided
   and (ids is null or r.guest_id=any(ids))
 ),
 -- Визит — день; время прихода — самое раннее за день.
 -- Связи с картой Quick Resto → живой гость; чеки накоплений, которых нет среди чеков 480
 -- (день — самая ранняя APPROVED-операция), и «Последний визит» Notion — те же дни визита,
 -- что считает пересчёт метрик (481, private.crm_guest_seen): у них нет стола, позиций и
 -- времени, но они — визиты, и в «Приходили», «Первый» и списке «Последних визитов» они
 -- те же, что в «Последнем». Выжимке (p_brief) эти дни не нужны.
 card as (
  select l.qr_id,coalesce(g.merged_into,g.id) guest_id
  from private.crm_guest_links l join private.crm_guests g on g.account_id=l.account_id and g.id=l.guest_id
  where not p_brief and l.account_id=p_account and l.venue_id=p_venue and (ids is null or l.guest_id=any(ids))
 ),
 acc as (
  select k.guest_id,private.crm_business_date(k.t,tz,ds) d
  from(select c.guest_id,q.order_id,min(q.reg_time) filter(where q.approved) t
   from card c join private.crm_guest_qr_checks q on q.venue_id=p_venue and q.qr_id=c.qr_id and q.account_id=p_account
   where not exists(select 1 from private.crm_guest_checks x where x.venue_id=p_venue and x.order_id=q.order_id)
   group by c.guest_id,q.order_id) k
  where k.t is not null
 ),
 nt as (
  select coalesce(g.merged_into,g.id) guest_id,private.crm_business_date(max(o.last_visit_at),tz,ds) d,
   -- Карточка гостя заведена в этом заведении (иначе гость только с Notion в метрики не попадает).
   bool_or(exists(select 1 from private.crm_guests h where h.account_id=p_account and h.id=coalesce(g.merged_into,g.id) and h.venue_id=p_venue)) card
  from private.crm_guest_origins o join private.crm_guests g on g.account_id=o.account_id and g.id=o.guest_id
  where not p_brief and o.account_id=p_account and o.last_visit_at is not null and (ids is null or o.guest_id=any(ids))
  group by 1
 ),
 vday as (
  select x.guest_id,x.d,min(x.t) t,bool_and(x.n) only_nt from(
   select c.guest_id,c.d,c.opened_at t,false n from chk c union all select r.guest_id,r.d,r.t,false from res r
   union all select a.guest_id,a.d,null::timestamptz,false from acc a union all select n.guest_id,n.d,null::timestamptz,true from nt n
  ) x group by x.guest_id,x.d
 ),
 -- Счётчики — по правилу метрик (481): день Notion добавляет визит только если он раньше
 -- нашего первого визита или наших визитов нет (и карточка заведена в этом заведении);
 -- «Первый» — меньшее из нашего первого и Notion; визитов за год — только наши дни.
 base as (
  select y.guest_id,
   (y.own+case when y.nd is not null and (y.own>0 or y.card) and (y.f is null or y.nd<y.f) then 1 else 0 end)::integer came,
   case when y.nd is not null and (y.own>0 or y.card) then least(y.f,y.nd) else y.f end first_visit,y.v12,y.days
  from(
   select v.guest_id,count(*) filter(where not v.only_nt)::integer own,min(v.d) filter(where not v.only_nt) f,
    count(*) filter(where not v.only_nt and v.d>y1)::integer v12,count(*)::integer days,n.d nd,coalesce(n.card,false) card
   from vday v left join nt n on n.guest_id=v.guest_id group by v.guest_id,n.d,n.card
  ) y
  where y.own>0 or (y.nd is not null and y.card)
 ),
 -- Пять последних визитов — для lastVisits; выжимке не нужны.
 lastd as (
  select x.guest_id,x.d from(select v.guest_id,v.d,row_number() over(partition by v.guest_id order by v.d desc) rn from vday v where not p_brief) x where x.rn<=5
 ),
 -- Вход тяжёлой части (строки чеков, столы): окна портрета — не длиннее 12 месяцев, старше —
 -- только дни пяти последних визитов.
 chkw as (select c.* from chk c where c.d>y1 or exists(select 1 from lastd l where l.guest_id=c.guest_id and l.d=c.d)),
 resw as (select r.* from res r where r.d>y1 or exists(select 1 from lastd l where l.guest_id=r.guest_id and l.d=r.d)),
 -- Сумма чеков дня.
 dtot as (select c.guest_id,c.d,sum(c.total) tot from chkw c group by c.guest_id,c.d),
 ac as (select x.guest_id,round(avg(x.tot),2) a from dtot x where x.d>y1 group by x.guest_id),
 -- Строки чеков: без модификаторов и пустых строк.
 ln as (
  select c.guest_id,c.d,(e->>'productId')::bigint pid,
   case when jsonb_typeof(e->'quantity')='number' then (e->>'quantity')::numeric end q,
   case when jsonb_typeof(e->'amount')='number' then (e->>'amount')::numeric end amt
  from chkw c cross join lateral jsonb_array_elements(c.lines) e
  where jsonb_typeof(e)='object' and jsonb_typeof(e->'productId')='number' and e->>'kind' is distinct from 'modifier'
 ),
 pr as (
  select distinct on(i.external_id) i.external_id,btrim(i.name) name,i.group_id,i.kind
  from public.ingredients i
  where i.account_id=p_account and i.external_id in(select distinct l.pid::text from ln l)
  order by i.external_id,(i.kind='dish') desc,(i.archived_at is null) desc,i.updated_at desc
 ),
 item as (
  select l.guest_id,l.d,l.pid,p.name,l.q,tg.category_id
  from ln l join pr p on p.external_id=l.pid::text
  left join private.crm_guest_taste_groups tg on tg.account_id=p_account and tg.group_id=p.group_id
  where not(coalesce(l.q,0)=0 and coalesce(l.amt,0)=0) and p.kind is distinct from 'modifier' and p.name<>''
   and not coalesce(tg.ignored,false)
 ),
 -- Окно вкусов и число дней с чеками в нём.
 cday as (select distinct c.guest_id,c.d from chk c),
 tw as (
  select y.guest_id,w.f,count(*) filter(where y.d>w.f)::integer den
  from cday y join(select z.guest_id,case when count(*) filter(where z.d>d90)>=3 then d90 else y1 end f from cday z group by z.guest_id) w on w.guest_id=y.guest_id
  group by y.guest_id,w.f
 ),
 items as (
  select t.guest_id,jsonb_agg(jsonb_build_object('name',t.name,'visits',t.n,'share',round(100.0*t.n/t.den)::integer) order by t.rn) j
  from(
   select i.guest_id,lower(i.name) k,min(i.name) name,count(distinct i.d)::integer n,min(w.den) den,
    row_number() over(partition by i.guest_id order by count(distinct i.d) desc,min(i.name),lower(i.name)) rn
   from item i join tw w on w.guest_id=i.guest_id and i.d>w.f
   group by i.guest_id,lower(i.name)
  ) t where t.rn<=5 group by t.guest_id
 ),
 loves as (
  select t.guest_id,jsonb_agg(jsonb_build_object('name',t.name,'share',round(100.0*t.n/t.den)::integer) order by t.rn) j
  from(
   select x.*,row_number() over(partition by x.guest_id order by x.n desc,x.sort,x.name) rn
   from(
    select i.guest_id,k.name,k.sort,count(distinct i.d)::integer n,min(w.den) den
    from item i join tw w on w.guest_id=i.guest_id and i.d>w.f
    join private.crm_guest_taste_categories k on k.account_id=p_account and k.id=i.category_id
    group by i.guest_id,k.id,k.name,k.sort
   ) x where x.n*2>=x.den
  ) t where t.rn<=3 group by t.guest_id
 ),
 -- Столы заведения по номеру стола Quick Resto: не архивный — первым.
 qt as (
  select distinct on(t.quickresto_table_id) t.quickresto_table_id qid,t.id,t.code,t.name,h.name hall
  from public.venue_tables t left join public.venue_halls h on h.id=t.hall_id
  where t.account_id=p_account and t.venue_id=p_venue and t.quickresto_table_id is not null
  order by t.quickresto_table_id,t.archived_at nulls first,t.updated_at desc
 ),
 tday as (
  select c.guest_id,c.d,coalesce(q.id::text,'qr:'||lower(c.table_title)) k,coalesce(q.code,c.table_title) name,q.name title,q.hall
  from chkw c left join qt q on q.qid=c.qr_table_id
  where q.id is not null or c.table_title is not null
  union
  -- Стол, освобождённый пересадкой, — не стол визита.
  select r.guest_id,r.d,t.id::text,t.code,t.name,h.name
  from resw r join public.reservation_tables rt on rt.account_id=p_account and rt.reservation_id=r.id and rt.released_at is null
  join public.venue_tables t on t.account_id=rt.account_id and t.id=rt.table_id
  left join public.venue_halls h on h.id=t.hall_id
 ),
 tables as (
  select t.guest_id,jsonb_agg(jsonb_build_object('name',t.name,'title',t.title,'hall',t.hall,'visits',t.n) order by t.rn) j
  from(
   select x.guest_id,x.k,min(x.name) name,min(x.title) title,min(x.hall) hall,count(distinct x.d)::integer n,
    row_number() over(partition by x.guest_id order by count(distinct x.d) desc,min(x.name),x.k) rn
   from tday x join(
    select y.guest_id,case when count(distinct y.d) filter(where y.d>m6)>=3 then m6 else y1 end f from tday y group by y.guest_id
   ) w on w.guest_id=x.guest_id and x.d>w.f
   group by x.guest_id,x.k
  ) t where t.rn<=3 group by t.guest_id
 ),
 arrivals as (
  select v.guest_id,jsonb_agg(jsonb_build_array(extract(isodow from v.d)::integer,
    greatest(0,floor(extract(epoch from v.t-((v.d::timestamp+make_interval(hours=>ds)) at time zone tz))/60))::integer) order by v.d desc) j
  from vday v join(
   select y.guest_id,case when count(*) filter(where y.d>m6)>=3 then m6 else y1 end f from vday y where y.t is not null group by y.guest_id
  ) w on w.guest_id=v.guest_id and v.d>w.f
  where v.t is not null and not p_brief
  group by v.guest_id
 ),
 ltab as (
  select x.guest_id,x.d,jsonb_agg(x.name order by x.name) j
  from(select distinct t.guest_id,t.d,t.name from tday t join lastd l on l.guest_id=t.guest_id and l.d=t.d) x group by x.guest_id,x.d
 ),
 litem as (
  select x.guest_id,x.d,jsonb_agg(jsonb_build_object('name',x.name,'quantity',x.q) order by x.q desc nulls last,x.name) j
  from(select i.guest_id,i.d,min(i.name) name,sum(i.q) q from item i join lastd l on l.guest_id=i.guest_id and l.d=i.d group by i.guest_id,i.d,lower(i.name)) x
  group by x.guest_id,x.d
 ),
 lv as (
  select l.guest_id,jsonb_agg(jsonb_build_object('date',l.d,'tables',coalesce(lt.j,'[]'::jsonb),'total',dt.tot,'items',coalesce(li.j,'[]'::jsonb),
   -- Откуда визит: чек заведения, только резерв, чек накоплений или Notion.
   'kind',case when exists(select 1 from chk c where c.guest_id=l.guest_id and c.d=l.d) then 'check'
    when exists(select 1 from res r where r.guest_id=l.guest_id and r.d=l.d) then 'reservation'
    when exists(select 1 from acc a where a.guest_id=l.guest_id and a.d=l.d) then 'accrual' else 'notion' end) order by l.d desc) j
  from lastd l left join ltab lt on lt.guest_id=l.guest_id and lt.d=l.d
  left join dtot dt on dt.guest_id=l.guest_id and dt.d=l.d
  left join litem li on li.guest_id=l.guest_id and li.d=l.d
  group by l.guest_id
 )
 select b.guest_id,jsonb_build_object(
  'visits12m',b.v12,'avgCheck12m',ac.a,'items',coalesce(it.j,'[]'::jsonb),'loves',coalesce(lo.j,'[]'::jsonb),
  'arrivals',coalesce(ar.j,'[]'::jsonb),'tables',coalesce(tb.j,'[]'::jsonb),'lastVisits',coalesce(lv.j,'[]'::jsonb),
  'firstVisit',b.first_visit,'came',b.came,'visitDays',b.days,'checks12m',coalesce(ck.n,0))
 from base b
 left join(select y.guest_id,count(*) filter(where y.d>y1)::integer n from cday y group by y.guest_id) ck on ck.guest_id=b.guest_id
 left join ac on ac.guest_id=b.guest_id left join items it on it.guest_id=b.guest_id left join loves lo on lo.guest_id=b.guest_id
 left join arrivals ar on ar.guest_id=b.guest_id left join tables tb on tb.guest_id=b.guest_id left join lv on lv.guest_id=b.guest_id
 where p_guests is null or b.guest_id=any(p_guests);
end $function$;

CREATE OR REPLACE FUNCTION public.crm_guest_phone_matches(p_venue uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);n bigint;rows jsonb;begin
 if not public.is_account_owner(a) then raise exception 'Совпадения телефона разбирает только владелец аккаунта';end if;
 with pairs as materialized(
  select ga,gb from private.crm_guest_phone_pairs(a) p
  join private.crm_guests ga on ga.id=p.guest_a
  join private.crm_guests gb on gb.id=p.guest_b
 ),page as(select * from pairs order by (ga).created_at,(ga).id,(gb).created_at,(gb).id limit 200)
 select(select count(*) from pairs),(select coalesce(jsonb_agg(jsonb_build_object(
   'a',private.crm_guest_projection(p.ga,p_venue,true)||jsonb_build_object('visits',(select count(*) from private.crm_guest_reservations x where x.account_id=a and x.guest_id=(p.ga).id and not x.voided and x.state in('seated','finished'))),
   'b',private.crm_guest_projection(p.gb,p_venue,true)||jsonb_build_object('visits',(select count(*) from private.crm_guest_reservations x where x.account_id=a and x.guest_id=(p.gb).id and not x.voided and x.state in('seated','finished'))))
  order by (p.ga).created_at,(p.ga).id,(p.gb).created_at,(p.gb).id),'[]') from page p) into n,rows;
 return jsonb_build_object('open',n,'rows',rows);
end $function$;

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

CREATE OR REPLACE FUNCTION private.crm_guest_qr_cleanup_ids(a uuid, v uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select g.id from private.crm_guests g
 where g.account_id=a and g.archived_at is null and g.merged_into is null and g.legacy_id is null and g.created_by is null
  and g.local_data='{}'::jsonb and g.logins='[]'::jsonb and g.cars='{}'::text[] and not g.face_id and g.rules_ack_at is null
  and exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=v)
  and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id
   and not private.crm_guest_qr_skippable(l.venue_id,l.qr_id,(l.source_data->>'groupId')::bigint,private.crm_guest_qr_base_group((select s.groups from private.crm_guest_sources s where s.venue_id=l.venue_id))))
  and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id
   and not exists(select 1 from private.crm_guest_qr_accrual_reads r where r.venue_id=l.venue_id and r.last_run_at>now()-interval '2 days'))
  -- Хоть раз сохранённая операция APPROVED (даже отменённая потом) — гость не удаляется.
  and not exists(select 1 from private.crm_guest_links l join private.crm_guest_qr_stats s on s.venue_id=l.venue_id and s.qr_id=l.qr_id
   where l.account_id=a and l.guest_id=g.id and s.ever_checked)
  and not exists(select 1 from private.crm_guest_origins o where o.account_id=a and o.guest_id=g.id)
  and not exists(select 1 from public.reservations r where r.account_id=a and r.guest_id=g.id)
  and not exists(select 1 from private.crm_reservation_companions c where c.account_id=a and c.guest_id=g.id)
  and not exists(select 1 from private.crm_guest_notes n where n.account_id=a and n.guest_id=g.id)
  and not exists(select 1 from private.crm_guest_friends f where f.account_id=a and(f.guest_a=g.id or f.guest_b=g.id))
  and not exists(select 1 from private.crm_guest_not_duplicates d where d.account_id=a and(d.guest_a=g.id or d.guest_b=g.id))
  and not exists(select 1 from private.crm_guests m where m.account_id=a and m.merged_into=g.id)
  and not exists(select 1 from private.crm_guest_history h where h.guest_id=g.id and h.action not in('source_created','source_updated','source_missing','source_linked','phone_conflict'))
$function$;

CREATE OR REPLACE FUNCTION private.crm_reservation_guest_disposable(a uuid, rid uuid, g uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare checks boolean:=false;begin
 if g is null then return false;end if;
 -- Гость создан командой этого резерва: запрос гостя с ключом md5(<ключ команды>||':guest')
 -- (crm_hall_guest → crm_guest_find_or_create) ответил created=true с этим гостем.
 if not exists(select 1 from private.crm_reservation_requests q join private.crm_guest_requests gr on gr.id=md5(q.id::text||':guest')::uuid
   where q.reservation_id=rid and gr.account_id=a and gr.result->>'id'=g::text and gr.result->>'created'='true') then return false;end if;
 -- Чеки Quick Resto, привязанные к этому резерву (480): гость правда был — не удаляем.
 if to_regclass('private.crm_guest_checks') is not null then
  execute 'select exists(select 1 from private.crm_guest_checks c where c.account_id=$1 and c.reservation_id=$2)' into checks using a,rid;
  if checks then return false;end if;
 end if;
 return exists(select 1 from private.crm_guests x where x.id=g and x.account_id=a and x.merged_into is null and x.legacy_id is null)
  and not exists(select 1 from public.reservations r where r.account_id=a and r.guest_id=g and r.id<>rid)
  and not exists(select 1 from private.crm_reservation_companions c where c.account_id=a and c.guest_id=g and c.reservation_id<>rid)
  and not exists(select 1 from private.crm_guest_notes n where n.account_id=a and n.guest_id=g and n.deleted_at is null and n.reservation_id is distinct from rid)
  and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g)
  and not exists(select 1 from private.crm_guest_origins o where o.account_id=a and o.guest_id=g)
  and not exists(select 1 from private.crm_guest_events e where e.account_id=a and e.guest_id=g)
  and not exists(select 1 from private.crm_guest_friends f where f.account_id=a and(f.guest_a=g or f.guest_b=g))
  and not exists(select 1 from private.crm_guest_not_duplicates d where d.account_id=a and(d.guest_a=g or d.guest_b=g))
  and not exists(select 1 from private.crm_guests m where m.account_id=a and m.merged_into=g)
  -- Правки карточки гостя вне резерва — работа с гостем, гость остаётся.
  and not exists(select 1 from private.crm_guest_history h where h.guest_id=g and h.action<>'create' and h.reason not in('Из резерва','Из брони'));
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

-- Кто сидит вместе с главным гостем: список целиком, в порядке добавления. Элемент — как гость
-- у резерва: {id} или {name,contactKind,contact} (заводит гостя). changed — кому пересчитать визиты.
create function public.crm_reservation_companions_set(p_venue uuid,p_id uuid,p_revision integer,p_request uuid,p_guests jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;item record;g uuid;ids uuid[]:='{}';old uuid[];added uuid[];removed uuid[];begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 if p_request is null or jsonb_typeof(p_guests) is distinct from 'array' or jsonb_array_length(p_guests)>19 then raise exception 'Проверьте список гостей';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found or r.voided then raise exception 'Резерв недоступен. Обновите зал';end if;
 if r.state not in('booked','seated') then raise exception 'Стол уже закрыли. Обновите зал';end if;
 if r.guest_id is null and jsonb_array_length(p_guests)>0 then raise exception 'Сначала укажите гостя резерва';end if;
 select coalesce(array_agg(c.guest_id order by c.position),'{}') into old from private.crm_reservation_companions c where c.reservation_id=r.id;
 for item in select e.v,e.o from jsonb_array_elements(p_guests)with ordinality e(v,o) order by e.o loop
  if jsonb_typeof(item.v) is distinct from 'object' then raise exception 'Проверьте список гостей';end if;
  -- Уже записанный остаётся, даже если его карточку тем временем убрали в архив.
  select x into g from unnest(old)x where x::text=item.v->>'id';
  if g is null then g:=private.crm_hall_guest(p_venue,a,item.v,md5(p_request::text||':'||item.o)::uuid);end if;
  if g is null then raise exception 'Укажите гостя';end if;
  if g is distinct from r.guest_id and g<>all(ids) then ids:=ids||g;end if;
 end loop;
 -- Уже так (повтор после потерянного ответа или второе устройство).
 if ids=old then return jsonb_build_object('id',r.id,'revision',r.revision,'changed','[]'::jsonb);end if;
 if r.revision is distinct from p_revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 added:=array(select x from unnest(ids)x where x<>all(old));
 removed:=array(select x from unnest(old)x where x<>all(ids));
 delete from private.crm_reservation_companions where reservation_id=r.id;
 insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position,added_by)
  select a,r.id,u.id,u.n,auth.uid() from unnest(ids)with ordinality u(id,n);
 update public.reservations set revision=revision+1,updated_at=now() where id=r.id returning * into r;
 -- Запись человека, а не кассы.
 perform private.crm_hall_cash_audit(r.id,'updated',jsonb_build_object('action','companions','fromCash',false,
  'added',(select coalesce(jsonb_agg(private.crm_guest_name(x,p_venue)),'[]') from private.crm_guests x where x.account_id=a and x.id=any(added)),
  'removed',(select coalesce(jsonb_agg(private.crm_guest_name(x,p_venue)),'[]') from private.crm_guests x where x.account_id=a and x.id=any(removed))));
 return jsonb_build_object('id',r.id,'revision',r.revision,'changed',to_jsonb(added||removed));
end $$;
revoke all on function public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb) from public,anon,service_role;
grant execute on function public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb) to authenticated;

-- Новый гость из формы «Изменить» у сидящих — отдельно от самого сохранения: форма держит один
-- p_request на введённое, и повтор после потерянного ответа не заводит гостя второй раз. Гость с
-- тем же телефоном не заводится — возвращается он.
create function public.crm_hall_new_guest(p_venue uuid,p_request uuid,p_guest jsonb) returns uuid
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;begin
 a:=private.crm_hall_access(p_venue,'crm.manage_reservations');
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 if p_request is null or jsonb_typeof(p_guest) is distinct from 'object' or p_guest?'id' then raise exception 'Укажите гостя';end if;
 return private.crm_hall_guest(p_venue,a,p_guest,p_request);
end $$;
revoke all on function public.crm_hall_new_guest(uuid,uuid,jsonb) from public,anon,service_role;
grant execute on function public.crm_hall_new_guest(uuid,uuid,jsonb) to authenticated;

-- Функции с security invoker читают новое под своим вызывающим definer — владельцу нужен доступ.
do $$declare o name;begin
 for o in select distinct pg_get_userbyid(p.proowner) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in('public','private') and p.proname in('crm_guest_seen','crm_guest_fav_tables','crm_guest_stats_many','crm_guest_visits',
    'crm_guest_visit_extras','crm_guest_metrics_refresh','crm_guest_portrait','crm_guest_phone_matches','crm_guest_merge_core',
    'crm_guest_qr_cleanup_ids','crm_reservation_guest_disposable','crm_hall_day','crm_hall_period','crm_guest_merge','crm_reservation_delete')
    and pg_get_userbyid(p.proowner)<>current_user loop
  execute format('grant select,insert,update,delete on private.crm_reservation_companions to %I',o);
  execute format('grant select on private.crm_guest_reservations to %I',o);
 end loop;
end $$;

do $$begin
 if not has_function_privilege('authenticated','public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb)','execute')
  or has_function_privilege('anon','public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb)','execute')
  or has_function_privilege('service_role','public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb)','execute') then
  raise exception 'Права crm_reservation_companions_set не выставлены';
 end if;
 if not has_function_privilege('authenticated','public.crm_hall_new_guest(uuid,uuid,jsonb)','execute')
  or has_function_privilege('anon','public.crm_hall_new_guest(uuid,uuid,jsonb)','execute')
  or has_function_privilege('service_role','public.crm_hall_new_guest(uuid,uuid,jsonb)','execute') then
  raise exception 'Права crm_hall_new_guest не выставлены';
 end if;
 if has_table_privilege('authenticated','private.crm_reservation_companions','select')
  or has_table_privilege('anon','private.crm_reservation_companions','select')
  or has_table_privilege('authenticated','private.crm_guest_reservations','select') then
  raise exception 'Список гостей посадки открыт напрямую';
 end if;
end $$;
