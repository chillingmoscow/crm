begin;
-- Блокировку таблицы (add column ниже) не ждём дольше 5 с: иначе чтения списка и карточки
-- встали бы в очередь за миграцией. Не дождались — миграция откатывается целиком, повторить.
set local lock_timeout='5s';
-- Гости: правки по ревью владельца (01.12.2026), миграция 475.
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 1. От supabase_admin — владельца функций гостей (снято на проде 01.12.2026: crm_hall_day,
--    crm_guest_search, crm_guest_visit_extras, crm_guest_detail, crm_guest_merge и остальные
--    вызывающие — supabase_admin, суперпользователь; проверка в конце миграции это сверяет).
--    У файла свои begin/commit — подавать через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 475_crm_guest_list_review.sql
-- 2. Сначала пробный прогон: файл без последней строки commit, затем вызовы от JWT владельца
--    и rollback, одним потоком в одной сессии:
--      { sed '$d' 475_crm_guest_list_review.sql; cat dry-run-calls.sql; echo 'rollback;'; } \
--        | docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1
--    dry-run-calls.sql: set local role authenticated;
--      select set_config('request.jwt.claims','{"sub":"<uuid владельца>","role":"authenticated"}',true);
--      select public.crm_hall_day(…); select public.crm_guest_search(…);
-- 3. Затем настоящий накат и строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('475','crm_guest_list_review');
-- 4. Порядок: сначала миграция, потом приложение. Прежнее приложение с новой базой работает:
--    его вызовы crm_guest_list (9 параметров) и crm_guest_claim() попадают в новые функции —
--    у новых параметров есть значения по умолчанию. Новое приложение со старой базой не
--    получит новых столбцов списка, фильтров и хода «вне очереди».
-- Повторный накат безопасен: функции — create or replace, столбец и триггер — if (not) exists.
--
-- Решения владельца:
-- * «Новый гость» — только если у гостя нет ни наших визитов (резервов seated/finished),
--   ни чеков Quick Resto (ever_checked или checks > 0 по любой связи), ни «Последнего
--   визита» из Notion (у любого источника notion, включая дубли страниц).
-- * «Последний визит» — самая поздняя из дат: наш визит, последний чек Quick Resto,
--   «Последний визит» Notion. Одно правило (crm_guest_seen) для списка гостей, поиска
--   гостя и «Резервов».
-- * Список гостей: телефон (с правом на подробности), чеков (связь текущего заведения),
--   последний визит, отметка «Постоянный»; фильтры «Постоянный гость», «Давно не был»
--   (30 / 60 / 90 дней или «Не был ни разу»), «Есть заметки»; сортировка по последнему
--   визиту и по числу чеков.
-- * «Обновить базу»: в настройках — состояние задания чтения (в очереди с, прочитано N,
--   сохраняю N из M, готово в), признак «ручное»; ручное задание обработчик берёт вне
--   очереди (crm_guest_manual_pending + crm_guest_claim(p_manual)).
-- * Все даты гостя — рабочей датой заведения: чек в 01:00 относится к вечеру накануне
--   (карточка: «С нами с», даты источников и статистики Quick Resto; «Последний» в сводке —
--   то же значение, что в списке).
-- * Число чеков и даты чеков — факты визитов, как «Последний визит»: их видит каждый, кто
--   видит гостя (список и карточка одинаково); регистрация в Quick Resto — подробность.
-- * «Давно не был N дней» — последний визит не позже, чем N дней назад (включительно).
-- * Объединение переносит отметки «Разные люди» второй карточки на оставляемую.
-- * Клиент Quick Resto, у которого был хоть один чек (даже отменённый потом), — наш гость:
--   сохранение чтения его не пропускает (как «новый гость» и очистка).

-- 1. «Последний визит» из Notion. Перенос (notion-page.ts) клал свойство даты, формулы или
-- сводки как date.start — строкой:
-- * ISO-время с поясом («2025-11-25T23:14:00.000+00:00») — свойство без своего пояса;
-- * ISO-время без пояса («2025-11-25T23:14:00.000») — у свойства задан пояс (time_zone),
--   а перенос его не сохранил: время считается московским — база Notion вела московское
--   заведение;
-- * дата без времени («2024-02-20»), в том числе «20.02.2024» из текстовой формулы;
-- сводка (rollup) списком — массивом таких строк (берётся самая поздняя).
-- Считается при записи источника (триггер), а не при каждом чтении списка: страниц
-- тысячи, а значение меняется только с переносом из Notion. Что не разобралось — проверка
-- на проде после наката (отчёт о правках ревью, R8).
create or replace function private.crm_notion_ts(t text) returns timestamptz language plpgsql stable set search_path='' as $$
declare r timestamptz;begin
 if t is null then return null;end if;
 t:=trim(t);
 begin
  if t~'^\d{2}\.\d{2}\.\d{4}$' then
   t:=substr(t,7,4)||'-'||substr(t,4,2)||'-'||substr(t,1,2);
  end if;
  if t~'^\d{4}-\d{2}-\d{2}$' then
   -- Дата без времени — полдень UTC. Рабочая дата заведения (местное время минус начало
   -- дня) остаётся той же, пока смещение пояса не меньше «начало дня − 12 ч»: для Москвы
   -- (UTC+3, начало дня 9:00) — тот же день; западнее UTC−3 при начале дня 9:00 визит
   -- уйдёт на день раньше. Наших заведений там нет; время в Notion для таких дат неизвестно.
   r:=(t::date+time '12:00') at time zone 'UTC';
  elsif t~'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
   r:=t::timestamptz;
  elsif t~'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$' then
   r:=t::timestamp at time zone 'Europe/Moscow';
  else return null;end if;
 exception when others then return null;
 end;
 -- Дата вне 2000 … завтра — не визит.
 if r<'2000-01-01T00:00:00Z' or r>now()+interval '1 day' then return null;end if;
 return r;
end $$;
revoke all on function private.crm_notion_ts(text) from public,anon,authenticated,service_role;

-- Самый поздний «Последний визит» страницы Notion и её дублей (data.fields, data.duplicates[].fields):
-- строка или массив строк (сводка).
create or replace function private.crm_notion_last_visit(d jsonb) returns timestamptz language sql stable set search_path='' as $$
 select max(private.crm_notion_ts(v.t)) from(
  select d->'fields' f
  union all select x->'fields' from jsonb_array_elements(case when jsonb_typeof(d->'duplicates')='array' then d->'duplicates' else '[]'::jsonb end)x
 )p cross join lateral(
  select p.f->>'Последний визит' t where jsonb_typeof(p.f->'Последний визит')='string'
  union all select e#>>'{}' from jsonb_array_elements(case when jsonb_typeof(p.f->'Последний визит')='array' then p.f->'Последний визит' else '[]'::jsonb end)e
   where jsonb_typeof(e)='string'
 )v where jsonb_typeof(p.f)='object'
$$;
revoke all on function private.crm_notion_last_visit(jsonb) from public,anon,authenticated,service_role;

alter table private.crm_guest_origins add column if not exists last_visit_at timestamptz;
update private.crm_guest_origins set last_visit_at=private.crm_notion_last_visit(data) where source='notion';
create or replace function private.crm_guest_origin_last_visit() returns trigger language plpgsql set search_path='' as $$
begin
 new.last_visit_at:=case when new.source='notion' then private.crm_notion_last_visit(new.data) end;
 return new;
end $$;
revoke all on function private.crm_guest_origin_last_visit() from public,anon,authenticated,service_role;
drop trigger if exists crm_guest_origin_last_visit on private.crm_guest_origins;
create trigger crm_guest_origin_last_visit before insert or update of data,source on private.crm_guest_origins
 for each row execute function private.crm_guest_origin_last_visit();

-- 2. Когда гость был у нас — по трём источникам, набором. Единственное правило
-- «последнего визита» и «нового гостя»: список гостей, карточка гостя и «Резервы»
-- (crm_guest_visit_extras), статистика «Резервов» и поиска гостя (crm_guest_stats_many).
-- Строка на каждый id из p_guests (без повторов и null):
-- visit_date — последний наш визит (рабочая дата резерва seated/finished, кроме voided);
-- check_at — последний чек Quick Resto по всем связям гостя (все заведения аккаунта);
-- notion_at — самый поздний «Последний визит» Notion;
-- last_visit — самая поздняя из трёх, рабочей датой заведения p_venue (пояс и начало дня —
--  crm_hall_clock: чек в 01:30 относится к вечеру накануне, как резерв); без заведения — null;
-- is_new — ничего из этого нет и ни у одной связи Quick Resto не было чека (ever_checked:
--  однажды сохранённая операция APPROVED, даже отменённая потом). Гость с ever_checked без
--  даты чека — не новый, а last_visit у него null («был, когда — неизвестно»).
-- p_before — только визиты строго раньше этой рабочей даты («прошлый визит» карточки и
-- мини-карточки «Резервов», 443): если последний чек клиента не раньше границы, прежний
-- ищется по операциям накоплений (crm_guest_qr_checks, только для таких гостей) — по чекам,
-- как агрегат crm_guest_qr_stats: время чека — самая ранняя его APPROVED-операция (позднее
-- списание бонусов по тому же чеку не сдвигает визит). is_new от p_before не зависит.
-- Одна функция на весь набор: вызов на каждого гостя (SQL-функция с search_path не
-- встраивается) стоил бы ~20 мкс на строку. Индексы: reservations_guest,
-- crm_guest_links_guest + PK crm_guest_qr_stats / crm_guest_qr_checks_client,
-- crm_guest_origins_guest — без подзапроса на каждого гостя.
create or replace function private.crm_guest_seen(p_account uuid,p_guests uuid[],p_venue uuid default null,p_before date default null) returns table(guest_id uuid,visit_date date,check_at timestamptz,notion_at timestamptz,last_visit date,is_new boolean) language sql stable set search_path='' as $$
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
  left join(select r.guest_id,max(r.business_date)filter(where p_before is null or r.business_date<p_before)d,count(*)n from public.reservations r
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
$$;
revoke all on function private.crm_guest_seen(uuid,uuid[],uuid,date) from public,anon,authenticated,service_role;

-- 3. Статистика гостя по резервам (тело — из 432) + isNew и lastVisit по правилу
-- crm_guest_seen. Строка теперь на каждого гостя из p_guests: гость без резервов, но с
-- чеками Quick Resto — не новый. visits / late / noshow / cancel — только наши резервы.
-- lastVisit — «Последний визит» по трём источникам (с сегодняшней посадкой, как раньше),
-- рабочей датой активного заведения: оба вызывающих (crm_hall_day, crm_guest_search)
-- работают только в нём; без активного заведения — последний наш визит.
create or replace function private.crm_guest_stats_many(p_account uuid,p_guests uuid[]) returns table(guest_id uuid,stats jsonb) language sql stable set search_path='' as $$
 select g.id,jsonb_build_object(
  'visits',coalesce(r.visits,0),'late',coalesce(r.late,0),'avgLate',coalesce(r.avg_late,0),
  'noshow',coalesce(r.noshow,0),'cancel',coalesce(r.cancel,0),'lastVisit',coalesce(s.last_visit,r.last_visit),
  'isNew',coalesce(s.is_new,true))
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
$$;

-- 3а. Фото, прошлый визит, частые часы и знакомые гостей (тело — из 444): «lastVisit» —
-- по правилу crm_guest_seen (резервы, чеки Quick Resto, Notion), строго раньше p_before,
-- а без него — раньше сегодняшней рабочей даты, как было. Остальные поля — без изменений.
create or replace function public.crm_guest_visit_extras(p_venue uuid,p_guests uuid[],p_before date default null) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $fn$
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
     from public.reservations r
     where r.account_id=a and r.venue_id=p_venue and r.guest_id=g.id and not r.voided and r.state in('seated','finished')
      and r.business_date>=today-183
     order by r.business_date desc limit 60)x) else '[]' end,
   'friends',case when details then(select coalesce(jsonb_agg(o.id),'[]')
     from private.crm_guest_friends f join private.crm_guests o on o.account_id=f.account_id and o.id=case when f.guest_a=g.id then f.guest_b else f.guest_a end
     where f.account_id=a and(f.guest_a=g.id or f.guest_b=g.id) and o.archived_at is null) else '[]' end)),'[]') into rows
 from private.crm_guests g left join private.crm_guest_seen(a,p_guests,p_venue,coalesce(p_before,today)) sn on sn.guest_id=g.id
 where g.account_id=a and g.id=any(coalesce(p_guests,'{}'));
 return jsonb_build_object('today',today,'dayStart',dsh,'guests',rows);
end $fn$;

-- 4. Список гостей (тело — из 459). Новые параметры — с умолчанием: прежний вызов
-- (9 параметров) попадает сюда же. Строка — прежняя проекция без контактов и анкеты и:
-- phone — первый номер гостя «+7XXXXXXXXXX» (только с правом на подробности),
-- checks — чеки клиента Quick Resto связи этого заведения (null — связи нет или
-- накопления ещё не прочитаны целиком, как qrStats карточки), lastVisitAt — рабочая
-- дата последнего визита (crm_guest_seen), regular — отметка «Постоянный гость»
-- (true только для булева true: значение другого вида из старого переноса — «нет»,
-- одна такая строка не роняет весь список).
-- «Давно не был N дней» — последний визит today−N и раньше.
-- Последний визит и чеки всех гостей считаются, только когда по ним сортируют или
-- фильтруют; иначе — только для строк страницы.
drop function if exists public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean);
create or replace function public.crm_guest_list(p_venue uuid,p_search text default '',p_group text default '',p_birthday text default '',p_archived boolean default false,p_page integer default 0,p_size integer default 25,p_sort text default 'name',p_desc boolean default false,
 p_regular boolean default null,p_absent text default '',p_has_notes boolean default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;total bigint;groups jsonb;today date;tz text;day_start integer;qr_full boolean;ids uuid[];absent_days integer;need_seen boolean;
 can_details boolean:=public.has_permission('crm.view_guest_details');begin
 p_absent:=coalesce(p_absent,'');
 if length(p_search)>120 or length(p_group)>500 or p_birthday not in ('','today','upcoming') or p_page not between 0 and 100000 or p_size not in (25,50,100)
  or p_sort not in ('name','birthday','group','updated','since','lastVisit','checks') or p_absent not in ('','30','60','90','never') then raise exception 'Проверьте фильтры гостей';end if;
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
   'regular',case when jsonb_typeof(pj.p->'data'->'regular')='boolean' then (pj.p->'data'->>'regular')::boolean else false end) order by x.n),'[]') into rows
 from unnest(ids) with ordinality x(id,n) join private.crm_guests g on g.id=x.id
 cross join lateral(select private.crm_guest_projection(g,p_venue,false) p offset 0) pj
 left join private.crm_guest_seen(a,ids,p_venue) se on se.guest_id=g.id
 left join lateral(select l.qr_id from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=p_venue order by l.missing,l.updated_at desc,l.qr_id limit 1) vl on true
 left join private.crm_guest_qr_stats s on s.account_id=a and s.venue_id=p_venue and s.qr_id=vl.qr_id;
 select coalesce(jsonb_agg(title order by title),'[]') into groups from(select distinct l.source_data->>'groupTitle' title from private.crm_guest_links l join private.crm_guests g on g.id=l.guest_id where l.account_id=a and l.venue_id=p_venue and g.archived_at is null)q where title is not null;
 return jsonb_build_object('venueId',p_venue,'rows',rows,'total',total,'groups',groups,'today',today,'canManage',public.has_permission('crm.manage_guests') and can_details,'canDetails',can_details,'canConfigure',public.is_account_owner(a));
end $$;
revoke all on function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean) from public,anon,service_role;
grant execute on function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean) to authenticated;

-- 5. Очередь чтения гостей: ручное задание — вне очереди.
-- Ручное — задание, у которого есть автор (created_by: владелец нажал «Обновить базу»).
-- Нажатие, пока ждёт или идёт задание по расписанию, делает ручным его: второе задание на
-- заведение не заводится (crm_guest_jobs_live), а оставшиеся части идут вне очереди. Тело — из 292.
create or replace function public.crm_guest_request(p_venue uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);j uuid;begin
 if not public.is_account_owner(a) then raise exception 'Обновление гостей запускает владелец';end if;
 j:=private.crm_guest_enqueue(a,p_venue,auth.uid());
 update private.crm_guest_jobs set created_by=auth.uid(),updated_at=now() where id=j and created_by is null and state in('pending','running');
 if not exists(select 1 from public.audit_logs where account_id=a and venue_id=p_venue and action_code='crm.guest.read_requested' and details->>'jobId'=j::text) then
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details) values(a,p_venue,auth.uid(),'crm.guest.read_requested','venue',p_venue,jsonb_build_object('jobId',j));
 end if;return j;
end $$;

-- Задание, которое обработчик может взять сейчас (условие — то же, что у crm_guest_claim).
-- Ручное = есть автор (created_by). Внешний ключ автора — on delete set null (292): если
-- профиль владельца удалят, пока его задание ждёт, задание станет обычным и пойдёт в свою
-- полосу. Крайний случай; отдельный признак manual понадобится, только если удаление
-- профилей станет частым.
create or replace function private.crm_guest_claimable(q private.crm_guest_jobs) returns boolean language sql stable set search_path='' as $$
 select(q.state='pending' or(q.state='running' and q.claimed_at<now()-interval '2 minutes')) and q.next_retry_at<=now()
  and exists(select 1 from public.venues v left join public.sales_settings s on s.venue_id=v.id
   where v.id=q.venue_id and v.account_id=q.account_id and v.archived_at is null and(s.provider_retry_at is null or s.provider_retry_at<=now()))
$$;
revoke all on function private.crm_guest_claimable(private.crm_guest_jobs) from public,anon,authenticated,service_role;

-- crm_guest_claim (тело — из 292): ручные задания — первыми; p_manual — только ручные
-- (ход вне ротации полос в route.ts).
drop function if exists public.crm_guest_claim();
create or replace function public.crm_guest_claim(p_manual boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.crm_guest_jobs;begin
 select q.* into j from private.crm_guest_jobs q
 where q.state in('pending','running') and private.crm_guest_claimable(q) and(not coalesce(p_manual,false) or q.created_by is not null)
 order by q.created_by is null,q.created_at,q.id for update of q skip locked limit 1;
 if not found then return null;end if;
 update private.crm_guest_jobs set state='running',lease=gen_random_uuid(),claimed_at=now(),attempts=attempts+1,updated_at=now() where id=j.id returning * into j;return to_jsonb(j);
end $$;
revoke all on function public.crm_guest_claim(boolean) from public,anon,authenticated;
grant execute on function public.crm_guest_claim(boolean) to service_role;

-- Есть ли ручное задание чтения гостей, которое можно взять сейчас: дешёвая проверка
-- перед выбором полосы обработчика. Только service_role.
create or replace function public.crm_guest_manual_pending() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.crm_guest_jobs q where q.state in('pending','running') and q.created_by is not null and private.crm_guest_claimable(q))
$$;
revoke all on function public.crm_guest_manual_pending() from public,anon,authenticated;
grant execute on function public.crm_guest_manual_pending() to service_role;

-- 6. Настройки гостей (тело — из 292): состояние последнего задания чтения.
-- job: {state, phase, cursor, error — как раньше;
--  queuedAt — когда поставлено; started — обработчик уже брал его;
--  read — сколько клиентов Quick Resto прочитано в проходе (фазы first — чтение, verify —
--   проверка; null в других фазах и после завершения);
--  total — сколько клиентов всего: при сохранении — в этом чтении, при чтении — в прошлом
--   сохранённом (null — неизвестно);
--  saving — сколько из total сохранено (фаза publish);
--  retryAt — задание ждёт повтора после сбоя;
--  pausedUntil — Quick Resto попросил подождать (429 в любой полосе подключения,
--   sales_settings.provider_retry_at): до этого времени задание не берётся (crm_guest_claimable);
--  finishedAt — когда закончилось (state done или error)}.
-- timezone — пояс заведения (время «В очереди с …» / «Готово …» показывается по нему).
-- qrStats — чтение статистики клиентов Quick Resto (полоса 11, идёт только при включённом
--  автообновлении): {dated — у скольких клиентов прочитана дата регистрации;
--  checksPhase — backfill (первый полный проход чеков идёт) | incremental (дочитывание) | null
--   (чеки ещё не читались); checksRead — строк накоплений прочитано в текущем проходе;
--  checksFullAt — когда закончился первый полный проход}.
-- Читаются только нужные колонки: payload задания (весь ответ Quick Resto) не
-- разворачивается, кроме длины списка при сохранении. Длины jsonb_array_length (снимок
-- клиентов и список сохранения, несколько МБ) читаются целиком при каждом опросе раз в 10 с —
-- десятки мс; хранить число отдельно — при следующей правке crm_guest_publish (467).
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

-- 6а. Все даты гостя — рабочей датой заведения (решение владельца 01.12.2026: чек в 01:00
-- относится к вечеру накануне), как «Последний визит» списка и резервы.
-- Проекция карточки (тело — из 462): «С нами с» — рабочая дата заведения. Сортировка списка
-- по «С нами с» по-прежнему идёт по моменту (crm_guest_since).
create or replace function private.crm_guest_projection(g private.crm_guests,v uuid,detailed boolean) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('id',g.id,'revision',g.revision,'qrId',(select l.qr_id from private.crm_guest_links l where l.account_id=g.account_id and l.guest_id=g.id and l.venue_id=v order by l.missing,l.updated_at desc,l.qr_id limit 1),'legacyId',g.legacy_id,'archived',g.archived_at is not null,'createdAt',g.created_at,'updatedAt',g.updated_at,
  'since',(select private.crm_business_date(private.crm_guest_since(g),c.tz,c.day_start) from private.crm_hall_clock(v) c),
  'data',case when detailed then d else d-array['contacts','instagram','gender','sociability','personality','hobbies','work','alcohol','channels','benefits','mobility','note','logins','cars','boardGames','consoleGames'] end)
 from(select private.crm_guest_data(g,v)d)x
$$;

-- Карточка гостя (тело — из 467): даты источников и статистики Quick Resto — рабочей датой
-- заведения; lastVisitAt — «Последний визит» по правилу crm_guest_seen (то же значение, что
-- в строке списка: с сегодняшним визитом). lastVisitAt и чеки Quick Resto (число, первый и
-- последний) — не подробность: список показывает их всем, кто видит гостей (решение
-- владельца: визиты — факты, видны всем). Регистрация клиента в Quick Resto и источники —
-- только с правом на подробности.
create or replace function public.crm_guest_detail(p_venue uuid,p_id uuid,p_before bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);g private.crm_guests;rows jsonb;origins jsonb;qr jsonb;tz text;dsh integer;last_visit date;detailed boolean:=public.has_permission('crm.view_guest_details');begin
 select * into g from private.crm_guests where account_id=a and id=p_id;
 if not found then raise exception 'Гость недоступен';end if;
 if p_before is not null and p_before<=0 then raise exception 'Некорректная страница истории';end if;
 -- История гостя — по всем заведениям аккаунта.
 select coalesce(jsonb_agg(case when detailed then to_jsonb(h) else to_jsonb(h)-array['before_data','after_data','reason'] end order by h.id desc),'[]') into rows from(select id,action,revision,before_data,after_data,actor_name,reason,created_at from private.crm_guest_history where guest_id=g.id and account_id=a and(p_before is null or id<p_before) order by id desc limit 21)h;
 select s.last_visit into last_visit from private.crm_guest_seen(a,array[g.id],p_venue) s;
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
 return private.crm_guest_projection(g,p_venue,detailed)||jsonb_build_object('history',rows,'canManage',public.has_permission('crm.manage_guests') and detailed,'canDetails',detailed,'lastVisitAt',last_visit,'qrStats',qr)
  ||case when detailed then jsonb_build_object('origins',origins,'notionPrefs',private.crm_guest_notion_prefs(a,g.id)) else '{}'::jsonb end;
end $$;

-- 6б. Клиент Quick Resto без чеков (тело — из 467): чек, сохранённый хоть раз (ever_checked),
-- даже если его потом отменили, — клиент наш гость. Одно правило «был ли гость у нас» для
-- сохранения чтения (не пропускать такого клиента), «нового гостя» (crm_guest_seen) и
-- очистки (crm_guest_qr_cleanup_ids, 467: ever_checked запрещает удаление).
-- Комментарий 467 остаётся в силе: строки статистики нет — чеков нет; свежесть прохода не
-- проверяется (устаревшие накопления запрещают только удаление).
create or replace function private.crm_guest_qr_no_checks(v uuid,q bigint) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from private.crm_guest_qr_accrual_reads r where r.venue_id=v and r.full_read_at is not null)
  and not exists(select 1 from private.crm_guest_qr_stats s where s.venue_id=v and s.qr_id=q and(s.checks>0 or s.ever_checked))
$$;

-- 6в. Объединение (тело — из 462, последняя версия в main): дополнительно переносит отметки
-- «Разные люди» (crm_guest_not_duplicates, 465) второй карточки на оставляемую — иначе
-- пара «оставляемый — тот, с кем второй был „разными людьми“» снова появилась бы в
-- «Совпадениях телефона», а строка висела бы на архивной карточке. Остальное — без изменений.
create or replace function private.crm_guest_merge_core(a uuid,v uuid,p_keep uuid,p_drop uuid,p_actor uuid,p_reason text) returns void language plpgsql set search_path='' as $$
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
end $$;
revoke all on function private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

-- 7. Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего; create or replace
-- сохраняет прежние права — проверяем, что они такие, как задумано.
do $$declare f text;o oid;begin
 foreach f in array array['public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean)','public.crm_guest_request(uuid)','public.crm_guest_configuration(uuid)','public.crm_guest_visit_extras(uuid,uuid[],date)',
  'public.crm_guest_detail(uuid,uuid,bigint)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['public.crm_guest_claim(boolean)','public.crm_guest_manual_pending()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_notion_ts(text)','private.crm_notion_last_visit(jsonb)','private.crm_guest_origin_last_visit()','private.crm_guest_seen(uuid,uuid[],uuid,date)',
 'private.crm_guest_stats_many(uuid,uuid[])','private.crm_guest_claimable(private.crm_guest_jobs)','private.crm_guest_projection(private.crm_guests,uuid,boolean)',
 'private.crm_guest_qr_no_checks(uuid,bigint)','private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
 if to_regprocedure('public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean)') is not null or to_regprocedure('public.crm_guest_claim()') is not null then
  raise exception 'Прежняя версия функции гостей осталась';
 end if;
 -- Владельцы вызывающих функций. «Резервы» (crm_hall_day), поиск гостя (crm_guest_search),
 -- мини-карточка, карточка, список, очередь чтения и объединение теперь зовут новые
 -- внутренние функции и читают таблицы, закрытые от всех (467, 475). SECURITY DEFINER-функция
 -- делает это с правами своего владельца: если он не суперпользователь и прав нет, экран
 -- упадёт с «permission denied» уже после наката (прецедент — 456). На проде все вызывающие —
 -- supabase_admin (снято 01.12.2026), проверка ничего не находит. Иначе — сначала
 -- alter function … owner to supabase_admin для вызывающей, затем накат заново.
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner
   join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname in('public','private') and p.proname in('crm_hall_day','crm_guest_search','crm_guest_visit_extras','crm_guest_detail',
    'crm_guest_notion_pref_remove','crm_guest_stats_many','crm_guest_list','crm_guest_projection','crm_guest_since','crm_guest_merge','crm_guest_merge_core',
    'crm_guest_configuration','crm_guest_request','crm_guest_claim','crm_guest_manual_pending') loop
  if not has_function_privilege(o,'private.crm_guest_seen(uuid,uuid[],uuid,date)','execute')
   or not has_function_privilege(o,'private.crm_notion_last_visit(jsonb)','execute')
   or not has_function_privilege(o,'private.crm_notion_ts(text)','execute')
   or not has_function_privilege(o,'private.crm_guest_claimable(private.crm_guest_jobs)','execute')
   or not has_table_privilege(o,'private.crm_guest_qr_stats','select')
   or not has_table_privilege(o,'private.crm_guest_qr_checks','select')
   or not has_table_privilege(o,'private.crm_guest_origins','select')
   or not has_table_privilege(o,'private.crm_guest_not_duplicates','select')
   or not has_table_privilege(o,'private.crm_guest_not_duplicates','insert')
   or not has_table_privilege(o,'private.crm_guest_not_duplicates','delete')
   or not has_table_privilege(o,'public.sales_settings','select')
   or not has_function_privilege(o,'private.crm_hall_clock(uuid)','execute')
   or not has_function_privilege(o,'private.crm_business_date(timestamptz,text,integer)','execute') then
   raise exception 'Владелец % функций гостей не может вызвать правило последнего визита — сначала alter function … owner to supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
