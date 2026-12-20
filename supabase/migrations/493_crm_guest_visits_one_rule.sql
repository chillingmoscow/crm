begin;
-- Правится одна функция; ждать чужих блокировок дольше 5 с незачем.
set local lock_timeout='5s';
-- Гости: визиты карточки — одно правило с метриками (миграция 493, после 489).
--
-- Что было не так (замечания к карточке гостя, 02.12.2026): «Приходили 4» и «Чеков 4» в
-- сводке, а в «Последних визитах» 2 строки; «Последний» — дата из Notion, которой в списке
-- нет. Список портрета читал только чеки 480 и резервы, а метрики (481) и «Последний»
-- (crm_guest_seen, 475) — ещё и чеки накоплений Quick Resto и «Последний визит» Notion.
--
-- Что делает: private.crm_guest_portrait берёт дни визита из тех же источников — чеки 480,
-- чеки накоплений, которых нет среди 480, резервы seated/finished — и считает came,
-- firstVisit и visits12m ПО ПРАВИЛУ МЕТРИК (481, CTE r пересчёта): «Последний визит» Notion
-- добавляет визит (came) только если он раньше первого нашего визита или наших визитов нет
-- (и карточка гостя заведена в этом заведении); firstVisit = least(наш первый, Notion);
-- visits12m — только наши дни. Поэтому came = metrics.visits_total (от него считаются
-- статус и «Новый»). День Notion при этом виден в «Последних визитах» (kind = notion), если
-- он не совпал с днём чека или резерва: он же — «Последний» (crm_guest_seen, 475), но в
-- счётчик не входит, если лежит между нашими визитами или позже последнего. visitDays — число
-- дней в списке (для подписи «показаны последние 5 из N»). У визита поле kind:
-- check | reservation | accrual | notion. Чек накоплений и Notion дают визит без стола,
-- позиций и суммы. Выжимка brief (p_brief = true) не меняется: эти дни ей не нужны.
-- Правило «Notion» живёт теперь в трёх местах — crm_guest_seen (475, только «Последний»),
-- пересчёт метрик (481) и портрет; тест supabase/tests/guest-portrait.sql сверяет came с
-- visits_total на каждом случае.
--
-- Тело — из 489 (в main и открытых PR другой версии нет). Накат на прод: от supabase_admin,
-- без psql -1 (свои begin/commit), затем строка в реестр:
--   insert into supabase_migrations.schema_migrations(version,name) values('493','crm_guest_visits_one_rule');
-- Ещё: crm_guest_portrait_get отдаёт в metrics пороги статусов заведения (rules) — для
-- пояснения статусов у бейджа в карточке.
-- Порядок: сначала миграция, потом приложение (kind новое приложение читает терпимо).
-- Номер 493 перепроверить перед мержем (490–492 и 494 заняты другими ветками).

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
end $$;
-- Карточка гостя: пороги статусов заведения (metrics.rules, все ключи, как отдаёт
-- crm_guest_status_rules) — для пояснения статусов у бейджа. Тело — из 489 без других правок.
create or replace function public.crm_guest_portrait_get(p_venue uuid,p_guest uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);detailed boolean:=public.has_permission('crm.view_guest_details');p jsonb;ds integer;live uuid;mt jsonb;begin
 -- Объединённая карточка — портрет оставшейся (визиты и чеки уже у неё).
 select coalesce(g.merged_into,g.id) into live from private.crm_guests g where g.account_id=a and g.id=p_guest;
 if live is null then raise exception 'Гость недоступен';end if;
 select x.portrait into p from private.crm_guest_portrait(a,p_venue,array[live],false) x where x.guest_id=live;
 p:=coalesce(p,jsonb_build_object('visits12m',0,'avgCheck12m',null,'items','[]'::jsonb,'loves','[]'::jsonb,'arrivals','[]'::jsonb,
  'tables','[]'::jsonb,'lastVisits','[]'::jsonb,'firstVisit',null,'came',0,'visitDays',0,'checks12m',0));
 if not detailed then
  p:=(p-'avgCheck12m')||jsonb_build_object('lastVisits',coalesce((select jsonb_agg(e-'total' order by n) from jsonb_array_elements(p->'lastVisits') with ordinality x(e,n)),'[]'::jsonb));
 end if;
 select c.day_start into ds from private.crm_hall_clock(p_venue) c;
 select jsonb_build_object('visitsTotal',m.visits_total,'firstVisit',m.first_visit,'visits12m',m.visits_12m,
   'visits90d',m.visits_90d,'visitsPrev90d',m.visits_prev_90d,'avgCheck12m',m.avg_check_12m,'avgCheck90d',m.avg_check_90d,
   'trendDays',r->'trendDays','trendRatio',r->'trendRatio','trendMin',r->'trendMin','rules',r) into mt
  from private.crm_guest_metrics m cross join private.crm_guest_status_rules(p_venue) r
  where m.venue_id=p_venue and m.guest_id=live and m.account_id=a;
 if not detailed and mt is not null then mt:=mt-array['avgCheck12m','avgCheck90d'];end if;
 return p||jsonb_build_object('dayStart',ds,'metrics',mt);
end $$;
revoke all on function public.crm_guest_portrait_get(uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_guest_portrait_get(uuid,uuid) to authenticated;

revoke all on function private.crm_guest_portrait(uuid,uuid,uuid[],boolean) from public,anon,authenticated,service_role;

do $$declare f text:='private.crm_guest_portrait(uuid,uuid,uuid[],boolean)';o oid;begin
 if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
  raise exception 'Внутренняя функция портрета гостя доступна снаружи';end if;
 for o in select distinct p.proowner from pg_proc p join pg_roles r on r.oid=p.proowner join pg_namespace n on n.oid=p.pronamespace
   where not r.rolsuper and n.nspname='public' and p.proname in('crm_guest_metrics_refresh','crm_guest_portrait_get') loop
  if not has_table_privilege(o,'private.crm_guest_qr_checks','select') or not has_table_privilege(o,'private.crm_guest_links','select')
   or not has_table_privilege(o,'private.crm_guest_origins','select') or not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец % функций портрета гостя не читает чеки накоплений — накатывать от supabase_admin',o::regrole;end if;
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
