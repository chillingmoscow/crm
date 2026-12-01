begin;
-- Гости: правки по ревью владельца (01.12.2026).
-- Накат на прод: от supabase_admin (владелец пересоздаваемых функций гостей), подачей
-- через stdin без psql -1 — у миграции свои begin/commit. Порядок с приложением любой:
-- прежние вызовы crm_guest_list (9 параметров) и crm_guest_claim() попадают в новые
-- функции — у новых параметров есть значения по умолчанию.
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

-- 1. «Последний визит» из Notion. Свойство страницы — строка ISO с поясом
-- («2025-11-25T23:14:00.000+00:00») или дата без времени («2024-02-20»). Считается при
-- записи источника (триггер), а не при каждом чтении списка: страниц тысячи, а значение
-- меняется только с переносом из Notion.
create function private.crm_notion_ts(t text) returns timestamptz language plpgsql stable set search_path='' as $$
declare r timestamptz;begin
 if t is null then return null;end if;
 t:=trim(t);
 begin
  if t~'^\d{4}-\d{2}-\d{2}$' then
   -- Дата без времени — полдень UTC: в любом поясе заведения это тот же календарный день.
   r:=(t::date+time '12:00') at time zone 'UTC';
  elsif t~'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}(:?\d{2})?)$' then
   r:=t::timestamptz;
  else return null;end if;
 exception when others then return null;
 end;
 -- Дата вне 2000 … завтра — не визит.
 if r<'2000-01-01T00:00:00Z' or r>now()+interval '1 day' then return null;end if;
 return r;
end $$;
revoke all on function private.crm_notion_ts(text) from public,anon,authenticated,service_role;

-- Самый поздний «Последний визит» страницы Notion и её дублей (data.fields, data.duplicates[].fields).
create function private.crm_notion_last_visit(d jsonb) returns timestamptz language sql stable set search_path='' as $$
 select max(private.crm_notion_ts(p.f->>'Последний визит')) from(
  select d->'fields' f
  union all select x->'fields' from jsonb_array_elements(case when jsonb_typeof(d->'duplicates')='array' then d->'duplicates' else '[]'::jsonb end)x
 )p where jsonb_typeof(p.f)='object' and jsonb_typeof(p.f->'Последний визит')='string'
$$;
revoke all on function private.crm_notion_last_visit(jsonb) from public,anon,authenticated,service_role;

alter table private.crm_guest_origins add column last_visit_at timestamptz;
update private.crm_guest_origins set last_visit_at=private.crm_notion_last_visit(data) where source='notion';
create function private.crm_guest_origin_last_visit() returns trigger language plpgsql set search_path='' as $$
begin
 new.last_visit_at:=case when new.source='notion' then private.crm_notion_last_visit(new.data) end;
 return new;
end $$;
revoke all on function private.crm_guest_origin_last_visit() from public,anon,authenticated,service_role;
create trigger crm_guest_origin_last_visit before insert or update of data,source on private.crm_guest_origins
 for each row execute function private.crm_guest_origin_last_visit();

-- 2. Когда гость был у нас — по трём источникам, набором (список гостей, поиск, «Резервы»).
-- Строка на каждый id из p_guests (без повторов и null): visit_date — последний наш визит
-- (рабочая дата резерва seated/finished, кроме voided), check_at — последний чек Quick
-- Resto по всем связям гостя, notion_at — самый поздний «Последний визит» Notion.
-- last_visit — «Последний визит» гостя: самая поздняя из трёх, рабочей датой заведения
-- p_venue (пояс и начало дня — crm_hall_clock: чек в 01:30 относится к вечеру накануне, как
-- резерв); без заведения — null.
-- is_new — ничего из этого нет и ни у одной связи Quick Resto не было чека (ever_checked:
-- однажды сохранённая операция APPROVED, даже отменённая потом).
-- Одна функция на весь набор: правило в одном месте, а вызов на каждого гостя (SQL-функция
-- с search_path не встраивается) стоил бы ~20 мкс на строку.
-- Индексы: reservations_guest, crm_guest_links_guest + PK crm_guest_qr_stats,
-- crm_guest_origins_guest — без подзапроса на каждого гостя.
create function private.crm_guest_seen(p_account uuid,p_guests uuid[],p_venue uuid default null) returns table(guest_id uuid,visit_date date,check_at timestamptz,notion_at timestamptz,last_visit date,is_new boolean) language sql stable set search_path='' as $$
 select g.id,r.d,q.t,o.t,
  case when c.tz is not null then greatest(r.d,private.crm_business_date(q.t,c.tz,c.day_start),private.crm_business_date(o.t,c.tz,c.day_start)) end,
  r.d is null and q.t is null and not coalesce(q.checked,false) and o.t is null
 from(select distinct x.id from unnest(p_guests)x(id) where x.id is not null)g
 left join private.crm_hall_clock(p_venue) c on p_venue is not null
 left join(select r.guest_id,max(r.business_date)d from public.reservations r
   where r.account_id=p_account and r.guest_id=any(p_guests) and r.state in('seated','finished') and not r.voided group by r.guest_id)r on r.guest_id=g.id
 left join(select l.guest_id,max(s.last_check_at)t,bool_or(s.ever_checked or s.checks>0)checked from private.crm_guest_links l
   join private.crm_guest_qr_stats s on s.account_id=l.account_id and s.venue_id=l.venue_id and s.qr_id=l.qr_id
   where l.account_id=p_account and l.guest_id=any(p_guests) group by l.guest_id)q on q.guest_id=g.id
 left join(select o.guest_id,max(o.last_visit_at)t from private.crm_guest_origins o
   where o.account_id=p_account and o.guest_id=any(p_guests) and o.last_visit_at is not null group by o.guest_id)o on o.guest_id=g.id
$$;
revoke all on function private.crm_guest_seen(uuid,uuid[],uuid) from public,anon,authenticated,service_role;

-- 3. Статистика гостя по резервам (тело — из 432) + isNew по правилу crm_guest_seen.
-- Строка теперь на каждого гостя из p_guests: гость без резервов, но с чеками Quick Resto —
-- не новый. visits / lastVisit — по-прежнему только наши резервы.
create or replace function private.crm_guest_stats_many(p_account uuid,p_guests uuid[]) returns table(guest_id uuid,stats jsonb) language sql stable set search_path='' as $$
 select g.id,jsonb_build_object(
  'visits',coalesce(r.visits,0),'late',coalesce(r.late,0),'avgLate',coalesce(r.avg_late,0),
  'noshow',coalesce(r.noshow,0),'cancel',coalesce(r.cancel,0),'lastVisit',r.last_visit,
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
 left join private.crm_guest_seen(p_account,p_guests)s on s.guest_id=g.id
$$;

-- 4. Список гостей (тело — из 459). Новые параметры — с умолчанием: прежний вызов
-- (9 параметров) попадает сюда же. Строка — прежняя проекция без контактов и анкеты и:
-- phone — первый номер гостя «+7XXXXXXXXXX» (только с правом на подробности),
-- checks — чеки клиента Quick Resto связи этого заведения (null — связи нет или
-- накопления ещё не прочитаны целиком, как qrStats карточки), lastVisitAt — рабочая
-- дата последнего визита (crm_guest_seen), isNew, regular.
-- Последний визит и чеки всех гостей считаются, только когда по ним сортируют или
-- фильтруют; иначе — только для строк страницы.
drop function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean);
create function public.crm_guest_list(p_venue uuid,p_search text default '',p_group text default '',p_birthday text default '',p_archived boolean default false,p_page integer default 0,p_size integer default 25,p_sort text default 'name',p_desc boolean default false,
 p_regular boolean default null,p_absent text default '',p_has_notes boolean default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;total bigint;groups jsonb;today date;tz text;day_start integer;qr_full boolean;ids uuid[];absent_days integer;need_seen boolean;
 can_details boolean:=public.has_permission('crm.view_guest_details');begin
 p_absent:=coalesce(p_absent,'');
 if length(p_search)>120 or length(p_group)>500 or p_birthday not in ('','today','upcoming') or p_page not between 0 and 100000 or p_size not in (25,50,100)
  or p_sort not in ('name','birthday','group','updated','since','lastVisit','checks') or p_absent not in ('','30','60','90','never') then raise exception 'Проверьте фильтры гостей';end if;
 -- Заметки сотрудников видны только с правом на подробности — и фильтр по ним тоже.
 if p_has_notes is not null and not can_details then raise exception 'Фильтр по заметкам доступен с правом на подробности гостей';end if;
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
    and (p_regular is null or coalesce((c.data->>'regular')::boolean,false)=p_regular)
    and (p_has_notes is null or (exists(select 1 from noted where noted.guest_id=c.id) or coalesce(trim(c.data->>'note'),'')<>'')=p_has_notes)
    and (p_absent='' or (p_absent='never' and se.is_new) or (absent_days is not null and se.last_visit<today-absent_days))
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
   'isNew',coalesce(se.is_new,true),
   'regular',coalesce((pj.p->'data'->>'regular')::boolean,false)) order by x.n),'[]') into rows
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
-- Нажатие, пока ждёт задание по расписанию, делает ручным его: второе задание на
-- заведение не заводится (crm_guest_jobs_live). Тело — из 292.
create or replace function public.crm_guest_request(p_venue uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);j uuid;begin
 if not public.is_account_owner(a) then raise exception 'Обновление гостей запускает владелец';end if;
 j:=private.crm_guest_enqueue(a,p_venue,auth.uid());
 update private.crm_guest_jobs set created_by=auth.uid(),updated_at=now() where id=j and created_by is null and state='pending';
 if not exists(select 1 from public.audit_logs where account_id=a and venue_id=p_venue and action_code='crm.guest.read_requested' and details->>'jobId'=j::text) then
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details) values(a,p_venue,auth.uid(),'crm.guest.read_requested','venue',p_venue,jsonb_build_object('jobId',j));
 end if;return j;
end $$;

-- Задание, которое обработчик может взять сейчас (условие — то же, что у crm_guest_claim).
create function private.crm_guest_claimable(q private.crm_guest_jobs) returns boolean language sql stable set search_path='' as $$
 select(q.state='pending' or(q.state='running' and q.claimed_at<now()-interval '2 minutes')) and q.next_retry_at<=now()
  and exists(select 1 from public.venues v left join public.sales_settings s on s.venue_id=v.id
   where v.id=q.venue_id and v.account_id=q.account_id and v.archived_at is null and(s.provider_retry_at is null or s.provider_retry_at<=now()))
$$;
revoke all on function private.crm_guest_claimable(private.crm_guest_jobs) from public,anon,authenticated,service_role;

-- crm_guest_claim (тело — из 292): ручные задания — первыми; p_manual — только ручные
-- (ход вне ротации полос в route.ts).
drop function public.crm_guest_claim();
create function public.crm_guest_claim(p_manual boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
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
create function public.crm_guest_manual_pending() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.crm_guest_jobs q where q.state in('pending','running') and q.created_by is not null and private.crm_guest_claimable(q))
$$;
revoke all on function public.crm_guest_manual_pending() from public,anon,authenticated;
grant execute on function public.crm_guest_manual_pending() to service_role;

-- 6. Настройки гостей (тело — из 292): состояние последнего задания чтения.
-- job: {state, phase, cursor, error — как раньше;
--  manual — запустил владелец; queuedAt — когда поставлено; started — обработчик уже брал его;
--  read — сколько клиентов Quick Resto прочитано в проходе (фазы first — чтение, verify —
--   проверка; null в других фазах и после завершения);
--  total — сколько клиентов всего: при сохранении — в этом чтении, при чтении — в прошлом
--   сохранённом (null — неизвестно);
--  saving — сколько из total сохранено (фаза publish);
--  retryAt — задание ждёт повтора после сбоя;
--  finishedAt — когда закончилось (state done или error)}.
-- Читаются только нужные колонки: payload задания (весь ответ Quick Resto) не
-- разворачивается, кроме длины списка при сохранении.
create or replace function public.crm_guest_configuration(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);versions jsonb;src_groups jsonb;src_checked timestamptz;src_rows integer;
 j_id uuid;j_state text;j_phase text;j_cursor integer;j_error text;j_created timestamptz;j_updated timestamptz;j_manual boolean;j_started boolean;j_retry timestamptz;j_total integer;live boolean;begin
 if not public.is_account_owner(a) then raise exception 'Правила гостей изменяет владелец';end if;
 select coalesce(jsonb_agg(to_jsonb(r)order by version desc),'[]') into versions from(select id,version,config,reason,actor_name,created_at from private.crm_guest_rules where account_id=a and venue_id=p_venue order by version desc limit 1000)r;
 if jsonb_array_length(versions)>=1000 then raise exception 'Не удалось подтвердить полную историю правил';end if;
 select s.groups,s.checked_at,jsonb_array_length(s.facts) into src_groups,src_checked,src_rows from private.crm_guest_sources s where s.account_id=a and s.venue_id=p_venue;
 select q.id,q.state,q.phase,q.cursor,q.last_error,q.created_at,q.updated_at,q.created_by is not null,q.attempts>0,q.next_retry_at,
   case when q.phase='publish' and q.state in('pending','running') then jsonb_array_length(q.payload->'facts') end
  into j_id,j_state,j_phase,j_cursor,j_error,j_created,j_updated,j_manual,j_started,j_retry,j_total
  from private.crm_guest_jobs q where q.account_id=a and q.venue_id=p_venue order by q.created_at desc,q.id desc limit 1;
 live:=j_state in('pending','running');
 return jsonb_build_object('venueId',p_venue,'versions',versions,'groups',coalesce(src_groups,'[]'),'checkedAt',src_checked,'rows',coalesce(src_rows,0),
  'job',case when j_id is null then null else jsonb_build_object('state',j_state,'phase',j_phase,'cursor',j_cursor,'error',j_error,
   'manual',j_manual,'queuedAt',j_created,'started',j_started,
   'read',case when live and j_phase in('first','verify') then j_cursor end,
   'total',case when not live then null when j_phase='publish' then j_total else nullif(src_rows,0) end,
   'saving',case when live and j_phase='publish' then j_cursor end,
   'retryAt',case when j_state='pending' and j_retry>now() then j_retry end,
   'finishedAt',case when j_state in('done','error') then j_updated end) end);
end $$;

-- 7. Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего; create or replace
-- сохраняет прежние права — проверяем, что они такие, как задумано.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean)','public.crm_guest_request(uuid)','public.crm_guest_configuration(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['public.crm_guest_claim(boolean)','public.crm_guest_manual_pending()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_notion_ts(text)','private.crm_notion_last_visit(jsonb)','private.crm_guest_origin_last_visit()','private.crm_guest_seen(uuid,uuid[],uuid)',
 'private.crm_guest_stats_many(uuid,uuid[])','private.crm_guest_claimable(private.crm_guest_jobs)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
 if to_regprocedure('public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean)') is not null or to_regprocedure('public.crm_guest_claim()') is not null then
  raise exception 'Прежняя версия функции гостей осталась';
 end if;
end $$;
notify pgrst,'reload schema';
commit;
