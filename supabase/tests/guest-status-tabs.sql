-- Гости: вкладки по статусам (миграция 507): вкладка «Без визитов» (p_status '{none}'),
-- числа вкладок (сумма статусов и «Без визитов» = «Все»), порядок «по вниманию» (cooling,
-- lost, none), «тихий» гость (контакт в сроке, «Не беспокоить») внизу и снова на месте после
-- визита, «Пропали» старше 180 дней видны, сортировки «Визитов» и «Средний чек», новые поля
-- строки, без права на подробности — без телефона, контакта, «Не беспокоить» и «тихих» (ни в
-- строке, ни в порядке), права. Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-status-tabs.sql
begin;

create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'FAIL: ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'FAIL: ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',current_setting(u),true),set_config('app.ctx_ready','0',true)
$f$;

-- Фикстуры: заведение B аккаунта владельца (seed) — активное у владельца; сотрудник B с
-- правом на гостей, но без подробностей.
do $$
declare u uuid;a uuid;vb uuid;r uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name)values(a,'QA tabs B')returning id into vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u,vb,'00000000-0000-0000-0000-000000000001','active');
 update public.profiles set active_venue_id=vb where id=u;
 if public.get_active_venue_id() is distinct from vb then raise exception 'FAIL: active venue B';end if;
 insert into public.roles(venue_id,name,code)values(vb,'QA tabs','qa_tabs')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in('crm.view_guests');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-tabs-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',vb)on conflict(id)do update set active_venue_id=vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,vb,r,'active');
 perform set_config('test.a',a::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.today',private.crm_venue_today(vb)::text,true);
end $$;
create function pg_temp.today() returns date language sql as $f$ select current_setting('test.today')::date $f$;
create function pg_temp.vb() returns uuid language sql as $f$ select current_setting('test.vb')::uuid $f$;
create function pg_temp.bd_start(d date) returns timestamptz language sql as $f$
 select (d::timestamp+make_interval(hours=>k.day_start)) at time zone k.tz from private.crm_hall_clock(pg_temp.vb()) k
$f$;
-- Гость B; со статусом — со строкой метрик (последний визит дней назад, визиты всего и за год, средний чек).
create function pg_temp.g(name text,status text default null,days int default null,v12 int default 0,avg numeric default null,total int default null,phone text default null) returns uuid language plpgsql as $f$
declare id uuid;begin
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)
  values(current_setting('test.a')::uuid,pg_temp.vb(),jsonb_build_object('name',name),phone) returning crm_guests.id into id;
 if status is not null then
  insert into private.crm_guest_metrics(account_id,venue_id,guest_id,visits_total,visits_12m,visits_90d,visits_prev_90d,last_visit,interval_days,avg_check_12m,status,status_since,brief)
   values(current_setting('test.a')::uuid,pg_temp.vb(),id,coalesce(total,greatest(v12,1)),v12,0,0,pg_temp.today()-days,7,avg,status,pg_temp.today()-1,'{"items":["Кальян"],"loves":["Чай"],"table":null}');
 end if;
 return id;
end $f$;
create function pg_temp.gid(name text) returns uuid language sql as $f$
 select id from private.crm_guests where account_id=current_setting('test.a')::uuid and local_data->>'name'=name
$f$;
create function pg_temp.list(status text[],sort text default 'attention',descending boolean default false) returns jsonb language sql as $f$
 select public.crm_guest_list(p_venue=>pg_temp.vb(),p_search=>'QA TAB',p_size=>100,p_sort=>sort,p_desc=>descending,p_status=>status)
$f$;
create function pg_temp.names(status text[],sort text default 'attention',descending boolean default false) returns text language sql as $f$
 select string_agg(e->'data'->>'name',',' order by n) from jsonb_array_elements(pg_temp.list(status,sort,descending)->'rows') with ordinality x(e,n)
$f$;
create function pg_temp.row(name text,status text[]) returns jsonb language sql as $f$
 select e from jsonb_array_elements(pg_temp.list(status)->'rows') e where e->'data'->>'name'=name
$f$;
create function pg_temp.cmd(action text,g uuid,channel text default null,outcome text default null) returns jsonb language sql as $f$
 select public.crm_guest_contact_command(pg_temp.vb(),action,g,channel,outcome,gen_random_uuid())
$f$;

-- 1. «Без визитов» и числа вкладок.
do $$
declare x jsonb;k text;s bigint:=0;m uuid;begin
 perform pg_temp.as_user('test.u');
 perform pg_temp.g('QA TAB c1','cooling',30,10,1000);
 perform pg_temp.g('QA TAB c2','cooling',30,10,2000,12,'9001234567');
 perform pg_temp.g('QA TAB c3','cooling',30,12,500);
 perform pg_temp.g('QA TAB l1','lost',100,2);
 perform pg_temp.g('QA TAB l2','lost',400,2);
 perform pg_temp.g('QA TAB l3','lost',20,2);
 perform pg_temp.g('QA TAB a1','active',3,20);
 perform pg_temp.g('QA TAB z none');perform pg_temp.g('QA TAB y none');perform pg_temp.g('QA TAB x none');
 -- Строка метрик без статуса (визит без даты) — тоже «Без визитов».
 m:=pg_temp.g('QA TAB w none','active',1,1);update private.crm_guest_metrics set status=null,last_visit=null where guest_id=m;
 -- Архивный и объединённый — нигде.
 m:=pg_temp.g('QA TAB archived','cooling',30,50,9000);update private.crm_guests set archived_at=now() where id=m;
 m:=pg_temp.g('QA TAB merged','cooling',30,50,9000);update private.crm_guests set merged_into=pg_temp.gid('QA TAB c1'),archived_at=now() where id=m;
 m:=pg_temp.g('QA TAB archived none');update private.crm_guests set archived_at=now() where id=m;
 if pg_temp.names('{none}','name') is distinct from 'QA TAB w none,QA TAB x none,QA TAB y none,QA TAB z none' then raise exception 'FAIL: none tab %',pg_temp.names('{none}','name');end if;
 x:=public.crm_guest_status_counts(pg_temp.vb());
 if (select array_agg(j order by j) from jsonb_object_keys(x) j) is distinct from array['active','all','cooling','lost','new','none','not_returned','one_time','returned','rules','slowing'] then raise exception 'FAIL: counts keys %',x;end if;
 for k in select jsonb_object_keys(x-'rules') loop
  if jsonb_typeof(x->k)<>'number' then raise exception 'FAIL: count % not a number %',k,x;end if;
  if k<>'all' then s:=s+(x->>k)::bigint;end if;
 end loop;
 if s<>(x->>'all')::bigint then raise exception 'FAIL: statuses + none <> all %',x;end if;
 if (x->>'cooling')::int<>3 or (x->>'lost')::int<>3 or (x->>'active')::int<>1 or (x->>'new')::int<>0 then raise exception 'FAIL: status counts %',x;end if;
 -- «Все» — та же база, что список без поиска и фильтров; «Без визитов» — вкладка без поиска.
 if (x->>'all')::bigint<>(public.crm_guest_list(p_venue=>pg_temp.vb())->>'total')::bigint then raise exception 'FAIL: all <> list total %',x;end if;
 if (x->>'none')::bigint<>(public.crm_guest_list(p_venue=>pg_temp.vb(),p_status=>'{none}')->>'total')::bigint then raise exception 'FAIL: none <> none tab total %',x;end if;
 if (x->>'none')::bigint<4 then raise exception 'FAIL: none count %',x;end if;
 -- «Без визитов» — только одна, без статусов рядом.
 perform pg_temp.fails(format('select public.crm_guest_list(p_venue=>%L::uuid,p_status=>%L::text[])',pg_temp.vb(),'{none,cooling}'),'Проверьте фильтры гостей');
 perform pg_temp.fails(format('select public.crm_guest_list(p_venue=>%L::uuid,p_status=>%L::text[])',pg_temp.vb(),'{none,none}'),'Проверьте фильтры гостей');
 perform pg_temp.fails(format('select public.crm_guest_list(p_venue=>%L::uuid,p_sort=>%L)',pg_temp.vb(),'bogus'),'Проверьте фильтры гостей');
 raise notice 'PASS: none tab, counts';
end $$;

-- 2. Порядок «по вниманию», «Пропали» без ограничения полугодом, «Визитов».
do $$
begin
 perform pg_temp.as_user('test.u');
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c3,QA TAB c2,QA TAB c1' then raise exception 'FAIL: cooling attention %',pg_temp.names('{cooling}');end if;
 if pg_temp.names('{lost}') is distinct from 'QA TAB l3,QA TAB l1,QA TAB l2' then raise exception 'FAIL: lost attention / older than 180 days %',pg_temp.names('{lost}');end if;
 if pg_temp.names('{none}') is distinct from 'QA TAB w none,QA TAB x none,QA TAB y none,QA TAB z none' then raise exception 'FAIL: none attention %',pg_temp.names('{none}');end if;
 -- Без одного статуса — по имени.
 if pg_temp.names('{cooling,lost}') is distinct from 'QA TAB c1,QA TAB c2,QA TAB c3,QA TAB l1,QA TAB l2,QA TAB l3' then raise exception 'FAIL: attention on two statuses %',pg_temp.names('{cooling,lost}');end if;
 if pg_temp.names(null) not like 'QA TAB a1,QA TAB c1,%' then raise exception 'FAIL: attention on all %',pg_temp.names(null);end if;
 -- «Визитов» — всего визитов (c1 — 10, c2 и c3 — по 12), ничья — имя.
 if pg_temp.names('{cooling}','visits',true) is distinct from 'QA TAB c2,QA TAB c3,QA TAB c1' then raise exception 'FAIL: visits desc %',pg_temp.names('{cooling}','visits',true);end if;
 if pg_temp.names('{cooling}','visits',false) is distinct from 'QA TAB c1,QA TAB c2,QA TAB c3' then raise exception 'FAIL: visits asc %',pg_temp.names('{cooling}','visits',false);end if;
 -- «Средний чек» — за год (c3 — 500, c1 — 1000, c2 — 2000), без чека — в конце, ничья — имя.
 perform pg_temp.g('QA TAB c4','cooling',30,1,null);
 perform pg_temp.g('QA TAB c0','cooling',30,1,1000);
 if pg_temp.names('{cooling}','avgCheck',true) is distinct from 'QA TAB c2,QA TAB c0,QA TAB c1,QA TAB c3,QA TAB c4' then raise exception 'FAIL: avgCheck desc %',pg_temp.names('{cooling}','avgCheck',true);end if;
 if pg_temp.names('{cooling}','avgCheck',false) is distinct from 'QA TAB c3,QA TAB c0,QA TAB c1,QA TAB c2,QA TAB c4' then raise exception 'FAIL: avgCheck asc %',pg_temp.names('{cooling}','avgCheck',false);end if;
 delete from private.crm_guest_metrics where guest_id in(pg_temp.gid('QA TAB c4'),pg_temp.gid('QA TAB c0'));
 delete from private.crm_guests where id in(pg_temp.gid('QA TAB c4'),pg_temp.gid('QA TAB c0'));
 raise notice 'PASS: attention order, lost without 180 days, visits and avgCheck sorts';
end $$;

-- 3. «Тихий» гость: контакт в сроке и «Не беспокоить» — внизу с пометкой; визит после
-- контакта — снова на своём месте.
do $$
declare c3 uuid:=pg_temp.gid('QA TAB c3');c2 uuid:=pg_temp.gid('QA TAB c2');r jsonb;c timestamptz;bd date;
 sn int:=(private.crm_guest_status_rules(pg_temp.vb())->>'contactSnoozeDays')::int;begin
 perform pg_temp.as_user('test.u');
 perform pg_temp.cmd('contacted',c3,'call','обещал прийти');
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c2,QA TAB c1,QA TAB c3' then raise exception 'FAIL: contacted to bottom %',pg_temp.names('{cooling}');end if;
 r:=pg_temp.row('QA TAB c3','{cooling}');
 select created_at into c from private.crm_guest_contacts where guest_id=c3;
 select private.crm_business_date(c,k.tz,k.day_start) into bd from private.crm_hall_clock(pg_temp.vb()) k;
 if r->'quiet'<>'true' or r->'dnd'<>'false' or (r->'lastContact'->>'at')::timestamptz is distinct from c or r->'lastContact'->>'date' is distinct from bd::text
  or r->'lastContact'->>'channel'<>'call' or r->'lastContact'->>'outcome'<>'обещал прийти' then raise exception 'FAIL: quiet row %',r;end if;
 perform pg_temp.cmd('dnd_set',c2);
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c1,QA TAB c3,QA TAB c2' then raise exception 'FAIL: dnd to bottom %',pg_temp.names('{cooling}');end if;
 r:=pg_temp.row('QA TAB c2','{cooling}');
 if r->'quiet'<>'true' or r->'dnd'<>'true' or r->'lastContact'<>'null' then raise exception 'FAIL: dnd row %',r;end if;
 -- Визит в день контакта — ещё тихий; визит после — нет (контакт остаётся в строке).
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-1) where guest_id=c3;
 update private.crm_guest_metrics set last_visit=pg_temp.today()-1 where guest_id=c3;
 if pg_temp.row('QA TAB c3','{cooling}')->'quiet'<>'true' then raise exception 'FAIL: visit on contact day unquiets';end if;
 update private.crm_guest_metrics set last_visit=pg_temp.today() where guest_id=c3;
 r:=pg_temp.row('QA TAB c3','{cooling}');
 if r->'quiet'<>'false' or r->'lastContact' is null or r->'lastContact'='null' then raise exception 'FAIL: visit after contact %',r;end if;
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c3,QA TAB c1,QA TAB c2' then raise exception 'FAIL: back in place after visit %',pg_temp.names('{cooling}');end if;
 -- Срок (порог заведения): контакт в рабочий день сегодня−snooze — ещё тихий (и в строке, и в
 -- порядке), сегодня−snooze−1 и старше — нет. Начало рабочего дня — самый старый момент дня D.
 update private.crm_guest_metrics set last_visit=pg_temp.today()-30 where guest_id=c3;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-sn-1) where guest_id=c3;
 if pg_temp.row('QA TAB c3','{cooling}')->'quiet'<>'false' then raise exception 'FAIL: quiet after snooze';end if;
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c3,QA TAB c1,QA TAB c2' then raise exception 'FAIL: order after snooze %',pg_temp.names('{cooling}');end if;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-sn) where guest_id=c3;
 if pg_temp.row('QA TAB c3','{cooling}')->'quiet'<>'true' then raise exception 'FAIL: not quiet on last snooze day';end if;
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c1,QA TAB c3,QA TAB c2' then raise exception 'FAIL: order on last snooze day %',pg_temp.names('{cooling}');end if;
 -- Давний контакт (год назад) тихим не делает ни в строке, ни в порядке.
 update private.crm_guest_contacts set created_at=now()-interval '1 year' where guest_id=c3;
 if pg_temp.row('QA TAB c3','{cooling}')->'quiet'<>'false' or pg_temp.names('{cooling}') is distinct from 'QA TAB c3,QA TAB c1,QA TAB c2' then raise exception 'FAIL: old contact quiets %',pg_temp.names('{cooling}');end if;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-sn) where guest_id=c3;
 -- Порог из правил заведения: 30 дней — контакт сегодня−30 снова тихий (в порядке тоже).
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_id,actor_name)
  values(current_setting('test.a')::uuid,pg_temp.vb(),coalesce((select max(version) from private.crm_guest_rules where venue_id=pg_temp.vb()),0)+1,
   '{"autoRead":false,"intervalMinutes":60,"birthdayToday":false,"birthdayUpcoming":false,"leadDays":14,"groupTransitions":false,"groupId":4,"birthdayHour":0,"birthdayMinute":0,"groupHour":0,"groupMinute":0,"statuses":{"contactSnoozeDays":30}}',
   'QA tabs',current_setting('test.u')::uuid,'QA');
 if (private.crm_guest_status_rules(pg_temp.vb())->>'contactSnoozeDays')::int<>30 then raise exception 'FAIL: fixture snooze rule';end if;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-30) where guest_id=c3;
 if pg_temp.row('QA TAB c3','{cooling}')->'quiet'<>'true' or pg_temp.names('{cooling}') is distinct from 'QA TAB c1,QA TAB c3,QA TAB c2' then raise exception 'FAIL: venue snooze rule %',pg_temp.names('{cooling}');end if;
 if (public.crm_guest_status_counts(pg_temp.vb())->'rules'->>'contactSnoozeDays')::int<>30 or (public.crm_guest_status_counts(pg_temp.vb())->'rules'->>'newDays')::int<>30 then raise exception 'FAIL: counts rules %',public.crm_guest_status_counts(pg_temp.vb())->'rules';end if;
 delete from private.crm_guest_rules where venue_id=pg_temp.vb() and reason='QA tabs';
 if (public.crm_guest_status_counts(pg_temp.vb())->'rules'->>'contactSnoozeDays')::int<>14 then raise exception 'FAIL: counts rules default';end if;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-sn) where guest_id=c3;
 -- «Без визитов»: контакт — внизу вкладки.
 perform pg_temp.cmd('contacted',pg_temp.gid('QA TAB w none'),'telegram',null);
 if pg_temp.names('{none}') is distinct from 'QA TAB x none,QA TAB y none,QA TAB z none,QA TAB w none' then raise exception 'FAIL: none quiet %',pg_temp.names('{none}');end if;
 -- Контакт в другом заведении тихим не делает.
 update private.crm_guest_contacts set venue_id=(select id from public.venues where account_id=current_setting('test.a')::uuid and id<>pg_temp.vb() and archived_at is null limit 1)
  where guest_id=pg_temp.gid('QA TAB w none');
 if pg_temp.row('QA TAB w none','{none}')->'quiet'<>'false' then raise exception 'FAIL: other venue contact quiets';end if;
 raise notice 'PASS: quiet guests';
end $$;

-- 4. Поля строки.
do $$
declare r jsonb;begin
 perform pg_temp.as_user('test.u');
 r:=pg_temp.row('QA TAB c1','{cooling}');
 if r->'visitsTotal'<>'10' or r->'visits12m'<>'10' or (r->>'intervalDays')::numeric<>7 or (r->>'avgCheck12m')::numeric<>1000
  or r->'brief'->'loves' is distinct from '["Чай"]' or r->'quiet'<>'false' or r->'dnd'<>'false' or r->'lastContact'<>'null' or r->>'status'<>'cooling' then raise exception 'FAIL: row fields %',r;end if;
 r:=pg_temp.row('QA TAB c2','{cooling}');
 if r->>'phone' is distinct from '+79001234567' or r->'visitsTotal'<>'12' then raise exception 'FAIL: row phone/total %',r;end if;
 r:=pg_temp.row('QA TAB x none','{none}');
 if r->'visitsTotal'<>'0' or r->'visits12m'<>'0' or r->'avgCheck12m'<>'null' or r->'brief'<>'null' or r->'quiet'<>'false' or r->'status'<>'null' then raise exception 'FAIL: none row %',r;end if;
 -- Новые поля — и на «Все».
 r:=(select e from jsonb_array_elements(pg_temp.list(null,'name')->'rows') e where e->'data'->>'name'='QA TAB c3');
 if r->'quiet'<>'true' or r->'lastContact'='null' or r->'visitsTotal'<>'12' then raise exception 'FAIL: all-tab row %',r;end if;
 raise notice 'PASS: row fields';
end $$;

-- 4б. Объединённая карточка: строка метрик живёт до пересчёта, но не используется нигде —
-- 0 визитов, без статуса, «Без визитов» в архиве, не в статусе, в числах «Все» её нет.
do $$
declare m uuid;r jsonb;x jsonb;y jsonb;begin
 perform pg_temp.as_user('test.u');
 x:=public.crm_guest_status_counts(pg_temp.vb());
 m:=pg_temp.g('QA TAB merged2','cooling',30,40,5000,40);
 update private.crm_guests set merged_into=pg_temp.gid('QA TAB c1'),archived_at=now() where id=m;
 if not exists(select 1 from private.crm_guest_metrics where guest_id=m) then raise exception 'FAIL: fixture merged metrics row';end if;
 y:=public.crm_guest_status_counts(pg_temp.vb());
 if y is distinct from x then raise exception 'FAIL: merged card in counts % %',x,y;end if;
 r:=(select e from jsonb_array_elements(public.crm_guest_list(p_venue=>pg_temp.vb(),p_search=>'QA TAB merged2',p_archived=>true,p_status=>'{none}')->'rows') e);
 if r is null or r->'visitsTotal'<>'0' or r->'visits12m'<>'0' or r->'avgCheck12m'<>'null' or r->'status'<>'null' or r->'brief'<>'null' then raise exception 'FAIL: merged row in archive none %',r;end if;
 if (public.crm_guest_list(p_venue=>pg_temp.vb(),p_search=>'QA TAB merged2',p_archived=>true,p_status=>'{cooling}')->>'total')::int<>0 then raise exception 'FAIL: merged card in status tab';end if;
 r:=(select e from jsonb_array_elements(public.crm_guest_list(p_venue=>pg_temp.vb(),p_search=>'QA TAB merged2',p_archived=>true)->'rows') e);
 if r->'visitsTotal'<>'0' or r->'status'<>'null' then raise exception 'FAIL: merged row in archive %',r;end if;
 -- Сортировка «Визитов» в архиве: объединённая — как 0 визитов (после архивного с визитами).
 if (select string_agg(e->'data'->>'name',',' order by n) from jsonb_array_elements(public.crm_guest_list(p_venue=>pg_temp.vb(),p_search=>'QA TAB',p_archived=>true,p_sort=>'visits',p_desc=>true,p_size=>100)->'rows') with ordinality t(e,n))
  is distinct from 'QA TAB archived,QA TAB archived none,QA TAB merged,QA TAB merged2' then raise exception 'FAIL: merged visits sort';end if;
 raise notice 'PASS: merged card metrics unused';
end $$;

-- 5. Без права на подробности: вкладки и числа есть, телефона, контакта и «Не беспокоить» — нет;
-- «тихих» тоже нет — ни пометки в строке, ни места внизу (иначе порядок выдал бы контакт).
do $$
declare r jsonb;begin
 perform pg_temp.as_user('test.u');
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c1,QA TAB c3,QA TAB c2' then raise exception 'FAIL: fixture quiet with details %',pg_temp.names('{cooling}');end if;
 perform pg_temp.as_user('test.m');
 if (public.crm_guest_status_counts(pg_temp.vb())->>'cooling')::int<>3 then raise exception 'FAIL: counts without details';end if;
 if pg_temp.names('{cooling}') is distinct from 'QA TAB c3,QA TAB c2,QA TAB c1' then raise exception 'FAIL: order without details %',pg_temp.names('{cooling}');end if;
 r:=pg_temp.row('QA TAB c2','{cooling}');
 if r->'phone'<>'null' or r->'lastContact'<>'null' or r->'dnd'<>'null' or r->'quiet'<>'false' or r->'visitsTotal'<>'12' then raise exception 'FAIL: row without details %',r;end if;
 r:=pg_temp.row('QA TAB c3','{cooling}');
 if r->'lastContact'<>'null' or r->'dnd'<>'null' or r->'quiet'<>'false' then raise exception 'FAIL: contacted row without details %',r;end if;
 raise notice 'PASS: without details';
end $$;

-- 6. Права и доступ.
do $$
declare f text:='public.crm_guest_status_counts(uuid)';begin
 if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'FAIL: privileges %',f;end if;
 f:='public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[])';
 if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'FAIL: privileges %',f;end if;
 f:='private.crm_guest_quiet(uuid,uuid,uuid[])';
 if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'FAIL: internal %',f;end if;
 perform pg_temp.as_user('test.u');
 perform pg_temp.fails(format('select public.crm_guest_status_counts(%L::uuid)',(select id from public.venues where account_id=current_setting('test.a')::uuid and id<>pg_temp.vb() and archived_at is null limit 1)),'Заведение изменилось или недоступно');
 perform pg_temp.as_user('test.m');
 update public.role_permissions set granted=false where role_id=(select role_id from public.user_venue_roles where user_id=current_setting('test.m')::uuid and venue_id=pg_temp.vb())
  and permission_id=(select id from public.permissions where code='crm.view_guests');
 perform pg_temp.fails(format('select public.crm_guest_status_counts(%L::uuid)',pg_temp.vb()),'Нет доступа к гостям');
 raise notice 'PASS: privileges';
end $$;

rollback;
