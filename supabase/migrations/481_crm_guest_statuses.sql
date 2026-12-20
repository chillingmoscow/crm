begin;
-- Новые таблицы и функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости, этап 2, часть 2: метрики и статусы гостя по личному ритму визитов (миграция 481).
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 0. Перед накатом:
--    * 480 (crm_guest_checks, private.crm_guest_check_owner) должна быть уже применена — без
--      неё 481 откатится на проверке прав.
--    * Номер 481 перепроверить прямо перед мержем (ls supabase/migrations в origin/main и
--      открытых PR): второй из одинаковых номеров перенумеровывается.
--    * Владельцы функций, которые 481 пересоздаёт или которые читают статус, — должны быть
--      supabase_admin (иначе проверка в конце откатит миграцию с «alter function … owner to
--      supabase_admin»):
--        select p.proname,p.proowner::regrole from pg_proc p where p.proname in('crm_guest_list',
--         'crm_guest_detail','crm_guest_configuration','crm_guest_save_rules','crm_guest_stats_many',
--         'crm_hall_day','crm_guest_search');
-- 1. От supabase_admin — владельца функций гостей (функции пересчёта — SECURITY DEFINER,
--    читают резервы, гостевые чеки, связи и источники гостей; проверка в конце миграции
--    сверяет права владельца). У файла свои begin/commit — подавать через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 481_crm_guest_statuses.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('481','crm_guest_statuses');
-- 3. Метрики после наката пусты: первый полный пересчёт делает ход cron (заведения из
--    crm_guest_metrics_due). Сразу, не дожидаясь хода, — от supabase_admin:
--      \timing on
--      select v.id,public.crm_guest_metrics_refresh(v.id) from public.venues v where v.id=any(public.crm_guest_metrics_due());
--    Время пересчёта заведения записать: сохранение порогов в настройках гостей пересчитывает
--    заведение синхронно под authenticated — если выйдет больше 2–3 с, сохранение рискует
--    упереться в statement_timeout (тогда пересчёт при сохранении выносить в фон).
--    Повторный накат безопасен: таблицы и индексы — if not exists, функции — create or replace.
-- 4. Порядок: сначала миграция, потом приложение. Прежнее приложение с новой базой работает:
--    его вызовы crm_guest_list (9 и 12 параметров) попадают в новую функцию — у p_status есть
--    значение по умолчанию; новые ключи ответов (status, statusRules) оно не читает.
--
-- Чтение статуса (список, карточка, «Резервы», настройки) и пороги в правилах гостей:
-- * Статус и statusSince — одно правило (crm_guest_status_read) для списка, карточки и
--   статистики «Резервов»/поиска; объединённая карточка статуса не имеет. statusSince не
--   позже первого полного пересчёта заведения — дата выкатки, а не смены статуса: null.
-- * Статус — факт визитов: его видит каждый, кто видит гостя (решение R3).
-- * «Резервы» и поиск гостя: статус в активном заведении (решение R2).
-- * Пороги — ключ statuses правил гостей заведения (необязательный, ключи и границы —
--   crm_guest_status_limits); смена действующих порогов пересчитывает заведение сразу.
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
-- failed_at, last_error — последний сбой полного пересчёта (суточный шаг обработчика): такое
-- заведение час не берётся в очередь (crm_guest_metrics_due), чтобы не держать остальные;
-- успешный полный пересчёт их очищает. Заведение, у которого первый же пересчёт упал,
-- имеет строку без refreshed_at и first_refreshed_at.
create table if not exists private.crm_guest_metrics_runs(
 venue_id uuid primary key references public.venues(id) on delete cascade,
 refreshed_at timestamptz,
 first_refreshed_at timestamptz,
 failed_at timestamptz,
 last_error text
);
-- Повторный накат на базу с прежней версией 481 (без first_refreshed_at, failed_at).
alter table private.crm_guest_metrics_runs add column if not exists first_refreshed_at timestamptz;
alter table private.crm_guest_metrics_runs add column if not exists failed_at timestamptz;
alter table private.crm_guest_metrics_runs add column if not exists last_error text;
update private.crm_guest_metrics_runs set first_refreshed_at=refreshed_at where first_refreshed_at is null and refreshed_at is not null;
alter table private.crm_guest_metrics_runs alter column refreshed_at drop not null;
alter table private.crm_guest_metrics_runs alter column first_refreshed_at drop not null;
alter table private.crm_guest_metrics_runs enable row level security;
revoke all on private.crm_guest_metrics_runs from public,anon,authenticated,service_role;

-- 2. Пороги заведения: правила гостей заведения (последняя версия), ключ statuses.
-- Отсутствующий ключ, не число или значение вне границ — значение по умолчанию. Границы:
-- множители 1–10, дни 1–730 (целые), trendRatio 0,1–0,9, trendMin 1–50 (целое).
-- Ключи, значения по умолчанию и границы — одна таблица: по ней читаются пороги
-- (crm_guest_status_rules) и проверяется сохранение правил (crm_guest_save_rules).
create or replace function private.crm_guest_status_limits() returns table(k text,def numeric,lo numeric,hi numeric,whole boolean) language sql immutable set search_path='' as $$
 values
  ('coolingFactor',2::numeric,1::numeric,10::numeric,false),('coolingMinDays',14,1,730,true),
  ('lostFactor',4,1,10,false),('lostMinDays',90,1,730,true),
  ('newDays',30,1,730,true),('oneTimeDays',180,1,730,true),
  ('trendDays',90,1,730,true),('trendRatio',0.5,0.1,0.9,false),('trendMin',4,1,50,true),
  ('returnedDays',30,1,730,true)
$$;
revoke all on function private.crm_guest_status_limits() from public,anon,authenticated,service_role;
create or replace function private.crm_guest_status_rules(p_venue uuid) returns jsonb language sql stable set search_path='' as $$
 with d as (select * from private.crm_guest_status_limits()),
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
-- Кто зовёт: полный — суточный шаг обработчика, публикация дня продаж из окна сверки (7
-- рабочих дней), сохранение порогов; по гостям — приложение после объединения гостей и
-- после посадки, закрытия стола или их отмены в «Резервах» (сервер, service_role).
create or replace function public.crm_guest_metrics_refresh(p_venue uuid,p_guests uuid[] default null) returns integer language plpgsql security definer set search_path='' as $$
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
  insert into private.crm_guest_metrics_runs as x(venue_id,refreshed_at,first_refreshed_at) values(p_venue,now(),now())
  on conflict(venue_id) do update set refreshed_at=excluded.refreshed_at,
   first_refreshed_at=coalesce(x.first_refreshed_at,excluded.first_refreshed_at),failed_at=null,last_error=null;
 end if;
 return n;
end $$;
revoke all on function public.crm_guest_metrics_refresh(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.crm_guest_metrics_refresh(uuid,uuid[]) to service_role;

-- 5. Заведения к полному пересчёту: живые, с гостями (карточки, связи с картой или резервы
-- гостей), пересчитанные больше 20 часов назад или ни разу; давние — первыми. Заведение,
-- чей полный пересчёт упал меньше часа назад (crm_guest_metrics_failed), пропускается:
-- сбойное не держит очередь остальных.
create or replace function public.crm_guest_metrics_due() returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(v.id order by r.refreshed_at nulls first,v.id),'{}')
 from public.venues v left join private.crm_guest_metrics_runs r on r.venue_id=v.id
 where v.archived_at is null and (r.refreshed_at is null or r.refreshed_at<now()-interval '20 hours')
  and (r.failed_at is null or r.failed_at<now()-interval '1 hour')
  and (exists(select 1 from private.crm_guests g where g.account_id=v.account_id and g.venue_id=v.id)
   or exists(select 1 from private.crm_guest_links l where l.account_id=v.account_id and l.venue_id=v.id)
   or exists(select 1 from public.reservations x where x.account_id=v.account_id and x.venue_id=v.id and x.guest_id is not null))
$$;
revoke all on function public.crm_guest_metrics_due() from public,anon,authenticated;
grant execute on function public.crm_guest_metrics_due() to service_role;

-- 5а. Сбой полного пересчёта заведения (суточный шаг): запоминается время и текст, заведение
-- час не берётся в очередь. Пересчёт откатился целиком, поэтому отметка — отдельным вызовом.
create or replace function public.crm_guest_metrics_failed(p_venue uuid,p_error text) returns void language plpgsql security definer set search_path='' as $$
begin
 if p_venue is null or not exists(select 1 from public.venues v where v.id=p_venue) then return;end if;
 insert into private.crm_guest_metrics_runs as x(venue_id,failed_at,last_error) values(p_venue,now(),left(coalesce(p_error,''),1000))
 on conflict(venue_id) do update set failed_at=excluded.failed_at,last_error=excluded.last_error;
end $$;
revoke all on function public.crm_guest_metrics_failed(uuid,text) from public,anon,authenticated;
grant execute on function public.crm_guest_metrics_failed(uuid,text) to service_role;

-- 6. Статус гостей для чтения: список, карточка, «Резервы» и поиск гостя. Одно правило
-- для всех: строка метрик заведения у живого гостя (объединённая карточка статуса не
-- имеет, даже пока пересчёт не убрал её строку). statusSince — дата смены статуса; если она
-- не позже первого полного пересчёта заведения (рабочей датой заведения), это дата выкатки
-- статусов, а не смены — null. Заведение ни разу не пересчитано целиком — тоже null.
create or replace function private.crm_guest_status_read(p_venue uuid,p_guests uuid[]) returns table(guest_id uuid,status text,status_since date,interval_days numeric,visits_12m integer) language sql stable set search_path='' as $$
 select m.guest_id,m.status,
  case when m.status_since>(select private.crm_business_date(r.first_refreshed_at,c.tz,c.day_start)
   from private.crm_guest_metrics_runs r cross join private.crm_hall_clock(p_venue) c where r.venue_id=p_venue) then m.status_since end,
  m.interval_days,m.visits_12m
 from private.crm_guest_metrics m join private.crm_guests g on g.account_id=m.account_id and g.id=m.guest_id
 where m.venue_id=p_venue and m.guest_id=any(p_guests) and g.merged_into is null
$$;
revoke all on function private.crm_guest_status_read(uuid,uuid[]) from public,anon,authenticated,service_role;

-- 7. Статистика гостя для «Резервов» и поиска (тело — из 475) + status: статус гостя в
-- активном заведении (решение R2: функция не знает заведения, оба вызывающих работают
-- только в активном). Без активного заведения — null.
create or replace function private.crm_guest_stats_many(p_account uuid,p_guests uuid[]) returns table(guest_id uuid,stats jsonb) language sql stable set search_path='' as $$
 select g.id,jsonb_build_object(
  'visits',coalesce(r.visits,0),'late',coalesce(r.late,0),'avgLate',coalesce(r.avg_late,0),
  'noshow',coalesce(r.noshow,0),'cancel',coalesce(r.cancel,0),'lastVisit',coalesce(s.last_visit,r.last_visit),
  'isNew',coalesce(s.is_new,true),'status',st.status)
 from(select distinct x.id from unnest(p_guests)x(id) where x.id is not null)g
 left join(select r.guest_id,
   count(*)filter(where r.state in('seated','finished')) visits,
   count(*)filter(where r.state in('seated','finished') and r.late_min>0) late,
   coalesce(round(avg(r.late_min)filter(where r.state in('seated','finished') and r.late_min>0))::integer,0) avg_late,
   count(*)filter(where r.state='no_show') noshow,
   count(*)filter(where r.state='cancelled') cancel,
   max(r.business_date)filter(where r.state in('seated','finished')) last_visit
  from public.reservations r where r.account_id=p_account and r.guest_id=any(p_guests) and not r.voided group by r.guest_id)r on r.guest_id=g.id
 left join private.crm_guest_seen(p_account,p_guests,public.get_active_venue_id())s on s.guest_id=g.id
 left join private.crm_guest_status_read(public.get_active_venue_id(),p_guests)st on st.guest_id=g.id
$$;

-- 8. Список гостей (тело — из 475) + фильтр по статусу p_status (коды статусов; пустой
-- массив — без фильтра; неизвестный код — «Проверьте фильтры гостей») и в строке status,
-- statusSince. Новый параметр — с умолчанием: прежние вызовы (9 и 12 параметров)
-- попадают сюда же. Гость без визитов (статуса нет) фильтром по статусу не находится.
drop function if exists public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean);
create or replace function public.crm_guest_list(p_venue uuid,p_search text default '',p_group text default '',p_birthday text default '',p_archived boolean default false,p_page integer default 0,p_size integer default 25,p_sort text default 'name',p_desc boolean default false,
 p_regular boolean default null,p_absent text default '',p_has_notes boolean default null,p_status text[] default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;total bigint;groups jsonb;today date;tz text;day_start integer;qr_full boolean;ids uuid[];absent_days integer;need_seen boolean;
 can_details boolean:=public.has_permission('crm.view_guest_details');begin
 p_absent:=coalesce(p_absent,'');
 if cardinality(p_status)=0 then p_status:=null;end if;
 if length(p_search)>120 or length(p_group)>500 or p_birthday not in ('','today','upcoming') or p_page not between 0 and 100000 or p_size not in (25,50,100)
  or p_sort not in ('name','birthday','group','updated','since','lastVisit','checks') or p_absent not in ('','30','60','90','never')
  or (p_status is not null and (array_position(p_status,null) is not null or not p_status<@array['new','not_returned','one_time','lost','cooling','returned','slowing','active'])) then raise exception 'Проверьте фильтры гостей';end if;
 -- Заметки сотрудников видны только с правом на подробности: без него фильтр по ним
 -- молча не применяется (как поиск по контактам).
 if not can_details then p_has_notes:=null;end if;
 absent_days:=case when p_absent in('30','60','90') then p_absent::integer end;
 need_seen:=p_sort='lastVisit' or p_absent<>'';
 -- «Сегодня» — рабочая дата заведения, как в «Зале».
 select c.tz,c.day_start into tz,day_start from private.crm_hall_clock(p_venue) c;
 today:=private.crm_business_date(now(),tz,day_start);
 -- Число чеков известно только после полного прохода накоплений заведения (467).
 select r.full_read_at is not null into qr_full from private.crm_guest_qr_accrual_reads r where r.venue_id=p_venue and r.account_id=a;
 qr_full:=coalesce(qr_full,false);
 -- The list deliberately projects no contact/preferences fields.
 -- «С нами с» считается только для сортировки по нему: остальным сортировкам он не нужен.
 -- Данные гостя (crm_guest_source) не материализуются: при сортировке без фильтров по
 -- данным (по «С нами с», по изменению) они не считаются вовсе. Поэтому data читается
 -- только там, где нужно, — ничья по новым сортировкам разбивается именем только для них.
 with candidates as(
  select g.id,g.updated_at,case when p_sort='since' then private.crm_guest_since(g) end since,private.crm_guest_source(g,p_venue)||g.local_data data from private.crm_guests g
  where g.account_id=a and (g.archived_at is not null)=p_archived
 ),seen as(
  select s.guest_id,s.last_visit,s.is_new
  from private.crm_guest_seen(a,array(select g.id from private.crm_guests g where g.account_id=a and (g.archived_at is not null)=p_archived),p_venue) s where need_seen
 ),vchecks as(
  select v.guest_id,case when qr_full then coalesce(s.checks,0) end checks
  from(select distinct on(l.guest_id) l.guest_id,l.qr_id from private.crm_guest_links l where l.account_id=a and l.venue_id=p_venue and p_sort='checks' order by l.guest_id,l.missing,l.updated_at desc,l.qr_id)v
  left join private.crm_guest_qr_stats s on s.account_id=a and s.venue_id=p_venue and s.qr_id=v.qr_id
 ),noted as(
  select distinct n.guest_id from private.crm_guest_notes n where n.account_id=a and n.deleted_at is null and p_has_notes is not null
 ),stat as(
  -- Гости с выбранными статусами в этом заведении (индекс account_id, venue_id, status);
  -- объединённая карточка статуса не имеет, как в crm_guest_status_read.
  select m.guest_id from private.crm_guest_metrics m join private.crm_guests g on g.account_id=m.account_id and g.id=m.guest_id and g.merged_into is null
  where m.account_id=a and m.venue_id=p_venue and m.status=any(p_status) and p_status is not null
 ),filtered as(
  select c.*,se.last_visit,se.is_new,vc.checks,private.crm_next_birthday((c.data->>'day')::integer,(c.data->>'month')::integer,today) next_birthday
  from candidates c left join seen se on se.guest_id=c.id left join vchecks vc on vc.guest_id=c.id
   where (p_search='' or position(lower(trim(p_search)) in lower(coalesce(c.data->>'name','')))>0 or (can_details and position(lower(trim(p_search)) in lower(coalesce(c.data->>'contacts','')))>0)) and (p_group='' or c.data->>'groupTitle'=p_group)
    -- case, а не and: порядок условий and не гарантирован, приведение не должно идти первым.
    and (p_regular is null or (case when jsonb_typeof(c.data->'regular')='boolean' then (c.data->>'regular')::boolean else false end)=p_regular)
    -- «Есть заметки» — только заметки сотрудников: прежнее поле «Заметки» на странице гостя
    -- больше не показывается, и фильтр не должен находить гостя, у которого заметок не видно.
    and (p_has_notes is null or exists(select 1 from noted where noted.guest_id=c.id)=p_has_notes)
    -- Был, но когда — неизвестно (чек без даты): не «ни разу» и попадает в любое «давно не был».
    and (p_absent='' or (p_absent='never' and se.is_new) or (absent_days is not null and (se.last_visit<=today-absent_days or(se.last_visit is null and not se.is_new))))
    and (p_status is null or exists(select 1 from stat where stat.guest_id=c.id))
 ),selected as(select * from filtered where p_birthday='' or(p_birthday='today' and next_birthday=today) or(p_birthday='upcoming' and next_birthday between today and today+14)),ordered as(
  select id,count(*)over() n,row_number()over(order by
   case when not p_desc and p_sort='name' then lower(data->>'name') end asc nulls last,case when p_desc and p_sort='name' then lower(data->>'name') end desc nulls last,
   case when not p_desc and p_sort='group' then lower(data->>'groupTitle') end asc nulls last,case when p_desc and p_sort='group' then lower(data->>'groupTitle') end desc nulls last,
   case when not p_desc and p_sort='birthday' then next_birthday end asc nulls last,case when p_desc and p_sort='birthday' then next_birthday end desc nulls last,
   case when not p_desc and p_sort='updated' then updated_at end asc nulls last,case when p_desc and p_sort='updated' then updated_at end desc nulls last,
   case when not p_desc and p_sort='since' then since end asc nulls last,case when p_desc and p_sort='since' then since end desc nulls last,
   case when not p_desc and p_sort='lastVisit' then last_visit end asc nulls last,case when p_desc and p_sort='lastVisit' then last_visit end desc nulls last,
   case when not p_desc and p_sort='checks' then checks end asc nulls last,case when p_desc and p_sort='checks' then checks end desc nulls last,
   case when p_sort in('lastVisit','checks') then lower(data->>'name') end,id) rn from selected
 )select coalesce(max(o.n),0),coalesce(array_agg(o.id order by o.rn)filter(where o.rn>p_page*p_size and o.rn<=(p_page+1)*p_size),'{}') into total,ids from ordered o;
 -- Строки страницы.
 select coalesce(jsonb_agg(pj.p||jsonb_build_object(
   'phone',case when can_details then '+7'||coalesce(g.phone_key,private.crm_guest_phone_of(g.id)) end,
   'checks',case when vl.qr_id is not null and qr_full then coalesce(s.checks,0) end,
   'lastVisitAt',se.last_visit,
   'regular',case when jsonb_typeof(pj.p->'data'->'regular')='boolean' then (pj.p->'data'->>'regular')::boolean else false end,
   'status',st.status,'statusSince',st.status_since) order by x.n),'[]') into rows
 from unnest(ids) with ordinality x(id,n) join private.crm_guests g on g.id=x.id
 cross join lateral(select private.crm_guest_projection(g,p_venue,false) p offset 0) pj
 left join private.crm_guest_seen(a,ids,p_venue) se on se.guest_id=g.id
 left join private.crm_guest_status_read(p_venue,ids) st on st.guest_id=g.id
 left join lateral(select l.qr_id from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=p_venue order by l.missing,l.updated_at desc,l.qr_id limit 1) vl on true
 left join private.crm_guest_qr_stats s on s.account_id=a and s.venue_id=p_venue and s.qr_id=vl.qr_id;
 select coalesce(jsonb_agg(title order by title),'[]') into groups from(select distinct l.source_data->>'groupTitle' title from private.crm_guest_links l join private.crm_guests g on g.id=l.guest_id where l.account_id=a and l.venue_id=p_venue and g.archived_at is null)q where title is not null;
 return jsonb_build_object('venueId',p_venue,'rows',rows,'total',total,'groups',groups,'today',today,'canManage',public.has_permission('crm.manage_guests') and can_details,'canDetails',can_details,'canConfigure',public.is_account_owner(a));
end $$;
revoke all on function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[]) from public,anon,service_role;
grant execute on function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[]) to authenticated;

-- 9. Карточка гостя (тело — из 475) + status, statusSince, intervalDays (медиана перерывов,
-- дней), visits12m (визитов за 12 месяцев) в этом заведении. Статус — факт визитов: его
-- видит каждый, кто видит гостя (решение R3), как «Последний визит».
create or replace function public.crm_guest_detail(p_venue uuid,p_id uuid,p_before bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);g private.crm_guests;rows jsonb;origins jsonb;qr jsonb;tz text;dsh integer;last_visit date;detailed boolean:=public.has_permission('crm.view_guest_details');
 st_status text;st_since date;st_interval numeric;st_v12 integer;begin
 select * into g from private.crm_guests where account_id=a and id=p_id;
 if not found then raise exception 'Гость недоступен';end if;
 if p_before is not null and p_before<=0 then raise exception 'Некорректная страница истории';end if;
 -- История гостя — по всем заведениям аккаунта.
 select coalesce(jsonb_agg(case when detailed then to_jsonb(h) else to_jsonb(h)-array['before_data','after_data','reason'] end order by h.id desc),'[]') into rows from(select id,action,revision,before_data,after_data,actor_name,reason,created_at from private.crm_guest_history where guest_id=g.id and account_id=a and(p_before is null or id<p_before) order by id desc limit 21)h;
 select s.last_visit into last_visit from private.crm_guest_seen(a,array[g.id],p_venue) s;
 select s.status,s.status_since,s.interval_days,s.visits_12m into st_status,st_since,st_interval,st_v12 from private.crm_guest_status_read(p_venue,array[g.id]) s;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue) c;
 -- Статистика клиента Quick Resto — всем, кто видит гостя; регистрация — с правом на подробности.
 -- Строки статистики нет, а полный проход закончен — чеков 0 (как в
 -- crm_guest_qr_no_checks: накопления читаются по всем клиентам сразу).
 select case when s.qr_id is not null or r.full_read_at is not null then jsonb_build_object('createdAt',case when detailed then private.crm_business_date(s.created_at_qr,tz,dsh) end,
   'checks',case when r.full_read_at is not null then coalesce(s.checks,0) end,
   'firstCheckAt',case when r.full_read_at is not null then private.crm_business_date(s.first_check_at,tz,dsh) end,
   'lastCheckAt',private.crm_business_date(s.last_check_at,tz,dsh)) end into qr
  from(select l.qr_id from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=p_venue order by l.missing,l.updated_at desc,l.qr_id limit 1)l
  left join private.crm_guest_qr_stats s on s.account_id=a and s.venue_id=p_venue and s.qr_id=l.qr_id
  left join private.crm_guest_qr_accrual_reads r on r.venue_id=p_venue and r.account_id=a;
 -- Источники гостя (Notion, Glide, бот) с датами в источнике — только с правом на подробности.
 if detailed then
  select coalesce(jsonb_agg(jsonb_build_object('source',o.source,'createdAt',private.crm_business_date(o.source_created_at,tz,dsh),'updatedAt',private.crm_business_date(o.source_updated_at,tz,dsh)) order by o.source_created_at nulls last,o.source,o.external_id),'[]') into origins
   from private.crm_guest_origins o where o.account_id=a and o.guest_id=g.id;
 end if;
 return private.crm_guest_projection(g,p_venue,detailed)||jsonb_build_object('history',rows,'canManage',public.has_permission('crm.manage_guests') and detailed,'canDetails',detailed,'lastVisitAt',last_visit,'qrStats',qr,
   'status',st_status,'statusSince',st_since,'intervalDays',st_interval,'visits12m',st_v12)
  ||case when detailed then jsonb_build_object('origins',origins,'notionPrefs',private.crm_guest_notion_prefs(a,g.id)) else '{}'::jsonb end;
end $$;

-- 10. Настройки гостей (тело — из 475) + statusRules: пороги статусов заведения с
-- подставленными значениями по умолчанию (как их применяет пересчёт). Только владельцу,
-- как и всё остальное здесь.
create or replace function public.crm_guest_configuration(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);versions jsonb;src_groups jsonb;src_checked timestamptz;src_rows integer;
 j_id uuid;j_state text;j_phase text;j_cursor integer;j_error text;j_created timestamptz;j_updated timestamptz;j_started boolean;j_retry timestamptz;j_total integer;live boolean;
 tz text;q_dated bigint;q_phase text;q_read integer;q_full timestamptz;paused timestamptz;begin
 if not public.is_account_owner(a) then raise exception 'Правила гостей изменяет владелец';end if;
 select coalesce(jsonb_agg(to_jsonb(r)order by version desc),'[]') into versions from(select id,version,config,reason,actor_name,created_at from private.crm_guest_rules where account_id=a and venue_id=p_venue order by version desc limit 1000)r;
 if jsonb_array_length(versions)>=1000 then raise exception 'Не удалось подтвердить полную историю правил';end if;
 select s.groups,s.checked_at,jsonb_array_length(s.facts) into src_groups,src_checked,src_rows from private.crm_guest_sources s where s.account_id=a and s.venue_id=p_venue;
 select q.id,q.state,q.phase,q.cursor,q.last_error,q.created_at,q.updated_at,q.attempts>0,q.next_retry_at,
   case when q.phase='publish' and q.state in('pending','running') then jsonb_array_length(q.payload->'facts') end
  into j_id,j_state,j_phase,j_cursor,j_error,j_created,j_updated,j_started,j_retry,j_total
  from private.crm_guest_jobs q where q.account_id=a and q.venue_id=p_venue order by q.created_at desc,q.id desc limit 1;
 live:=j_state in('pending','running');
 select s.provider_retry_at into paused from public.sales_settings s where s.venue_id=p_venue and s.provider_retry_at>now();
 select c.tz into tz from private.crm_hall_clock(p_venue) c;
 select count(*) filter(where st.created_read_at is not null) into q_dated from private.crm_guest_qr_stats st where st.account_id=a and st.venue_id=p_venue;
 select r.phase,r.read_offset,r.full_read_at into q_phase,q_read,q_full
  from private.crm_guest_qr_accrual_reads r where r.account_id=a and r.venue_id=p_venue;
 return jsonb_build_object('venueId',p_venue,'versions',versions,'groups',coalesce(src_groups,'[]'),'checkedAt',src_checked,'rows',coalesce(src_rows,0),
  'timezone',tz,
  'statusRules',private.crm_guest_status_rules(p_venue),
  'qrStats',jsonb_build_object('dated',coalesce(q_dated,0),'checksPhase',q_phase,'checksRead',q_read,'checksFullAt',q_full),
  'job',case when j_id is null then null else jsonb_build_object('state',j_state,'phase',j_phase,'cursor',j_cursor,'error',j_error,
   'queuedAt',j_created,'started',j_started,
   'read',case when live and j_phase in('first','verify') then j_cursor end,
   'total',case when not live then null when j_phase='publish' then j_total else nullif(src_rows,0) end,
   'saving',case when live and j_phase='publish' then j_cursor end,
   'retryAt',case when j_state='pending' and j_retry>now() then j_retry end,
   'pausedUntil',case when live then paused end,
   'finishedAt',case when j_state in('done','error') then j_updated end) end);
end $$;

-- 11. Сохранение правил гостей (тело — из 431) + необязательный ключ statuses — пороги
-- статусов: объект, ключи и границы — crm_guest_status_limits (отсутствующий ключ —
-- значение по умолчанию); не объект, лишний ключ, не число, дробные дни, значение вне
-- границ или несогласованные пороги («Новый» не меньше «Разового», «Остывает» не меньше
-- «Пропал» по дням или множителю) — «Проверьте пороги статусов гостей». Если действующие пороги заведения
-- изменились, заведение пересчитывается сразу (статусы меняются при сохранении, а не
-- следующим ходом обработчика). Прочие проверки и журнал — как прежде.
create or replace function public.crm_guest_save_rules(p_venue uuid,p_version integer,p_config jsonb,p_reason text) returns uuid language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);old private.crm_guest_rules;source private.crm_guest_sources;actor text;rid uuid;k text;status_rules jsonb;st jsonb;begin
 if not public.is_account_owner(a) then raise exception 'Правила гостей изменяет владелец';end if;
 if p_config is null or jsonb_typeof(p_config)<>'object' or not(p_config?&array['autoRead','intervalMinutes','birthdayToday','birthdayUpcoming','leadDays','groupTransitions','groupId','birthdayHour','birthdayMinute','groupHour','groupMinute']) or p_config-array['autoRead','intervalMinutes','birthdayToday','birthdayUpcoming','leadDays','groupTransitions','groupId','birthdayHour','birthdayMinute','groupHour','groupMinute','statuses']<>'{}' or p_reason is null or length(trim(p_reason))not between 1 and 1000 then raise exception 'Проверьте правила гостей и основание';end if;
 foreach k in array array['autoRead','birthdayToday','birthdayUpcoming','groupTransitions']loop if jsonb_typeof(p_config->k)is distinct from 'boolean'then raise exception 'Проверьте включение правил гостей';end if;end loop;
 foreach k in array array['intervalMinutes','leadDays','groupId','birthdayHour','birthdayMinute','groupHour','groupMinute']loop if jsonb_typeof(p_config->k)is distinct from 'number'or(p_config->>k)!~'^\d+$'then raise exception 'Проверьте параметры правил гостей';end if;end loop;
 if(p_config->>'intervalMinutes')::integer not between 15 and 1440 or(p_config->>'leadDays')::integer not between 1 and 60 or(p_config->>'groupId')::bigint<1 or(p_config->>'birthdayHour')::integer not between 0 and 23 or(p_config->>'groupHour')::integer not between 0 and 23 or(p_config->>'birthdayMinute')::integer not between 0 and 59 or(p_config->>'groupMinute')::integer not between 0 and 59 then raise exception 'Проверьте интервал, время и группу гостей';end if;
 -- case, а не or: jsonb_each — только для объекта, приведение к числу — только для числа.
 if p_config?'statuses' and(case when jsonb_typeof(p_config->'statuses')<>'object' then true else exists(
   select 1 from jsonb_each(p_config->'statuses') e left join private.crm_guest_status_limits() d on d.k=e.key
   where case when d.k is null or jsonb_typeof(e.value)<>'number' then true
    else (e.value#>>'{}')::numeric not between d.lo and d.hi or (d.whole and (e.value#>>'{}')::numeric<>trunc((e.value#>>'{}')::numeric)) end) end)then
  raise exception 'Проверьте пороги статусов гостей';end if;
 -- Пороги согласованы между собой (с подстановкой значений по умолчанию): иначе «Не
 -- вернулся» или «Остывает» не наступают никогда.
 if p_config?'statuses' then
  select jsonb_object_agg(d.k,coalesce((p_config->'statuses'->>d.k)::numeric,d.def)) into st from private.crm_guest_status_limits() d;
  if (st->>'newDays')::numeric>=(st->>'oneTimeDays')::numeric or (st->>'coolingMinDays')::numeric>=(st->>'lostMinDays')::numeric
   or (st->>'coolingFactor')::numeric>=(st->>'lostFactor')::numeric then raise exception 'Проверьте пороги статусов гостей';end if;
 end if;
 if not(p_config->>'autoRead')::boolean and((p_config->>'birthdayToday')::boolean or(p_config->>'birthdayUpcoming')::boolean or(p_config->>'groupTransitions')::boolean)then raise exception 'Для уведомлений включите обновление источника';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-rules:'||p_venue,0));
 select * into old from private.crm_guest_rules where venue_id=p_venue order by version desc limit 1;
 if old.config=p_config and old.reason=trim(p_reason) and old.actor_id=auth.uid()then return old.id;end if;
 if p_version is distinct from coalesce(old.version,0)then raise exception 'Правила изменились. Обновите страницу';end if;
 select * into source from private.crm_guest_sources where venue_id=p_venue and account_id=a;
 if(p_config->>'groupTransitions')::boolean and not exists(select 1 from jsonb_array_elements(coalesce(source.groups,'[]'))g where g->>'id'=p_config->>'groupId')then raise exception 'Выберите группу из проверенного Quick Resto';end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь')into actor from public.profiles where id=auth.uid();
 status_rules:=private.crm_guest_status_rules(p_venue);
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_id,actor_name)values(a,p_venue,coalesce(old.version,0)+1,p_config,trim(p_reason),auth.uid(),coalesce(actor,'Пользователь'))returning id into rid;
 -- Activating/changing a target establishes a baseline, never an archive blast.
 if(p_config->>'groupTransitions')::boolean and(not coalesce((old.config->>'groupTransitions')::boolean,false)or old.config->>'groupId'is distinct from p_config->>'groupId')then
  insert into private.crm_guest_seen_groups(account_id,venue_id,provider,group_id,qr_id,origin)
   select a,p_venue,source.provider,(p_config->>'groupId')::bigint,l.qr_id,'activation'from private.crm_guest_links l where l.account_id=a and l.venue_id=p_venue and l.source_data->>'groupId'=p_config->>'groupId' and not l.missing on conflict do nothing;
 end if;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)values(a,p_venue,auth.uid(),'crm.guest.rules_saved','venue',p_venue,jsonb_build_object('version',coalesce(old.version,0)+1,'reason',trim(p_reason)));
 -- Действующие пороги статусов изменились — статусы заведения пересчитываются сейчас.
 if private.crm_guest_status_rules(p_venue) is distinct from status_rules then perform public.crm_guest_metrics_refresh(p_venue);end if;
 return rid;
end $$;

-- 12. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего;
-- create or replace сохраняет прежние права — проверяем, что они такие, как задумано.
do $$declare f text;o oid;begin
 foreach f in array array['public.crm_guest_metrics_refresh(uuid,uuid[])','public.crm_guest_metrics_due()','public.crm_guest_metrics_failed(uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Функция статусов гостей доступна браузеру: %',f;end if;
  if not has_function_privilege('service_role',f,'execute') then raise exception 'Нет права service_role на %',f;end if;
 end loop;
 foreach f in array array['public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[])','public.crm_guest_detail(uuid,uuid,bigint)',
  'public.crm_guest_configuration(uuid)','public.crm_guest_save_rules(uuid,integer,jsonb,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 if to_regprocedure('public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean)') is not null then
  raise exception 'Прежняя версия списка гостей осталась';end if;
 foreach f in array array['private.crm_guest_status_limits()','private.crm_guest_status_rules(uuid)','private.crm_guest_status(integer,integer,numeric,integer,integer,integer,jsonb)',
  'private.crm_guest_status_read(uuid,uuid[])','private.crm_guest_stats_many(uuid,uuid[])'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция статусов гостей доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_metrics','private.crm_guest_metrics_runs'] loop
  if has_table_privilege('anon',f,'select') or has_table_privilege('authenticated',f,'select') or has_table_privilege('service_role',f,'select') then
   raise exception 'Таблица статусов гостей доступна снаружи: %',f;end if;
 end loop;
 -- Владелец SECURITY DEFINER-функций читает резервы, чеки, связи и источники гостей и пишет метрики.
 for o in select distinct p.proowner from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_roles r on r.oid=p.proowner
   where not r.rolsuper and n.nspname='public' and p.proname in('crm_guest_metrics_refresh','crm_guest_metrics_due','crm_guest_metrics_failed') loop
  if not has_table_privilege(o,'public.reservations','select') or not has_table_privilege(o,'public.venues','select')
   or not has_table_privilege(o,'private.crm_guest_checks','select') or not has_table_privilege(o,'private.crm_guest_qr_checks','select')
   or not has_table_privilege(o,'private.crm_guest_links','select') or not has_table_privilege(o,'private.crm_guest_origins','select')
   or not has_table_privilege(o,'private.crm_guest_rules','select') or not has_table_privilege(o,'private.crm_guests','select')
   or not has_table_privilege(o,'private.crm_guest_metrics','insert') or not has_table_privilege(o,'private.crm_guest_metrics','update')
   or not has_table_privilege(o,'private.crm_guest_metrics','delete') or not has_table_privilege(o,'private.crm_guest_metrics_runs','insert')
   or not has_table_privilege(o,'private.crm_guest_metrics_runs','update')
   or not has_function_privilege(o,'private.crm_guest_check_owner(uuid,uuid,uuid[])','execute')
   or not has_function_privilege(o,'private.crm_guest_status_limits()','execute') then
   raise exception 'Владелец % функций статусов гостей не читает гостей или резервы — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
 -- Владельцы читающих статус: список, карточка, настройки, сохранение правил (оно же
 -- запускает пересчёт), «Резервы» и поиск гостя (через crm_guest_stats_many). Иначе экран
 -- упадёт с «permission denied» уже после наката — сначала alter function … owner to
 -- supabase_admin для вызывающей, затем накат заново.
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname in('public','private') and p.proname in('crm_guest_list','crm_guest_detail','crm_guest_configuration','crm_guest_save_rules',
    'crm_guest_stats_many','crm_hall_day','crm_guest_search','crm_guest_status_read','crm_guest_status_rules') loop
  if not has_table_privilege(o,'private.crm_guest_metrics','select') or not has_table_privilege(o,'private.crm_guest_metrics_runs','select')
   or not has_table_privilege(o,'private.crm_guest_rules','select')
   or not has_function_privilege(o,'private.crm_guest_status_read(uuid,uuid[])','execute')
   or not has_function_privilege(o,'private.crm_guest_status_rules(uuid)','execute')
   or not has_function_privilege(o,'private.crm_guest_status_limits()','execute')
   or not has_function_privilege(o,'public.crm_guest_metrics_refresh(uuid,uuid[])','execute') then
   raise exception 'Владелец % функций гостей не читает статусы — сначала alter function … owner to supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
