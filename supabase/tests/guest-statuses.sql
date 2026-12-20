-- Статусы гостей (миграция 481): чистая функция статуса по таблице статусов и порогам,
-- пороги заведения с подстановкой значений по умолчанию, пересчёт метрик (визит — рабочий
-- день: чек, чек накоплений Quick Resto, резерв; «Последний визит» Notion), status_since,
-- заведения к суточному пересчёту (сбойное — час в стороне); статус в списке (фильтр), карточке и «Резервах», пороги
-- в правилах гостей (сохранение пересчитывает сразу), права.
-- Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-statuses.sql
begin;

-- Статус с порогами по умолчанию: N, d, I, последний перерыв, визитов за 90 и за прошлые 90.
create function pg_temp.st(n int,d int,i numeric,gap int,v90 int,vp int,r jsonb default null) returns text language sql as $f$
 select private.crm_guest_status(n,d,i,gap,v90,vp,r)
$f$;
create function pg_temp.eq(got text,want text,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL: % — % вместо %',what,coalesce(got,'null'),coalesce(want,'null');end if;end $f$;

-- 1. Таблица статусов: каждая строка и границы.
do $$begin
 perform pg_temp.eq(pg_temp.st(1,10,null,null,1,0),'new','new');
 perform pg_temp.eq(pg_temp.st(1,30,null,null,1,0),'new','new d=30');
 perform pg_temp.eq(pg_temp.st(1,31,null,null,0,0),'not_returned','not_returned d=31');
 perform pg_temp.eq(pg_temp.st(1,180,null,null,0,0),'not_returned','not_returned d=180');
 perform pg_temp.eq(pg_temp.st(1,181,null,null,0,0),'one_time','one_time d=181');
 perform pg_temp.eq(pg_temp.st(3,95,7,7,0,0),'lost','lost I=7 d=95');
 perform pg_temp.eq(pg_temp.st(3,90,7,7,0,0),'cooling','I=7 d=90 — ещё не lost (порог 90 строгий)');
 perform pg_temp.eq(pg_temp.st(3,20,7,7,1,0),'cooling','cooling I=7 d=20');
 perform pg_temp.eq(pg_temp.st(3,14,7,7,1,0),'active','I=7 d=14 — порог cooling строгий');
 -- Редкий гость I=60: cooling с d > 120, lost с d > 240. d=100 — оба порога не пройдены.
 perform pg_temp.eq(pg_temp.st(3,100,60,60,1,1),'active','I=60 d=100 (порог cooling 2·60=120)');
 perform pg_temp.eq(pg_temp.st(3,121,60,60,0,1),'cooling','I=60 d=121 — cooling, не lost');
 perform pg_temp.eq(pg_temp.st(3,241,60,60,0,0),'lost','I=60 d=241');
 perform pg_temp.eq(pg_temp.st(3,5,7,200,1,0),'returned','returned');
 perform pg_temp.eq(pg_temp.st(3,30,20,200,1,0),'returned','returned d=30');
 perform pg_temp.eq(pg_temp.st(3,31,20,200,1,0),'active','returned d=31 — уже не вернулся');
 perform pg_temp.eq(pg_temp.st(3,5,7,90,1,0),'active','перерыв 90 не длиннее порога lost');
 perform pg_temp.eq(pg_temp.st(3,5,30,100,1,0),'active','перерыв 100 не длиннее порога lost 4·30=120');
 perform pg_temp.eq(pg_temp.st(10,3,7,7,2,4),'slowing','slowing 2 ≤ 0,5·4');
 perform pg_temp.eq(pg_temp.st(10,3,7,7,3,4),'active','3 > 0,5·4');
 perform pg_temp.eq(pg_temp.st(10,3,7,7,1,3),'active','прошлых 90 меньше 4');
 perform pg_temp.eq(pg_temp.st(5,3,7,7,3,3),'active','active');
 perform pg_temp.eq(pg_temp.st(2,3,null,null,1,0),'active','N=2 без перерыва (Notion + наш визит)');
 perform pg_temp.eq(pg_temp.st(0,3,null,null,0,0),null,'без визитов');
 perform pg_temp.eq(pg_temp.st(null,null,null,null,null,null),null,'пусто');
 -- Пороги из правил: отсутствующий ключ — значение по умолчанию.
 perform pg_temp.eq(pg_temp.st(3,20,7,7,1,0,'{"coolingMinDays":30}'),'active','coolingMinDays 30, I=7, d=20');
 perform pg_temp.eq(pg_temp.st(3,31,7,7,1,0,'{"coolingMinDays":30}'),'cooling','coolingMinDays 30, d=31');
 perform pg_temp.eq(pg_temp.st(1,40,null,null,0,0,'{"newDays":45}'),'new','newDays 45');
 perform pg_temp.eq(pg_temp.st(10,3,7,7,3,4,'{"trendRatio":0.8}'),'slowing','trendRatio 0,8');
 if not (select p.provolatile='i' from pg_proc p where p.oid='private.crm_guest_status(integer,integer,numeric,integer,integer,integer,jsonb)'::regprocedure) then
  raise exception 'FAIL: crm_guest_status не immutable';end if;
 raise notice 'PASS: status table, boundaries and rule overrides';
end $$;

-- Фикстуры: заведение B аккаунта владельца (seed), гости, связи с картой.
do $$
declare u uuid;a uuid;va uuid;vb uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA guest statuses B')returning id into vb;
 perform set_config('test.a',a::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.today',private.crm_venue_today(vb)::text,true);
end $$;
create function pg_temp.today() returns date language sql as $f$ select current_setting('test.today')::date $f$;
create function pg_temp.mk(name text,home boolean default true) returns uuid language sql as $f$
 insert into private.crm_guests(account_id,venue_id,local_data)
 values(current_setting('test.a')::uuid,case when home then current_setting('test.vb')::uuid end,jsonb_build_object('name',name)) returning id
$f$;
create function pg_temp.link(g uuid,qr bigint) returns void language sql as $f$
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,g,qr)
$f$;
create function pg_temp.chk(id bigint,qr bigint,days int,total numeric,staff boolean default false) returns void language sql as $f$
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,qr_id,total,staff)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,id,pg_temp.today()-days,qr,total,staff)
$f$;
-- Операция накоплений: время — полдень UTC дня «сегодня − days» (рабочая дата та же).
create function pg_temp.acc(tran text,id bigint,qr bigint,days int,approved boolean default true) returns void language sql as $f$
 insert into private.crm_guest_qr_checks(account_id,venue_id,tran_id,order_id,qr_id,reg_time,total,approved)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,tran,id,qr,((pg_temp.today()-days)+time '12:00') at time zone 'UTC',500,approved)
$f$;
create function pg_temp.res(g uuid,days int,state text default 'finished',voided boolean default false) returns uuid language sql as $f$
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel,voided)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,g,pg_temp.today()-days,((pg_temp.today()-days)+time '18:00') at time zone 'UTC',120,2,state,
  ((pg_temp.today()-days)+time '18:00') at time zone 'UTC',case when state='finished' then ((pg_temp.today()-days)+time '20:00') at time zone 'UTC' end,'call',voided)
 returning id
$f$;
create function pg_temp.notion(g uuid,days int) returns void language sql as $f$
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,data)
 values(current_setting('test.a')::uuid,g,'notion','qa-st-'||g,jsonb_build_object('fields',jsonb_build_object('Последний визит',(pg_temp.today()-days)::text)))
$f$;
create function pg_temp.m(g uuid) returns private.crm_guest_metrics language sql as $f$
 select * from private.crm_guest_metrics where venue_id=current_setting('test.vb')::uuid and guest_id=g
$f$;

-- 2. Пересчёт: источники визитов, один визит на день, Notion, объединённые, сотрудники.
do $$
declare g1 uuid;g2 uuid;g3 uuid;g4 uuid;g4b uuid;g5 uuid;g6 uuid;g7 uuid;g8 uuid;m private.crm_guest_metrics;n integer;vb uuid:=current_setting('test.vb')::uuid;begin
 -- g1: чек 480 по карте и резерв в тот же день — один визит; чек сотрудника по той же карте
 -- (и его операция накоплений) — не визит; отменённый резерв — не визит.
 g1:=pg_temp.mk('QA ST card+res');perform pg_temp.link(g1,601);
 perform pg_temp.chk(7001,601,10,1000);perform pg_temp.chk(7010,601,10,500);
 perform pg_temp.res(g1,10);
 perform pg_temp.chk(7005,601,3,700,true);perform pg_temp.acc('t7005',7005,601,3);
 perform pg_temp.res(g1,2,'finished',true);
 -- g2: «Последний визит» Notion 400 дней назад и наш резерв 5 дней назад — N=2, не new.
 g2:=pg_temp.mk('QA ST notion');perform pg_temp.res(g2,5,'seated');perform pg_temp.notion(g2,400);
 -- g3: чек 480 (40 дней) и та же операция накоплений — один визит; чек накоплений без 480
 -- (две операции, позднее списание на другой день — визит по самой ранней); отменённая
 -- операция без подтверждённой — не визит.
 g3:=pg_temp.mk('QA ST qr');perform pg_temp.link(g3,602);
 perform pg_temp.chk(7002,602,40,800);perform pg_temp.acc('t7002',7002,602,40);
 perform pg_temp.acc('t7003a',7003,602,20);perform pg_temp.acc('t7003b',7003,602,19);
 perform pg_temp.acc('t7004',7004,602,15,false);
 -- g4b объединён в g4; резерв, оставшийся у g4b, — визит g4; у g4b строки нет.
 g4:=pg_temp.mk('QA ST keep');g4b:=pg_temp.mk('QA ST merged');
 update private.crm_guests set merged_into=g4 where id=g4b;
 perform pg_temp.res(g4b,100);perform pg_temp.res(g4,60);perform pg_temp.res(g4,20);
 -- g5: визитов нет — строки нет. g6: только Notion, домашнее заведение B — один визит.
 -- g7: только Notion, карточка не из B — не в метриках B.
 g5:=pg_temp.mk('QA ST none');
 g6:=pg_temp.mk('QA ST notion only');perform pg_temp.notion(g6,200);
 g7:=pg_temp.mk('QA ST notion elsewhere',false);perform pg_temp.notion(g7,200);
 -- g8: Notion позже нашего визита — d от Notion, N не растёт.
 g8:=pg_temp.mk('QA ST notion later');perform pg_temp.res(g8,50);perform pg_temp.notion(g8,8);
 perform set_config('test.g1',g1::text,true);perform set_config('test.g2',g2::text,true);perform set_config('test.g3',g3::text,true);
 perform set_config('test.g4',g4::text,true);perform set_config('test.g4b',g4b::text,true);

 if not vb=any(public.crm_guest_metrics_due()) then raise exception 'FAIL: due без пересчёта не отдаёт заведение';end if;
 n:=public.crm_guest_metrics_refresh(vb);
 if n is distinct from 6 then raise exception 'FAIL: refresh rows %',n;end if;

 m:=pg_temp.m(g1);
 if m.visits_total is distinct from 1 or m.visits_12m is distinct from 1 or m.visits_90d is distinct from 1 or m.visits_prev_90d is distinct from 0 or m.first_visit is distinct from pg_temp.today()-10 or m.last_visit is distinct from pg_temp.today()-10
  or m.interval_days is not null or m.last_gap_days is not null or m.avg_check_12m is distinct from 1500 or m.avg_check_90d is distinct from 1500 or m.status is distinct from 'new' or m.status_since is distinct from pg_temp.today()
  or m.account_id is distinct from current_setting('test.a')::uuid or m.computed_at is null then
  raise exception 'FAIL: g1 %',row_to_json(m);end if;
 m:=pg_temp.m(g2);
 if m.visits_total is distinct from 2 or m.visits_12m is distinct from 1 or m.first_visit is distinct from pg_temp.today()-400 or m.last_visit is distinct from pg_temp.today()-5 or m.status is distinct from 'active'
  or m.interval_days is not null or m.last_gap_days is not null or m.avg_check_12m is not null then raise exception 'FAIL: g2 (Notion) %',row_to_json(m);end if;
 m:=pg_temp.m(g3);
 if m.visits_total is distinct from 2 or m.first_visit is distinct from pg_temp.today()-40 or m.last_visit is distinct from pg_temp.today()-20 or m.last_gap_days is distinct from 20 or m.interval_days is distinct from 20
  or m.avg_check_12m is distinct from 800 or m.avg_check_90d is distinct from 800 or m.status is distinct from 'active' then raise exception 'FAIL: g3 (qr) %',row_to_json(m);end if;
 m:=pg_temp.m(g4);
 if m.visits_total is distinct from 3 or m.first_visit is distinct from pg_temp.today()-100 or m.last_gap_days is distinct from 40 or m.interval_days is distinct from 40 or m.visits_90d is distinct from 2 or m.visits_prev_90d is distinct from 1
  or m.status is distinct from 'active' then raise exception 'FAIL: g4 (merged) %',row_to_json(m);end if;
 if (pg_temp.m(g4b)).guest_id is not null or (pg_temp.m(g5)).guest_id is not null or (pg_temp.m(g7)).guest_id is not null then
  raise exception 'FAIL: rows for merged / no visits / other venue Notion';end if;
 m:=pg_temp.m(g6);
 if m.visits_total is distinct from 1 or m.visits_12m is distinct from 0 or m.last_visit is distinct from pg_temp.today()-200 or m.status is distinct from 'one_time' then raise exception 'FAIL: g6 (Notion only) %',row_to_json(m);end if;
 m:=pg_temp.m(g8);
 if m.visits_total is distinct from 1 or m.first_visit is distinct from pg_temp.today()-50 or m.last_visit is distinct from pg_temp.today()-8 or m.status is distinct from 'new' then raise exception 'FAIL: g8 (Notion later) %',row_to_json(m);end if;
 if vb=any(public.crm_guest_metrics_due()) then raise exception 'FAIL: due после полного пересчёта отдаёт заведение';end if;
 raise notice 'PASS: refresh — check+reservation one visit, Notion adds a visit, QR accruals deduped, staff/voided/merged';
end $$;

-- 3. Интервал: медиана перерывов за 12 месяцев; меньше двух за 12 месяцев — за всё время.
do $$
declare g uuid;m private.crm_guest_metrics;vb uuid:=current_setting('test.vb')::uuid;begin
 g:=pg_temp.mk('QA ST interval');
 -- Визиты: 700, 500 (перерыв 200), 300 (200), 100 (200), 90 (10), 80 (10), 2 (78) дней назад.
 -- За 12 месяцев: 300→100→90→80→2 — перерывы 200,10,10,78 (перерыв 500→300 не в окне) → медиана 44.
 perform pg_temp.res(g,700);perform pg_temp.res(g,500);perform pg_temp.res(g,300);perform pg_temp.res(g,100);
 perform pg_temp.res(g,90);perform pg_temp.res(g,80);perform pg_temp.res(g,2);
 perform public.crm_guest_metrics_refresh(vb,array[g]);
 m:=pg_temp.m(g);
 if m.visits_total is distinct from 7 or m.visits_12m is distinct from 5 or m.interval_days is distinct from 44 or m.last_gap_days is distinct from 78 or m.status is distinct from 'active' then raise exception 'FAIL: interval 12m %',row_to_json(m);end if;
 -- Один перерыв за 12 месяцев — медиана за всё время.
 g:=pg_temp.mk('QA ST interval all');
 perform pg_temp.res(g,900);perform pg_temp.res(g,800);perform pg_temp.res(g,500);perform pg_temp.res(g,10);
 perform public.crm_guest_metrics_refresh(vb,array[g]);
 m:=pg_temp.m(g);
 -- Перерывы 100, 300, 490 → медиана 300; последний 490 > max(90, 4·300=1200)? нет → не returned.
 if m.interval_days is distinct from 300 or m.last_gap_days is distinct from 490 or m.status is distinct from 'active' then raise exception 'FAIL: interval all time %',row_to_json(m);end if;
 -- Вернулся: перерыв 200 при интервале 7.
 g:=pg_temp.mk('QA ST returned');
 perform pg_temp.res(g,226);perform pg_temp.res(g,219);perform pg_temp.res(g,212);perform pg_temp.res(g,205);perform pg_temp.res(g,5);
 perform public.crm_guest_metrics_refresh(vb,array[g]);
 m:=pg_temp.m(g);
 if m.status is distinct from 'returned' then raise exception 'FAIL: returned %',row_to_json(m);end if;
 raise notice 'PASS: interval — 12-month median, all-time fallback; returned';
end $$;

-- 4. status_since: не меняется без смены статуса, меняется при смене; частичный пересчёт
-- не отмечает заведение пересчитанным; гость без визитов теряет строку.
do $$
declare g1 uuid:=current_setting('test.g1')::uuid;m private.crm_guest_metrics;vb uuid:=current_setting('test.vb')::uuid;begin
 update private.crm_guest_metrics set status_since='2020-01-01' where venue_id=vb and guest_id=g1;
 perform public.crm_guest_metrics_refresh(vb);
 perform public.crm_guest_metrics_refresh(vb,array[g1]);
 m:=pg_temp.m(g1);
 if m.status is distinct from 'new' or m.status_since is distinct from '2020-01-01' then raise exception 'FAIL: status_since changed without status change %',row_to_json(m);end if;
 update private.crm_guest_checks set business_date=pg_temp.today()-100 where venue_id=vb and order_id in(7001,7010);
 update public.reservations set business_date=pg_temp.today()-100 where guest_id=g1 and not voided;
 delete from private.crm_guest_metrics_runs where venue_id=vb;
 perform public.crm_guest_metrics_refresh(vb,array[g1]);
 m:=pg_temp.m(g1);
 if m.status is distinct from 'not_returned' or m.status_since is distinct from pg_temp.today() or m.last_visit is distinct from pg_temp.today()-100 or m.avg_check_90d is not null or m.avg_check_12m is distinct from 1500 then
  raise exception 'FAIL: status change %',row_to_json(m);end if;
 if not vb=any(public.crm_guest_metrics_due()) then raise exception 'FAIL: partial refresh marked venue refreshed';end if;
 -- Визиты исчезли — строка уходит (и при пересчёте по гостю, и по объединённой карточке).
 delete from private.crm_guest_checks where venue_id=vb and order_id in(7001,7010);
 update public.reservations set voided=true where guest_id=g1;
 perform public.crm_guest_metrics_refresh(vb,array[g1]);
 if (pg_temp.m(g1)).guest_id is not null then raise exception 'FAIL: row of guest without visits kept';end if;
 -- Пересчёт по объединённой карточке пересчитывает оставшуюся.
 update public.reservations set business_date=pg_temp.today()-1 where guest_id=current_setting('test.g4b')::uuid;
 perform public.crm_guest_metrics_refresh(vb,array[current_setting('test.g4b')::uuid]);
 m:=pg_temp.m(current_setting('test.g4')::uuid);
 if m.last_visit is distinct from pg_temp.today()-1 or m.visits_total is distinct from 3 then raise exception 'FAIL: refresh by merged card %',row_to_json(m);end if;
 raise notice 'PASS: status_since stable, changes with status; partial refresh; stale rows removed; merged card';
end $$;

-- 5. Пороги заведения: значения по умолчанию, ключи из правил, значения вне границ — по
-- умолчанию; пересчёт берёт пороги заведения (минимум «Остывает», окно trendDays).
do $$
declare vb uuid:=current_setting('test.vb')::uuid;r jsonb;g uuid;m private.crm_guest_metrics;begin
 r:=private.crm_guest_status_rules(vb);
 if r is distinct from '{"coolingFactor":2,"coolingMinDays":14,"lostFactor":4,"lostMinDays":90,"newDays":30,"oneTimeDays":180,"trendDays":90,"trendRatio":0.5,"trendMin":4,"returnedDays":30,"contactSnoozeDays":14}'::jsonb then
  raise exception 'FAIL: default rules %',r;end if;
 -- Визиты 50, 27, 24, 20 дней назад: перерывы 23, 3, 4 → I=4, d=20 > max(14, 8) — cooling;
 -- окно 90: за последние 90 — 4, за прошлые — 0.
 g:=pg_temp.mk('QA ST rules');
 perform pg_temp.res(g,50);perform pg_temp.res(g,27);perform pg_temp.res(g,24);perform pg_temp.res(g,20);
 perform public.crm_guest_metrics_refresh(vb,array[g]);
 m:=pg_temp.m(g);
 if m.interval_days is distinct from 4 or m.status is distinct from 'cooling' or m.visits_90d is distinct from 4 or m.visits_prev_90d is distinct from 0 then
  raise exception 'FAIL: before rules %',row_to_json(m);end if;
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_name)
 values(current_setting('test.a')::uuid,vb,1,'{"statuses":{"coolingMinDays":30,"lostFactor":99,"newDays":"45","trendRatio":0.7,"trendDays":30}}','QA','QA');
 r:=private.crm_guest_status_rules(vb);
 if r->'coolingMinDays' is distinct from '30' or r->'lostFactor' is distinct from '4' or r->'newDays' is distinct from '30' or r->'trendRatio' is distinct from '0.7'
  or r->'lostMinDays' is distinct from '90' or r->'trendDays' is distinct from '30' then
  raise exception 'FAIL: venue rules %',r;end if;
 -- Минимум «Остывает» 30: d=20 — active; окно 30: последние 30 — 3 (27, 24, 20), прошлые 30 — 1 (50).
 perform public.crm_guest_metrics_refresh(vb);
 m:=pg_temp.m(g);
 if m.status is distinct from 'active' or m.visits_90d is distinct from 3 or m.visits_prev_90d is distinct from 1 then
  raise exception 'FAIL: refresh with venue rules %',row_to_json(m);end if;
 raise notice 'PASS: status rules — defaults, venue overrides, out-of-range ignored; refresh uses venue thresholds and trendDays window';
end $$;

-- 5а. Первый полный пересчёт заведения запоминается один раз.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;x private.crm_guest_metrics_runs;begin
 select * into x from private.crm_guest_metrics_runs where venue_id=vb;
 if x.first_refreshed_at is null or x.refreshed_at is null then raise exception 'FAIL: runs after first refresh %',row_to_json(x);end if;
 update private.crm_guest_metrics_runs set first_refreshed_at='2020-01-01T00:00:00Z',refreshed_at=now()-interval '1 day' where venue_id=vb;
 perform public.crm_guest_metrics_refresh(vb);
 select * into x from private.crm_guest_metrics_runs where venue_id=vb;
 if x.first_refreshed_at is distinct from '2020-01-01T00:00:00Z'::timestamptz or x.refreshed_at is distinct from now() then
  raise exception 'FAIL: first_refreshed_at changed or refreshed_at not updated %',row_to_json(x);end if;
 raise notice 'PASS: first_refreshed_at set once';
end $$;

-- 5б. Сбой полного пересчёта: заведение час не берётся в очередь; успешный пересчёт снимает
-- отметку; первое же упавшее заведение — строка без refreshed_at, статус без statusSince.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;x private.crm_guest_metrics_runs;begin
 update private.crm_guest_metrics_runs set refreshed_at=now()-interval '1 day' where venue_id=vb;
 if not vb=any(public.crm_guest_metrics_due()) then raise exception 'FAIL: due без свежего пересчёта не отдаёт заведение';end if;
 perform public.crm_guest_metrics_failed(vb,'QA failure');
 select * into x from private.crm_guest_metrics_runs where venue_id=vb;
 if x.failed_at is distinct from now() or x.last_error is distinct from 'QA failure' or x.first_refreshed_at is null then raise exception 'FAIL: failed run %',row_to_json(x);end if;
 if vb=any(public.crm_guest_metrics_due()) then raise exception 'FAIL: due отдаёт заведение со свежим сбоем';end if;
 update private.crm_guest_metrics_runs set failed_at=now()-interval '61 minutes' where venue_id=vb;
 if not vb=any(public.crm_guest_metrics_due()) then raise exception 'FAIL: due не отдаёт заведение через час после сбоя';end if;
 perform public.crm_guest_metrics_refresh(vb);
 select * into x from private.crm_guest_metrics_runs where venue_id=vb;
 if x.failed_at is not null or x.last_error is not null or x.refreshed_at is distinct from now() then raise exception 'FAIL: refresh не снял сбой %',row_to_json(x);end if;
 -- Первый пересчёт упал: строка без дат пересчёта, после успеха first_refreshed_at ставится.
 delete from private.crm_guest_metrics_runs where venue_id=vb;
 perform public.crm_guest_metrics_failed(vb,'QA first');
 select * into x from private.crm_guest_metrics_runs where venue_id=vb;
 if x.refreshed_at is not null or x.first_refreshed_at is not null then raise exception 'FAIL: failed first run %',row_to_json(x);end if;
 if exists(select 1 from private.crm_guest_status_read(vb,array(select m.guest_id from private.crm_guest_metrics m where m.venue_id=vb)) s where s.status_since is not null) then
  raise exception 'FAIL: statusSince без полного пересчёта';end if;
 perform public.crm_guest_metrics_refresh(vb);
 select * into x from private.crm_guest_metrics_runs where venue_id=vb;
 if x.first_refreshed_at is distinct from now() or x.failed_at is not null then raise exception 'FAIL: first refresh after failure %',row_to_json(x);end if;
 -- Неизвестное заведение — молча ничего.
 perform public.crm_guest_metrics_failed(gen_random_uuid(),'QA');
 perform public.crm_guest_metrics_failed(null,'QA');
 -- Дальше блоки ждут прежний первый пересчёт (из 5а).
 update private.crm_guest_metrics_runs set first_refreshed_at='2020-01-01T00:00:00Z' where venue_id=vb;
 raise notice 'PASS: failed refresh skipped for an hour, cleared by success';
end $$;

-- 7. Статус в чтении: фильтр и строка списка, карточка, «Резервы» (статистика гостя по
-- активному заведению), пороги в правилах гостей — сохранение пересчитывает статусы сразу.
create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'FAIL: ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'FAIL: ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;
create function pg_temp.rules(statuses jsonb default null,hour int default 0) returns jsonb language sql as $f$
 select '{"autoRead":false,"intervalMinutes":60,"birthdayToday":false,"birthdayUpcoming":false,"leadDays":14,"groupTransitions":false,"groupId":4,"birthdayHour":0,"birthdayMinute":0,"groupHour":0,"groupMinute":0}'::jsonb
  ||jsonb_build_object('birthdayHour',hour)||case when statuses is null then '{}'::jsonb else jsonb_build_object('statuses',statuses) end
$f$;
create function pg_temp.ver() returns integer language sql as $f$
 select coalesce(max(version),0) from private.crm_guest_rules where venue_id=current_setting('test.vb')::uuid
$f$;
create function pg_temp.save(statuses jsonb default null,hour int default 0) returns uuid language sql as $f$
 select public.crm_guest_save_rules(current_setting('test.vb')::uuid,pg_temp.ver(),pg_temp.rules(statuses,hour),'QA statuses')
$f$;
do $$
declare vb uuid:=current_setting('test.vb')::uuid;a uuid:=current_setting('test.a')::uuid;va uuid;u uuid;g uuid;g5 uuid;x jsonb;d jsonb;c jsonb;r jsonb;n integer;v integer;t timestamptz;
 defaults jsonb:='{"coolingFactor":2,"coolingMinDays":14,"lostFactor":4,"lostMinDays":90,"newDays":30,"oneTimeDays":180,"trendDays":90,"trendRatio":0.5,"trendMin":4,"returnedDays":30,"contactSnoozeDays":14}';begin
 select id into u from auth.users where email='owner@test.com';
 va:=public.get_active_venue_id();
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u,vb,'00000000-0000-0000-0000-000000000001','active');
 update public.profiles set active_venue_id=vb where id=u;
 if public.get_active_venue_id() is distinct from vb then raise exception 'FAIL: active venue B';end if;
 select id into g from private.crm_guests where account_id=a and local_data->>'name'='QA ST rules';
 select id into g5 from private.crm_guests where account_id=a and local_data->>'name'='QA ST none';

 -- Правила без порогов статусов: действуют значения по умолчанию, сохранение пересчитывает
 -- заведение сразу (прежние правила заведения из раздела 5 — минимум «Остывает» 30 дней).
 if (pg_temp.m(g)).status is distinct from 'active' then raise exception 'FAIL: before save %',row_to_json(pg_temp.m(g));end if;
 perform pg_temp.save();
 if (pg_temp.m(g)).status is distinct from 'cooling' then raise exception 'FAIL: save rules did not refresh statuses %',row_to_json(pg_temp.m(g));end if;
 c:=public.crm_guest_configuration(vb);
 if c->'statusRules' is distinct from defaults then raise exception 'FAIL: statusRules defaults %',c->'statusRules';end if;

 -- Фильтр списка: только остывающие (все строки — cooling, число — как в метриках).
 x:=public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100,p_status=>'{cooling}');
 select count(*) into n from private.crm_guest_metrics m join private.crm_guests h on h.id=m.guest_id
  where m.venue_id=vb and m.status='cooling' and h.local_data->>'name' like 'QA ST%' and h.archived_at is null;
 if (x->>'total')::integer is distinct from n or n<1 or exists(select 1 from jsonb_array_elements(x->'rows') e where e->>'status' is distinct from 'cooling')
  or not exists(select 1 from jsonb_array_elements(x->'rows') e where e->>'id'=g::text) then raise exception 'FAIL: status filter % (want %)',x,n;end if;
 x:=public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100,p_status=>'{cooling,new}');
 select count(*) into n from private.crm_guest_metrics m join private.crm_guests h on h.id=m.guest_id
  where m.venue_id=vb and m.status in('cooling','new') and h.local_data->>'name' like 'QA ST%' and h.archived_at is null;
 if (x->>'total')::integer is distinct from n or exists(select 1 from jsonb_array_elements(x->'rows') e where e->>'status' not in('cooling','new')) then raise exception 'FAIL: status filter two %',x;end if;
 -- Пустой фильтр — как без фильтра; неизвестный статус — ошибка фильтров.
 if public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100,p_status=>'{}')->'total' is distinct from public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100)->'total' then
  raise exception 'FAIL: empty status filter';end if;
 perform pg_temp.fails(format('select public.crm_guest_list(p_venue=>%L::uuid,p_status=>%L::text[])',vb,'{cooling,bogus}'),'Проверьте фильтры гостей');
 perform pg_temp.fails(format('select public.crm_guest_list(p_venue=>%L::uuid,p_status=>%L::text[])',vb,'{NULL}'),'Проверьте фильтры гостей');
 -- Прежний вызов (12 и 9 параметров) по-прежнему работает.
 if public.crm_guest_list(vb,'QA ST','','',false,0,100,'name',false,null,'',null)->'total' is distinct from public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100)->'total'
  or public.crm_guest_list(vb,'QA ST','','',false,0,100,'name',false)->'total' is distinct from public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100)->'total' then
  raise exception 'FAIL: old list call';end if;

 -- Строка списка: status и statusSince; гость без визитов — status null.
 x:=public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100);
 select e into d from jsonb_array_elements(x->'rows') e where e->>'id'=g::text;
 if d->>'status' is distinct from 'cooling' or d->>'statusSince' is distinct from pg_temp.today()::text then raise exception 'FAIL: list row status %',d;end if;
 select e into d from jsonb_array_elements(x->'rows') e where e->>'id'=g5::text;
 if d is null or not d?'status' or d->'status'<>'null' or d->'statusSince'<>'null' then raise exception 'FAIL: list row without visits %',d;end if;

 -- Карточка: status, statusSince, intervalDays, visits12m.
 d:=public.crm_guest_detail(vb,g);
 if d->>'status' is distinct from 'cooling' or d->>'statusSince' is distinct from pg_temp.today()::text or (d->>'intervalDays')::numeric is distinct from 4 or d->'visits12m' is distinct from '4' then
  raise exception 'FAIL: detail status %',d-'history';end if;
 d:=public.crm_guest_detail(vb,g5);
 if not d?'status' or d->'status'<>'null' or d->'visits12m'<>'null' or d->'intervalDays'<>'null' then raise exception 'FAIL: detail without visits %',d-'history';end if;

 -- «Резервы» и поиск: статистика гостя — статус по активному заведению.
 if (select s.stats->>'status' from private.crm_guest_stats_many(a,array[g,g5]) s where s.guest_id=g) is distinct from 'cooling'
  or (select s.stats->'status' from private.crm_guest_stats_many(a,array[g,g5]) s where s.guest_id=g5) is distinct from 'null'::jsonb then raise exception 'FAIL: stats_many status';end if;
 -- В другом активном заведении у гостя статуса нет.
 update public.profiles set active_venue_id=va where id=u;
 if public.get_active_venue_id() is distinct from va or (select s.stats->'status' from private.crm_guest_stats_many(a,array[g]) s) is distinct from 'null'::jsonb then raise exception 'FAIL: stats_many status of other venue';end if;
 update public.profiles set active_venue_id=vb where id=u;

 -- statusSince не позже первого полного пересчёта заведения — дата выкатки, не показывается.
 update private.crm_guest_metrics_runs set first_refreshed_at=now() where venue_id=vb;
 if public.crm_guest_detail(vb,g)->'statusSince'<>'null' then raise exception 'FAIL: statusSince at rollout shown in detail';end if;
 select e into d from jsonb_array_elements(public.crm_guest_list(p_venue=>vb,p_search=>'QA ST',p_size=>100)->'rows') e where e->>'id'=g::text;
 if d->'statusSince'<>'null' or d->>'status' is distinct from 'cooling' then raise exception 'FAIL: statusSince at rollout shown in list %',d;end if;
 update private.crm_guest_metrics_runs set first_refreshed_at='2020-01-01T00:00:00Z' where venue_id=vb;

 -- Объединённая карточка: статуса нет (строка метрик ещё не убрана пересчётом). Объединение
 -- не отменяется — проверка во вложенном блоке, который откатывается.
 begin
  update private.crm_guests set merged_into=(select id from private.crm_guests where local_data->>'name'='QA ST keep' and account_id=a) where id=g;
  if (select count(*) from private.crm_guest_metrics m where m.venue_id=vb and m.guest_id=g)<>1 then raise exception 'FAIL: merged fixture';end if;
  if public.crm_guest_detail(vb,g)->'status'<>'null' or (select s.stats->'status' from private.crm_guest_stats_many(a,array[g]) s) is distinct from 'null'::jsonb then raise exception 'FAIL: merged guest status';end if;
  raise exception 'QA rollback merged';
 exception when raise_exception then if sqlerrm<>'QA rollback merged' then raise;end if;
 end;

 -- Порог в правилах: минимум «Остывает» 30 дней — статус меняется без отдельного пересчёта.
 perform pg_temp.save('{"coolingMinDays":30}');
 if (pg_temp.m(g)).status is distinct from 'active' or public.crm_guest_detail(vb,g)->>'status' is distinct from 'active' then raise exception 'FAIL: coolingMinDays 30 %',row_to_json(pg_temp.m(g));end if;
 r:=public.crm_guest_configuration(vb)->'statusRules';
 if r is distinct from defaults||'{"coolingMinDays":30}' then raise exception 'FAIL: statusRules after save %',r;end if;
 if not exists(select 1 from public.audit_logs l where l.venue_id=vb and l.action_code='crm.guest.rules_saved' and (l.details->>'version')::integer=pg_temp.ver()) then raise exception 'FAIL: audit';end if;
 -- Правка без смены порогов статусов — без пересчёта.
 select m.computed_at into t from private.crm_guest_metrics m where m.venue_id=vb and m.guest_id=g;
 perform pg_temp.save('{"coolingMinDays":30}',5);
 if (select m.computed_at from private.crm_guest_metrics m where m.venue_id=vb and m.guest_id=g) is distinct from t then raise exception 'FAIL: refresh without status rules change';end if;
 -- Дробный множитель допустим; неверные пороги — ошибка, правила не меняются.
 perform pg_temp.save('{"coolingMinDays":30,"coolingFactor":1.5,"trendRatio":0.9,"trendMin":50,"lostMinDays":730}',5);
 v:=pg_temp.ver();
 perform pg_temp.fails($q$select pg_temp.save('{"coolingFactor":0}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"coolingFactor":11}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"newDays":0}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"lostMinDays":731}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"trendDays":30.5}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"trendRatio":0.05}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"trendMin":51}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"newDays":"30"}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"newDays":null}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"bogus":1}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('[]')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('5')$q$,'Проверьте пороги статусов гостей');
 -- Несогласованные пороги (с подстановкой значений по умолчанию).
 perform pg_temp.fails($q$select pg_temp.save('{"newDays":180}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"newDays":60,"oneTimeDays":50}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"coolingMinDays":90}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"lostMinDays":14}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"coolingFactor":4}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"coolingFactor":3,"lostFactor":2.5}')$q$,'Проверьте пороги статусов гостей');
 -- Прежние проверки правил на месте.
 perform pg_temp.fails($q$select public.crm_guest_save_rules(current_setting('test.vb')::uuid,pg_temp.ver(),pg_temp.rules()||'{"extra":1}','QA')$q$,'Проверьте правила гостей и основание');
 perform pg_temp.fails($q$select public.crm_guest_save_rules(current_setting('test.vb')::uuid,pg_temp.ver(),pg_temp.rules()-'groupId','QA')$q$,'Проверьте правила гостей и основание');
 if pg_temp.ver() is distinct from v then raise exception 'FAIL: rejected rules saved';end if;
 raise notice 'PASS: status in list (filter, row), detail, hall stats; statusSince hidden at rollout; status thresholds in rules refresh at once';
end $$;

-- 6. Права.
do $$
declare f text;begin
 foreach f in array array['private.crm_guest_status(integer,integer,numeric,integer,integer,integer,jsonb)','private.crm_guest_status_rules(uuid)',
  'private.crm_guest_status_limits()','private.crm_guest_status_read(uuid,uuid[])','private.crm_guest_stats_many(uuid,uuid[])',
  'public.crm_guest_metrics_refresh(uuid,uuid[])','public.crm_guest_metrics_due()','public.crm_guest_metrics_failed(uuid,text)'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') then raise exception 'FAIL: % доступна браузеру',f;end if;
 end loop;
 foreach f in array array['public.crm_guest_metrics_refresh(uuid,uuid[])','public.crm_guest_metrics_due()','public.crm_guest_metrics_failed(uuid,text)'] loop
  if not has_function_privilege('service_role',f,'execute') then raise exception 'FAIL: у service_role нет %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_status(integer,integer,numeric,integer,integer,integer,jsonb)','private.crm_guest_status_rules(uuid)',
  'private.crm_guest_status_limits()','private.crm_guest_status_read(uuid,uuid[])','private.crm_guest_stats_many(uuid,uuid[])'] loop
  if has_function_privilege('service_role',f,'execute') then raise exception 'FAIL: % доступна service_role',f;end if;
 end loop;
 -- Список, карточка, настройки и сохранение правил — браузеру с входом, не анониму.
 foreach f in array array['public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean,text[])','public.crm_guest_detail(uuid,uuid,bigint)',
  'public.crm_guest_configuration(uuid)','public.crm_guest_save_rules(uuid,integer,jsonb,text)'] loop
  if not has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'FAIL: права %',f;end if;
 end loop;
 if to_regprocedure('public.crm_guest_list(uuid,text,text,text,boolean,integer,integer,text,boolean,boolean,text,boolean)') is not null then raise exception 'FAIL: old crm_guest_list signature kept';end if;
 foreach f in array array['private.crm_guest_metrics','private.crm_guest_metrics_runs'] loop
  if has_table_privilege('authenticated',f,'select') or has_table_privilege('anon',f,'select') or has_table_privilege('service_role',f,'select') then
   raise exception 'FAIL: таблица % доступна снаружи',f;end if;
 end loop;
 if not (select relrowsecurity from pg_class where oid='private.crm_guest_metrics'::regclass) or not (select relrowsecurity from pg_class where oid='private.crm_guest_metrics_runs'::regclass) then
  raise exception 'FAIL: RLS';end if;
 raise notice 'PASS: privileges';
end $$;

rollback;
