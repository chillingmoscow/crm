begin;
-- Новые таблицы и функции; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости, этап 2, часть 4: «Кого вернуть» — база (миграция 500).
--
-- Номер: проверен по origin/main 397d3db4 — последняя там 499 (497_reservation_delete_reason,
-- 498_guest_fav_tables_one_rule, 499_hall_shared_tables), открытый PR #877 занимает 503.
-- Перепроверить прямо перед мержем.
--
-- Накат на прод (SSH, см. memory self_hosted_supabase / prod_migration_drift_122):
-- 1. От supabase_admin — владельца функций гостей. У файла свои begin/commit — подавать
--    через stdin БЕЗ psql -1:
--      docker exec -i <db> psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < 500_crm_guest_win_back.sql
-- 2. Затем строка в реестр:
--      insert into supabase_migrations.schema_migrations(version,name) values('500','crm_guest_win_back');
-- 3. Порядок: сначала миграция, потом приложение. Прежнее приложение с новой базой работает:
--    новые ключи ответов (dnd в карточке, contactSnoozeDays в statusRules) оно не читает, а
--    сохранение правил без contactSnoozeDays оставляет значение по умолчанию.
--    Повторный накат безопасен: таблицы и индексы — if not exists, функции — create or replace.
--
-- Что делает:
-- * private.crm_guest_contacts — «Связались»: гость, заведение, канал (call, telegram,
--   whatsapp, other), итог одной строкой (до 300 знаков), автор, время, ключ запроса.
--   По ней считается скрытие из списка и «Связывались 12.11: звонок, …» (решение R2).
--   Контакт — заведения: скрытие и «связывались» — в списке того заведения, где связались
--   (статусы тоже по заведению).
-- * private.crm_guest_dnd — «Не беспокоить»: на гостя аккаунта (гость один на сеть, 431),
--   гость с отметкой не попадает ни в одну вкладку ни в одном заведении.
-- * private.crm_guest_contact_requests — ключи запросов команды (правило выкатки: повтор с
--   тем же ключом — прежний ответ; поправленный ввод у «Связались» — та же запись с
--   repeated: true и записанными значениями).
-- * Порог скрытия — ключ contactSnoozeDays правил статусов (481; по умолчанию 14, 1–90,
--   целое, решение R3). Скрыт гость, с которым связались, в рабочий день контакта и ещё
--   contactSnoozeDays рабочих дней со следующего (контакт D, срок 14 — скрыт по D+14
--   включительно, виден с начала рабочего дня D+15), И пока его последний визит (метрики
--   заведения) не позже рабочей даты контакта — что наступит раньше: срок или следующий
--   визит. Срок — по рабочим датам заведения (crm_business_date + crm_hall_clock), как все
--   даты гостя.
-- * public.crm_guest_win_back — today (рабочая дата заведения сейчас) и вкладки «Остывают» (cooling: визиты за 12 месяцев, затем
--   средний чек за год — по убыванию), «Не вернулись» (not_returned: последний визит,
--   недавние сначала), «Ходят реже» (slowing: визиты за 12 месяцев по убыванию), «Пропали»
--   (lost: последний визит не старше 180 дней, недавние сначала). Ничья — по id гостя.
--   Гость — живой (не объединён, не в архиве). «Последний визит» строки — из метрик
--   заведения (от него считается статус и вкладка), statusSince, brief — по правилу
--   crm_guest_status_read (481/489).
-- * public.crm_guest_win_back_count — число на вкладке «Остывают» (кнопка в списке гостей).
-- * public.crm_guest_contact_command — contacted | dnd_set | dnd_clear. «Связались» пишет
--   контакт, заметку гостя «Связались (звонок): итог» (как обычная заметка, автор — кто
--   нажал) и журнал; одна строка журнала на команду: crm.guest.contacted,
--   crm.guest.dnd_set, crm.guest.dnd_cleared.
-- * Объединение гостей: контакты и «Не беспокоить» второй карточки переходят к оставляемой
--   (триггер на merged_into — функции объединения не пересоздаются).
-- * crm_guest_detail (тело — из 481) + dnd (с правом на подробности, иначе null).
-- * crm_guest_save_rules (тело — из 481): смена одного contactSnoozeDays статусы не
--   пересчитывает (на статус он не влияет).
-- Доступ: список и команды — crm.view_guest_details (+ crm.view_guests, как у остальных
-- функций гостей, crm_guest_scope; оба права — в наборе станции, решение R1). Заведение —
-- активное.

-- 1. Таблицы.
create table if not exists private.crm_guest_contacts(
 account_id uuid not null,
 id uuid primary key default gen_random_uuid(),
 venue_id uuid not null,
 guest_id uuid not null,
 channel text not null check(channel in('call','telegram','whatsapp','other')),
 outcome text check(outcome is null or length(outcome) between 1 and 300),
 author_id uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(),
 request_id uuid not null unique,
 unique(account_id,id),
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade,
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
-- (account_id, venue_id, guest_id, created_at) — последний контакт гостя в заведении и FK на
-- заведение; (account_id, guest_id) — FK на гостя (каскад) и перенос при объединении.
create index if not exists crm_guest_contacts_last on private.crm_guest_contacts(account_id,venue_id,guest_id,created_at desc);
create index if not exists crm_guest_contacts_guest on private.crm_guest_contacts(account_id,guest_id);
create index if not exists crm_guest_contacts_author on private.crm_guest_contacts(author_id);
alter table private.crm_guest_contacts enable row level security;
revoke all on private.crm_guest_contacts from public,anon,authenticated,service_role;

create table if not exists private.crm_guest_dnd(
 account_id uuid not null,
 guest_id uuid not null,
 set_by uuid references auth.users(id) on delete set null,
 set_at timestamptz not null default now(),
 primary key(account_id,guest_id),
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index if not exists crm_guest_dnd_set_by on private.crm_guest_dnd(set_by);
alter table private.crm_guest_dnd enable row level security;
revoke all on private.crm_guest_dnd from public,anon,authenticated,service_role;

create table if not exists private.crm_guest_contact_requests(
 id uuid primary key,
 account_id uuid not null,
 venue_id uuid not null,
 guest_id uuid not null,
 actor_id uuid references auth.users(id) on delete set null,
 action text not null check(action in('contacted','dnd_set','dnd_clear')),
 input_hash text not null,
 result jsonb not null,
 created_at timestamptz not null default now(),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete cascade
);
create index if not exists crm_guest_contact_requests_venue on private.crm_guest_contact_requests(account_id,venue_id);
create index if not exists crm_guest_contact_requests_guest on private.crm_guest_contact_requests(account_id,guest_id);
create index if not exists crm_guest_contact_requests_actor on private.crm_guest_contact_requests(actor_id);
-- Старые ключи запросов аккаунта удаляет сама команда (created_at старше 30 дней): форма с
-- ключом живёт минуты, а не недели; индекс (account_id, created_at) делает проверку дешёвой
-- (обычно — ни одной строки). Чистка — только своего аккаунта: чужие ключи команда не трогает.
-- Глобальный индекс по created_at из ранней версии файла (локальные стенды) не нужен.
drop index if exists private.crm_guest_contact_requests_created;
create index if not exists crm_guest_contact_requests_account_created on private.crm_guest_contact_requests(account_id,created_at);
alter table private.crm_guest_contact_requests enable row level security;
revoke all on private.crm_guest_contact_requests from public,anon,authenticated,service_role;

-- 2. Пороги статусов (тело — из 481) + contactSnoozeDays: сколько дней гость, с которым
-- связались, не показывается в «Кого вернуть» (по умолчанию 14, 1–90, целое). Чтение
-- (crm_guest_status_rules) и проверка сохранения (crm_guest_save_rules) берут ключи отсюда.
create or replace function private.crm_guest_status_limits() returns table(k text,def numeric,lo numeric,hi numeric,whole boolean) language sql immutable set search_path='' as $$
 values
  ('coolingFactor',2::numeric,1::numeric,10::numeric,false),('coolingMinDays',14,1,730,true),
  ('lostFactor',4,1,10,false),('lostMinDays',90,1,730,true),
  ('newDays',30,1,730,true),('oneTimeDays',180,1,730,true),
  ('trendDays',90,1,730,true),('trendRatio',0.5,0.1,0.9,false),('trendMin',4,1,50,true),
  ('returnedDays',30,1,730,true),
  ('contactSnoozeDays',14,1,90,true)
$$;
revoke all on function private.crm_guest_status_limits() from public,anon,authenticated,service_role;

-- 3. Кто сейчас в «Кого вернуть» заведения: гости вкладок без «Не беспокоить» и без
-- недавнего контакта (см. шапку). Одно правило для списка и счётчика.
create or replace function private.crm_guest_win_back_pool(p_account uuid,p_venue uuid)
returns table(guest_id uuid,status text,last_visit date,visits_12m integer,avg_check_12m numeric,contact_at timestamptz,contact_channel text,contact_outcome text)
language sql stable set search_path='' as $$
 with k as(
  select c.tz,c.day_start,private.crm_business_date(now(),c.tz,c.day_start) today,
   (private.crm_guest_status_rules(p_venue)->>'contactSnoozeDays')::integer snooze
  from private.crm_hall_clock(p_venue) c
 )
 select m.guest_id,m.status,m.last_visit,m.visits_12m,m.avg_check_12m,lc.created_at,lc.channel,lc.outcome
 from k cross join private.crm_guest_metrics m
 join private.crm_guests g on g.account_id=m.account_id and g.id=m.guest_id and g.merged_into is null and g.archived_at is null
 left join lateral(select c.created_at,c.channel,c.outcome from private.crm_guest_contacts c
   where c.account_id=p_account and c.venue_id=p_venue and c.guest_id=m.guest_id order by c.created_at desc,c.id limit 1)lc on true
 where m.account_id=p_account and m.venue_id=p_venue and m.status in('cooling','not_returned','slowing','lost')
  and(m.status<>'lost' or m.last_visit>=k.today-180)
  and not exists(select 1 from private.crm_guest_dnd d where d.account_id=p_account and d.guest_id=m.guest_id)
  and not(lc.created_at is not null and k.today<=private.crm_business_date(lc.created_at,k.tz,k.day_start)+k.snooze
   and(m.last_visit is null or m.last_visit<=private.crm_business_date(lc.created_at,k.tz,k.day_start)))
$$;
revoke all on function private.crm_guest_win_back_pool(uuid,uuid) from public,anon,authenticated,service_role;

-- 4. Список «Кого вернуть»: вкладка, число на каждой вкладке, страница строк.
create or replace function public.crm_guest_win_back(p_venue uuid,p_tab text,p_page integer default 0,p_size integer default 50) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);counts jsonb;total integer;page jsonb;ids uuid[];rows jsonb;tz text;dsh integer;begin
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue) c;
 if p_tab is null or p_tab not in('cooling','not_returned','slowing','lost') or p_page is null or p_page not between 0 and 100000
  or p_size is null or p_size not in(25,50,100) then raise exception 'Проверьте вкладку и страницу';end if;
 with p as(select * from private.crm_guest_win_back_pool(a,p_venue)),
 o as(select p.*,row_number()over(order by
   case when p_tab in('cooling','slowing') then p.visits_12m end desc nulls last,
   case when p_tab='cooling' then p.avg_check_12m end desc nulls last,
   case when p_tab in('not_returned','lost') then p.last_visit end desc nulls last,
   p.guest_id) rn from p where p.status=p_tab)
 select jsonb_build_object('cooling',count(*)filter(where p.status='cooling'),'not_returned',count(*)filter(where p.status='not_returned'),
   'slowing',count(*)filter(where p.status='slowing'),'lost',count(*)filter(where p.status='lost')),
  (select count(*) from o),
  (select coalesce(jsonb_agg(to_jsonb(o) order by o.rn),'[]') from o where o.rn>p_page*p_size and o.rn<=(p_page+1)*p_size)
  into counts,total,page from p;
 select coalesce(array_agg((e->>'guest_id')::uuid),'{}') into ids from jsonb_array_elements(page) e;
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',g.id,
   'name',nullif(trim(d.data->>'name'),''),
   'photoPath',nullif(trim(d.data->>'photoPath'),''),
   'phone','+7'||coalesce(g.phone_key,private.crm_guest_phone_of(g.id)),
   'status',x.status,'statusSince',st.status_since,'intervalDays',st.interval_days,
   'lastVisit',x.last_visit,'visits12m',x.visits_12m,'avgCheck12m',x.avg_check_12m,'brief',st.brief,
   'lastContact',case when x.contact_at is not null then jsonb_build_object('at',x.contact_at,'date',private.crm_business_date(x.contact_at,tz,dsh),'channel',x.contact_channel,'outcome',x.contact_outcome) end)
  order by x.rn),'[]') into rows
 from jsonb_to_recordset(page) x(guest_id uuid,status text,last_visit date,visits_12m integer,avg_check_12m numeric,contact_at timestamptz,contact_channel text,contact_outcome text,rn bigint)
 join private.crm_guests g on g.account_id=a and g.id=x.guest_id
 cross join lateral(select private.crm_guest_data(g,p_venue) data offset 0) d
 left join private.crm_guest_status_read(p_venue,ids) st on st.guest_id=g.id;
 -- today — рабочая дата заведения сейчас (по ней экран решает, показывать ли год в датах).
 return jsonb_build_object('tab',p_tab,'total',total,'counts',counts,'rows',rows,'today',private.crm_business_date(now(),tz,dsh));
end $$;
revoke all on function public.crm_guest_win_back(uuid,text,integer,integer) from public,anon,service_role;
grant execute on function public.crm_guest_win_back(uuid,text,integer,integer) to authenticated;

-- 5. Число «Остывают» для кнопки в списке гостей.
create or replace function public.crm_guest_win_back_count(p_venue uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);begin
 return(select count(*) from private.crm_guest_win_back_pool(a,p_venue) p where p.status='cooling')::integer;
end $$;
revoke all on function public.crm_guest_win_back_count(uuid) from public,anon,service_role;
grant execute on function public.crm_guest_win_back_count(uuid) to authenticated;

-- 6. Команда: contacted (p_channel, p_outcome) | dnd_set | dnd_clear. p_request — ключ
-- запроса на открытую форму: тот же ввод — прежний ответ; «Связались» с поправленным вводом —
-- записанный контакт с repeated: true; иначе «Запрос уже использован для другого изменения».
-- «Не беспокоить» ставится живому гостю, снимается и у гостя из архива (не объединённого).
create or replace function public.crm_guest_contact_command(p_venue uuid,p_action text,p_guest uuid,p_channel text default null,p_outcome text default null,p_request uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,false,true);uid uuid:=auth.uid();g private.crm_guests;gname text;
 v_outcome text:=nullif(trim(coalesce(p_outcome,'')),'');hash text;prior private.crm_guest_contact_requests;c private.crm_guest_contacts;v_result jsonb;n integer;begin
 if p_request is null or p_guest is null or p_action is null or p_action not in('contacted','dnd_set','dnd_clear') then raise exception 'Проверьте действие с гостем';end if;
 if p_action='contacted' then
  if p_channel is null or p_channel not in('call','telegram','whatsapp','other') then raise exception 'Выберите, как связались с гостем';end if;
  if length(v_outcome)>300 then raise exception 'Итог разговора — до 300 знаков';end if;
 elsif p_channel is not null or v_outcome is not null then raise exception 'Проверьте действие с гостем';end if;
 hash:=md5(jsonb_build_object('action',p_action,'guest',p_guest,'channel',p_channel,'outcome',v_outcome)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-contact-request:'||p_request,0));
 -- Ключи аккаунта старше 30 дней больше не нужны (повтор формы — минуты): чистим здесь, по
 -- индексу (account_id, created_at). Только свой аккаунт — ключи других аккаунтов не трогаем.
 delete from private.crm_guest_contact_requests where account_id=a and created_at<now()-interval '30 days';
 select * into prior from private.crm_guest_contact_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from uid then raise exception 'Запрос уже использован для другого изменения';end if;
  if prior.input_hash=hash then return prior.result;end if;
  -- Форма «Связались» восстановлена после обновления приложения и поправлена, а первый ответ
  -- потерялся: второй контакт не пишем, возвращаем записанный.
  if p_action='contacted' and prior.action='contacted' and prior.guest_id=p_guest then return prior.result||'{"repeated":true}';end if;
  raise exception 'Запрос уже использован для другого изменения';
 end if;
 -- Команды одного гостя — по очереди (контакт и «Не беспокоить» не разъезжаются).
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-contact:'||p_guest,0));
 select * into g from private.crm_guests where account_id=a and id=p_guest and merged_into is null and(archived_at is null or p_action='dnd_clear');
 if not found then raise exception 'Гость недоступен';end if;
 gname:=private.crm_guest_name(g,p_venue);
 if p_action='contacted' then
  if exists(select 1 from private.crm_guest_dnd d where d.account_id=a and d.guest_id=p_guest) then raise exception 'Гость просил не беспокоить';end if;
  insert into private.crm_guest_contacts(account_id,venue_id,guest_id,channel,outcome,author_id,request_id)
   values(a,p_venue,p_guest,p_channel,v_outcome,uid,p_request) returning * into c;
  -- Заметка гостя — как обычная (автор — кто нажал); отдельной строки журнала у неё нет.
  insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,author_id)
   values(a,p_guest,p_venue,'Связались ('||case p_channel when 'call' then 'звонок' when 'telegram' then 'Telegram' when 'whatsapp' then 'WhatsApp' else 'другое' end||')'||coalesce(': '||v_outcome,''),uid);
  v_result:=jsonb_build_object('id',c.id,'guestId',p_guest,'at',c.created_at,'channel',c.channel,'outcome',c.outcome);
  insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
   values(a,p_venue,uid,'crm.guest.contacted','guest',p_guest,jsonb_build_object('name',gname,'contact',c.id,'channel',c.channel,'outcome',c.outcome));
 elsif p_action='dnd_set' then
  insert into private.crm_guest_dnd(account_id,guest_id,set_by) values(a,p_guest,uid) on conflict do nothing;
  get diagnostics n=row_count;
  if n>0 then
   insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
    values(a,p_venue,uid,'crm.guest.dnd_set','guest',p_guest,jsonb_build_object('name',gname));
  end if;
  v_result:=jsonb_build_object('guestId',p_guest,'dnd',true);
 else
  delete from private.crm_guest_dnd where account_id=a and guest_id=p_guest;
  get diagnostics n=row_count;
  if n>0 then
   insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
    values(a,p_venue,uid,'crm.guest.dnd_cleared','guest',p_guest,jsonb_build_object('name',gname));
  end if;
  v_result:=jsonb_build_object('guestId',p_guest,'dnd',false);
 end if;
 insert into private.crm_guest_contact_requests(id,account_id,venue_id,guest_id,actor_id,action,input_hash,result)
  values(p_request,a,p_venue,p_guest,uid,p_action,hash,v_result);
 return v_result;
end $$;
revoke all on function public.crm_guest_contact_command(uuid,text,uuid,text,text,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_contact_command(uuid,text,uuid,text,text,uuid) to authenticated;

-- 7. Объединение гостей: контакты и «Не беспокоить» второй карточки — у оставляемой.
-- Срабатывает один раз — когда карточка объединяется (перепривязка уже объединённых к
-- оставляемой не трогает: их строки перенесены раньше).
create or replace function private.crm_guest_win_back_merge() returns trigger language plpgsql set search_path='' as $$
begin
 update private.crm_guest_contacts set guest_id=new.merged_into where account_id=new.account_id and guest_id=new.id;
 insert into private.crm_guest_dnd(account_id,guest_id,set_by,set_at)
  select d.account_id,new.merged_into,d.set_by,d.set_at from private.crm_guest_dnd d where d.account_id=new.account_id and d.guest_id=new.id
  on conflict do nothing;
 delete from private.crm_guest_dnd where account_id=new.account_id and guest_id=new.id;
 return null;
end $$;
revoke all on function private.crm_guest_win_back_merge() from public,anon,authenticated,service_role;
drop trigger if exists crm_guests_win_back_merge on private.crm_guests;
create trigger crm_guests_win_back_merge after update of merged_into on private.crm_guests for each row
 when(old.merged_into is null and new.merged_into is not null) execute function private.crm_guest_win_back_merge();

-- 8. Карточка гостя (тело — из 481) + dnd: «Не беспокоить» (снимается только в карточке).
-- С правом на подробности (контакты гостя — подробность), иначе null.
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
   'status',st_status,'statusSince',st_since,'intervalDays',st_interval,'visits12m',st_v12,
   'dnd',case when detailed then exists(select 1 from private.crm_guest_dnd d where d.account_id=a and d.guest_id=g.id) end)
  ||case when detailed then jsonb_build_object('origins',origins,'notionPrefs',private.crm_guest_notion_prefs(a,g.id)) else '{}'::jsonb end;
end $$;

-- 9. Сохранение правил гостей (тело — из 481): смена одного contactSnoozeDays не
-- пересчитывает статусы заведения. Ключ проверяется по crm_guest_status_limits, как остальные.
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
 -- contactSnoozeDays (500) на статус не влияет: его смена заведение не пересчитывает.
 if private.crm_guest_status_rules(p_venue)-'contactSnoozeDays' is distinct from status_rules-'contactSnoozeDays' then perform public.crm_guest_metrics_refresh(p_venue);end if;
 return rid;
end $$;

-- 10. Проверка прав: REVOKE/GRANT от не-владельца объекта молча не меняют ничего;
-- create or replace сохраняет прежние права — проверяем, что они такие, как задумано.
do $$declare f text;o oid;begin
 foreach f in array array['public.crm_guest_win_back(uuid,text,integer,integer)','public.crm_guest_win_back_count(uuid)',
  'public.crm_guest_contact_command(uuid,text,uuid,text,text,uuid)','public.crm_guest_detail(uuid,uuid,bigint)','public.crm_guest_save_rules(uuid,integer,jsonb,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на функцию «Кого вернуть» не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_win_back_pool(uuid,uuid)','private.crm_guest_win_back_merge()','private.crm_guest_status_limits()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция «Кого вернуть» доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_contacts','private.crm_guest_dnd','private.crm_guest_contact_requests'] loop
  if has_table_privilege('anon',f,'select') or has_table_privilege('authenticated',f,'select') or has_table_privilege('service_role',f,'select') then
   raise exception 'Таблица «Кого вернуть» доступна снаружи: %',f;end if;
 end loop;
 -- Владельцы функций: читают метрики и пишут контакты, заметки, журнал. Иначе экран
 -- упадёт с «permission denied» уже после наката — накатывать от supabase_admin.
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname in('public','private') and p.proname in('crm_guest_win_back','crm_guest_win_back_count','crm_guest_contact_command',
    'crm_guest_detail','crm_guest_win_back_pool','crm_guest_win_back_merge','crm_guest_merge','crm_guest_merge_core','crm_guest_dup_decide') loop
  if not has_table_privilege(o,'private.crm_guest_metrics','select') or not has_table_privilege(o,'private.crm_guest_contacts','insert')
   or not has_table_privilege(o,'private.crm_guest_contacts','update') or not has_table_privilege(o,'private.crm_guest_dnd','delete')
   or not has_table_privilege(o,'private.crm_guest_contact_requests','insert') or not has_table_privilege(o,'private.crm_guest_contact_requests','delete')
   or not has_table_privilege(o,'private.crm_guest_notes','insert')
   or not has_table_privilege(o,'public.audit_logs','insert')
   or not has_function_privilege(o,'private.crm_guest_win_back_pool(uuid,uuid)','execute')
   or not has_function_privilege(o,'private.crm_guest_status_read(uuid,uuid[])','execute') then
   raise exception 'Владелец % функций «Кого вернуть» не читает метрики или не пишет контакты — накатывать от supabase_admin',o::regrole;
  end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
