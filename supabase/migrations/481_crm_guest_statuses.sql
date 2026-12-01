begin;
-- Новые таблицы и функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости, этап 2, часть 2: метрики и статусы гостя по личному ритму визитов (миграция 481).
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 1. От supabase_admin — владельца функций гостей (функции пересчёта — SECURITY DEFINER,
--    читают резервы, гостевые чеки, связи и источники гостей; проверка в конце миграции
--    сверяет права владельца). У файла свои begin/commit — подавать через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 481_crm_guest_statuses.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('481','crm_guest_statuses');
-- 3. Метрики после наката пусты: первый полный пересчёт делает ход cron (заведения из
--    crm_guest_metrics_due). Сразу, не дожидаясь хода, — от supabase_admin:
--      select v.id,public.crm_guest_metrics_refresh(v.id) from public.venues v where v.id=any(public.crm_guest_metrics_due());
--    Повторный накат безопасен: таблицы и индексы — if not exists, функции — create or replace.
--
-- Решения (спецификация 2026-12-01-guest-portrait-from-checks-design.md, разделы «Визит»,
-- «Метрики и статусы»; решения контролёра плана 2026-12-01-guest-statuses.md):
-- * Визит — рабочий день заведения, в который у гостя есть: чек заведения не сотрудника
--   (private.crm_guest_check_owner, 480: по карте или по столу), подтверждённый чек из
--   накоплений Quick Resto (crm_guest_qr_checks по связи гостя; чек, который есть в
--   crm_guest_checks, второй раз не считается — там верим payer и признаку сотрудника; дата —
--   самая ранняя APPROVED-операция чека) или резерв seated/finished, не voided. Несколько
--   источников в один день — один визит.
-- * «Последний визит» Notion (crm_guest_origins.last_visit_at) меняет только d (последний
--   визит — самая поздняя дата из всех) и N (+1, если он раньше нашего первого визита или
--   наших визитов нет). Интервал и последний перерыв — только по нашим датам. Гость только с
--   датой Notion попадает в метрики заведения, если его карточка заведена в этом заведении
--   (источники Notion — на аккаунт, не на заведение).
-- * Интервал I — медиана перерывов между визитами, оба конца которых за последние 12
--   месяцев; если таких меньше двух — медиана всех перерывов (один — он сам; нет — null,
--   в статусе — 0).
-- * «Вернулся» — последний перерыв (между двумя последними нашими визитами) длиннее порога
--   «Пропал» по текущему I и d ≤ returnedDays.
-- * Визиты «за 90 дней» и «за прошлые 90» — окно trendDays порогов заведения (по умолчанию
--   90): по ним считается «Ходит реже».
-- * Средний чек — по дням визитов, в которые есть чеки 480 (сумма чеков дня); чеки
--   накоплений и резервы суммы не дают.
-- * Метрики — только у живых гостей (merged_into is null); объединённая карточка
--   пересчитывает оставшуюся. Гость без визитов строки не имеет (статус null).
-- * status_since — рабочая дата заведения, когда статус сменился; без смены не трогается.

-- 1. Таблицы.
create table if not exists private.crm_guest_metrics(
 account_id uuid not null,
 venue_id uuid not null,
 guest_id uuid not null,
 visits_total integer not null check(visits_total>=0),
 visits_12m integer not null check(visits_12m>=0),
 visits_90d integer not null check(visits_90d>=0),
 visits_prev_90d integer not null check(visits_prev_90d>=0),
 first_visit date,
 last_visit date,
 interval_days numeric,
 last_gap_days integer,
 avg_check_12m numeric,
 avg_check_90d numeric,
 status text check(status in('new','not_returned','one_time','lost','cooling','returned','slowing','active')),
 status_since date,
 computed_at timestamptz not null default now(),
 primary key(venue_id,guest_id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
-- Композитные FK — индексы в порядке ключа; (account_id, venue_id, status) — ещё и фильтр
-- списка по статусу.
create index if not exists crm_guest_metrics_guest on private.crm_guest_metrics(account_id,guest_id);
create index if not exists crm_guest_metrics_scope on private.crm_guest_metrics(account_id,venue_id,status);
alter table private.crm_guest_metrics enable row level security;
revoke all on private.crm_guest_metrics from public,anon,authenticated,service_role;
comment on column private.crm_guest_metrics.visits_90d is 'Визиты за последние trendDays дней (порог заведения, по умолчанию 90) — окно «Ходит реже».';
comment on column private.crm_guest_metrics.visits_prev_90d is 'Визиты за предыдущие trendDays дней (порог заведения, по умолчанию 90) — окно «Ходит реже».';
comment on column private.crm_guest_metrics.avg_check_90d is 'Средний чек за последние 90 дней (всегда 90, не trendDays).';

-- Когда заведение пересчитано целиком (только полный пересчёт, не по гостям).
-- first_refreshed_at — первый полный пересчёт заведения, больше не меняется: status_since
-- не позже него — это дата выкатки статусов, а не смены статуса (чтение её не показывает).
create table if not exists private.crm_guest_metrics_runs(
 venue_id uuid primary key references public.venues(id) on delete cascade,
 refreshed_at timestamptz not null,
 first_refreshed_at timestamptz not null
);
-- Повторный накат на базу с прежней версией 481 (без first_refreshed_at).
alter table private.crm_guest_metrics_runs add column if not exists first_refreshed_at timestamptz;
update private.crm_guest_metrics_runs set first_refreshed_at=refreshed_at where first_refreshed_at is null;
alter table private.crm_guest_metrics_runs alter column first_refreshed_at set not null;
alter table private.crm_guest_metrics_runs enable row level security;
revoke all on private.crm_guest_metrics_runs from public,anon,authenticated,service_role;

-- 2. Пороги заведения: правила гостей заведения (последняя версия), ключ statuses.
-- Отсутствующий ключ, не число или значение вне границ — значение по умолчанию. Границы:
-- множители 1–10, дни 1–730 (целые), trendRatio 0,1–0,9, trendMin 1–50 (целое).
create or replace function private.crm_guest_status_rules(p_venue uuid) returns jsonb language sql stable set search_path='' as $$
 with d(k,def,lo,hi,whole) as (values
  ('coolingFactor',2::numeric,1::numeric,10::numeric,false),('coolingMinDays',14,1,730,true),
  ('lostFactor',4,1,10,false),('lostMinDays',90,1,730,true),
  ('newDays',30,1,730,true),('oneTimeDays',180,1,730,true),
  ('trendDays',90,1,730,true),('trendRatio',0.5,0.1,0.9,false),('trendMin',4,1,50,true),
  ('returnedDays',30,1,730,true)),
 s as (select r.config->'statuses' c from private.crm_guest_rules r where r.venue_id=p_venue order by r.version desc limit 1),
 x as (select d.*,case when jsonb_typeof(s.c)='object' and jsonb_typeof(s.c->d.k)='number' then (s.c->>d.k)::numeric end v from d left join s on true)
 select jsonb_object_agg(x.k,case when x.v between x.lo and x.hi and (not x.whole or x.v=trunc(x.v)) then x.v else x.def end) from x
$$;
revoke all on function private.crm_guest_status_rules(uuid) from public,anon,authenticated,service_role;

-- 3. Статус по метрикам (первое подошедшее сверху). p_rules — пороги; отсутствующий ключ —
-- значение по умолчанию (границы проверяет crm_guest_status_rules). Нет визитов — null.
-- plpgsql, а не sql: функция с search_path не встраивается, а plpgsql на строку дешевле.
create or replace function private.crm_guest_status(p_visits_total integer,p_days integer,p_interval numeric,p_last_gap integer,
 p_v90 integer,p_vprev90 integer,p_rules jsonb) returns text language plpgsql immutable set search_path='' as $$
declare
 i numeric:=coalesce(p_interval,0);
 cf numeric:=2;cmin numeric:=14;lf numeric:=4;lmin numeric:=90;nd numeric:=30;od numeric:=180;tr numeric:=0.5;tm numeric:=4;rd numeric:=30;
 lost numeric;begin
 if coalesce(p_visits_total,0)<1 or p_days is null then return null;end if;
 if jsonb_typeof(p_rules)='object' then
  if jsonb_typeof(p_rules->'coolingFactor')='number' then cf:=(p_rules->>'coolingFactor')::numeric;end if;
  if jsonb_typeof(p_rules->'coolingMinDays')='number' then cmin:=(p_rules->>'coolingMinDays')::numeric;end if;
  if jsonb_typeof(p_rules->'lostFactor')='number' then lf:=(p_rules->>'lostFactor')::numeric;end if;
  if jsonb_typeof(p_rules->'lostMinDays')='number' then lmin:=(p_rules->>'lostMinDays')::numeric;end if;
  if jsonb_typeof(p_rules->'newDays')='number' then nd:=(p_rules->>'newDays')::numeric;end if;
  if jsonb_typeof(p_rules->'oneTimeDays')='number' then od:=(p_rules->>'oneTimeDays')::numeric;end if;
  if jsonb_typeof(p_rules->'trendRatio')='number' then tr:=(p_rules->>'trendRatio')::numeric;end if;
  if jsonb_typeof(p_rules->'trendMin')='number' then tm:=(p_rules->>'trendMin')::numeric;end if;
  if jsonb_typeof(p_rules->'returnedDays')='number' then rd:=(p_rules->>'returnedDays')::numeric;end if;
 end if;
 if p_visits_total=1 then
  if p_days<=nd then return 'new';end if;
  if p_days<=od then return 'not_returned';end if;
  return 'one_time';
 end if;
 lost:=greatest(lmin,lf*i);
 if p_days>lost then return 'lost';end if;
 if p_days>greatest(cmin,cf*i) then return 'cooling';end if;
 if p_last_gap>lost and p_days<=rd then return 'returned';end if;
 if coalesce(p_vprev90,0)>=tm and coalesce(p_v90,0)<=tr*p_vprev90 then return 'slowing';end if;
 return 'active';
end $$;
revoke all on function private.crm_guest_status(integer,integer,numeric,integer,integer,integer,jsonb) from public,anon,authenticated,service_role;

-- 4. Пересчёт заведения (p_guests = null) или набора гостей. Объединённая карточка в
-- p_guests пересчитывает оставшуюся. Строки гостей, у которых визитов больше нет (и
-- объединённых), удаляются. Возвращает число записанных строк.
create or replace function public.crm_guest_metrics_refresh(p_venue uuid,p_guests uuid[] default null) returns integer language plpgsql security definer set search_path='' as $$
declare a uuid;tz text;ds integer;today date;rules jsonb;td integer;y1 date;ids uuid[];scope uuid[];t0 timestamptz;n integer;begin
 if p_venue is null then raise exception 'Укажите заведение';end if;
 select v.account_id into a from public.venues v where v.id=p_venue;
 if a is null then raise exception 'Заведение не найдено';end if;
 -- Пересчёты одного заведения — по очереди (ночной ход и пересчёт после события).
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
  select array_agg(distinct coalesce(g.merged_into,g.id)) into ids from private.crm_guests g where g.account_id=a and g.id=any(p_guests);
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
  from public.reservations r join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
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
 ins as (
  insert into private.crm_guest_metrics as m(account_id,venue_id,guest_id,visits_total,visits_12m,visits_90d,visits_prev_90d,
   first_visit,last_visit,interval_days,last_gap_days,avg_check_12m,avg_check_90d,status,status_since,computed_at)
  select a,p_venue,r.guest_id,r.total,r.v12,r.v90,r.vp,r.first_visit,r.last_visit,r.interval_days,r.last_gap,r.a12,r.a90,
   private.crm_guest_status(r.total,today-r.last_visit,r.interval_days,r.last_gap,r.v90,r.vp,rules),today,t0
  from r join private.crm_guests g on g.account_id=a and g.id=r.guest_id and g.merged_into is null
  on conflict(venue_id,guest_id) do update set
   account_id=excluded.account_id,visits_total=excluded.visits_total,visits_12m=excluded.visits_12m,
   visits_90d=excluded.visits_90d,visits_prev_90d=excluded.visits_prev_90d,first_visit=excluded.first_visit,
   last_visit=excluded.last_visit,interval_days=excluded.interval_days,last_gap_days=excluded.last_gap_days,
   avg_check_12m=excluded.avg_check_12m,avg_check_90d=excluded.avg_check_90d,status=excluded.status,
   status_since=case when m.status is distinct from excluded.status then excluded.status_since else m.status_since end,
   computed_at=excluded.computed_at
  returning 1
 )
 select count(*) into n from ins;
 -- Строки, которых проход не коснулся: гость без визитов, объединённый, удалённая связь.
 delete from private.crm_guest_metrics m where m.venue_id=p_venue and m.computed_at is distinct from t0
  and (p_guests is null or m.guest_id=any(p_guests) or m.guest_id=any(scope));
 if p_guests is null then
  insert into private.crm_guest_metrics_runs(venue_id,refreshed_at,first_refreshed_at) values(p_venue,now(),now())
  on conflict(venue_id) do update set refreshed_at=excluded.refreshed_at;
 end if;
 return n;
end $$;
revoke all on function public.crm_guest_metrics_refresh(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.crm_guest_metrics_refresh(uuid,uuid[]) to service_role;

-- 5. Заведения к полному пересчёту: живые, с гостями (карточки, связи с картой или резервы
-- гостей), пересчитанные больше 20 часов назад или ни разу; давние — первыми.
create or replace function public.crm_guest_metrics_due() returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(v.id order by r.refreshed_at nulls first,v.id),'{}')
 from public.venues v left join private.crm_guest_metrics_runs r on r.venue_id=v.id
 where v.archived_at is null and (r.refreshed_at is null or r.refreshed_at<now()-interval '20 hours')
  and (exists(select 1 from private.crm_guests g where g.account_id=v.account_id and g.venue_id=v.id)
   or exists(select 1 from private.crm_guest_links l where l.account_id=v.account_id and l.venue_id=v.id)
   or exists(select 1 from public.reservations x where x.account_id=v.account_id and x.venue_id=v.id and x.guest_id is not null))
$$;
revoke all on function public.crm_guest_metrics_due() from public,anon,authenticated;
grant execute on function public.crm_guest_metrics_due() to service_role;

-- 6. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего.
do $$declare f text;o oid;begin
 foreach f in array array['public.crm_guest_metrics_refresh(uuid,uuid[])','public.crm_guest_metrics_due()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Функция статусов гостей доступна браузеру: %',f;end if;
  if not has_function_privilege('service_role',f,'execute') then raise exception 'Нет права service_role на %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_status_rules(uuid)','private.crm_guest_status(integer,integer,numeric,integer,integer,integer,jsonb)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция статусов гостей доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_metrics','private.crm_guest_metrics_runs'] loop
  if has_table_privilege('anon',f,'select') or has_table_privilege('authenticated',f,'select') or has_table_privilege('service_role',f,'select') then
   raise exception 'Таблица статусов гостей доступна снаружи: %',f;end if;
 end loop;
 -- Владелец SECURITY DEFINER-функций читает резервы, чеки, связи и источники гостей и пишет метрики.
 for o in select distinct p.proowner from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_roles r on r.oid=p.proowner
   where not r.rolsuper and n.nspname='public' and p.proname in('crm_guest_metrics_refresh','crm_guest_metrics_due') loop
  if not has_table_privilege(o,'public.reservations','select') or not has_table_privilege(o,'public.venues','select')
   or not has_table_privilege(o,'private.crm_guest_checks','select') or not has_table_privilege(o,'private.crm_guest_qr_checks','select')
   or not has_table_privilege(o,'private.crm_guest_links','select') or not has_table_privilege(o,'private.crm_guest_origins','select')
   or not has_table_privilege(o,'private.crm_guest_rules','select') or not has_table_privilege(o,'private.crm_guests','select')
   or not has_table_privilege(o,'private.crm_guest_metrics','insert') or not has_table_privilege(o,'private.crm_guest_metrics','update')
   or not has_table_privilege(o,'private.crm_guest_metrics','delete') or not has_table_privilege(o,'private.crm_guest_metrics_runs','insert')
   or not has_table_privilege(o,'private.crm_guest_metrics_runs','update')
   or not has_function_privilege(o,'private.crm_guest_check_owner(uuid,uuid,uuid[])','execute') then
   raise exception 'Владелец % функций статусов гостей не читает гостей или резервы — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
