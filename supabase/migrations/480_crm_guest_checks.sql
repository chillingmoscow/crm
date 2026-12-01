begin;
-- Таблицу создаём, остальное — новые объекты; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости, этап 2, часть 1: гостевые чеки заведения (миграция 480).
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 1. От supabase_admin — владельца функций гостей и продаж (функции ниже — SECURITY DEFINER,
--    читают sales_sync_receipts/sales_sync_jobs, reservations и private.crm_guest_*; проверка
--    в конце миграции сверяет права владельца). У файла свои begin/commit — подавать через
--    stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 480_crm_guest_checks.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('480','crm_guest_checks');
-- 3. Порядок: сначала миграция, потом приложение. Прежнее приложение функций не зовёт —
--    дни, опубликованные между миграцией и выкаткой, в таблицу не попадут, пока задачу
--    продаж того же дня не повторит синхронизация (текущий день — каждые 15 минут, прошлые
--    7 дней — раз в сутки после 09:45; старше — никогда). Поэтому, если между миграцией и
--    выкаткой приложения прошло больше недели, после выкатки повторить перенос от
--    supabase_admin (идемпотентно, существующие строки не трогает):
--      select private.crm_guest_checks_backfill();
--    Новое приложение со старой базой получит «function does not exist» на шаге гостевых
--    чеков, который синхронизацию продаж не ломает.
-- 4. Накатывать вне работы зала (утром до открытия). Создание таблицы с FK на reservations и
--    venues держит их блокировку (SHARE ROW EXCLUSIVE — запись резервов ждёт) до commit
--    первой транзакции — это доли секунды. Перенос истории (~40 тыс. чеков, ожидаемо
--    10–30 секунд) идёт второй транзакцией после неё: вставка берёт только строчные
--    блокировки KEY SHARE на заведения и резервы не задерживает. Повторный накат безопасен:
--    таблица и индексы — if not exists, функции — create or replace, перенос — on conflict
--    do nothing.
--
-- Решения (спецификация 2026-12-01-guest-portrait-from-checks-design.md, решения R1–R4 плана):
-- * Чек хранит не гостя, а резерв, к которому привязан по столу (reservation_id); гость по
--   карте выводится при чтении через crm_guest_links (private.crm_guest_check_owner). Так
--   объединение гостей и новые связи с картой не требуют пересчёта чеков.
-- * Сотрудник: клиент чека — в staff_ids задачи продаж дня или стол Quick Resto «Staff»
--   (без учёта регистра). Чек сотрудника хранится, но гостю не принадлежит.
-- * Не визит: удалённые, возвраты и отменённые (deleted/returned в чеке или деталях, статус
--   отмены — как validOrder в src/lib/sales/calculate.ts) не хранятся.
-- * Повтор дня: чеки берутся из последней опубликованной (status='success') задачи дня
--   заведения; стол и время, прочитанные раньше, новой версией без них не стираются.
-- * Писатели одного дня заведения (запись задачи, запись стола и времени, привязка за
--   период) идут по очереди: advisory-lock на (заведение, рабочий день), дни — по порядку.
-- * Время из Quick Resto — миллисекунды или ISO-строка с поясом (Z или ±чч[:мм]); строка
--   без пояса не разбирается (null), чтобы не угадывать пояс сессии. Живая проверка
--   01.12.2026 (front.orders): createDate и tableOrderCreateTime — строки вида
--   "2026-11-30T23:59:47.000Z". Неразобранное время приложение считает сбоем чтения
--   (src/lib/guests/check-times.ts), чек при этом не помечается прочитанным.
-- * Привязка по столу: чек без карты, не сотрудника, со столом и временем; ровно один резерв
--   seated/finished (не voided) заведения, чей стол с этим quickresto_table_id занят
--   ([since или начало периода, released_at или конец периода)) в момент, пересекающийся с
--   [opened_at, closed_at]. Два и больше — не привязываем.

-- 1. Таблица.
create table if not exists private.crm_guest_checks(
 account_id uuid not null,
 venue_id uuid not null,
 order_id bigint not null,
 -- Рабочая дата задачи продаж (чек в 01:00 — вечер накануне).
 business_date date not null,
 -- Открытие стола и закрытие чека в Quick Resto; null — ещё не прочитано или нет.
 opened_at timestamptz,
 closed_at timestamptz,
 qr_table_id bigint,
 table_title text,
 -- Клиент Quick Resto (payer); null — чек без карты.
 qr_id bigint,
 total numeric not null,
 -- [{productId, quantity, amount, kind: dish|modifier|other|null}]
 lines jsonb not null default '[]' check(jsonb_typeof(lines)='array'),
 staff boolean not null default false,
 -- Резерв, к которому чек привязан по столу (только чеки без карты).
 reservation_id uuid,
 -- Когда стол и время дочитаны из Quick Resto (в том числе «Quick Resto не отдал ничего»).
 times_read_at timestamptz,
 -- Сколько раз чек прочитан пустым (ни стола, ни времени): повтор пустых — пока меньше 3.
 times_attempts smallint not null default 0,
 updated_at timestamptz not null default now(),
 primary key(venue_id,order_id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete set null(reservation_id)
);
-- Повторный накат на базу со старой версией 480 (до счётчика попыток): колонка и индекс
-- очереди пустых — по новой схеме.
alter table private.crm_guest_checks add column if not exists times_attempts smallint not null default 0;
drop index if exists private.crm_guest_checks_times_empty;
create index if not exists crm_guest_checks_day on private.crm_guest_checks(account_id,venue_id,business_date);
create index if not exists crm_guest_checks_card on private.crm_guest_checks(venue_id,qr_id) where qr_id is not null;
-- Композитный FK на резерв: индекс в порядке ключа (CLAUDE.md «Композитный FK требует композитного индекса»).
create index if not exists crm_guest_checks_reservation on private.crm_guest_checks(account_id,reservation_id) where reservation_id is not null;
-- Очередь дочитывания (crm_guest_check_times_next): непрочитанные чеки дня — по порядку
-- очереди (дни с резервами, по дню); непрочитанные чеки с картой — по порядку очереди;
-- прочитанные пустыми, у которых остались повторы, — по времени чтения.
create index if not exists crm_guest_checks_times_unread on private.crm_guest_checks(venue_id,business_date desc,order_id desc) where times_read_at is null;
create index if not exists crm_guest_checks_times_card on private.crm_guest_checks(venue_id,business_date desc,order_id desc) where times_read_at is null and qr_id is not null;
create index if not exists crm_guest_checks_times_empty on private.crm_guest_checks(venue_id,times_read_at)
 where times_read_at is not null and qr_table_id is null and opened_at is null and closed_at is null and times_attempts<3;
-- Привязка по столу и очередь дочитывания фильтруют по заведению и рабочему дню.
create index if not exists crm_guest_checks_venue_day on private.crm_guest_checks(venue_id,business_date);
alter table private.crm_guest_checks enable row level security;
revoke all on private.crm_guest_checks from public,anon,authenticated,service_role;

-- 2. Разбор значений Quick Resto.
-- Время: ISO-строка с поясом (Z или ±чч[:мм]) или число миллисекунд (числом или строкой
-- цифр). Строка без пояса, непонятное или вне разумных пределов — null (чек хранится без
-- времени, разбор не падает).
create or replace function private.crm_guest_check_ts(v jsonb) returns timestamptz language plpgsql stable set search_path='' as $$
declare t text;r timestamptz;begin
 if v is null then return null;end if;
 if jsonb_typeof(v)='number' then r:=to_timestamp(v::text::numeric/1000);
 elsif jsonb_typeof(v)='string' then
  t:=btrim(v#>>'{}');
  if t='' then return null;end if;
  if t~'^[0-9]{10,16}$' then r:=to_timestamp(t::numeric/1000);
  elsif t~'([Zz]|[+-][0-9]{2}(:?[0-9]{2})?)$' and t~'^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}' then r:=t::timestamptz;
  else return null;end if;
 else return null;end if;
 -- Пределы — как у qrTime (src/lib/sales/calculate.ts): с 2010-01-01 UTC до now()+2 дня.
 if r<'2010-01-01T00:00:00Z'::timestamptz or r>now()+interval '2 days' then return null;end if;
 return r;
exception when others then return null;
end $$;
revoke all on function private.crm_guest_check_ts(jsonb) from public,anon,authenticated,service_role;

-- Целое id из JSON (число или строка цифр); иначе null.
create or replace function private.crm_guest_check_id(v jsonb) returns bigint language sql immutable set search_path='' as $$
 select case when jsonb_typeof(v) in('number','string') and (v#>>'{}')~'^[0-9]{1,18}$' and (v#>>'{}')::bigint>0 then (v#>>'{}')::bigint end
$$;
revoke all on function private.crm_guest_check_id(jsonb) from public,anon,authenticated,service_role;

-- Сотрудник: клиент чека — в staff_ids задачи дня или стол «Staff» (без учёта регистра).
create or replace function private.crm_guest_check_is_staff(p_staff_ids jsonb,p_qr bigint,p_title text) returns boolean language sql immutable set search_path='' as $$
 select (p_qr is not null and jsonb_typeof(p_staff_ids)='array'
   and exists(select 1 from jsonb_array_elements(p_staff_ids) s where private.crm_guest_check_id(s)=p_qr))
  or coalesce(lower(btrim(p_title))='staff',false)
$$;
revoke all on function private.crm_guest_check_is_staff(jsonb,bigint,text) from public,anon,authenticated,service_role;

-- staff_ids последней опубликованной задачи продаж дня заведения (null — задачи нет).
create or replace function private.crm_guest_check_staff_ids(p_venue uuid,p_day date) returns jsonb language sql stable set search_path='' as $$
 select j.payload->'staff_ids' from public.sales_sync_jobs j
 where j.venue_id=p_venue and j.business_date=p_day and j.status='success'
 order by j.created_at desc,j.id desc limit 1
$$;
revoke all on function private.crm_guest_check_staff_ids(uuid,date) from public,anon,authenticated,service_role;

-- Очередь писателей дня заведения: advisory-lock на каждый день, по возрастанию дат
-- (одинаковый порядок у всех писателей — без взаимных блокировок).
create or replace function private.crm_guest_checks_lock(p_venue uuid,p_days date[]) returns void language plpgsql set search_path='' as $$
declare d date;begin
 for d in select distinct x from unnest(p_days) x where x is not null order by x loop
  perform pg_advisory_xact_lock(hashtextextended('crm-guest-checks:'||p_venue||':'||d,0));
 end loop;
end $$;
revoke all on function private.crm_guest_checks_lock(uuid,date[]) from public,anon,authenticated,service_role;

-- 3. Чеки опубликованных задач продаж в виде строк таблицы.
-- Задача дня — последняя опубликованная задача (venue_id, business_date); чеки берутся только
-- из её строк. p_job = null — вся история (по задаче дня на каждый день заведения). p_job
-- задан — его чеки, если он и есть задача своего дня, иначе ничего. valid=false — чек удалён,
-- возвращён или отменён (не визит).
create or replace function private.crm_guest_check_rows(p_job uuid)
returns table(account_id uuid,venue_id uuid,order_id bigint,business_date date,valid boolean,qr_id bigint,total numeric,lines jsonb,
 staff boolean,qr_table_id bigint,table_title text,opened_at timestamptz,closed_at timestamptz,has_times boolean)
language sql stable set search_path='' as $$
 with day as (select j.venue_id,j.business_date from public.sales_sync_jobs j where j.id=p_job),
 -- Две ветки без «p_job is null or …»: функция не инлайнится, и с or поиск дня не шёл бы
 -- по индексу sales_sync_jobs_success_day. Вторая ветка пуста, когда p_job не задан.
 latest as (
  -- Вся история: сортируются только ключи задач, без payload и строк чеков.
  (select distinct on (j.venue_id,j.business_date) j.id job_id,j.account_id,j.venue_id,j.business_date
   from public.sales_sync_jobs j
   where p_job is null and j.status='success'
   order by j.venue_id,j.business_date,j.created_at desc,j.id desc)
  union all
  -- День задачи p_job: последняя опубликованная задача этого дня.
  select k.id,k.account_id,k.venue_id,k.business_date
  from day x
  cross join lateral (select j.id,j.account_id,j.venue_id,j.business_date from public.sales_sync_jobs j
   where j.venue_id=x.venue_id and j.business_date=x.business_date and j.status='success'
   order by j.created_at desc,j.id desc limit 1) k
 ),
 parsed as (
  select l.*,s.staff_ids,r.order_id,r.order_data o,r.detail_data d,
   private.crm_guest_check_id(r.order_data->'payer_id') payer,nullif(btrim(r.detail_data->>'table_title'),'') title,
   private.crm_guest_check_id(r.detail_data->'table_id') tid,private.crm_guest_check_ts(r.detail_data->'opened_at') opened,
   private.crm_guest_check_ts(r.detail_data->'closed_at') closed
  from latest l
  -- staff_ids — по id задачи дня.
  cross join lateral (select j.payload->'staff_ids' staff_ids from public.sales_sync_jobs j where j.id=l.job_id) s
  join public.sales_sync_receipts r on r.job_id=l.job_id
  where p_job is null or l.job_id=p_job
 )
 select p.account_id,p.venue_id,p.order_id,p.business_date,
  p.d is not null and jsonb_typeof(p.d->'lines')='array' and jsonb_typeof(p.o->'gross')='number'
   -- Флаги — только JSON true (как `=== true` в normalizeOrder/normalizeDetail): без приведения
   -- текста к boolean, которое уронило бы перенос на непривычном значении.
   and p.o->'returned' is distinct from 'true'::jsonb and p.o->'deleted' is distinct from 'true'::jsonb
   and p.d->'returned' is distinct from 'true'::jsonb and p.d->'deleted' is distinct from 'true'::jsonb
   and lower(coalesce(p.o->>'status','')) not in('cancelled','canceled','returned','deleted','void','voided','refunded'),
  p.payer,
  case when jsonb_typeof(p.o->'gross')='number' then (p.o->>'gross')::numeric end,
  case when jsonb_typeof(p.d->'lines')='array' then (
   select coalesce(jsonb_agg(jsonb_build_object('productId',private.crm_guest_check_id(e->'product_id'),
     'quantity',case when jsonb_typeof(e->'quantity')='number' then (e->>'quantity')::numeric end,
     'amount',case when jsonb_typeof(e->'amount')='number' then (e->>'amount')::numeric end,
     'kind',case when e->>'kind' in('dish','modifier','other') then e->>'kind' end) order by n),'[]'::jsonb)
   from jsonb_array_elements(p.d->'lines') with ordinality x(e,n)) else '[]'::jsonb end,
  private.crm_guest_check_is_staff(p.staff_ids,p.payer,p.title),
  p.tid,p.title,p.opened,p.closed,
  p.d ?| array['table_id','table_title','opened_at','closed_at']
 from parsed p
$$;
revoke all on function private.crm_guest_check_rows(uuid) from public,anon,authenticated,service_role;

-- 4. Привязка по столу. Только непривязанные чеки без карты, не сотрудника, со столом и
-- временем; p_orders — только эти чеки (иначе — диапазон рабочих дат). Число новых привязок.
create or replace function private.crm_guest_checks_link_core(p_venue uuid,p_from date,p_to date,p_orders bigint[])
returns integer language plpgsql set search_path='' as $$
declare n integer;begin
 with cand as (
  select c.account_id,c.venue_id,c.order_id,c.business_date,c.qr_table_id,
   tstzrange(least(coalesce(c.opened_at,c.closed_at),coalesce(c.closed_at,c.opened_at)),
    greatest(coalesce(c.opened_at,c.closed_at),coalesce(c.closed_at,c.opened_at)),'[]') span
  from private.crm_guest_checks c
  where c.venue_id=p_venue and c.reservation_id is null and c.qr_id is null and not c.staff and c.qr_table_id is not null
   and (c.opened_at is not null or c.closed_at is not null)
   and (case when p_orders is not null then c.order_id=any(p_orders) else c.business_date between p_from and p_to end)
 ),
 hit as (
  select c.order_id,(array_agg(distinct r.id))[1] reservation_id
  from cand c
  -- Резервы соседних рабочих дней (индекс reservations_day), а не вся история стола.
  join public.reservations r on r.account_id=c.account_id and r.venue_id=c.venue_id
   and r.business_date between c.business_date-1 and c.business_date+1
   and r.state in('seated','finished') and not r.voided
  join public.reservation_tables rt on rt.account_id=r.account_id and rt.reservation_id=r.id
  join public.venue_tables t on t.account_id=rt.account_id and t.id=rt.table_id and t.venue_id=c.venue_id and t.quickresto_table_id=c.qr_table_id
  where tstzrange(least(coalesce(rt.since,lower(rt.period)),coalesce(rt.released_at,upper(rt.period))),
    greatest(coalesce(rt.since,lower(rt.period)),coalesce(rt.released_at,upper(rt.period))),'[)')&&c.span
  group by c.order_id
  having count(distinct r.id)=1
 ),
 up as (
  update private.crm_guest_checks c set reservation_id=h.reservation_id,updated_at=now()
  from hit h where c.venue_id=p_venue and c.order_id=h.order_id and c.reservation_id is null
  returning 1
 )
 select count(*) into n from up;
 return n;
end $$;
revoke all on function private.crm_guest_checks_link_core(uuid,date,date,bigint[]) from public,anon,authenticated,service_role;

-- 5. Чеки опубликованной задачи продаж: upsert + привязка по столу за её рабочий день.
-- Зовёт синхронизация продаж после публикации дня (сбой здесь синхронизацию не ломает —
-- вызывающий код ловит ошибку). Возвращает число записанных чеков.
create or replace function public.crm_guest_checks_from_job(p_job uuid) returns integer language plpgsql security definer set search_path='' as $$
declare j public.sales_sync_jobs;n integer;begin
 select * into j from public.sales_sync_jobs where id=p_job;
 if not found then raise exception 'Задача продаж не найдена';end if;
 if j.status<>'success' then raise exception 'Задача продаж ещё не опубликована';end if;
 -- Та же очередь дня, что у записи стола и времени и привязки за период.
 perform private.crm_guest_checks_lock(j.venue_id,array[j.business_date]);
 with x as (select * from private.crm_guest_check_rows(p_job)),
 gone as (
  delete from private.crm_guest_checks c using x where not x.valid and c.venue_id=x.venue_id and c.order_id=x.order_id
 ),
 put as (
  insert into private.crm_guest_checks as c(account_id,venue_id,order_id,business_date,opened_at,closed_at,qr_table_id,table_title,qr_id,total,lines,staff,times_read_at,updated_at)
  select x.account_id,x.venue_id,x.order_id,x.business_date,x.opened_at,x.closed_at,x.qr_table_id,x.table_title,x.qr_id,x.total,x.lines,x.staff,
   case when x.has_times then now() end,now()
  from x where x.valid
  on conflict(venue_id,order_id) do update set
   account_id=excluded.account_id,business_date=excluded.business_date,qr_id=excluded.qr_id,total=excluded.total,lines=excluded.lines,
   opened_at=coalesce(excluded.opened_at,c.opened_at),closed_at=coalesce(excluded.closed_at,c.closed_at),
   qr_table_id=coalesce(excluded.qr_table_id,c.qr_table_id),table_title=coalesce(excluded.table_title,c.table_title),
   times_read_at=coalesce(excluded.times_read_at,c.times_read_at),
   staff=excluded.staff or (excluded.table_title is null and coalesce(lower(c.table_title)='staff',false)),
   -- Новые стол и время, карта или сотрудник — прежняя привязка пересчитывается ниже.
   reservation_id=case when excluded.times_read_at is not null or excluded.qr_id is not null or excluded.staff then null else c.reservation_id end,
   updated_at=now()
  returning 1
 )
 select count(*) into n from put;
 -- Задача дня — последняя опубликованная: чеки дня, которых в ней нет (ушли из списка
 -- Quick Resto), удаляются — иначе гостю остался бы лишний визит. Старая задача дня
 -- (повтор после новой) ничего не удаляет.
 if p_job=(select k.id from public.sales_sync_jobs k where k.venue_id=j.venue_id and k.business_date=j.business_date and k.status='success'
   order by k.created_at desc,k.id desc limit 1) then
  delete from private.crm_guest_checks c where c.venue_id=j.venue_id and c.business_date=j.business_date
   and not exists(select 1 from public.sales_sync_receipts r where r.job_id=p_job and r.order_id=c.order_id);
 end if;
 perform private.crm_guest_checks_link_core(j.venue_id,j.business_date,j.business_date,null);
 return n;
end $$;
revoke all on function public.crm_guest_checks_from_job(uuid) from public,anon,authenticated;
grant execute on function public.crm_guest_checks_from_job(uuid) to service_role;

-- 6. Привязка по столу за диапазон рабочих дат (закрытие резерва, ночной проход).
create or replace function public.crm_guest_checks_link(p_venue uuid,p_from date,p_to date) returns integer language plpgsql security definer set search_path='' as $$
begin
 if p_venue is null or p_from is null or p_to is null then raise exception 'Укажите заведение и период';end if;
 if p_from>p_to then raise exception 'Начало периода позже конца';end if;
 -- Очередь — по дням периода, где есть чеки (чек нового дня этот запрос и так не увидит).
 perform private.crm_guest_checks_lock(p_venue,array(select distinct c.business_date from private.crm_guest_checks c
  where c.venue_id=p_venue and c.business_date between p_from and p_to));
 return private.crm_guest_checks_link_core(p_venue,p_from,p_to,null);
end $$;
revoke all on function public.crm_guest_checks_link(uuid,date,date) from public,anon,authenticated;
grant execute on function public.crm_guest_checks_link(uuid,date,date) to service_role;

-- 7. Какие чеки дочитать (стол и время из Quick Resto), не сотрудников:
--   1) непрочитанные чеки дней, когда у заведения были резервы seated/finished (их мало —
--      резервы ведутся с ноября 2026, а привязка по столу зависит именно от них);
--   2) непрочитанные чеки с картой остальных дней (время нужно для признака «Staff»);
--   3) прочитанные пустыми (ни стола, ни времени) больше недели назад из тех же групп —
--      повтор: пустой ответ мог быть временным сбоем Quick Resto; не больше двух повторов
--      (times_attempts < 3), чтобы чеки, которых в Quick Resto правда нет, не читались вечно.
-- Внутри групп — от новых к старым (третья — по давности чтения). Остальные чеки без карты
-- не дочитываются — им не к чему привязаться; по индексам их строки не перебираются.
create or replace function public.crm_guest_check_times_next(p_venue uuid,p_limit integer) returns bigint[] language sql stable security definer set search_path='' as $$
 with lim as (select least(greatest(coalesce(p_limit,0),0),200) n),
 res_days as (
  select distinct r.business_date from public.reservations r
  where r.account_id=(select v.account_id from public.venues v where v.id=p_venue) and r.venue_id=p_venue
   and r.state in('seated','finished') and not r.voided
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
    and c.times_attempts<3 and c.times_read_at<now()-interval '7 days' and not c.staff
    and (c.qr_id is not null or exists(select 1 from res_days d where d.business_date=c.business_date))
   order by c.times_read_at,c.order_id limit (select n from lim))
 )
 select coalesce(array(
  select q.order_id from q order by q.g,q.read_at nulls first,q.business_date desc,q.order_id desc limit (select n from lim)
 ),'{}')
$$;
revoke all on function public.crm_guest_check_times_next(uuid,integer) from public,anon,authenticated;
grant execute on function public.crm_guest_check_times_next(uuid,integer) to service_role;

-- 8. Запись дочитанных стола и времени: [{orderId, openedAt|null, closedAt|null, tableId|null,
-- tableTitle|null}]. times_read_at ставится всем переданным чекам (и тем, о которых Quick
-- Resto не отдал ничего), чтобы очередь шла дальше; чек, оставшийся пустым, считается в
-- times_attempts и через неделю встаёт в конец очереди снова, пока попыток меньше трёх
-- (crm_guest_check_times_next). Возвращает число обновлённых чеков.
create or replace function public.crm_guest_check_times_save(p_venue uuid,p_rows jsonb) returns integer language plpgsql security definer set search_path='' as $$
declare ids bigint[];n integer;begin
 if p_venue is null then raise exception 'Укажите заведение';end if;
 if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Нет строк чеков';end if;
 if jsonb_array_length(p_rows)>1000 then raise exception 'Слишком много чеков за один раз';end if;
 -- Очередь дней этих чеков — та же, что у записи задачи продаж.
 perform private.crm_guest_checks_lock(p_venue,array(select distinct c.business_date from private.crm_guest_checks c
  where c.venue_id=p_venue and c.order_id=any(array(select private.crm_guest_check_id(e->'orderId') from jsonb_array_elements(p_rows) e where jsonb_typeof(e)='object'))));
 with x as (
  select distinct on (private.crm_guest_check_id(e->'orderId')) private.crm_guest_check_id(e->'orderId') oid,
   private.crm_guest_check_ts(e->'openedAt') opened,private.crm_guest_check_ts(e->'closedAt') closed,
   private.crm_guest_check_id(e->'tableId') tid,nullif(btrim(e->>'tableTitle'),'') title
  from jsonb_array_elements(p_rows) with ordinality t(e,k)
  where jsonb_typeof(e)='object' and private.crm_guest_check_id(e->'orderId') is not null
  order by private.crm_guest_check_id(e->'orderId'),k desc
 ),
 -- staff_ids задачи дня — один раз на день, не на каждый чек.
 days as (
  select d.business_date,private.crm_guest_check_staff_ids(p_venue,d.business_date) staff_ids
  from (select distinct c.business_date from private.crm_guest_checks c join x on c.venue_id=p_venue and c.order_id=x.oid) d
 ),
 up as (
  update private.crm_guest_checks c set opened_at=coalesce(x.opened,c.opened_at),closed_at=coalesce(x.closed,c.closed_at),
   qr_table_id=coalesce(x.tid,c.qr_table_id),table_title=coalesce(x.title,c.table_title),times_read_at=now(),
   times_attempts=case when coalesce(x.opened,c.opened_at) is null and coalesce(x.closed,c.closed_at) is null
    and coalesce(x.tid,c.qr_table_id) is null then least(c.times_attempts+1,100) else c.times_attempts end,
   staff=private.crm_guest_check_is_staff(d.staff_ids,c.qr_id,coalesce(x.title,c.table_title)),reservation_id=null,updated_at=now()
  from x join days d on true
  where c.venue_id=p_venue and c.order_id=x.oid and d.business_date=c.business_date
  returning c.order_id
 )
 select array_agg(order_id) into ids from up;
 n:=coalesce(cardinality(ids),0);
 if n>0 then perform private.crm_guest_checks_link_core(p_venue,null,null,ids);end if;
 return n;
end $$;
revoke all on function public.crm_guest_check_times_save(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.crm_guest_check_times_save(uuid,jsonb) to service_role;

-- 9. Гость каждого не служебного чека заведения: по карте (crm_guest_links по
-- (venue_id, qr_id)), иначе по столу (гость привязанного резерва seated/finished, не voided).
-- Объединённый гость — оставшаяся карточка. Чеки без гостя не возвращаются. p_guests задан —
-- только чеки этих гостей (вместе с объединёнными в них карточками), выборка по индексам
-- связей и резервов гостя, без прохода по всем чекам заведения. Части 2–4 читают чеки гостя
-- только через эту функцию.
drop function if exists private.crm_guest_check_owner(uuid,uuid);
create or replace function private.crm_guest_check_owner(p_account uuid,p_venue uuid,p_guests uuid[] default null)
returns table(order_id bigint,guest_id uuid,link text) language plpgsql stable set search_path='' as $$
#variable_conflict use_column
declare ids uuid[];begin
 if p_guests is null then
  return query
  select c.order_id,coalesce(g.merged_into,g.id),'card'::text
  from private.crm_guest_checks c
  join private.crm_guest_links l on l.venue_id=c.venue_id and l.qr_id=c.qr_id and l.account_id=c.account_id
  join private.crm_guests g on g.account_id=l.account_id and g.id=l.guest_id
  where c.account_id=p_account and c.venue_id=p_venue and not c.staff and c.qr_id is not null
  union all
  select c.order_id,coalesce(g.merged_into,g.id),'table'::text
  from private.crm_guest_checks c
  join public.reservations r on r.account_id=c.account_id and r.id=c.reservation_id and r.state in('seated','finished') and not r.voided
  join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
  -- По столу привязываются только чеки без карты (link_core; карта в новой версии дня
  -- привязку снимает), поэтому ветки «карта» и «стол» не пересекаются.
  where c.account_id=p_account and c.venue_id=p_venue and not c.staff and c.reservation_id is not null and c.qr_id is null;
  return;
 end if;
 -- Гости и карточки, объединённые в них (связи и резервы объединение переносит, но
 -- карточка могла остаться ссылкой).
 select array_agg(distinct x) into ids from (
  select unnest(p_guests) x
  union all
  select g.id from private.crm_guests g where g.account_id=p_account and g.merged_into=any(p_guests)
 ) t where x is not null;
 if ids is null then return;end if;
 return query
 select c.order_id,coalesce(g.merged_into,g.id),'card'::text
 from private.crm_guest_links l
 join private.crm_guests g on g.account_id=l.account_id and g.id=l.guest_id
 join private.crm_guest_checks c on c.venue_id=l.venue_id and c.qr_id=l.qr_id and c.account_id=l.account_id
 where l.account_id=p_account and l.guest_id=any(ids) and l.venue_id=p_venue and not c.staff
 union all
 select c.order_id,coalesce(g.merged_into,g.id),'table'::text
 from public.reservations r
 join private.crm_guests g on g.account_id=r.account_id and g.id=r.guest_id
 join private.crm_guest_checks c on c.account_id=r.account_id and c.reservation_id=r.id
 where r.account_id=p_account and r.guest_id=any(ids) and r.venue_id=p_venue and r.state in('seated','finished') and not r.voided
  and c.venue_id=p_venue and not c.staff and c.qr_id is null;
end $$;
revoke all on function private.crm_guest_check_owner(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;

-- 10. Перенос истории: позиции и суммы из опубликованных задач продаж; стол и время — null
-- (дочитываются отдельным шагом). Привязки по столу у истории нет — нет времени.
create or replace function private.crm_guest_checks_backfill() returns integer language plpgsql set search_path='' as $$
declare n integer;begin
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,qr_id,total,lines,staff)
 select x.account_id,x.venue_id,x.order_id,x.business_date,x.qr_id,x.total,x.lines,x.staff
 from private.crm_guest_check_rows(null) x where x.valid
 on conflict(venue_id,order_id) do nothing;
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function private.crm_guest_checks_backfill() from public,anon,authenticated,service_role;

-- 11. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего.
do $$declare f text;o oid;begin
 if to_regprocedure('private.crm_guest_check_owner(uuid,uuid)') is not null then raise exception 'Прежняя версия crm_guest_check_owner осталась';end if;
 foreach f in array array['public.crm_guest_checks_from_job(uuid)','public.crm_guest_checks_link(uuid,date,date)',
  'public.crm_guest_check_times_next(uuid,integer)','public.crm_guest_check_times_save(uuid,jsonb)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Функция гостевых чеков доступна браузеру: %',f;end if;
  if not has_function_privilege('service_role',f,'execute') then raise exception 'Нет права service_role на %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_check_ts(jsonb)','private.crm_guest_check_id(jsonb)','private.crm_guest_check_rows(uuid)',
  'private.crm_guest_checks_link_core(uuid,date,date,bigint[])','private.crm_guest_check_owner(uuid,uuid,uuid[])','private.crm_guest_checks_backfill()',
  'private.crm_guest_check_is_staff(jsonb,bigint,text)','private.crm_guest_check_staff_ids(uuid,date)','private.crm_guest_checks_lock(uuid,date[])'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция гостевых чеков доступна снаружи: %',f;end if;
 end loop;
 if has_table_privilege('anon','private.crm_guest_checks','select') or has_table_privilege('authenticated','private.crm_guest_checks','select')
  or has_table_privilege('service_role','private.crm_guest_checks','select') then raise exception 'Гостевые чеки доступны снаружи';end if;
 -- Владелец SECURITY DEFINER-функций читает продажи, резервы и связи гостей.
 for o in select distinct p.proowner from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_roles r on r.oid=p.proowner
   where not r.rolsuper and n.nspname='public' and p.proname in('crm_guest_checks_from_job','crm_guest_checks_link','crm_guest_check_times_next','crm_guest_check_times_save') loop
  if not has_table_privilege(o,'public.sales_sync_jobs','select') or not has_table_privilege(o,'public.sales_sync_receipts','select')
   or not has_table_privilege(o,'public.reservations','select') or not has_table_privilege(o,'public.reservation_tables','select')
   or not has_table_privilege(o,'public.venue_tables','select') or not has_table_privilege(o,'public.venues','select')
   or not has_table_privilege(o,'private.crm_guest_checks','update') or not has_table_privilege(o,'private.crm_guest_checks','delete') then
   raise exception 'Владелец % функций гостевых чеков не читает продажи или резервы — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;

-- 12. Перенос истории — отдельной транзакцией: блокировка reservations/venues от создания
-- таблицы с FK уже снята, вставка берёт только строчные KEY SHARE на заведения. Повтор
-- безопасен (on conflict do nothing); при сбое здесь схема уже на месте — повторить
-- select private.crm_guest_checks_backfill(); от supabase_admin.
begin;
do $$declare n integer;begin
 n:=private.crm_guest_checks_backfill();
 raise notice 'Гостевые чеки: перенесено из истории продаж %',n;
end $$;
commit;
