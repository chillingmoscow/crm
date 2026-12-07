begin;
-- Только функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости: вкладки по статусам вместо «Кого вернуть» — база (миграция 507).
-- Спека: docs/superpowers/specs/2026-12-07-guest-status-tabs-design.md.
--
-- Номер: в origin/main последняя — 506 (номер сменён с 506 перед мержем). Перепроверить прямо
-- перед мержем (второй из одинаковых номеров перенумеровывается).
-- crm_guest_list: тело — из 481 (последняя версия в main; в открытых PR функцию никто не
-- трогает — перепроверить `git grep -l "function public.crm_guest_list(" origin/<ветка>`).
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 1. От supabase_admin — владельца функций гостей. У файла свои begin/commit — подавать
--    через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 507_crm_guest_status_tabs.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('507','crm_guest_status_tabs');
-- 3. Порядок: сначала миграция, потом приложение. Прежнее приложение с новой базой работает:
--    сигнатура crm_guest_list та же, новые значения (p_status '{none}', p_sort attention /
--    visits) и новые ключи строки оно не шлёт и не читает; функции «Кого вернуть» (500)
--    остаются до следующей миграции гостей. Повторный накат безопасен: только create or replace.
--
-- Что делает:
-- * private.crm_guest_quiet — «тихий» гость: «Не беспокоить» (на гостя аккаунта) или контакт
--   в этом заведении, срок скрытия которого ещё идёт, — то же правило, что
--   crm_guest_win_back_pool (500): контакт в рабочий день D — по D + contactSnoozeDays
--   включительно и пока последний визит (метрики заведения) не позже D. Плюс последний
--   контакт гостя в заведении (момент, рабочая дата, канал, итог) и «Не беспокоить».
-- * public.crm_guest_list (тело — из 481, сигнатура та же):
--   - p_status '{none}' — вкладка «Без визитов»: живые гости без статуса в заведении (нет
--     строки метрик или статус не определён). Только одна, не вместе со статусами — иначе
--     «Проверьте фильтры гостей».
--   - p_sort attention — «по вниманию» (по умолчанию на вкладке статуса и «Без визитов»):
--     сначала не «тихие» (только с crm.view_guest_details — без него «тихих» нет: пометка
--     выдавала бы контакт и «Не беспокоить»); затем cooling — визиты за год, средний чек за
--     год (по убыванию); active, slowing — визиты за год; none — имя; остальные — последний
--     визит, свежие сверху; ничья — имя, id. Без одного статуса в p_status — по имени.
--     p_desc не действует.
--   - p_sort visits — всего визитов в заведении (p_desc), ничья — имя, id.
--   - p_sort avgCheck — средний чек за год в заведении (p_desc, без чека — в конце), ничья —
--     имя, id.
--   - Строка: visitsTotal, visits12m (0 без визитов), intervalDays, avgCheck12m, brief — всем,
--     кто видит список; quiet, lastContact {at, date, channel, outcome} и dnd — только с
--     crm.view_guest_details (без него quiet = false, остальное null). Даты — рабочие даты
--     заведения.
--   Метрики объединённой карточки (строка живёт до пересчёта) не используются нигде: у неё
--   0 визитов и нет статуса, как у гостя без визитов (вкладка «Без визитов» в архиве).
--   Метрики и «тихих» для сортировки список читает только при attention / visits / avgCheck; на страницу
--   (до 100 строк) — всегда, одним вызовом на страницу.
-- * public.crm_guest_status_counts — числа вкладок: all (живые гости, как список без поиска и
--   фильтров), none и восемь статусов заведения; сумма статусов и none = all. Доступ — как у
--   списка (crm_guest_scope).
-- * Функции «Кого вернуть» (500) — без вызовов, комментарий; удалить следующей миграцией гостей.

-- 1. «Тихий» гость и последний контакт в заведении — одно правило для порядка и строки.
create or replace function private.crm_guest_quiet(p_account uuid,p_venue uuid,p_guests uuid[])
returns table(guest_id uuid,quiet boolean,dnd boolean,contact_at timestamptz,contact_date date,contact_channel text,contact_outcome text)
language sql stable set search_path='' as $$
 with k as(
  select c.tz,c.day_start,private.crm_business_date(now(),c.tz,c.day_start) today,
   (private.crm_guest_status_rules(p_venue)->>'contactSnoozeDays')::integer snooze
  from private.crm_hall_clock(p_venue) c
 )
 select x.id,
  d.guest_id is not null or coalesce(k.today<=lc.cd+k.snooze and(m.last_visit is null or m.last_visit<=lc.cd),false),
  d.guest_id is not null,lc.created_at,lc.cd,lc.channel,lc.outcome
 from k cross join(select distinct u.id from unnest(p_guests) u(id) where u.id is not null) x
 left join private.crm_guest_dnd d on d.account_id=p_account and d.guest_id=x.id
 -- Метрики объединённой карточки не используются нигде (как у гостя без визитов).
 left join private.crm_guest_metrics m on m.venue_id=p_venue and m.guest_id=x.id and m.account_id=p_account
  and exists(select 1 from private.crm_guests h where h.account_id=p_account and h.id=x.id and h.merged_into is null)
 left join lateral(select c.created_at,c.channel,c.outcome,private.crm_business_date(c.created_at,k.tz,k.day_start) cd from private.crm_guest_contacts c
   where c.account_id=p_account and c.venue_id=p_venue and c.guest_id=x.id order by c.created_at desc,c.id limit 1)lc on true
$$;
revoke all on function private.crm_guest_quiet(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;

-- 2. Список гостей (тело — из 481) + вкладка «Без визитов», сортировки attention и visits,
-- новые поля строки (см. шапку).
create or replace function public.crm_guest_list(p_venue uuid,p_search text default '',p_group text default '',p_birthday text default '',p_archived boolean default false,p_page integer default 0,p_size integer default 25,p_sort text default 'name',p_desc boolean default false,
 p_regular boolean default null,p_absent text default '',p_has_notes boolean default null,p_status text[] default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);rows jsonb;total bigint;groups jsonb;today date;tz text;day_start integer;qr_full boolean;ids uuid[];absent_days integer;need_seen boolean;
 can_details boolean:=public.has_permission('crm.view_guest_details');one_status text;no_visits boolean;need_metrics boolean;need_quiet boolean;snooze integer;begin
 p_absent:=coalesce(p_absent,'');
 if cardinality(p_status)=0 then p_status:=null;end if;
 if length(p_search)>120 or length(p_group)>500 or p_birthday not in ('','today','upcoming') or p_page not between 0 and 100000 or p_size not in (25,50,100)
  or p_sort not in ('name','birthday','group','updated','since','lastVisit','checks','attention','visits','avgCheck') or p_absent not in ('','30','60','90','never')
  or (p_status is not null and (array_position(p_status,null) is not null or not p_status<@array['new','not_returned','one_time','lost','cooling','returned','slowing','active','none']
   or ('none'=any(p_status) and cardinality(p_status)<>1))) then raise exception 'Проверьте фильтры гостей';end if;
 -- Вкладка: один статус или «Без визитов» ('{none}').
 one_status:=case when cardinality(p_status)=1 then p_status[1] end;
 no_visits:=coalesce(one_status='none',false);
 -- «По вниманию» без одной вкладки — по имени.
 if p_sort='attention' and one_status is null then p_sort:='name';p_desc:=false;end if;
 need_metrics:=p_sort in('attention','visits','avgCheck');
 -- «Тихие» вниз — только с правом на подробности: без него порядок выдавал бы контакт и
 -- «Не беспокоить» (в строке quiet тогда тоже false).
 need_quiet:=p_sort='attention' and can_details;
 -- Срок скрытия после контакта — для отбора недавних контактов в порядке «по вниманию».
 if need_quiet then snooze:=(private.crm_guest_status_rules(p_venue)->>'contactSnoozeDays')::integer;end if;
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
  -- объединённая карточка статуса не имеет, как в crm_guest_status_read. Для «Без визитов» —
  -- все гости со статусом: вкладка — те, кого здесь нет.
  select m.guest_id from private.crm_guest_metrics m join private.crm_guests g on g.account_id=m.account_id and g.id=m.guest_id and g.merged_into is null
  where m.account_id=a and m.venue_id=p_venue and p_status is not null and (m.status=any(p_status) or (no_visits and m.status is not null))
 ),met as(
  -- Метрики заведения — только для сортировок по ним; объединённая карточка метрик не имеет
  -- (как статуса в stat и crm_guest_status_read).
  select m.guest_id,m.visits_total m_visits_total,m.visits_12m m_visits_12m,m.avg_check_12m m_avg_check,m.last_visit m_last_visit
  from private.crm_guest_metrics m join private.crm_guests g on g.account_id=m.account_id and g.id=m.guest_id and g.merged_into is null
  where m.account_id=a and m.venue_id=p_venue and need_metrics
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
    and (p_status is null or exists(select 1 from stat where stat.guest_id=c.id)<>no_visits)
 ),selected as(select * from filtered where p_birthday='' or(p_birthday='today' and next_birthday=today) or(p_birthday='upcoming' and next_birthday between today and today+14)
 ),quiet as(
  -- «Тихие» — только для порядка «по вниманию». Тихим может быть лишь гость с «Не беспокоить»
  -- или с контактом в этом заведении: правило считается одним вызовом для них, а не для всей
  -- вкладки (и selected не читается дважды — иначе он материализуется на каждой сортировке).
  -- Контакты — только недавние: тихим делает лишь контакт, срок скрытия которого идёт (рабочая
  -- дата контакта + snooze ≥ сегодня), то есть не старше snooze+1 суток; +1 сутки — запас на
  -- сдвиг рабочего дня и перевод часов. Само правило — в crm_guest_quiet.
  select q.guest_id,q.quiet q_quiet from private.crm_guest_quiet(a,p_venue,array(
    select d.guest_id from private.crm_guest_dnd d where d.account_id=a and need_quiet
    union select c.guest_id from private.crm_guest_contacts c where c.account_id=a and c.venue_id=p_venue and need_quiet
     and c.created_at>=now()-make_interval(days=>snooze+2))) q
  where need_quiet and q.quiet
 ),ordered as(
  select s.id,count(*)over() n,row_number()over(order by
   case when need_quiet then coalesce(q.q_quiet,false) end asc,
   case when p_sort='attention' and one_status in('cooling','active','slowing') then mt.m_visits_12m end desc nulls last,
   case when p_sort='attention' and one_status='cooling' then mt.m_avg_check end desc nulls last,
   case when p_sort='attention' and one_status in('new','not_returned','one_time','lost','returned') then mt.m_last_visit end desc nulls last,
   case when not p_desc and p_sort='visits' then coalesce(mt.m_visits_total,0) end asc,case when p_desc and p_sort='visits' then coalesce(mt.m_visits_total,0) end desc,
   case when not p_desc and p_sort='avgCheck' then mt.m_avg_check end asc nulls last,case when p_desc and p_sort='avgCheck' then mt.m_avg_check end desc nulls last,
   case when not p_desc and p_sort='name' then lower(s.data->>'name') end asc nulls last,case when p_desc and p_sort='name' then lower(s.data->>'name') end desc nulls last,
   case when not p_desc and p_sort='group' then lower(s.data->>'groupTitle') end asc nulls last,case when p_desc and p_sort='group' then lower(s.data->>'groupTitle') end desc nulls last,
   case when not p_desc and p_sort='birthday' then s.next_birthday end asc nulls last,case when p_desc and p_sort='birthday' then s.next_birthday end desc nulls last,
   case when not p_desc and p_sort='updated' then s.updated_at end asc nulls last,case when p_desc and p_sort='updated' then s.updated_at end desc nulls last,
   case when not p_desc and p_sort='since' then s.since end asc nulls last,case when p_desc and p_sort='since' then s.since end desc nulls last,
   case when not p_desc and p_sort='lastVisit' then s.last_visit end asc nulls last,case when p_desc and p_sort='lastVisit' then s.last_visit end desc nulls last,
   case when not p_desc and p_sort='checks' then s.checks end asc nulls last,case when p_desc and p_sort='checks' then s.checks end desc nulls last,
   case when p_sort in('lastVisit','checks','attention','visits','avgCheck') then lower(s.data->>'name') end,s.id) rn
  from selected s left join met mt on mt.guest_id=s.id left join quiet q on q.guest_id=s.id
 )select coalesce(max(o.n),0),coalesce(array_agg(o.id order by o.rn)filter(where o.rn>p_page*p_size and o.rn<=(p_page+1)*p_size),'{}') into total,ids from ordered o;
 -- Строки страницы.
 select coalesce(jsonb_agg(pj.p||jsonb_build_object(
   'phone',case when can_details then '+7'||coalesce(g.phone_key,private.crm_guest_phone_of(g.id)) end,
   'checks',case when vl.qr_id is not null and qr_full then coalesce(s.checks,0) end,
   'lastVisitAt',se.last_visit,
   'regular',case when jsonb_typeof(pj.p->'data'->'regular')='boolean' then (pj.p->'data'->>'regular')::boolean else false end,
   'status',st.status,'statusSince',st.status_since,
   'visitsTotal',coalesce(mt.visits_total,0),'visits12m',coalesce(mt.visits_12m,0),'intervalDays',st.interval_days,'avgCheck12m',mt.avg_check_12m,'brief',st.brief,
   'quiet',can_details and coalesce(q.quiet,false),
   'lastContact',case when can_details and q.contact_at is not null then jsonb_build_object('at',q.contact_at,'date',q.contact_date,'channel',q.contact_channel,'outcome',q.contact_outcome) end,
   'dnd',case when can_details then coalesce(q.dnd,false) end) order by x.n),'[]') into rows
 from unnest(ids) with ordinality x(id,n) join private.crm_guests g on g.id=x.id
 cross join lateral(select private.crm_guest_projection(g,p_venue,false) p offset 0) pj
 left join private.crm_guest_seen(a,ids,p_venue) se on se.guest_id=g.id
 left join private.crm_guest_status_read(p_venue,ids) st on st.guest_id=g.id
 left join private.crm_guest_metrics mt on mt.venue_id=p_venue and mt.guest_id=g.id and mt.account_id=a and g.merged_into is null
 -- Без права на подробности «тихий», контакт и «Не беспокоить» не нужны — не читаются.
 left join private.crm_guest_quiet(a,p_venue,case when can_details then ids else '{}'::uuid[] end) q on q.guest_id=g.id
 left join lateral(select l.qr_id from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=p_venue order by l.missing,l.updated_at desc,l.qr_id limit 1) vl on true
 left join private.crm_guest_qr_stats s on s.account_id=a and s.venue_id=p_venue and s.qr_id=vl.qr_id;
 select coalesce(jsonb_agg(title order by title),'[]') into groups from(select distinct l.source_data->>'groupTitle' title from private.crm_guest_links l join private.crm_guests g on g.id=l.guest_id where l.account_id=a and l.venue_id=p_venue and g.archived_at is null)q where title is not null;
 return jsonb_build_object('venueId',p_venue,'rows',rows,'total',total,'groups',groups,'today',today,'canManage',public.has_permission('crm.manage_guests') and can_details,'canDetails',can_details,'canConfigure',public.is_account_owner(a));
end $$;
revoke all on function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[]) from public,anon,service_role;
grant execute on function public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[]) to authenticated;

-- 3. Числа вкладок: живая база (как список без поиска и фильтров), статусы заведения и «Без
-- визитов». Сумма статусов и none = all по построению. `rules` — действующие пороги статусов
-- заведения (с подставленными значениями по умолчанию) для пояснений под вкладками.
create or replace function public.crm_guest_status_counts(p_venue uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);r jsonb;begin
 select jsonb_build_object('all',count(*),'none',count(*)filter(where m.status is null),
   'new',count(*)filter(where m.status='new'),'active',count(*)filter(where m.status='active'),
   'returned',count(*)filter(where m.status='returned'),'slowing',count(*)filter(where m.status='slowing'),
   'cooling',count(*)filter(where m.status='cooling'),'not_returned',count(*)filter(where m.status='not_returned'),
   'lost',count(*)filter(where m.status='lost'),'one_time',count(*)filter(where m.status='one_time'),
   'rules',private.crm_guest_status_rules(p_venue)) into r
 from private.crm_guests g
 left join private.crm_guest_metrics m on m.venue_id=p_venue and m.guest_id=g.id and m.account_id=a and g.merged_into is null
 where g.account_id=a and g.archived_at is null;
 return r;
end $$;
revoke all on function public.crm_guest_status_counts(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_status_counts(uuid) to authenticated;

-- 4. «Кого вернуть» (500) — без вызовов: выкаченное до 507 приложение зовёт их до выкатки нового.
comment on function public.crm_guest_win_back(uuid,text,integer,integer) is 'Без вызовов с 507 (вкладки гостей): удалить следующей миграцией гостей.';
comment on function public.crm_guest_win_back_count(uuid) is 'Без вызовов с 507 (вкладки гостей): удалить следующей миграцией гостей.';
comment on function private.crm_guest_win_back_pool(uuid,uuid) is 'Без вызовов с 507 (вкладки гостей): удалить следующей миграцией гостей. Правило «тихого» гостя — private.crm_guest_quiet.';

-- 5. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего;
-- create or replace сохраняет прежние права — проверяем, что они такие, как задумано.
do $$declare f text;o oid;begin
 foreach f in array array['public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[])','public.crm_guest_status_counts(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на функцию вкладок гостей не применились: %',f;end if;
 end loop;
 if has_function_privilege('anon','private.crm_guest_quiet(uuid,uuid,uuid[])','execute') or has_function_privilege('authenticated','private.crm_guest_quiet(uuid,uuid,uuid[])','execute')
  or has_function_privilege('service_role','private.crm_guest_quiet(uuid,uuid,uuid[])','execute') then
  raise exception 'Внутренняя функция вкладок гостей доступна снаружи: private.crm_guest_quiet';end if;
 -- Владельцы функций читают метрики, контакты и «Не беспокоить». Иначе список упадёт с
 -- «permission denied» уже после наката — накатывать от supabase_admin.
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname in('public','private') and p.proname in('crm_guest_list','crm_guest_status_counts','crm_guest_quiet') loop
  if not has_table_privilege(o,'private.crm_guest_metrics','select') or not has_table_privilege(o,'private.crm_guest_contacts','select')
   or not has_table_privilege(o,'private.crm_guest_dnd','select') or not has_table_privilege(o,'private.crm_guests','select')
   or not has_function_privilege(o,'private.crm_guest_quiet(uuid,uuid,uuid[])','execute')
   or not has_function_privilege(o,'private.crm_guest_status_read(uuid,uuid[])','execute')
   or not has_function_privilege(o,'private.crm_guest_status_rules(uuid)','execute')
   or not has_function_privilege(o,'private.crm_hall_clock(uuid)','execute') then
   raise exception 'Владелец % функций вкладок гостей не читает метрики или контакты — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
