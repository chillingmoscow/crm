begin;
-- Новые таблицы и функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости, этап 2, часть 3: вкусовые категории и портрет гостя по чекам и резервам (миграция 489).
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 0. Перед накатом:
--    * 480 и 481 должны быть уже применены (crm_guest_checks, crm_guest_check_owner,
--      crm_guest_metrics) — без них 489 откатится. 482–488 (#860: мероприятия,
--      касса Quick Resto, день рождения на станции) функций этой миграции не трогают.
--    * Номер 489 перепроверить прямо перед мержем (ls supabase/migrations в origin/main и
--      открытых PR): второй из одинаковых номеров перенумеровывается.
--    * Владельцы функций гостей — supabase_admin (проверка в конце откатит миграцию с
--      «alter function … owner to supabase_admin»):
--        select p.proname,p.proowner::regrole from pg_proc p where p.proname in('crm_guest_list',
--         'crm_guest_detail','crm_guest_stats_many','crm_guest_metrics_refresh','crm_guest_save_rules',
--         'crm_hall_day','crm_guest_search');
-- 1. От supabase_admin, не в момент хода cron гостей (alter table crm_guest_metrics ждёт
--    блокировку за идущим пересчётом не дольше 5 с и откатывает всю миграцию; упало на
--    lock_timeout — просто повторить). У файла свои begin/commit — подавать через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 489_crm_guest_portrait.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('489','crm_guest_portrait');
-- 3. Выжимка (brief) в метриках после наката пуста: её пишет следующий полный пересчёт
--    заведения (cron, раз в 20 часов). Сразу — от supabase_admin, со временем:
--      \timing on
--      select v.id,public.crm_guest_metrics_refresh(v.id) from public.venues v where v.archived_at is null
--       and exists(select 1 from private.crm_guest_metrics m where m.venue_id=v.id);
--    Время записать: сохранение вкусовых категорий и порогов статусов пересчитывает заведение
--    синхронно под authenticated (statement_timeout 8 с). Замер на проде 01.12.2026 (накат и
--    пересчёт в откатываемой транзакции, 3 603 гостя, до сужения входа портрета окном):
--    2,6 с холодный, 1,7 с тёплый; после сужения окна — 1,5 / 1,4 с. Если замер при накате
--    больше 4 с — убрать синхронный пересчёт из crm_guest_taste_save (план, «Решения по ходу»).
--    Повторный накат безопасен: таблицы — if not exists, функции — create or replace, засев —
--    только аккаунтам без категорий.
-- 4. Порядок: сначала миграция, потом приложение. Прежнее приложение с новой базой работает:
--    новые функции оно не зовёт, ключ brief в статистике гостя не читает.
--
-- Решения (спецификация 2026-12-01-guest-portrait-from-checks-design.md, разделы «Портрет»,
-- «Вкусовые категории»; решения контролёра плана 2026-12-01-guest-portrait.md):
-- * Одна функция портрета (private.crm_guest_portrait) — для карточки и для выжимки в
--   метриках (R1). Категории и «не считать заказом» — на аккаунт (R2).
-- * Визит — рабочий день заведения, в который у гостя есть чек 480 не сотрудника
--   (crm_guest_check_owner) или резерв seated/finished, не voided. Чеки накоплений Quick
--   Resto (481 считает их визитом) портрет не читает: ни позиций, ни стола, ни времени у них
--   нет. Поэтому came/visits12m портрета могут быть меньше visits_total/visits_12m метрик
--   (там ещё и «Последний визит» Notion).
-- * Позиция — название из номенклатуры (без учёта регистра), а не productId: продукт в старых
--   чеках без вида строки и с видом dish — одна строка; пересозданная позиция с тем же
--   названием (новый productId) — тоже одна. Визиты позиции — дни с любым из её продуктов.
--   Не считаются: модификаторы (вид строки или вид номенклатуры — modifier), строки, где и
--   количество, и сумма — 0, позиции групп «не считать заказом», позиции без названия в
--   номенклатуре аккаунта. Название — public.ingredients по external_id (при нескольких
--   видах — блюдо, затем не архивное).
-- * «Обычно заказывает» и «любит …»: окно — 90 дней, если в них ≥ 3 дней с чеками, иначе 12
--   месяцев; доля — дни с позицией (категорией) / дни с чеками в окне. Визит без чека (резерв,
--   за который платил другой гость) про заказ ничего не говорит и долю не размывает.
--   share — целые проценты. «Любит» — доля ≥ 50%, до 3 категорий.
-- * «Обычно приходит» (arrivals: [день недели рабочей даты 1–7, минуты от начала рабочего
--   дня] — вход usualTimeText) и любимые столы: окно — 6 месяцев, если в нём ≥ 3 визитов с
--   временем (со столом), иначе 12 месяцев. Время прихода дня — самое раннее из opened_at
--   чеков и arrived_at (иначе starts_at) резервов.
-- * Стол чека — venue_tables заведения по quickresto_table_id (не архивный первым); нет
--   такого — название стола из Quick Resto. Стол резерва — его reservation_tables без
--   освобождённых пересадкой (released_at is null): пересаженный с 5 на 8 сидел за 8. name —
--   код стола (как «стол 12» в «Резервах»), title — его название, hall — зал.
-- * visits12m, avgCheck12m — 12 месяцев (как в метриках); средний чек — по дням с чеками
--   (сумма чеков дня). Суммы (avgCheck12m, total визита) — только с правом на подробности.
-- * lastVisits — 5 последних визитов (чеки и резервы) с кодами столов, суммой и позициями.
-- * Строки чеков и столы читаются только за 12 месяцев и за дни пяти последних визитов
--   (окна портрета — не длиннее года); came, firstVisit, checks12m — по всем дням, они
--   дешёвые (без разбора строк).
-- * Выжимка brief в метриках — {items: 3 названия, loves: 3 категории, table: код самого
--   частого стола} из той же функции (p_brief = true: без прихода и последних визитов);
--   пишется пересчётом метрик заведения. Стол — от 2 визитов за ним, позиции и категории —
--   от 2 дней с чеками за год: после одного визита «обычно» и «любимый» не пишем.

-- 1. Таблицы вкусовых категорий (на аккаунт).
create table if not exists private.crm_guest_taste_categories(
 account_id uuid not null references public.accounts(id) on delete cascade,
 id uuid not null default gen_random_uuid(),
 name text not null check(name=btrim(name) and length(name) between 1 and 60),
 sort integer not null default 0,
 primary key(account_id,id)
);
create unique index if not exists crm_guest_taste_categories_name on private.crm_guest_taste_categories(account_id,lower(name));
alter table private.crm_guest_taste_categories enable row level security;
revoke all on private.crm_guest_taste_categories from public,anon,authenticated,service_role;

-- Группа меню: либо в категории, либо «не считать заказом» (ignored), либо строки нет.
create table if not exists private.crm_guest_taste_groups(
 account_id uuid not null,
 group_id uuid not null,
 category_id uuid,
 ignored boolean not null default false,
 primary key(account_id,group_id),
 check((category_id is null)=ignored),
 foreign key(account_id,group_id) references public.ingredient_groups(account_id,id) on delete cascade,
 foreign key(account_id,category_id) references private.crm_guest_taste_categories(account_id,id) on delete cascade
);
-- Композитный FK на категорию — индекс в порядке ключа.
create index if not exists crm_guest_taste_groups_category on private.crm_guest_taste_groups(account_id,category_id) where category_id is not null;
alter table private.crm_guest_taste_groups enable row level security;
revoke all on private.crm_guest_taste_groups from public,anon,authenticated,service_role;

-- Версия настройки аккаунта: сохранение со старой версией отклоняется.
create table if not exists private.crm_guest_taste_state(
 account_id uuid primary key references public.accounts(id) on delete cascade,
 version integer not null default 0 check(version>=0),
 updated_at timestamptz not null default now(),
 updated_by uuid
);
alter table private.crm_guest_taste_state enable row level security;
revoke all on private.crm_guest_taste_state from public,anon,authenticated,service_role;

-- Выжимка портрета в метриках.
alter table private.crm_guest_metrics add column if not exists brief jsonb;
comment on column private.crm_guest_metrics.brief is 'Выжимка портрета: {items: до 3 названий, loves: до 3 категорий, table: код самого частого стола} (crm_guest_portrait_brief).';

-- 2. Группы меню аккаунта, в которых есть продаваемые позиции (блюда и товары, не архивные).
create or replace function private.crm_guest_taste_menu_groups(p_account uuid) returns table(group_id uuid,dishes integer) language sql stable set search_path='' as $$
 select i.group_id,count(*)::integer from public.ingredients i
 where i.account_id=p_account and i.group_id is not null and i.kind in('dish','product') and i.archived_at is null
 group by i.group_id
$$;
revoke all on function private.crm_guest_taste_menu_groups(uuid) from public,anon,authenticated,service_role;

-- 3. Стартовый набор: только аккаунту без категорий. Группа с позициями относится к
-- категории по подстроке названия (без учёта регистра) — своего или ближайшего предка;
-- при нескольких совпадениях на одном уровне — первое по списку («не считать заказом» —
-- первым). Группы без совпадений остаются без категории. Возвращает число категорий.
create or replace function private.crm_guest_taste_seed(p_account uuid) returns integer language plpgsql set search_path='' as $$
declare n integer;begin
 if exists(select 1 from private.crm_guest_taste_categories k where k.account_id=p_account) then return 0;end if;
 with recursive
 rules(n,name,pats) as (values
  (0,null::text,array['депозит','перезабив']),
  (1,'Настойки',array['настойк']),(2,'Коктейли',array['коктейл']),(3,'Лимонады',array['лимонад']),
  (4,'Чай',array['чай','улун']),(5,'Кофе',array['кофе']),(6,'Кальян',array['кальян']),
  (7,'Еда',array['закуск','десерт','пицц','хот-дог']),(8,'Пиво и сидр',array['пив','сидр'])),
 cat as (
  insert into private.crm_guest_taste_categories(account_id,id,name,sort)
  select p_account,gen_random_uuid(),r.name,r.n-1 from rules r where r.n>0
  returning id,name
 ),
 up(gid,cur,lvl) as (
  select m.group_id,m.group_id,0 from private.crm_guest_taste_menu_groups(p_account) m
  union all
  select u.gid,g.parent_group_id,u.lvl+1 from up u join public.ingredient_groups g on g.account_id=p_account and g.id=u.cur
  where g.parent_group_id is not null and u.lvl<5
 ),
 hit as (
  select distinct on(u.gid) u.gid,r.n,r.name
  from up u join public.ingredient_groups g on g.account_id=p_account and g.id=u.cur
  join rules r on exists(select 1 from unnest(r.pats) p where position(p in lower(g.name))>0)
  order by u.gid,u.lvl,r.n
 ),
 grp as (
  insert into private.crm_guest_taste_groups(account_id,group_id,category_id,ignored)
  select p_account,h.gid,c.id,h.n=0 from hit h left join cat c on c.name=h.name and h.n>0
  on conflict(account_id,group_id) do nothing
  returning 1
 )
 select count(*) into n from cat;
 return n;
end $$;
revoke all on function private.crm_guest_taste_seed(uuid) from public,anon,authenticated,service_role;

-- 4. Портрет гостей заведения: p_guests = null — все гости с визитами в заведении (пересчёт
-- метрик), иначе — эти гости (вместе с объединёнными в них карточками). Гость без визитов
-- строки не имеет. Суммы — в ответе всегда: прячет их вызывающий (crm_guest_portrait_get).
-- p_brief — только то, что нужно выжимке (позиции, категории, столы): arrivals и lastVisits
-- пустые, их CTE не выполняются (условие без колонок — разовый фильтр плана).
-- Прежняя сигнатура (без p_brief) — из первой версии этой миграции на локальных стендах.
drop function if exists private.crm_guest_portrait(uuid,uuid,uuid[]);
create or replace function private.crm_guest_portrait(p_account uuid,p_venue uuid,p_guests uuid[],p_brief boolean) returns table(guest_id uuid,portrait jsonb)
language plpgsql stable set search_path='' as $$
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
  from public.reservations r join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
  where r.account_id=p_account and r.venue_id=p_venue and r.state in('seated','finished') and not r.voided
   and (ids is null or r.guest_id=any(ids))
 ),
 -- Визит — день; время прихода — самое раннее за день.
 vday as (
  select x.guest_id,x.d,min(x.t) t from(
   select c.guest_id,c.d,c.opened_at t from chk c union all select r.guest_id,r.d,r.t from res r
  ) x group by x.guest_id,x.d
 ),
 base as (
  select v.guest_id,count(*)::integer came,min(v.d) first_visit,count(*) filter(where v.d>y1)::integer v12 from vday v group by v.guest_id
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
  select l.guest_id,jsonb_agg(jsonb_build_object('date',l.d,'tables',coalesce(lt.j,'[]'::jsonb),'total',dt.tot,'items',coalesce(li.j,'[]'::jsonb)) order by l.d desc) j
  from lastd l left join ltab lt on lt.guest_id=l.guest_id and lt.d=l.d
  left join dtot dt on dt.guest_id=l.guest_id and dt.d=l.d
  left join litem li on li.guest_id=l.guest_id and li.d=l.d
  group by l.guest_id
 )
 select b.guest_id,jsonb_build_object(
  'visits12m',b.v12,'avgCheck12m',ac.a,'items',coalesce(it.j,'[]'::jsonb),'loves',coalesce(lo.j,'[]'::jsonb),
  'arrivals',coalesce(ar.j,'[]'::jsonb),'tables',coalesce(tb.j,'[]'::jsonb),'lastVisits',coalesce(lv.j,'[]'::jsonb),
  'firstVisit',b.first_visit,'came',b.came,'checks12m',coalesce(ck.n,0))
 from base b
 left join(select y.guest_id,count(*) filter(where y.d>y1)::integer n from cday y group by y.guest_id) ck on ck.guest_id=b.guest_id
 left join ac on ac.guest_id=b.guest_id left join items it on it.guest_id=b.guest_id left join loves lo on lo.guest_id=b.guest_id
 left join arrivals ar on ar.guest_id=b.guest_id left join tables tb on tb.guest_id=b.guest_id left join lv on lv.guest_id=b.guest_id
 where p_guests is null or b.guest_id=any(p_guests);
end $$;
revoke all on function private.crm_guest_portrait(uuid,uuid,uuid[],boolean) from public,anon,authenticated,service_role;

-- Выжимка портрета для метрик: 3 позиции, 3 категории, самый частый стол. После одного
-- визита «Любимый стол» и «Обычно: …» не пишем: стол — от 2 визитов за ним, позиции и
-- категории — от 2 дней с чеками за год (окно 90 дней берётся только от 3).
create or replace function private.crm_guest_portrait_brief(p jsonb) returns jsonb language sql immutable set search_path='' as $$
 select case when p is not null then jsonb_build_object(
  'items',case when coalesce((p->>'checks12m')::integer,0)>=2 then
   coalesce((select jsonb_agg(e->'name' order by n) from jsonb_array_elements(p->'items') with ordinality x(e,n) where n<=3),'[]'::jsonb) else '[]'::jsonb end,
  'loves',case when coalesce((p->>'checks12m')::integer,0)>=2 then
   coalesce((select jsonb_agg(e->'name' order by n) from jsonb_array_elements(p->'loves') with ordinality x(e,n) where n<=3),'[]'::jsonb) else '[]'::jsonb end,
  'table',case when coalesce((p->'tables'->0->>'visits')::integer,0)>=2 then p->'tables'->0->'name' end) end
$$;
revoke all on function private.crm_guest_portrait_brief(jsonb) from public,anon,authenticated,service_role;

-- 5. Портрет гостя в карточке. Права — как у карточки (crm_guest_detail): видит гостя —
-- видит портрет; суммы (avgCheck12m, total визита) — только с правом на подробности. Гость
-- без визитов — пустой портрет; объединённая карточка — портрет оставшейся. dayStart —
-- час начала рабочего дня (для usualTimeText). checks12m — дней с чеками за 12 месяцев
-- («Пока нет визитов с чеками за год» — только при 0). metrics — из метрик 481 (все
-- источники, и чеки накоплений Quick Resto, и «Последний визит» Notion — те же числа, от
-- которых считается статус): visitsTotal, firstVisit («Приходили» и «Первый» в сводке),
-- visits12m, visits90d, visitsPrev90d (тренд у «Визитов за год», окно — trendDays порогов
-- заведения), avgCheck12m, avgCheck90d (тренд у «Среднего чека»; только с правом на
-- подробности) и пороги «Ходит реже» trendDays, trendRatio, trendMin; null — гость ещё не
-- посчитан.
create or replace function public.crm_guest_portrait_get(p_venue uuid,p_guest uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);detailed boolean:=public.has_permission('crm.view_guest_details');p jsonb;ds integer;live uuid;mt jsonb;begin
 -- Объединённая карточка — портрет оставшейся (визиты и чеки уже у неё).
 select coalesce(g.merged_into,g.id) into live from private.crm_guests g where g.account_id=a and g.id=p_guest;
 if live is null then raise exception 'Гость недоступен';end if;
 select x.portrait into p from private.crm_guest_portrait(a,p_venue,array[live],false) x where x.guest_id=live;
 p:=coalesce(p,jsonb_build_object('visits12m',0,'avgCheck12m',null,'items','[]'::jsonb,'loves','[]'::jsonb,'arrivals','[]'::jsonb,
  'tables','[]'::jsonb,'lastVisits','[]'::jsonb,'firstVisit',null,'came',0,'checks12m',0));
 if not detailed then
  p:=(p-'avgCheck12m')||jsonb_build_object('lastVisits',coalesce((select jsonb_agg(e-'total' order by n) from jsonb_array_elements(p->'lastVisits') with ordinality x(e,n)),'[]'::jsonb));
 end if;
 select c.day_start into ds from private.crm_hall_clock(p_venue) c;
 select jsonb_build_object('visitsTotal',m.visits_total,'firstVisit',m.first_visit,'visits12m',m.visits_12m,
   'visits90d',m.visits_90d,'visitsPrev90d',m.visits_prev_90d,'avgCheck12m',m.avg_check_12m,'avgCheck90d',m.avg_check_90d,
   'trendDays',r->'trendDays','trendRatio',r->'trendRatio','trendMin',r->'trendMin') into mt
  from private.crm_guest_metrics m cross join private.crm_guest_status_rules(p_venue) r
  where m.venue_id=p_venue and m.guest_id=live and m.account_id=a;
 if not detailed and mt is not null then mt:=mt-array['avgCheck12m','avgCheck90d'];end if;
 return p||jsonb_build_object('dayStart',ds,'metrics',mt);
end $$;
revoke all on function public.crm_guest_portrait_get(uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_portrait_get(uuid,uuid) to authenticated;

-- 6. Настройка вкусовых категорий — владельцу. Группы — те, где есть блюда или товары, и
-- уже отнесённые (их позиции могли уйти в архив, а чеки за год остались). unassigned —
-- групп ни в категории, ни «не считать заказом». version — для сохранения.
create or replace function public.crm_guest_taste_config(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);cats jsonb;grps jsonb;un integer;ver integer;begin
 if not public.is_account_owner(a) then raise exception 'Вкусовые категории изменяет владелец';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',k.id,'name',k.name,'sort',k.sort) order by k.sort,lower(k.name)),'[]') into cats
  from private.crm_guest_taste_categories k where k.account_id=a;
 with g as (
  select gr.id,gr.name,pg.name parent,coalesce(m.dishes,0) dishes,tg.category_id,coalesce(tg.ignored,false) ignored
  from public.ingredient_groups gr
  left join private.crm_guest_taste_menu_groups(a) m on m.group_id=gr.id
  left join private.crm_guest_taste_groups tg on tg.account_id=a and tg.group_id=gr.id
  left join public.ingredient_groups pg on pg.account_id=a and pg.id=gr.parent_group_id
  where gr.account_id=a and (m.group_id is not null or tg.group_id is not null)
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'parent',g.parent,'dishes',g.dishes,'categoryId',g.category_id,'ignored',g.ignored)
   order by lower(g.name),lower(g.parent) nulls first,g.id),'[]'),
  count(*) filter(where g.category_id is null and not g.ignored) into grps,un from g;
 select s.version into ver from private.crm_guest_taste_state s where s.account_id=a;
 return jsonb_build_object('categories',cats,'groups',grps,'unassigned',coalesce(un,0),'version',coalesce(ver,0));
end $$;
revoke all on function public.crm_guest_taste_config(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_taste_config(uuid) to authenticated;

-- 7. Сохранение — владельцу, полная замена: {categories: [{id, name}] (порядок — sort),
-- groups: [{id, categoryId|null, ignored}]}. id новой категории задаёт приложение (uuid).
-- Группа без категории и не «не считать заказом» — без строки. p_version — version из
-- настройки; другая — «Настройки изменились…», если сохраняемое не совпадает с текущим
-- (повтор того же сохранения возвращает текущую версию без записи). Журнал — одна строка;
-- после — пересчёт метрик заведения (выжимка портрета). Возвращает новую версию.
create or replace function public.crm_guest_taste_save(p_venue uuid,p_config jsonb,p_version integer) returns integer language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);cats jsonb;grps jsonb;ver integer;same boolean;nc integer;ng integer;ni integer;begin
 if not public.is_account_owner(a) then raise exception 'Вкусовые категории изменяет владелец';end if;
 if jsonb_typeof(p_config) is distinct from 'object' or jsonb_typeof(p_config->'categories') is distinct from 'array'
  or jsonb_typeof(p_config->'groups') is distinct from 'array' or p_config-array['categories','groups']<>'{}'::jsonb then
  raise exception 'Проверьте вкусовые категории';end if;
 cats:=p_config->'categories';grps:=p_config->'groups';
 if jsonb_array_length(cats)>30 then raise exception 'Не больше 30 вкусовых категорий';end if;
 if jsonb_array_length(grps)>5000 then raise exception 'Проверьте вкусовые категории';end if;
 -- case, а не or: приведение к uuid и длина — только для строк.
 if exists(select 1 from jsonb_array_elements(cats) e where case when jsonb_typeof(e)<>'object' or e-array['id','name']<>'{}'::jsonb
   or jsonb_typeof(e->'id') is distinct from 'string' or jsonb_typeof(e->'name') is distinct from 'string' then true
   else (e->>'id')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' end) then
  raise exception 'Проверьте вкусовые категории';end if;
 if exists(select 1 from jsonb_array_elements(cats) e where length(btrim(e->>'name')) not between 1 and 60) then
  raise exception 'Название категории — от 1 до 60 знаков';end if;
 if (select count(distinct lower(btrim(e->>'name'))) from jsonb_array_elements(cats) e)<>jsonb_array_length(cats) then
  raise exception 'Категории называются одинаково';end if;
 if (select count(distinct (e->>'id')::uuid) from jsonb_array_elements(cats) e)<>jsonb_array_length(cats) then
  raise exception 'Проверьте вкусовые категории';end if;
 if exists(select 1 from jsonb_array_elements(grps) e where case when jsonb_typeof(e)<>'object' or e-array['id','categoryId','ignored']<>'{}'::jsonb
   or jsonb_typeof(e->'id') is distinct from 'string' or jsonb_typeof(e->'ignored') is distinct from 'boolean'
   or coalesce(jsonb_typeof(e->'categoryId'),'missing') not in('string','null') then true
   else (e->>'id')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' end) then
  raise exception 'Проверьте вкусовые категории';end if;
 if (select count(distinct (e->>'id')::uuid) from jsonb_array_elements(grps) e)<>jsonb_array_length(grps) then
  raise exception 'Проверьте вкусовые категории';end if;
 if exists(select 1 from jsonb_array_elements(grps) e where (e->>'ignored')::boolean and e->>'categoryId' is not null) then
  raise exception 'Группа меню — либо в категории, либо «не считать заказом»';end if;
 if exists(select 1 from jsonb_array_elements(grps) e where e->>'categoryId' is not null
   and not exists(select 1 from jsonb_array_elements(cats) c where lower(c->>'id')=lower(e->>'categoryId'))) then
  raise exception 'Проверьте вкусовые категории';end if;
 if exists(select 1 from jsonb_array_elements(grps) e
   where not exists(select 1 from public.ingredient_groups g where g.account_id=a and g.id=(e->>'id')::uuid)) then
  raise exception 'Группа меню не найдена. Обновите страницу';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-taste:'||a,0));
 select s.version into ver from private.crm_guest_taste_state s where s.account_id=a;
 ver:=coalesce(ver,0);
 -- То же, что сохранено сейчас (повтор нажатия): без записи.
 with newc as (select (e->>'id')::uuid id,btrim(e->>'name') name,(n-1)::integer sort from jsonb_array_elements(cats) with ordinality x(e,n)),
 newg as (select (e->>'id')::uuid group_id,(e->>'categoryId')::uuid category_id,(e->>'ignored')::boolean ignored from jsonb_array_elements(grps) e
  where (e->>'ignored')::boolean or e->>'categoryId' is not null),
 oldc as (select k.id,k.name,k.sort from private.crm_guest_taste_categories k where k.account_id=a),
 oldg as (select t.group_id,t.category_id,t.ignored from private.crm_guest_taste_groups t where t.account_id=a)
 select not exists(select * from newc except select * from oldc) and not exists(select * from oldc except select * from newc)
  and not exists(select * from newg except select * from oldg) and not exists(select * from oldg except select * from newg) into same;
 if same then return ver;end if;
 if p_version is distinct from ver then raise exception 'Настройки изменились, обновите страницу';end if;
 delete from private.crm_guest_taste_groups t where t.account_id=a;
 delete from private.crm_guest_taste_categories k where k.account_id=a;
 insert into private.crm_guest_taste_categories(account_id,id,name,sort)
 select a,(e->>'id')::uuid,btrim(e->>'name'),(n-1)::integer from jsonb_array_elements(cats) with ordinality x(e,n);
 get diagnostics nc=row_count;
 insert into private.crm_guest_taste_groups(account_id,group_id,category_id,ignored)
 select a,(e->>'id')::uuid,(e->>'categoryId')::uuid,(e->>'ignored')::boolean from jsonb_array_elements(grps) e
 where (e->>'ignored')::boolean or e->>'categoryId' is not null;
 select count(*) filter(where not t.ignored),count(*) filter(where t.ignored) into ng,ni from private.crm_guest_taste_groups t where t.account_id=a;
 insert into private.crm_guest_taste_state as s(account_id,version,updated_at,updated_by) values(a,1,now(),auth.uid())
 on conflict(account_id) do update set version=s.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
 returning s.version into ver;
 perform public.log_audit('crm.guest.taste_saved','account',a,jsonb_build_object('version',ver,'categories',nc,'groups',ng,'ignored',ni));
 -- Выжимка портрета в метриках заведения — сейчас (остальные заведения аккаунта — ходом cron).
 perform public.crm_guest_metrics_refresh(p_venue);
 return ver;
end $$;
revoke all on function public.crm_guest_taste_save(uuid,jsonb,integer) from public,anon,service_role;
grant execute on function public.crm_guest_taste_save(uuid,jsonb,integer) to authenticated;

-- 8. Пересчёт метрик (тело — из 481) + brief: выжимка портрета (crm_guest_portrait — та же
-- функция, что у карточки). Гость только с датой Notion портрета не имеет — brief null.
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
end $$;
revoke all on function public.crm_guest_metrics_refresh(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.crm_guest_metrics_refresh(uuid,uuid[]) to service_role;

-- 9. Статус гостей для чтения (тело — из 481) + brief. Новая колонка результата — только
-- через drop: вызывающие (список, карточка, crm_guest_stats_many) читают колонки по имени.
drop function if exists private.crm_guest_status_read(uuid,uuid[]);
create function private.crm_guest_status_read(p_venue uuid,p_guests uuid[]) returns table(guest_id uuid,status text,status_since date,interval_days numeric,visits_12m integer,brief jsonb) language sql stable set search_path='' as $$
 select m.guest_id,m.status,
  case when m.status_since>(select private.crm_business_date(r.first_refreshed_at,c.tz,c.day_start)
   from private.crm_guest_metrics_runs r cross join private.crm_hall_clock(p_venue) c where r.venue_id=p_venue) then m.status_since end,
  m.interval_days,m.visits_12m,m.brief
 from private.crm_guest_metrics m join private.crm_guests g on g.account_id=m.account_id and g.id=m.guest_id
 where m.venue_id=p_venue and m.guest_id=any(p_guests) and g.merged_into is null
$$;
revoke all on function private.crm_guest_status_read(uuid,uuid[]) from public,anon,authenticated,service_role;

-- 10. Статистика гостя для «Резервов» и поиска (тело — из 481) + brief: выжимка портрета в
-- активном заведении (рядом со status, то же правило).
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
   count(*)filter(where r.state='no_show') noshow,
   count(*)filter(where r.state='cancelled') cancel,
   max(r.business_date)filter(where r.state in('seated','finished')) last_visit
  from public.reservations r where r.account_id=p_account and r.guest_id=any(p_guests) and not r.voided group by r.guest_id)r on r.guest_id=g.id
 left join private.crm_guest_seen(p_account,p_guests,public.get_active_venue_id())s on s.guest_id=g.id
 left join private.crm_guest_status_read(public.get_active_venue_id(),p_guests)st on st.guest_id=g.id
$$;
revoke all on function private.crm_guest_stats_many(uuid,uuid[]) from public,anon,authenticated,service_role;

-- 11. Стартовый набор — аккаунтам без категорий.
do $$declare a uuid;n integer:=0;begin
 for a in select x.id from public.accounts x where not exists(select 1 from private.crm_guest_taste_categories k where k.account_id=x.id) loop
  perform private.crm_guest_taste_seed(a);n:=n+1;
 end loop;
 raise notice 'Вкусовые категории: стартовый набор — аккаунтов %',n;
end $$;

-- 12. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего;
-- create or replace сохраняет прежние права — проверяем, что они такие, как задумано.
do $$declare f text;o oid;begin
 foreach f in array array['public.crm_guest_portrait_get(uuid,uuid)','public.crm_guest_taste_config(uuid)','public.crm_guest_taste_save(uuid,jsonb,integer)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на функцию портрета гостя не применились: %',f;end if;
 end loop;
 if has_function_privilege('anon','public.crm_guest_metrics_refresh(uuid,uuid[])','execute') or has_function_privilege('authenticated','public.crm_guest_metrics_refresh(uuid,uuid[])','execute')
  or not has_function_privilege('service_role','public.crm_guest_metrics_refresh(uuid,uuid[])','execute') then
  raise exception 'Права на пересчёт метрик гостей не применились';end if;
 foreach f in array array['private.crm_guest_portrait(uuid,uuid,uuid[],boolean)','private.crm_guest_portrait_brief(jsonb)','private.crm_guest_taste_seed(uuid)',
  'private.crm_guest_taste_menu_groups(uuid)','private.crm_guest_status_read(uuid,uuid[])','private.crm_guest_stats_many(uuid,uuid[])'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция портрета гостя доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_taste_categories','private.crm_guest_taste_groups','private.crm_guest_taste_state'] loop
  if has_table_privilege('anon',f,'select') or has_table_privilege('authenticated',f,'select') or has_table_privilege('service_role',f,'select') then
   raise exception 'Таблица вкусовых категорий доступна снаружи: %',f;end if;
 end loop;
 -- Владельцы функций, которые считают портрет (пересчёт метрик, карточка, сохранение
 -- категорий): читают номенклатуру, столы и категории. Иначе пересчёт упадёт после наката —
 -- сначала alter function … owner to supabase_admin, затем накат заново.
 for o in select distinct p.proowner from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_roles r on r.oid=p.proowner
   where not r.rolsuper and n.nspname='public' and p.proname in('crm_guest_metrics_refresh','crm_guest_portrait_get','crm_guest_taste_config','crm_guest_taste_save') loop
  if not has_table_privilege(o,'public.ingredients','select') or not has_table_privilege(o,'public.ingredient_groups','select')
   or not has_table_privilege(o,'public.venue_tables','select') or not has_table_privilege(o,'public.venue_halls','select')
   or not has_table_privilege(o,'public.reservation_tables','select') or not has_table_privilege(o,'public.reservations','select')
   or not has_table_privilege(o,'private.crm_guest_checks','select') or not has_table_privilege(o,'private.crm_guest_taste_categories','insert')
   or not has_table_privilege(o,'private.crm_guest_taste_groups','delete') or not has_table_privilege(o,'private.crm_guest_taste_state','update')
   or not has_table_privilege(o,'private.crm_guest_metrics','update')
   or not has_function_privilege(o,'private.crm_guest_portrait(uuid,uuid,uuid[],boolean)','execute')
   or not has_function_privilege(o,'private.crm_guest_portrait_brief(jsonb)','execute')
   or not has_function_privilege(o,'private.crm_guest_check_owner(uuid,uuid,uuid[])','execute')
   or not has_function_privilege(o,'public.crm_guest_metrics_refresh(uuid,uuid[])','execute')
   or not has_function_privilege(o,'public.log_audit(text,text,uuid,jsonb)','execute') then
   raise exception 'Владелец % функций портрета гостя не читает номенклатуру, столы или категории — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
 -- Владельцы читающих статус и выжимку (пересозданная crm_guest_status_read).
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname in('public','private') and p.proname in('crm_guest_list','crm_guest_detail','crm_guest_stats_many','crm_hall_day','crm_guest_search') loop
  if not has_function_privilege(o,'private.crm_guest_status_read(uuid,uuid[])','execute') or not has_table_privilege(o,'private.crm_guest_metrics','select') then
   raise exception 'Владелец % функций гостей не читает статусы — сначала alter function … owner to supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
