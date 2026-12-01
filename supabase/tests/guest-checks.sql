-- Гостевые чеки (миграция 480): запись чеков опубликованной задачи продаж и повтор дня,
-- возвраты и сотрудники, гость чека по карте (и после объединения гостей) и по столу,
-- неоднозначный стол, очередь и запись стола и времени (и повтор пустых), чеки, ушедшие из
-- новой задачи дня, перенос истории, права.
-- Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-checks.sql
begin;

create function pg_temp.mk(name text) returns uuid language sql as $f$
 insert into private.crm_guests(account_id,venue_id,local_data)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,jsonb_build_object('name',name)) returning id
$f$;
-- Задача продаж дня d заведения B: status success, staff_ids, created_at со сдвигом.
create function pg_temp.job(d date,age interval,staff jsonb default '[777]') returns uuid language sql as $f$
 insert into public.sales_sync_jobs(account_id,venue_id,business_date,status,phase,payload,created_at,finished_at)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,d,'success','commit',jsonb_build_object('staff_ids',staff),now()-age,now()-age)
 returning id
$f$;
-- Чек задачи: order_data и detail_data (extra — ключи стола и времени, как пишет задача 2).
create function pg_temp.receipt(j uuid,id bigint,payer bigint,gross numeric,returned boolean default false,extra jsonb default '{}') returns void language sql as $f$
 insert into public.sales_sync_receipts(job_id,order_id,order_data,detail_data)values(j,id,
  jsonb_build_object('id',id,'payer_id',payer,'gross',gross,'returned',returned,'deleted',false,'status','CLOSED'),
  jsonb_build_object('id',id,'returned',false,'deleted',false,'service',0,
   'lines',jsonb_build_array(jsonb_build_object('product_id',11,'amount',gross,'quantity',1,'kind','dish'),jsonb_build_object('product_id',12,'amount',0,'quantity',2)))||extra)
$f$;
create function pg_temp.chk(id bigint) returns private.crm_guest_checks language sql as $f$
 select * from private.crm_guest_checks where venue_id=current_setting('test.vb')::uuid and order_id=id
$f$;
create function pg_temp.owner(id bigint) returns text language sql as $f$
 select guest_id||'/'||link from private.crm_guest_check_owner(current_setting('test.a')::uuid,current_setting('test.vb')::uuid) where order_id=id
$f$;
create function pg_temp.owned(g uuid) returns text language sql as $f$
 select coalesce(string_agg(order_id||'/'||guest_id||'/'||link,',' order by order_id),'')
 from private.crm_guest_check_owner(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,array[g])
$f$;
create function pg_temp.cnt() returns integer language sql as $f$
 select count(*)::integer from private.crm_guest_checks where venue_id=current_setting('test.vb')::uuid
$f$;

-- Фикстуры: заведение B аккаунта владельца (seed) с настройками продаж, залом и столом
-- QR 7; гость с картой 501 в B, гость стола и гость соседнего резерва.
do $$
declare u uuid;a uuid;va uuid;vb uuid;h uuid;t uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA guest checks B')returning id into vb;
 insert into public.sales_settings(account_id,venue_id)values(a,vb);
 insert into public.venue_halls(venue_id,name)values(vb,'QA зал')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,max_guests,quickresto_table_id)values(a,vb,h,'Q7','QA стол 7',6,7)returning id into t;
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.t',t::text,true);
 perform set_config('test.g_card',pg_temp.mk('QA GC Card')::text,true);
 perform set_config('test.g_keep',pg_temp.mk('QA GC Keep')::text,true);
 perform set_config('test.g_table',pg_temp.mk('QA GC Table')::text,true);
 perform set_config('test.g_next',pg_temp.mk('QA GC Next')::text,true);
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vb,current_setting('test.g_card')::uuid,501);
end $$;

-- Запись чеков задачи, повтор задачи и повтор дня: две строки, данные последней задачи.
do $$
declare j1 uuid;j2 uuid;n integer;c private.crm_guest_checks;begin
 j1:=pg_temp.job('2025-06-10',interval '3 hours');
 perform pg_temp.receipt(j1,1001,501,1500);
 perform pg_temp.receipt(j1,1002,null,800);
 n:=public.crm_guest_checks_from_job(j1);
 if n<>2 or pg_temp.cnt()<>2 then raise exception 'FAIL: from_job wrote % (rows %)',n,pg_temp.cnt();end if;
 c:=pg_temp.chk(1001);
 if c.qr_id is distinct from 501 or c.total<>1500 or c.business_date<>'2025-06-10' or c.staff or c.times_read_at is not null or c.opened_at is not null
  or c.lines<>'[{"productId":11,"quantity":1,"amount":1500,"kind":"dish"},{"productId":12,"quantity":2,"amount":0,"kind":null}]'::jsonb then
  raise exception 'FAIL: check 1001 %',row_to_json(c);end if;
 if (pg_temp.chk(1002)).qr_id is not null then raise exception 'FAIL: check 1002 card';end if;
 n:=public.crm_guest_checks_from_job(j1);
 if n<>2 or pg_temp.cnt()<>2 then raise exception 'FAIL: repeat from_job wrote % (rows %)',n,pg_temp.cnt();end if;
 -- Повторная задача того же дня: сумма 1001 другая.
 j2:=pg_temp.job('2025-06-10',interval '1 hour');
 perform pg_temp.receipt(j2,1001,501,1600);
 perform pg_temp.receipt(j2,1002,null,800);
 perform public.crm_guest_checks_from_job(j2);
 if pg_temp.cnt()<>2 or (pg_temp.chk(1001)).total<>1600 then raise exception 'FAIL: repeat day total %',(pg_temp.chk(1001)).total;end if;
 -- Старая задача после новой не возвращает старые данные.
 n:=public.crm_guest_checks_from_job(j1);
 if n<>0 or pg_temp.cnt()<>2 or (pg_temp.chk(1001)).total<>1600 then raise exception 'FAIL: older job overwrote (wrote %, total %)',n,(pg_temp.chk(1001)).total;end if;
 perform set_config('test.j2',j2::text,true);
 raise notice 'PASS: from_job writes 2 checks; repeat and newer job of the day keep 2 rows with the latest data';
end $$;

-- Возврат не хранится (и уходит, если стал возвратом в новой версии дня); сотрудник по
-- staff_ids и по столу «Staff» — staff и без гостя; ключи стола и времени задачи 2.
do $$
declare j3 uuid;c private.crm_guest_checks;begin
 j3:=pg_temp.job('2025-06-10',interval '10 minutes');
 perform pg_temp.receipt(j3,1001,501,1600);
 perform pg_temp.receipt(j3,1002,null,800,true);
 perform pg_temp.receipt(j3,1003,null,300,true);
 perform pg_temp.receipt(j3,1004,777,400);
 perform pg_temp.receipt(j3,1005,null,250,false,'{"table_id":99,"table_title":"STAFF","opened_at":"2025-06-10T19:00:00Z","closed_at":"2025-06-10T19:30:00Z"}');
 if public.crm_guest_checks_from_job(j3)<>3 then raise exception 'FAIL: job3 count';end if;
 if (pg_temp.chk(1002)).order_id is not null or (pg_temp.chk(1003)).order_id is not null then raise exception 'FAIL: returned check stored';end if;
 if not (pg_temp.chk(1004)).staff or pg_temp.owner(1004) is not null then raise exception 'FAIL: staff by id';end if;
 c:=pg_temp.chk(1005);
 if not c.staff or c.qr_table_id is distinct from 99 or c.table_title is distinct from 'STAFF' or c.opened_at is distinct from '2025-06-10T19:00:00Z'::timestamptz
  or c.closed_at is distinct from '2025-06-10T19:30:00Z'::timestamptz or c.times_read_at is null then raise exception 'FAIL: job keys %',row_to_json(c);end if;
 -- Чек 1002 вернём для следующих проверок: задача j4 — последняя, 1002 снова действующий
 -- (остальные чеки дня в ней тоже есть — иначе последняя задача дня их бы удалила).
 perform set_config('test.j4',pg_temp.job('2025-06-10',interval '5 minutes')::text,true);
 perform pg_temp.receipt(current_setting('test.j4')::uuid,1001,501,1600);
 perform pg_temp.receipt(current_setting('test.j4')::uuid,1004,777,400);
 perform pg_temp.receipt(current_setting('test.j4')::uuid,1005,null,250);
 perform pg_temp.receipt(current_setting('test.j4')::uuid,1002,null,800);
 perform pg_temp.receipt(current_setting('test.j4')::uuid,1006,null,900);
 perform public.crm_guest_checks_from_job(current_setting('test.j4')::uuid);
 if pg_temp.cnt()<>5 then raise exception 'FAIL: rows after j4 %',pg_temp.cnt();end if;
 raise notice 'PASS: returned not stored (and removed), staff by staff_ids and by table Staff, job table/time keys';
end $$;

-- Гость по карте; после объединения — оставшийся.
do $$
declare x jsonb;begin
 if pg_temp.owner(1001) is distinct from current_setting('test.g_card')||'/card' then raise exception 'FAIL: card owner %',pg_temp.owner(1001);end if;
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_merge(current_setting('test.va')::uuid,current_setting('test.g_keep')::uuid,current_setting('test.g_card')::uuid,gen_random_uuid());
 if pg_temp.owner(1001) is distinct from current_setting('test.g_keep')||'/card' then raise exception 'FAIL: owner after merge %',pg_temp.owner(1001);end if;
 -- Выборка по гостю: только его чеки; связь, оставшаяся у объединённой карточки, тоже его.
 if pg_temp.owned(current_setting('test.g_keep')::uuid)<>'1001/'||current_setting('test.g_keep')||'/card' then raise exception 'FAIL: owner by guest %',pg_temp.owned(current_setting('test.g_keep')::uuid);end if;
 update private.crm_guest_links set guest_id=current_setting('test.g_card')::uuid where venue_id=current_setting('test.vb')::uuid and qr_id=501;
 if pg_temp.owned(current_setting('test.g_keep')::uuid)<>'1001/'||current_setting('test.g_keep')||'/card' then raise exception 'FAIL: owner by guest via merged card %',pg_temp.owned(current_setting('test.g_keep')::uuid);end if;
 update private.crm_guest_links set guest_id=current_setting('test.g_keep')::uuid where venue_id=current_setting('test.vb')::uuid and qr_id=501;
 if pg_temp.owned(current_setting('test.g_table')::uuid)<>'' then raise exception 'FAIL: owner by other guest';end if;
 raise notice 'PASS: card owner, merged guest resolves to kept; owner by guest list';
end $$;

-- Очередь стола и времени: сначала чеки дней с резервами, затем чеки с картой; чек без
-- карты в день без резервов, сотрудники и уже прочитанные — нет.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;t uuid:=current_setting('test.t')::uuid;r1 uuid;r2 uuid;j uuid;q bigint[];begin
 -- День без резервов: чек без карты 2001 в очередь не идёт, с картой 2002 — идёт.
 j:=pg_temp.job('2025-06-09',interval '1 day');
 perform pg_temp.receipt(j,2001,null,100);
 perform pg_temp.receipt(j,2002,501,100);
 perform public.crm_guest_checks_from_job(j);
 q:=public.crm_guest_check_times_next(vb,10);
 if q<>array[1001,2002]::bigint[] then raise exception 'FAIL: queue before reservations %',q;end if;
 -- Резервы на стол QR 7 вечером 10.06: R1 seated 20:00–22:00 (гость стола), R2 finished 22:00–24:00 (другой гость).
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,channel)
  values(a,vb,current_setting('test.g_table')::uuid,'2025-06-10','2025-06-10T20:00:00Z',120,2,'seated','2025-06-10T20:00:00Z','call')returning id into r1;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period)values(a,r1,t,tstzrange('2025-06-10T20:00:00Z','2025-06-10T22:00:00Z'));
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel)
  values(a,vb,current_setting('test.g_next')::uuid,'2025-06-10','2025-06-10T22:00:00Z',120,2,'finished','2025-06-10T22:00:00Z','2025-06-11T00:00:00Z','call')returning id into r2;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period)values(a,r2,t,tstzrange('2025-06-10T22:00:00Z','2025-06-11T00:00:00Z'));
 perform set_config('test.r1',r1::text,true);
 q:=public.crm_guest_check_times_next(vb,10);
 if q<>array[1006,1002,1001,2002]::bigint[] then raise exception 'FAIL: queue order %',q;end if;
 if public.crm_guest_check_times_next(vb,1)<>array[1006]::bigint[] or cardinality(public.crm_guest_check_times_next(vb,1000))<>4 then raise exception 'FAIL: queue limit';end if;
 raise notice 'PASS: times queue — days with reservations first, then card checks (newest first); limit';
end $$;

-- Запись стола и времени: ISO-строка и миллисекунды; пустой ответ — только times_read_at;
-- привязка по столу: один пересекающийся резерв — 'table', два — не привязан.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;n integer;c private.crm_guest_checks;begin
 n:=public.crm_guest_check_times_save(vb,jsonb_build_array(
  jsonb_build_object('orderId',1002,'openedAt','2025-06-10T20:30:00Z','closedAt',extract(epoch from '2025-06-10T21:30:00Z'::timestamptz)*1000,'tableId',7,'tableTitle','7'),
  jsonb_build_object('orderId',1006,'openedAt','2025-06-10T21:30:00Z','closedAt','2025-06-10T22:30:00Z','tableId','7','tableTitle','7'),
  jsonb_build_object('orderId',1001,'openedAt',null,'closedAt',null,'tableId',null,'tableTitle',null),
  jsonb_build_object('orderId',1005,'tableTitle','5'),
  jsonb_build_object('orderId',1004,'tableTitle','4'),
  jsonb_build_object('orderId',999999)));
 if n<>5 then raise exception 'FAIL: times_save count %',n;end if;
 -- Сотрудник пересчитывается: стол больше не «Staff» — не сотрудник; клиент из staff_ids — сотрудник.
 if (pg_temp.chk(1005)).staff or not (pg_temp.chk(1004)).staff then raise exception 'FAIL: staff recompute % %',(pg_temp.chk(1005)).staff,(pg_temp.chk(1004)).staff;end if;
 c:=pg_temp.chk(1002);
 if c.opened_at is distinct from '2025-06-10T20:30:00Z'::timestamptz or c.closed_at is distinct from '2025-06-10T21:30:00Z'::timestamptz
  or c.qr_table_id is distinct from 7 or c.times_read_at is null or c.staff then raise exception 'FAIL: times saved %',row_to_json(c);end if;
 c:=pg_temp.chk(1001);
 if c.times_read_at is null or c.opened_at is not null or c.qr_table_id is not null then raise exception 'FAIL: empty row %',row_to_json(c);end if;
 if (pg_temp.chk(1002)).reservation_id is distinct from current_setting('test.r1')::uuid
  or pg_temp.owner(1002) is distinct from current_setting('test.g_table')||'/table' then raise exception 'FAIL: table link %',pg_temp.owner(1002);end if;
 if (pg_temp.chk(1006)).reservation_id is not null or pg_temp.owner(1006) is not null then raise exception 'FAIL: ambiguous table linked';end if;
 if public.crm_guest_check_times_next(vb,10)<>array[2002]::bigint[] then raise exception 'FAIL: queue after save %',public.crm_guest_check_times_next(vb,10);end if;
 -- Пустой больше недели назад — снова в конце очереди; прочитанный со столом — нет.
 update private.crm_guest_checks set times_read_at=now()-interval '8 days' where venue_id=vb and order_id in(1001,1002);
 if public.crm_guest_check_times_next(vb,10)<>array[2002,1001]::bigint[] then raise exception 'FAIL: stale empty requeue %',public.crm_guest_check_times_next(vb,10);end if;
 -- Попытки: пустой ответ считается, со столом — нет; после третьей пустой попытки повтора нет.
 if (pg_temp.chk(1001)).times_attempts<>1 or (pg_temp.chk(1002)).times_attempts<>0 then
  raise exception 'FAIL: attempts % %',(pg_temp.chk(1001)).times_attempts,(pg_temp.chk(1002)).times_attempts;end if;
 perform public.crm_guest_check_times_save(vb,jsonb_build_array(jsonb_build_object('orderId',1001)));
 perform public.crm_guest_check_times_save(vb,jsonb_build_array(jsonb_build_object('orderId',1001)));
 update private.crm_guest_checks set times_read_at=now()-interval '8 days' where venue_id=vb and order_id=1001;
 if (pg_temp.chk(1001)).times_attempts<>3 or public.crm_guest_check_times_next(vb,10)<>array[2002]::bigint[] then
  raise exception 'FAIL: attempts cap % %',(pg_temp.chk(1001)).times_attempts,public.crm_guest_check_times_next(vb,10);end if;
 update private.crm_guest_checks set times_read_at=now() where venue_id=vb and order_id in(1001,1002);
 -- Повтор дня без ключей стола не стирает прочитанное и сохраняет привязку.
 perform public.crm_guest_checks_from_job(current_setting('test.j4')::uuid);
 c:=pg_temp.chk(1002);
 if c.qr_table_id is distinct from 7 or c.opened_at is null or c.reservation_id is distinct from current_setting('test.r1')::uuid then raise exception 'FAIL: repeat kept times %',row_to_json(c);end if;
 if pg_temp.owned(current_setting('test.g_table')::uuid)<>'1002/'||current_setting('test.g_table')||'/table' then raise exception 'FAIL: table owner by guest %',pg_temp.owned(current_setting('test.g_table')::uuid);end if;
 raise notice 'PASS: times_save (ISO, ms, empty row, staff recompute), table link single reservation, ambiguous not linked';
end $$;

-- crm_guest_checks_link: привязка за период, когда соседний резерв сдвинулся позже.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;begin
 -- R2 теперь занимает стол с 22:45: чек 1006 (21:30–22:30) пересекает только R1.
 update public.reservation_tables set period=tstzrange('2025-06-10T22:45:00Z','2025-06-11T00:00:00Z') where reservation_id<>current_setting('test.r1')::uuid and table_id=current_setting('test.t')::uuid;
 if public.crm_guest_checks_link(vb,'2025-06-01','2025-06-30')<>1 then raise exception 'FAIL: link count';end if;
 if pg_temp.owner(1006) is distinct from current_setting('test.g_table')||'/table' then raise exception 'FAIL: link after change %',pg_temp.owner(1006);end if;
 if public.crm_guest_checks_link(vb,'2025-06-01','2025-06-30')<>0 then raise exception 'FAIL: link not idempotent';end if;
 begin perform public.crm_guest_checks_link(vb,'2025-06-30','2025-06-01');raise exception 'FAIL: reversed period accepted';
 exception when raise_exception then if sqlerrm<>'Начало периода позже конца' then raise;end if;end;
 raise notice 'PASS: link by period';
end $$;

-- Пересадка: R3 ушёл со стола 7 в 21:00 (released_at), R4 сел на него с 21:00 (since).
-- Чек 21:15–22:00 на столе 7 — гостю R4; чек 20:15–20:45 — гостю R3.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;t uuid:=current_setting('test.t')::uuid;r3 uuid;r4 uuid;j uuid;begin
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel)
  values(a,vb,current_setting('test.g_table')::uuid,'2025-06-11','2025-06-11T20:00:00Z',180,2,'finished','2025-06-11T20:00:00Z','2025-06-11T23:00:00Z','call')returning id into r3;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,released_at)values(a,r3,t,tstzrange('2025-06-11T20:00:00Z','2025-06-11T21:00:00Z'),'2025-06-11T21:00:00Z');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,channel)
  values(a,vb,current_setting('test.g_next')::uuid,'2025-06-11','2025-06-11T21:00:00Z',120,2,'seated','2025-06-11T21:00:00Z','walk_in')returning id into r4;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,since)values(a,r4,t,tstzrange('2025-06-11T21:00:00Z','2025-06-11T23:00:00Z'),'2025-06-11T21:00:00Z');
 j:=pg_temp.job('2025-06-11',interval '1 hour');
 perform pg_temp.receipt(j,4001,null,100,false,'{"table_id":7,"opened_at":"2025-06-11T21:15:00Z","closed_at":"2025-06-11T22:00:00Z"}');
 perform pg_temp.receipt(j,4002,null,100,false,'{"table_id":7,"opened_at":"2025-06-11T20:15:00Z","closed_at":"2025-06-11T20:45:00Z"}');
 perform public.crm_guest_checks_from_job(j);
 if pg_temp.owner(4001) is distinct from current_setting('test.g_next')||'/table' or pg_temp.owner(4002) is distinct from current_setting('test.g_table')||'/table' then
  raise exception 'FAIL: transfer owners % %',pg_temp.owner(4001),pg_temp.owner(4002);end if;
 -- Резерв, ставший voided, гостю чек не отдаёт.
 update public.reservations set voided=true where id=r4;
 if pg_temp.owner(4001) is not null or pg_temp.owned(current_setting('test.g_next')::uuid)<>'' then raise exception 'FAIL: voided reservation owner %',pg_temp.owner(4001);end if;
 raise notice 'PASS: table transfer — check goes to the reservation holding the table at that time; voided reservation drops owner';
end $$;

-- Чек, которого нет в более новой задаче дня, удаляется; старая задача дня его не
-- возвращает и ничего не удаляет; непривычный флаг returned не роняет запись.
do $$
declare ja uuid;jb uuid;begin
 ja:=pg_temp.job('2025-06-12',interval '2 hours');
 perform pg_temp.receipt(ja,5001,null,100);
 perform pg_temp.receipt(ja,5002,null,200);
 perform public.crm_guest_checks_from_job(ja);
 if (pg_temp.chk(5002)).order_id is null then raise exception 'FAIL: job A rows';end if;
 jb:=pg_temp.job('2025-06-12',interval '1 hour');
 perform pg_temp.receipt(jb,5001,null,100);
 insert into public.sales_sync_receipts(job_id,order_id,order_data,detail_data)values(jb,5003,
  '{"id":5003,"payer_id":null,"gross":50,"returned":"maybe","deleted":false,"status":"CLOSED"}',
  '{"id":5003,"returned":false,"deleted":false,"service":0,"lines":[]}');
 perform public.crm_guest_checks_from_job(jb);
 if (pg_temp.chk(5002)).order_id is not null or (pg_temp.chk(5001)).order_id is null or (pg_temp.chk(5003)).order_id is null then
  raise exception 'FAIL: check gone from newer job (5001 %, 5002 %, 5003 %)',(pg_temp.chk(5001)).order_id,(pg_temp.chk(5002)).order_id,(pg_temp.chk(5003)).order_id;end if;
 perform public.crm_guest_checks_from_job(ja);
 if (pg_temp.chk(5002)).order_id is not null or (pg_temp.chk(5003)).order_id is null then raise exception 'FAIL: older job changed day';end if;
 raise notice 'PASS: check missing from the newer job removed; older job keeps the day; odd returned flag tolerated';
end $$;

-- Перенос истории: последняя опубликованная задача, без возвратов, staff по staff_ids
-- своей задачи, существующие строки не трогает.
do $$
declare j uuid;n integer;c private.crm_guest_checks;begin
 j:=pg_temp.job('2025-05-01',interval '30 days','[888]');
 perform pg_temp.receipt(j,3001,888,100);
 perform pg_temp.receipt(j,3002,null,200,true);
 perform pg_temp.receipt(j,3003,501,300);
 -- Неопубликованная задача того же дня не учитывается.
 insert into public.sales_sync_jobs(account_id,venue_id,business_date,status,phase,created_at)
  values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,'2025-05-01','failed','details',now())returning id into j;
 perform pg_temp.receipt(j,3003,501,999);
 n:=private.crm_guest_checks_backfill();
 if n<2 or (pg_temp.chk(3002)).order_id is not null or not (pg_temp.chk(3001)).staff or (pg_temp.chk(3003)).total<>300
  or (pg_temp.chk(3003)).times_read_at is not null or (pg_temp.chk(1002)).qr_table_id is distinct from 7 then
  raise exception 'FAIL: backfill (n=%)',n;end if;
 raise notice 'PASS: history backfill (latest published job, no returns, staff by job, existing rows kept)';
end $$;

-- Разбор времени: число, строка цифр, ISO, мусор, вне пределов.
do $$begin
 if private.crm_guest_check_ts('1749587400000'::jsonb) is distinct from '2025-06-10T20:30:00Z'::timestamptz
  or private.crm_guest_check_ts('"1749587400000"'::jsonb) is distinct from '2025-06-10T20:30:00Z'::timestamptz
  or private.crm_guest_check_ts('"2025-06-10T23:30:00+03:00"'::jsonb) is distinct from '2025-06-10T20:30:00Z'::timestamptz
  or private.crm_guest_check_ts('"2025-06-10T20:30:00Z"'::jsonb) is distinct from '2025-06-10T20:30:00Z'::timestamptz
  -- Вид front.orders по живой проверке 01.12.2026.
  or private.crm_guest_check_ts('"2025-06-10T20:30:00.609Z"'::jsonb) is distinct from '2025-06-10T20:30:00.609Z'::timestamptz
  or private.crm_guest_check_ts('"2025-06-10 23:30:00+0300"'::jsonb) is distinct from '2025-06-10T20:30:00Z'::timestamptz
  or private.crm_guest_check_ts('"2025-06-10T20:30:00"'::jsonb) is not null or private.crm_guest_check_ts('"2025-06-10"'::jsonb) is not null
  or private.crm_guest_check_ts('"вчера"'::jsonb) is not null or private.crm_guest_check_ts('""'::jsonb) is not null
  or private.crm_guest_check_ts('0'::jsonb) is not null or private.crm_guest_check_ts('"2009-12-31T23:59:59Z"'::jsonb) is not null
  or private.crm_guest_check_ts(to_jsonb(to_char(now()+interval '3 days','YYYY-MM-DD"T"HH24:MI:SS"Z"'))) is not null or private.crm_guest_check_ts('null'::jsonb) is not null or private.crm_guest_check_ts('{}'::jsonb) is not null then
  raise exception 'FAIL: ts parsing';end if;
 raise notice 'PASS: time parsing (ISO without zone rejected)';
end $$;

-- Права: браузер не вызывает ничего; service_role — только public-функции.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_checks_from_job(uuid)','public.crm_guest_checks_link(uuid,date,date)',
  'public.crm_guest_check_times_next(uuid,integer)','public.crm_guest_check_times_save(uuid,jsonb)'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') or not has_function_privilege('service_role',f,'execute') then
   raise exception 'FAIL: privileges %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_check_owner(uuid,uuid,uuid[])','private.crm_guest_checks_link_core(uuid,date,date,bigint[])',
  'private.crm_guest_check_rows(uuid)','private.crm_guest_checks_backfill()','private.crm_guest_check_ts(jsonb)','private.crm_guest_check_id(jsonb)',
  'private.crm_guest_check_is_staff(jsonb,bigint,text)','private.crm_guest_check_staff_ids(uuid,date)','private.crm_guest_checks_lock(uuid,date[])'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'FAIL: private privileges %',f;end if;
 end loop;
 if has_table_privilege('service_role','private.crm_guest_checks','select') or has_table_privilege('authenticated','private.crm_guest_checks','select') then
  raise exception 'FAIL: table privileges';end if;
 if to_regprocedure('private.crm_guest_check_owner(uuid,uuid)') is not null then raise exception 'FAIL: old owner signature left';end if;
 raise notice 'PASS: privileges';
end $$;

rollback;
