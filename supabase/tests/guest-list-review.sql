-- Гости: правки по ревью владельца (миграция 475): «Последний визит» и «новый гость» по
-- трём источникам (наши визиты, чеки Quick Resto, Notion), новые столбцы, фильтры и
-- сортировки списка, статистика «Резервов» и поиск гостя, состояние чтения гостей и
-- ручное задание вне очереди; правки комплексного ревью: разбор дат Notion, граница
-- «давно не был», «Постоянный» неверного вида, прошлый визит по чекам, пауза Quick Resto.
-- Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-list-review.sql
begin;

create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true)
$f$;
-- Гость аккаунта напрямую (без команд).
create function pg_temp.mk(name text,extra jsonb default '{}',k text default null) returns uuid language sql as $f$
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,jsonb_build_object('name',name)||extra,k) returning id
$f$;
-- Строки списка по имени (поиск «QA LR» — только гости этого теста).
create function pg_temp.list(extra jsonb default '{}') returns jsonb language plpgsql as $f$
declare x jsonb;begin
 execute format('select public.crm_guest_list(p_venue=>%L,p_search=>%L,p_size=>100%s)',current_setting('test.va'),'QA LR',
  coalesce((select string_agg(format(',%s=>%L',key,value#>>'{}'),'') from jsonb_each(extra)),'')) into x;
 return x;
end $f$;
create function pg_temp.names(x jsonb) returns text language sql as $f$
 select coalesce(string_agg(replace(r->'data'->>'name','QA LR ',''),',' order by n),'') from jsonb_array_elements(x->'rows') with ordinality t(r,n)
$f$;
create function pg_temp.row_of(x jsonb,name text) returns jsonb language sql as $f$
 select r from jsonb_array_elements(x->'rows') r where r->'data'->>'name'='QA LR '||name
$f$;
create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'Ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'Ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;

-- Фикстуры: заведение A (seed, активное у владельца), заведение B того же аккаунта,
-- сотрудник с правом на гостей без права на подробности.
do $$
declare u uuid;a uuid;va uuid;vb uuid;r uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA list review B')returning id into vb;
 insert into public.sales_settings(account_id,venue_id)values(a,va)on conflict(venue_id)do nothing;
 insert into public.sales_settings(account_id,venue_id)values(a,vb)on conflict(venue_id)do nothing;
 insert into public.roles(venue_id,name,code)values(va,'QA guest viewer','qa_guest_viewer')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in('crm.view_guests','crm.view_reservations');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-review-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,r,'active');
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.today',private.crm_venue_today(va)::text,true);
end $$;

-- Дата Notion: ISO с поясом, без пояса (московское время), дата без времени (полдень UTC)
-- и «дд.мм.гггг», мусор, невозможная и будущая дата.
do $$begin
 if private.crm_notion_ts('2025-11-25T23:14:00.000') is distinct from '2025-11-25T20:14:00Z'::timestamptz
  or private.crm_notion_ts('2025-11-25 23:14') is distinct from '2025-11-25T20:14:00Z'::timestamptz
  or private.crm_notion_ts('20.02.2024') is distinct from '2024-02-20T12:00:00Z'::timestamptz
  or private.crm_notion_ts('31.02.2024') is not null
  or private.crm_notion_ts('2025-11-25T23:14:00.000+00:00') is distinct from '2025-11-25T23:14:00Z'::timestamptz
  or private.crm_notion_ts('2024-02-20T08:31:00.000-08:00') is distinct from '2024-02-20T16:31:00Z'::timestamptz
  or private.crm_notion_ts('2024-02-20') is distinct from '2024-02-20T12:00:00Z'::timestamptz
  or private.crm_notion_ts('вчера') is not null or private.crm_notion_ts('2024-13-45') is not null or private.crm_notion_ts('2024-02-30T10:00Z') is not null
  or private.crm_notion_ts('1999-12-31T10:00Z') is not null or private.crm_notion_ts((now()+interval '3 days')::text) is not null or private.crm_notion_ts(null) is not null then
  raise exception 'notion ts parsing';end if;
 raise notice 'PASS: Notion date parsing';
end $$;

-- Гости теста:
-- Res — визит у нас 40 дней назад (плюс будущий booked и voided вчера — не визиты);
-- Qr — чеки в A: 3 чека, последний 10 дней назад; телефон записан ключом;
-- Cancelled — в A ever_checked, но чеков 0 (отменён) — не новый, визита нет;
-- Notion — «Последний визит» только в дубле страницы, 100 дней назад; телефон в контактах без ключа;
-- New — связь в A без статистики (после полного прохода — 0 чеков) — новый;
-- Other — без связи; постоянный; заметка сотрудника — новый;
-- Deleted — заметка удалена; есть связь в B с чеком — не новый (чеки любой связи);
-- Silver — группа Quick Resto в A «Silver».
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;t date:=current_setting('test.today')::date;
 g_res uuid;g_qr uuid;g_can uuid;g_not uuid;g_new uuid;g_oth uuid;g_del uuid;g_sil uuid;begin
 g_res:=pg_temp.mk('QA LR Res');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel)
  values(a,va,g_res,t-40,now()-interval '40 days',120,2,'finished',now()-interval '40 days',now()-interval '40 days'+interval '2 hours','call');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel)
  values(a,va,g_res,t+3,now()+interval '3 days',120,2,'call');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel,voided)
  values(a,va,g_res,t-1,now()-interval '1 day',120,2,'finished',now()-interval '1 day',now()-interval '1 day'+interval '2 hours','call',true);
 g_qr:=pg_temp.mk('QA LR Qr','{"contacts":"+7 916 000-11-22"}','9160001122');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,g_qr,990000101);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,first_check_at,last_check_at,ever_checked)
  values(a,va,990000101,3,now()-interval '200 days',(t-10+time '20:00') at time zone (select tz from private.crm_hall_clock(va)),true);
 -- Операции накоплений этого клиента: последний чек t-10, отменённая операция t-15, чек t-30.
 insert into private.crm_guest_qr_checks(account_id,venue_id,tran_id,order_id,qr_id,reg_time,total,approved)values
  (a,va,'qa-lr-1',99001,990000101,(t-10+time '20:00') at time zone (select tz from private.crm_hall_clock(va)),100,true),
  (a,va,'qa-lr-2',99002,990000101,(t-15+time '20:00') at time zone (select tz from private.crm_hall_clock(va)),100,false),
  (a,va,'qa-lr-3',99003,990000101,(t-30+time '20:00') at time zone (select tz from private.crm_hall_clock(va)),100,true);
 g_can:=pg_temp.mk('QA LR Cancelled');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,g_can,990000102);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,ever_checked)values(a,va,990000102,0,true);
 g_not:=pg_temp.mk('QA LR Notion','{"contacts":"тел. 8 (903) 555-77-66, рабочий"}');
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,data)
  values(a,g_not,'notion','qa-lr-notion',jsonb_build_object('fields',jsonb_build_object('Последний визит','не помню'),
   'duplicates',jsonb_build_array(jsonb_build_object('fields',jsonb_build_object('Последний визит',to_char((now()-interval '100 days') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS".000+00:00"'))))));
 g_new:=pg_temp.mk('QA LR New');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,g_new,990000103);
 g_oth:=pg_temp.mk('QA LR Other','{"regular":true}');
 insert into private.crm_guest_notes(account_id,guest_id,venue_id,body)values(a,g_oth,va,'QA любит у окна');
 g_del:=pg_temp.mk('QA LR Deleted');
 insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,deleted_at)values(a,g_del,va,'QA удалённая',now());
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vb,g_del,990000104);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,last_check_at,ever_checked)values(a,vb,990000104,1,now()-interval '5 days',true);
 g_sil:=pg_temp.mk('QA LR Silver');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,va,g_sil,990000105,'{"name":"QA LR Silver","groupId":4,"groupTitle":"Silver","discountPercent":5}');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel,state)
  values(a,va,g_sil,t-2,now()-interval '2 days',120,2,'call','no_show');
 -- Полный проход накоплений A закончен: число чеков известно.
 insert into private.crm_guest_qr_accrual_reads(venue_id,account_id,phase,full_read_at,full_pass_rows)values(va,a,'incremental',now(),100)
  on conflict(venue_id) do update set full_read_at=excluded.full_read_at,full_pass_rows=excluded.full_pass_rows;
 perform set_config('test.res',g_res::text,true);perform set_config('test.qr',g_qr::text,true);perform set_config('test.can',g_can::text,true);
 perform set_config('test.not',g_not::text,true);perform set_config('test.new',g_new::text,true);perform set_config('test.oth',g_oth::text,true);
 perform set_config('test.del',g_del::text,true);perform set_config('test.sil',g_sil::text,true);
end $$;

-- Notion: «Последний визит» считается триггером из страницы и дублей; правка data пересчитывает.
do $$
declare a uuid:=current_setting('test.a')::uuid;g uuid:=current_setting('test.not')::uuid;v timestamptz;begin
 select last_visit_at into v from private.crm_guest_origins where account_id=a and guest_id=g;
 if v is null or v<now()-interval '101 days' or v>now()-interval '99 days' then raise exception 'notion last visit from duplicate: %',v;end if;
 update private.crm_guest_origins set data=jsonb_set(data,'{fields,Последний визит}','"2024-02-20"') where account_id=a and guest_id=g;
 if (select last_visit_at from private.crm_guest_origins where account_id=a and guest_id=g) is distinct from v then raise exception 'older page date must not win over a later duplicate';end if;
 update private.crm_guest_origins set data=data-'duplicates' where account_id=a and guest_id=g;
 if (select last_visit_at from private.crm_guest_origins where account_id=a and guest_id=g) is distinct from '2024-02-20T12:00:00Z'::timestamptz then raise exception 'notion trigger did not recompute';end if;
 -- Вернуть дубль 100 дней назад для остальных проверок.
 update private.crm_guest_origins set data=jsonb_build_object('fields',jsonb_build_object('Последний визит','не помню'),
   'duplicates',jsonb_build_array(jsonb_build_object('fields',jsonb_build_object('Последний визит',to_char((now()-interval '100 days') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS".000+00:00"')))))
  where account_id=a and guest_id=g;
 -- Сводка (rollup) списком — самая поздняя строка массива; нестроки массива пропускаются.
 begin
  update private.crm_guest_origins set data='{"fields":{"Последний визит":["2024-02-20","2024-05-01T10:00:00.000",7,null]}}' where account_id=a and guest_id=g;
  if (select last_visit_at from private.crm_guest_origins where account_id=a and guest_id=g) is distinct from '2024-05-01T07:00:00Z'::timestamptz then raise exception 'notion rollup array';end if;
  raise exception 'qa-notion-array-rollback';
 exception when raise_exception then
  if sqlerrm<>'qa-notion-array-rollback' then raise;end if;
 end;
 -- Источник не Notion — без даты визита.
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,data)values(a,g,'glide','qa-lr-glide','{"fields":{"Последний визит":"2026-01-01"}}');
 if (select last_visit_at from private.crm_guest_origins where account_id=a and source='glide' and external_id='qa-lr-glide') is not null then raise exception 'glide got a visit date';end if;
 raise notice 'PASS: Notion last visit trigger';
end $$;

-- Правило «новый гость» и «последний визит»: crm_guest_seen, crm_guest_stats_many.
do $$
declare a uuid:=current_setting('test.a')::uuid;t date:=current_setting('test.today')::date;x jsonb;sr record;rid uuid;
 ids uuid[]:=array[current_setting('test.res'),current_setting('test.qr'),current_setting('test.can'),current_setting('test.not'),current_setting('test.new'),current_setting('test.oth'),current_setting('test.del'),current_setting('test.sil')]::uuid[];begin
 select jsonb_object_agg(g.local_data->>'name',s.is_new) into x from private.crm_guest_seen(a,ids||array[null::uuid,ids[1]]) s join private.crm_guests g on g.id=s.guest_id;
 if x is distinct from '{"QA LR Res":false,"QA LR Qr":false,"QA LR Cancelled":false,"QA LR Notion":false,"QA LR New":true,"QA LR Other":true,"QA LR Deleted":false,"QA LR Silver":true}'::jsonb then raise exception 'is_new: %',x;end if;
 if (select count(*) from private.crm_guest_seen(a,ids||array[null::uuid,ids[1]]))<>8 then raise exception 'seen: one row per distinct guest';end if;
 select * into sr from private.crm_guest_seen(a,array[ids[1]]);
 if sr.visit_date is distinct from t-40 or sr.check_at is not null or sr.notion_at is not null then raise exception 'seen res: %',to_jsonb(sr);end if;
 -- Статистика «Резервов»: строка на каждого гостя, isNew по трём источникам, visits — только наши.
 select jsonb_object_agg(g.local_data->>'name',jsonb_build_array(st.stats->'visits',st.stats->'isNew',st.stats->'noshow')) into x from private.crm_guest_stats_many(a,ids) st join private.crm_guests g on g.id=st.guest_id;
 if x is distinct from '{"QA LR Res":[1,false,0],"QA LR Qr":[0,false,0],"QA LR Cancelled":[0,false,0],"QA LR Notion":[0,false,0],"QA LR New":[0,true,0],"QA LR Other":[0,true,0],"QA LR Deleted":[0,false,0],"QA LR Silver":[0,true,1]}'::jsonb then raise exception 'stats_many: %',x;end if;
 -- lastVisit статистики «Резервов» — то же правило (рабочая дата активного заведения).
 select jsonb_object_agg(g.local_data->>'name',st.stats->'lastVisit') into x from private.crm_guest_stats_many(a,ids) st join private.crm_guests g on g.id=st.guest_id;
 if x is distinct from jsonb_build_object('QA LR Res',t-40,'QA LR Qr',t-10,'QA LR Cancelled',null,'QA LR Notion',t-100,'QA LR New',null,'QA LR Other',null,'QA LR Deleted',t-5,'QA LR Silver',null) then raise exception 'stats lastVisit: %',x;end if;
 -- Последний визит — самая поздняя из трёх дат, рабочей датой заведения; без заведения — null.
 select jsonb_object_agg(g.local_data->>'name',s.last_visit) into x from private.crm_guest_seen(a,ids,current_setting('test.va')::uuid) s join private.crm_guests g on g.id=s.guest_id;
 if x is distinct from jsonb_build_object('QA LR Res',t-40,'QA LR Qr',t-10,'QA LR Cancelled',null,'QA LR Notion',t-100,'QA LR New',null,'QA LR Other',null,'QA LR Deleted',t-5,'QA LR Silver',null) then raise exception 'last_visit: %',x;end if;
 if exists(select 1 from private.crm_guest_seen(a,ids) where last_visit is not null) then raise exception 'last_visit without a venue';end if;
 -- Чек в 03:30 по местному времени — ещё вечер накануне (рабочий день с 9:00).
 update private.crm_guest_qr_stats set last_check_at=(t-9+time '03:30') at time zone (select tz from private.crm_hall_clock(current_setting('test.va')::uuid)) where qr_id=990000101;
 if (select last_visit from private.crm_guest_seen(a,array[ids[2]],current_setting('test.va')::uuid)) is distinct from t-10 then raise exception 'last_visit business date';end if;
 -- Резерв позже чека — побеждает резерв.
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel)
  values(a,current_setting('test.va')::uuid,ids[2],t-3,now()-interval '3 days',120,2,'seated',now()-interval '3 days',null,'call') returning id into rid;
 if (select last_visit from private.crm_guest_seen(a,array[ids[2]],current_setting('test.va')::uuid)) is distinct from t-3 then raise exception 'last_visit max of sources';end if;
 delete from public.reservations where id=rid;
 update private.crm_guest_qr_stats set last_check_at=(t-10+time '20:00') at time zone (select tz from private.crm_hall_clock(current_setting('test.va')::uuid)) where qr_id=990000101;
 raise notice 'PASS: new guest and last visit across three sources';
end $$;

-- Поиск гостя для резерва: isNew в статистике и группа Quick Resto.
do $$
declare x jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 x:=public.crm_guest_search(current_setting('test.va')::uuid,'QA LR');
 if jsonb_array_length(x)<>6 then raise exception 'search size: %',jsonb_array_length(x);end if;
 if (select jsonb_object_agg(e->>'name',e->'stats'->'isNew') from jsonb_array_elements(x) e) is distinct from
  '{"QA LR Cancelled":false,"QA LR Deleted":false,"QA LR New":true,"QA LR Notion":false,"QA LR Other":true,"QA LR Qr":false}'::jsonb then raise exception 'search isNew: %',x;end if;
 x:=public.crm_guest_search(current_setting('test.va')::uuid,'QA LR Silver');
 if x->0->>'group' is distinct from 'Silver' or (x->0->'stats'->>'isNew')::boolean is not true or (x->0->'stats'->>'noshow')::integer<>1 then raise exception 'search group: %',x;end if;
 raise notice 'PASS: guest search — isNew and group';
end $$;

-- Список: новые поля строки (владелец, с правом на подробности).
do $$
declare x jsonb;r jsonb;t date:=current_setting('test.today')::date;begin
 perform pg_temp.as_user(current_setting('test.u'));
 x:=pg_temp.list();
 if x->>'total' is distinct from '8' then raise exception 'list total: %',x->'total';end if;
 r:=pg_temp.row_of(x,'Qr');
 if r->>'phone' is distinct from '+79160001122' or r->>'checks' is distinct from '3' or r->>'lastVisitAt' is distinct from (t-10)::text or (r->>'regular')::boolean or r?'isNew' then raise exception 'row Qr: %',r;end if;
 if r->'data'?'contacts' then raise exception 'list leaked contacts';end if;
 r:=pg_temp.row_of(x,'Notion');
 if r->>'phone' is distinct from '+79035557766' or r->'checks'<>'null' or r->>'lastVisitAt' is distinct from (t-100)::text then raise exception 'row Notion: %',r;end if;
 r:=pg_temp.row_of(x,'Res');
 if r->'phone'<>'null' or r->>'lastVisitAt' is distinct from (t-40)::text or r->'checks'<>'null' then raise exception 'row Res: %',r;end if;
 r:=pg_temp.row_of(x,'New');
 if r->>'checks' is distinct from '0' or r->'lastVisitAt'<>'null' then raise exception 'row New: %',r;end if;
 r:=pg_temp.row_of(x,'Cancelled');
 if r->>'checks' is distinct from '0' or r->'lastVisitAt'<>'null' then raise exception 'row Cancelled: %',r;end if;
 r:=pg_temp.row_of(x,'Deleted');
 if r->'checks'<>'null' or r->>'lastVisitAt' is distinct from (t-5)::text then raise exception 'row Deleted (check in another venue): %',r;end if;
 if not (pg_temp.row_of(x,'Other')->>'regular')::boolean then raise exception 'row Other regular';end if;
 -- Накопления не прочитаны целиком — число чеков неизвестно.
 update private.crm_guest_qr_accrual_reads set full_read_at=null,full_pass_rows=null where venue_id=current_setting('test.va')::uuid;
 if pg_temp.row_of(pg_temp.list(),'Qr')->'checks'<>'null' then raise exception 'checks before full read';end if;
 update private.crm_guest_qr_accrual_reads set full_read_at=now(),full_pass_rows=100 where venue_id=current_setting('test.va')::uuid;
 raise notice 'PASS: list row fields';
end $$;

-- Список: фильтры и сортировки.
do $$
declare x text;begin
 perform pg_temp.as_user(current_setting('test.u'));
 x:=pg_temp.names(pg_temp.list('{"p_regular":"true"}'));
 if x<>'Other' then raise exception 'regular: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_regular":"false"}'));
 if x<>'Cancelled,Deleted,New,Notion,Qr,Res,Silver' then raise exception 'not regular: %',x;end if;
 -- Cancelled — был (чек отменён, даты нет): в любом «давно не был», не в «ни разу».
 x:=pg_temp.names(pg_temp.list('{"p_absent":"30"}'));
 if x<>'Cancelled,Notion,Res' then raise exception 'absent 30: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_absent":"60"}'));
 if x<>'Cancelled,Notion' then raise exception 'absent 60: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_absent":"90"}'));
 if x<>'Cancelled,Notion' then raise exception 'absent 90: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_absent":"never"}'));
 if x<>'New,Other,Silver' then raise exception 'never: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_has_notes":"true"}'));
 if x<>'Other' then raise exception 'has notes: %',x;end if;
 -- Прежнее поле «Заметки» (не видно на странице гостя) — не заметка сотрудника.
 update private.crm_guests set local_data=local_data||'{"note":"QA старая заметка"}' where id=current_setting('test.new')::uuid;
 if pg_temp.names(pg_temp.list('{"p_has_notes":"true"}'))<>'Other' then raise exception 'old note counted as staff note';end if;
 update private.crm_guests set local_data=local_data-'note' where id=current_setting('test.new')::uuid;
 if pg_temp.list('{"p_has_notes":"false"}')->>'total' is distinct from '7' then raise exception 'no notes';end if;
 x:=pg_temp.names(pg_temp.list('{"p_sort":"lastVisit","p_desc":"true"}'));
 if x<>'Deleted,Qr,Res,Notion,Cancelled,New,Other,Silver' then raise exception 'sort lastVisit desc: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_sort":"lastVisit"}'));
 if x<>'Notion,Res,Qr,Deleted,Cancelled,New,Other,Silver' then raise exception 'sort lastVisit asc: %',x;end if;
 x:=pg_temp.names(pg_temp.list('{"p_sort":"checks","p_desc":"true"}'));
 if x<>'Qr,Cancelled,New,Silver,Deleted,Notion,Other,Res' then raise exception 'sort checks desc: %',x;end if;
 -- Фильтры складываются; постраничность — по отфильтрованным.
 if pg_temp.names(pg_temp.list('{"p_absent":"never","p_regular":"false","p_sort":"name","p_desc":"true"}'))<>'Silver,New' then raise exception 'combined filters';end if;
 x:=pg_temp.names(public.crm_guest_list(p_venue=>current_setting('test.va')::uuid,p_search=>'QA LR',p_size=>25,p_page=>0,p_sort=>'lastVisit',p_desc=>true,p_absent=>'30'));
 if x<>'Res,Notion,Cancelled' then raise exception 'page with filter: %',x;end if;
 perform pg_temp.fails(format('select public.crm_guest_list(%L::uuid,p_absent=>%L)',current_setting('test.va'),'15'),'Проверьте фильтры гостей');
 perform pg_temp.fails(format('select public.crm_guest_list(%L::uuid,p_sort=>%L)',current_setting('test.va'),'phone'),'Проверьте фильтры гостей');
 -- Прежний вызов из 9 параметров (по именам и по порядку) попадает в новую функцию.
 if public.crm_guest_list(p_venue=>current_setting('test.va')::uuid,p_search=>'QA LR',p_group=>'',p_birthday=>'',p_archived=>false,p_page=>0,p_size=>25,p_sort=>'name',p_desc=>false)->>'total' is distinct from '8'
  or public.crm_guest_list(current_setting('test.va')::uuid,'QA LR','','',false,0,25,'name',false)->>'total' is distinct from '8' then raise exception 'old call';end if;
 raise notice 'PASS: list filters and sorts';
end $$;

-- «Давно не был 30 дней» — включительно: визит ровно 30 дней назад попадает, 29 — нет.
-- «Постоянный» не булева вида (старый перенос) — «нет», список не падает.
do $$
declare x text;g uuid:=current_setting('test.res')::uuid;t date:=current_setting('test.today')::date;begin
 perform pg_temp.as_user(current_setting('test.u'));
 update public.reservations set business_date=t-30 where guest_id=g and state='finished' and not voided;
 x:=pg_temp.names(pg_temp.list('{"p_absent":"30"}'));
 if x<>'Cancelled,Notion,Res' then raise exception 'absent 30 boundary: %',x;end if;
 update public.reservations set business_date=t-29 where guest_id=g and state='finished' and not voided;
 x:=pg_temp.names(pg_temp.list('{"p_absent":"30"}'));
 if x<>'Cancelled,Notion' then raise exception 'absent 30 after 29 days: %',x;end if;
 update public.reservations set business_date=t-40 where guest_id=g and state='finished' and not voided;
 update private.crm_guests set local_data=local_data||'{"regular":"да"}' where id=current_setting('test.oth')::uuid;
 if pg_temp.list()->>'total' is distinct from '8' then raise exception 'list with string regular';end if;
 if (pg_temp.row_of(pg_temp.list(),'Other')->>'regular')::boolean then raise exception 'string regular counted';end if;
 if pg_temp.names(pg_temp.list('{"p_regular":"true"}'))<>'' then raise exception 'string regular in filter';end if;
 if pg_temp.list('{"p_regular":"false"}')->>'total' is distinct from '8' then raise exception 'string regular not in «не постоянный»';end if;
 update private.crm_guests set local_data=local_data||'{"regular":true}' where id=current_setting('test.oth')::uuid;
 raise notice 'PASS: absent boundary and defensive regular';
end $$;

-- Без права на подробности: телефона нет, фильтр по заметкам — отказ, остальное — есть.
do $$
declare x jsonb;begin
 perform pg_temp.as_user(current_setting('test.m'));
 if public.has_permission('crm.view_guest_details') or not public.has_permission('crm.view_guests') then raise exception 'fixture: viewer rights';end if;
 x:=pg_temp.list();
 if x->>'canDetails' is distinct from 'false' or exists(select 1 from jsonb_array_elements(x->'rows') r where r->'phone'<>'null' or r->'data'?'contacts') then raise exception 'phone leaked without details: %',x;end if;
 if pg_temp.row_of(x,'Qr')->>'checks' is distinct from '3' or pg_temp.row_of(x,'Qr')->'lastVisitAt'='null' then raise exception 'viewer lost checks or last visit';end if;
 -- Фильтр по заметкам без права на подробности молча не применяется.
 if pg_temp.list('{"p_has_notes":"true"}')->>'total' is distinct from '8' or pg_temp.list('{"p_has_notes":"false"}')->>'total' is distinct from '8' then raise exception 'viewer notes filter applied';end if;
 if pg_temp.names(pg_temp.list('{"p_absent":"never"}'))<>'New,Other,Silver' then raise exception 'viewer never filter';end if;
 raise notice 'PASS: list masking without details';
end $$;

-- Чтение гостей: ручное задание, состояние в настройках, вне очереди.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;j uuid;auto uuid;c jsonb;x jsonb;begin
 -- Чужие живые задания локальной базы не мешают проверке очереди (всё откатится).
 update private.crm_guest_jobs set state='done',lease=null where state in('pending','running');
 delete from private.crm_guest_sources where venue_id=va;
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts,groups)
  values(a,va,repeat('a',64),1,'qa','[{"id":1},{"id":2},{"id":3},{"id":4}]','[]');
 -- Задание по расписанию в B — раньше ручного в A.
 auto:=private.crm_guest_enqueue(a,vb,null);
 update private.crm_guest_jobs set created_at=now()-interval '1 minute' where id=auto;
 if public.crm_guest_manual_pending() then raise exception 'auto job counted as manual';end if;
 perform pg_temp.as_user(current_setting('test.u'));
 j:=public.crm_guest_request(va);
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'state' is distinct from 'pending' or c?'manual' or (select created_by from private.crm_guest_jobs where id=j) is null or c->>'queuedAt' is null or (c->>'started')::boolean
  or c->>'read' is distinct from '0' or c->>'total' is distinct from '4' or c->'saving'<>'null' or c->'finishedAt'<>'null' then raise exception 'queued job: %',c;end if;
 if not public.crm_guest_manual_pending() then raise exception 'manual job not pending';end if;
 -- Пояс заведения и статистика клиентов Quick Resto: даты регистрации и проход чеков.
 -- В подтранзакции: данные статистики нужны проверкам ниже, здесь они меняются и откатываются.
 begin
  delete from private.crm_guest_qr_stats where venue_id=va;
  delete from private.crm_guest_qr_accrual_reads where venue_id=va;
  c:=public.crm_guest_configuration(va);
  if c->>'timezone' is null or c->'qrStats'->>'dated' is distinct from '0' or c->'qrStats'->'checksPhase'<>'null' then raise exception 'qr stats before reads: %',c->'qrStats';end if;
  insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,created_read_at) values(a,va,1,now()),(a,va,2,now()),(a,va,3,null);
  insert into private.crm_guest_qr_accrual_reads(venue_id,account_id,phase,read_offset) values(va,a,'backfill',1500);
  c:=public.crm_guest_configuration(va)->'qrStats';
  if c->>'dated' is distinct from '2' or c->>'checksPhase' is distinct from 'backfill' or c->>'checksRead' is distinct from '1500' or c->'checksFullAt'<>'null' then raise exception 'qr stats: %',c;end if;
  raise exception 'qa-qr-stats-rollback';
 exception when raise_exception then
  if sqlerrm<>'qa-qr-stats-rollback' then raise;end if;
 end;
 -- Только ручные: задание B не берётся; без ограничения ручное — первым, хотя B раньше.
 x:=public.crm_guest_claim(true);
 if x->>'id' is distinct from j::text then raise exception 'manual claim: %',x->>'id';end if;
 if public.crm_guest_manual_pending() then raise exception 'running fresh manual job still pending';end if;
 if public.crm_guest_claim(true) is not null then raise exception 'manual claim took an auto job';end if;
 update private.crm_guest_jobs set state='pending',lease=null,claimed_at=null where id=j;
 if public.crm_guest_claim()->>'id' is distinct from j::text then raise exception 'manual job not first';end if;
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'state' is distinct from 'running' or not (c->>'started')::boolean then raise exception 'running job: %',c;end if;
 -- Проверочный проход: прочитано 120.
 update private.crm_guest_jobs set phase='verify',cursor=120 where id=j;
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'phase' is distinct from 'verify' or c->>'read' is distinct from '120' or c->>'total' is distinct from '4' then raise exception 'verify job: %',c;end if;
 -- Сохранение: 2 из 3.
 update private.crm_guest_jobs set phase='publish',cursor=2,payload='{"facts":[{"id":1},{"id":2},{"id":3}]}' where id=j;
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'saving' is distinct from '2' or c->>'total' is distinct from '3' or c->'read'<>'null' then raise exception 'publish job: %',c;end if;
 -- Повтор после сбоя.
 update private.crm_guest_jobs set state='pending',lease=null,claimed_at=null,next_retry_at=now()+interval '1 minute',last_error='QA сбой' where id=j;
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'retryAt' is null or c->>'error' is distinct from 'QA сбой' then raise exception 'retry job: %',c;end if;
 if public.crm_guest_manual_pending() then raise exception 'manual job waiting for retry is pending';end if;
 -- Общая пауза Quick Resto (429 в другой полосе): задание не берётся, в настройках — до когда.
 update private.crm_guest_jobs set next_retry_at=now() where id=j;
 c:=public.crm_guest_configuration(va)->'job';
 if c->'pausedUntil'<>'null' or not public.crm_guest_manual_pending() then raise exception 'paused without provider pause: %',c;end if;
 update public.sales_settings set provider_retry_at=now()+interval '5 minutes' where venue_id=va;
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'pausedUntil' is null or c->'retryAt'<>'null' or public.crm_guest_manual_pending() then raise exception 'provider pause: %',c;end if;
 update public.sales_settings set provider_retry_at=null where venue_id=va;
 if public.crm_guest_configuration(va)->'job'->'pausedUntil'<>'null' then raise exception 'pause cleared';end if;
 -- Готово.
 update private.crm_guest_jobs set state='done',cursor=0,payload='{}',last_error=null,updated_at=now() where id=j;
 c:=public.crm_guest_configuration(va)->'job';
 if c->>'finishedAt' is null or c->'read'<>'null' or c->'saving'<>'null' or c->'total'<>'null' then raise exception 'done job: %',c;end if;
 -- Нажатие, пока ждёт задание по расписанию, делает его ручным — второго задания нет.
 update private.crm_guest_jobs set state='done' where id=auto;
 update private.crm_guest_jobs set created_at=now()-interval '2 minutes' where id=j;
 auto:=private.crm_guest_enqueue(a,va,null);
 if (select created_by from private.crm_guest_jobs where id=auto) is not null then raise exception 'auto job has an author';end if;
 if public.crm_guest_request(va)<>auto then raise exception 'press created another job';end if;
 if (select created_by from private.crm_guest_jobs where id=auto) is distinct from current_setting('test.u')::uuid then raise exception 'press did not make the waiting job manual';end if;
 if (select count(*) from private.crm_guest_jobs where venue_id=va and state in('pending','running'))<>1 then raise exception 'second live job';end if;
 -- Нажатие во время идущего задания по расписанию — тоже ручное (оставшиеся части — вне очереди).
 update private.crm_guest_jobs set state='done' where id=auto;
 update private.crm_guest_jobs set created_at=now()-interval '3 minutes' where venue_id=va and state='done';
 auto:=private.crm_guest_enqueue(a,va,null);
 update private.crm_guest_jobs set state='running',lease=gen_random_uuid(),claimed_at=now(),attempts=1 where id=auto;
 if public.crm_guest_request(va)<>auto then raise exception 'press during a running job created another job';end if;
 if (select created_by from private.crm_guest_jobs where id=auto) is distinct from current_setting('test.u')::uuid then raise exception 'press did not make the running job manual';end if;
 -- Не владелец — отказ, как раньше.
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select public.crm_guest_configuration(%L)',va),'Правила гостей изменяет владелец');
 raise notice 'PASS: guest read progress and manual priority';
end $$;

-- Карточка гостя и мини-карточка «Резервов» (crm_guest_visit_extras): прошлый визит — то же
-- правило, раньше сегодняшнего рабочего дня или раньше p_before.
do $$
declare va uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;t date:=current_setting('test.today')::date;x jsonb;l jsonb;
 ids uuid[]:=array[current_setting('test.res'),current_setting('test.qr'),current_setting('test.can'),current_setting('test.not'),current_setting('test.new'),current_setting('test.oth'),current_setting('test.del'),current_setting('test.sil')]::uuid[];begin
 perform pg_temp.as_user(current_setting('test.u'));
 x:=public.crm_guest_visit_extras(va,ids,null);
 select jsonb_object_agg(g.local_data->>'name',e->'lastVisit') into l from jsonb_array_elements(x->'guests') e join private.crm_guests g on g.id=(e->>'id')::uuid;
 if l is distinct from jsonb_build_object('QA LR Res',t-40,'QA LR Qr',t-10,'QA LR Cancelled',null,'QA LR Notion',t-100,'QA LR New',null,'QA LR Other',null,'QA LR Deleted',t-5,'QA LR Silver',null) then raise exception 'card last visit: %',l;end if;
 -- Тот же «последний визит» в списке и карточке: только чек Quick Resto и только Notion.
 if pg_temp.row_of(pg_temp.list(),'Qr')->>'lastVisitAt' is distinct from l->>'QA LR Qr' or pg_temp.row_of(pg_temp.list(),'Notion')->>'lastVisitAt' is distinct from l->>'QA LR Notion' then raise exception 'list and card differ';end if;
 -- Раньше p_before: чек t-10 не раньше t-10 — берётся прежний одобренный (t-30), отменённый t-15 — нет;
 -- Notion t-100 раньше; резерв t-40 раньше. Поздняя операция того же чека t-30 (списание
 -- бонусов t-12) время чека не сдвигает: чек — по самой ранней его APPROVED-операции.
 insert into private.crm_guest_qr_checks(account_id,venue_id,tran_id,order_id,qr_id,reg_time,total,approved)values
  (a,va,'qa-lr-4',99003,990000101,(t-12+time '20:00') at time zone (select tz from private.crm_hall_clock(va)),0,true);
 x:=public.crm_guest_visit_extras(va,ids,t-10);
 select jsonb_object_agg(g.local_data->>'name',e->'lastVisit') into l from jsonb_array_elements(x->'guests') e join private.crm_guests g on g.id=(e->>'id')::uuid;
 if l->>'QA LR Qr' is distinct from (t-30)::text or l->>'QA LR Notion' is distinct from (t-100)::text or l->>'QA LR Res' is distinct from (t-40)::text or l->'QA LR Deleted'<>'null' then raise exception 'card before: %',l;end if;
 x:=public.crm_guest_visit_extras(va,ids,t-50);
 select jsonb_object_agg(g.local_data->>'name',e->'lastVisit') into l from jsonb_array_elements(x->'guests') e join private.crm_guests g on g.id=(e->>'id')::uuid;
 if l->'QA LR Qr'<>'null' or l->>'QA LR Notion' is distinct from (t-100)::text or l->'QA LR Res'<>'null' then raise exception 'card before t-50: %',l;end if;
 -- Сегодняшняя посадка: в списке и статистике — сегодня, в карточке — прошлый визит.
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,channel)
  values(a,va,ids[1],t,now(),120,2,'seated',now(),'call');
 if (public.crm_guest_visit_extras(va,array[ids[1]],null)->'guests'->0->>'lastVisit') is distinct from (t-40)::text then raise exception 'card counted today';end if;
 if pg_temp.row_of(pg_temp.list(),'Res')->>'lastVisitAt' is distinct from t::text then raise exception 'list missed today';end if;
 -- Прочие поля ответа — как в 444.
 if not (x ?& array['today','dayStart','guests']) or not (x->'guests'->0 ?& array['id','photoPath','lastVisit','arrivals','friends']) then raise exception 'extras shape: %',x;end if;
 raise notice 'PASS: card and hall last visit — same rule';
end $$;

-- Даты гостя — рабочей датой заведения (475): чек в 01:00 по Москве (2026-10-21 22:00Z)
-- относится к вечеру 21-го — в списке, в сводке карточки (qrStats, «С нами с», «Последний»).
do $$
declare va uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;g uuid;d jsonb;r jsonb;
 night timestamptz:='2026-10-21T22:00:00Z';begin
 update public.sales_settings set timezone='Europe/Moscow',day_start_hour=9 where venue_id=va;
 g:=pg_temp.mk('QA LR Night');
 update private.crm_guests set created_at='2026-11-20T12:00:00Z' where id=g;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,g,990000106);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,created_at_qr,first_check_at,last_check_at,ever_checked)
  values(a,va,990000106,1,night,night,night,true);
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at,data)
  values(a,g,'glide','qa-lr-night',night,night,'{}');
 perform pg_temp.as_user(current_setting('test.u'));
 r:=pg_temp.row_of(pg_temp.list(),'Night');
 if r->>'lastVisitAt' is distinct from '2026-10-21' or r->>'since' is distinct from '2026-10-21' then raise exception 'night list row: %',r;end if;
 d:=public.crm_guest_detail(va,g);
 if d->'qrStats'->>'lastCheckAt' is distinct from '2026-10-21' or d->'qrStats'->>'firstCheckAt' is distinct from '2026-10-21'
  or d->'qrStats'->>'createdAt' is distinct from '2026-10-21' or d->>'since' is distinct from '2026-10-21'
  or d->'origins'->0->>'createdAt' is distinct from '2026-10-21' or d->'origins'->0->>'updatedAt' is distinct from '2026-10-21' then raise exception 'night detail: %',d-'history'-'data';end if;
 -- «Последний» сводки — то же значение, что в строке списка.
 if d->>'lastVisitAt' is distinct from r->>'lastVisitAt' then raise exception 'detail lastVisitAt: %',d->'lastVisitAt';end if;
 -- Сегодняшняя посадка без резерва-визита в прошлом: в списке и в сводке — сегодня.
 d:=public.crm_guest_detail(va,current_setting('test.res')::uuid);
 if d->>'lastVisitAt' is distinct from current_setting('test.today') or d->>'lastVisitAt' is distinct from pg_temp.row_of(pg_temp.list(),'Res')->>'lastVisitAt' then raise exception 'detail lastVisitAt today: %',d->'lastVisitAt';end if;
 -- Без права на подробности lastVisitAt и чеки (число, первый и последний — рабочими датами)
 -- есть, как в строке списка; регистрации в Quick Resto и источников — нет.
 perform pg_temp.as_user(current_setting('test.m'));
 d:=public.crm_guest_detail(va,g);
 if d->>'lastVisitAt' is distinct from '2026-10-21' or d?'origins' or d->'data'?'contacts'
  or d->'qrStats'->>'lastCheckAt' is distinct from '2026-10-21' or d->'qrStats'->>'checks' is distinct from '1' or d->'qrStats'->'createdAt'<>'null'::jsonb then
  raise exception 'night detail without details: %',d-'history';end if;
 raise notice 'PASS: guest dates are venue business dates';
end $$;

-- Права: публичные функции — как задумано, внутренние — закрыты.
do $$declare f text;begin
 if not has_function_privilege('authenticated','public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[])','execute')
  or has_function_privilege('anon','public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[])','execute') then raise exception 'list privileges';end if;
 foreach f in array array['public.crm_guest_claim(boolean)','public.crm_guest_manual_pending()'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'service function privileges: %',f;end if;
 end loop;
 if not has_function_privilege('authenticated','public.crm_guest_detail(uuid,uuid,bigint)','execute')
  or has_function_privilege('anon','public.crm_guest_detail(uuid,uuid,bigint)','execute') then raise exception 'detail privileges';end if;
 foreach f in array array['private.crm_guest_seen(uuid,uuid[],uuid,date)','private.crm_notion_ts(text)','private.crm_notion_last_visit(jsonb)','private.crm_guest_claimable(private.crm_guest_jobs)',
  'private.crm_guest_projection(private.crm_guests,uuid,boolean)'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'private function open: %',f;end if;
 end loop;
 raise notice 'PASS: privileges';
end $$;

rollback;
