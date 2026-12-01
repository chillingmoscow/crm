-- Статистика клиентов Quick Resto (миграция 467): даты регистрации, чеки из накоплений,
-- «С нами с», сохранение чтения без клиентов без чеков, удаление гостей без чеков,
-- регистрация и чеки в карточке гостя (qrStats).
-- Всё откатывается; Quick Resto не вызывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-qr-stats.sql
begin;

-- Справочник групп: Welcome — базовая (наименьший порог), Silver — со скидкой.
create function pg_temp.groups() returns jsonb language sql as $f$
 select '[{"id":1,"title":"Welcome","discountPercent":0,"promotable":true,"threshold":0},{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":50000}]'::jsonb
$f$;
-- Факт клиента Quick Resto в форме чтения гостей (группа — id из pg_temp.groups или null).
create function pg_temp.fact(id bigint,name text,contacts text,grp bigint default null) returns jsonb language sql as $f$
 select jsonb_build_object('id',id,'name',name,'contacts',contacts,'groupId',grp,
  'groupTitle',(select g->'title' from jsonb_array_elements(pg_temp.groups()) g where (g->>'id')::bigint=grp),
  'discountPercent',(select g->'discountPercent' from jsonb_array_elements(pg_temp.groups()) g where (g->>'id')::bigint=grp),
  'day',null,'month',null,'year',null,'issues','[]'::jsonb)
$f$;
-- Сохранение чтения гостей заведения v до конца (crm_guest_publish + crm_guest_publish_next).
create function pg_temp.publish(v uuid,facts jsonb) returns jsonb language plpgsql as $f$
declare a uuid:=(select account_id from public.venues where id=v);provider text:=private.finance_execution_provider(a,v);j uuid;lease uuid:=gen_random_uuid();outcome jsonb;begin
 insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
  select a,v,'running','verify',jsonb_array_length(facts),jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups',pg_temp.groups(),'verifiedGroups',pg_temp.groups()),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now()
  from public.sales_settings where venue_id=v returning id into j;
 outcome:=public.crm_guest_publish(j,lease,facts,provider,pg_temp.groups(),pg_temp.groups());
 while not (outcome->>'done')::boolean loop outcome:=public.crm_guest_publish_next(j,lease);end loop;
 return outcome;
end $f$;
-- Строка накоплений; tranId по умолчанию — чек и время (разное время — разные операции).
create function pg_temp.acc(q bigint,o bigint,t text,total numeric,ok boolean default true,tran text default null) returns jsonb language sql as $f$
 select jsonb_build_object('tranId',coalesce(tran,o||'@'||t),'qrId',q,'orderId',o,'regTime',t,'total',total,'approved',ok)
$f$;
-- Полный проход одной страницей с подтверждением конца списка (пустая страница после неё).
create function pg_temp.full_read(v uuid,rows jsonb) returns jsonb language plpgsql as $f$
declare n integer:=jsonb_array_length(rows);begin
 perform public.crm_guest_qr_accruals_save(v,0,n,rows,false);
 return public.crm_guest_qr_accruals_save(v,n,0,'[]',true,n);
end $f$;
-- Дочитывание одной страницей.
create function pg_temp.incr(v uuid,rows jsonb) returns jsonb language sql as $f$
 select public.crm_guest_qr_accruals_save(v,0,jsonb_array_length(rows),rows,true,jsonb_array_length(rows))
$f$;
-- Ожидаемая ошибка с текстом, начинающимся с prefix.
create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'Ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'Ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;

-- Фикстуры: аккаунт владельца из seed, свежие заведения P (сохранение чтения), W (удаление),
-- Z (второе заведение без прочитанных накоплений).
do $$
declare u uuid;a uuid;vp uuid;vw uuid;vz uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name)values(a,'QA qr stats P')returning id into vp;
 insert into public.venues(account_id,name)values(a,'QA qr stats W')returning id into vw;
 insert into public.venues(account_id,name)values(a,'QA qr stats Z')returning id into vz;
 insert into public.sales_settings(account_id,venue_id)values(a,vp)on conflict(venue_id)do nothing;
 insert into public.integration_connections(account_id,provider,login,password_encrypted,password_iv,password_tag,status,created_by)
  select a,'quickresto','qa-guest-qr-stats','x','x','x','active',u where not exists(select 1 from public.integration_connections where account_id=a and provider='quickresto' and status='active');
 perform set_config('request.jwt.claim.sub','',true);
 perform set_config('test.a',a::text,true);perform set_config('test.u',u::text,true);
 perform set_config('test.vp',vp::text,true);perform set_config('test.vw',vw::text,true);perform set_config('test.vz',vz::text,true);
end $$;

-- Базовая группа — единственная promotable с наименьшими и порогом, и скидкой; иначе нет.
do $$begin
 if private.crm_guest_qr_base_group(pg_temp.groups())<>1 or private.crm_guest_qr_base_group('[]') is not null or private.crm_guest_qr_base_group(null) is not null then raise exception 'base group';end if;
 -- Порог общий, скидки разные — базовая та, у которой скидка меньше (id не решает).
 if private.crm_guest_qr_base_group('[{"id":7,"title":"A","discountPercent":3,"promotable":true,"threshold":100},{"id":9,"title":"B","discountPercent":0,"promotable":true,"threshold":100},{"id":11,"title":"C","discountPercent":10,"promotable":true,"threshold":5000}]') is distinct from 9 then raise exception 'base group: threshold tie, lower discount wins';end if;
 -- Порог и скидка общие — базовой нет.
 if private.crm_guest_qr_base_group('[{"id":7,"title":"A","discountPercent":0,"promotable":true,"threshold":0},{"id":9,"title":"B","discountPercent":0,"promotable":true,"threshold":0}]') is not null then raise exception 'base group: full tie';end if;
 -- У группы с наименьшим порогом скидка не наименьшая — базовой нет.
 if private.crm_guest_qr_base_group('[{"id":7,"title":"A","discountPercent":5,"promotable":true,"threshold":0},{"id":9,"title":"B","discountPercent":0,"promotable":true,"threshold":1000}]') is not null then raise exception 'base group: min threshold without min discount';end if;
 -- Ручная группа (не promotable) базовой не бывает и не мешает выбрать базовую.
 if private.crm_guest_qr_base_group('[{"id":8,"title":"Staff","discountPercent":0,"promotable":false,"threshold":0},{"id":1,"title":"Welcome","discountPercent":0,"promotable":true,"threshold":0},{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":50000}]') is distinct from 1
  or private.crm_guest_qr_base_group('[{"id":8,"title":"Staff","discountPercent":0,"promotable":false,"threshold":0}]') is not null then raise exception 'base group: manual group';end if;
 raise notice 'PASS: base group — unique minimal threshold and discount among promotable groups';
end $$;

-- Даты регистрации: пачка, null и невозможная дата — «неизвестна», но прочитана; список
-- ещё не прочитанных клиентов.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vw')::uuid;x jsonb;begin
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts)
  values(a,v,repeat('a',64),1,'qa',jsonb_build_array(pg_temp.fact(701,'QA a',null),pg_temp.fact(702,'QA b',null),pg_temp.fact(703,'QA c',null),pg_temp.fact(704,'QA d',null),pg_temp.fact(705,'QA e',null)));
 x:=public.crm_guest_qr_created_missing(v,10);
 if x is distinct from '{"ids":[705,704,703,702,701],"remaining":5}'::jsonb then raise exception 'missing before: %',x;end if;
 x:=public.crm_guest_qr_created_save(v,'[{"qrId":701,"createdAt":"2021-03-04T05:06:07.000Z"},{"qrId":702,"createdAt":null},{"qrId":704,"createdAt":"2099-01-01T00:00:00Z"},{"qrId":705,"createdAt":"1970-01-01T00:00:00.000Z"}]');
 if x is distinct from '{"saved":4,"unknown":3}'::jsonb then raise exception 'created save: %',x;end if;
 if (select created_at_qr from private.crm_guest_qr_stats where venue_id=v and qr_id=701) is distinct from '2021-03-04T05:06:07Z'::timestamptz
  or exists(select 1 from private.crm_guest_qr_stats where venue_id=v and qr_id in(702,704,705) and(created_at_qr is not null or created_read_at is null))
  or (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=701)<>0 then raise exception 'created rows wrong';end if;
 -- Повтор без даты не стирает прочитанную дату.
 perform public.crm_guest_qr_created_save(v,'[{"qrId":701,"createdAt":null}]');
 if (select created_at_qr from private.crm_guest_qr_stats where venue_id=v and qr_id=701) is distinct from '2021-03-04T05:06:07Z'::timestamptz then raise exception 'null erased the date';end if;
 x:=public.crm_guest_qr_created_missing(v,10);
 if x is distinct from '{"ids":[703],"remaining":1}'::jsonb then raise exception 'missing after: %',x;end if;
 -- Прочитанные без даты больше недели назад — снова в очереди, в её конце (раньше
 -- прочитанные — раньше); прочитанные позже и с датой — нет.
 update private.crm_guest_qr_stats set created_read_at=now()-interval '9 days' where venue_id=v and qr_id=705;
 update private.crm_guest_qr_stats set created_read_at=now()-interval '8 days' where venue_id=v and qr_id in(702,701);
 update private.crm_guest_qr_stats set created_read_at=now()-interval '6 days' where venue_id=v and qr_id=704;
 x:=public.crm_guest_qr_created_missing(v,10);
 if x is distinct from '{"ids":[703,705,702],"remaining":3}'::jsonb then raise exception 'weekly requeue: %',x;end if;
 if public.crm_guest_qr_created_missing(v,2) is distinct from '{"ids":[703,705],"remaining":3}'::jsonb then raise exception 'requeue limit';end if;
 -- Перечитали снова без даты — до следующей недели из очереди уходит.
 perform public.crm_guest_qr_created_save(v,'[{"qrId":705,"createdAt":null},{"qrId":702,"createdAt":"2022-01-01T00:00:00.000Z"}]');
 if public.crm_guest_qr_created_missing(v,10) is distinct from '{"ids":[703],"remaining":1}'::jsonb then raise exception 'requeue after reread';end if;
 if (select created_at_qr from private.crm_guest_qr_stats where venue_id=v and qr_id=702) is distinct from '2022-01-01T00:00:00Z'::timestamptz then raise exception 'requeued date not saved';end if;
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":706,"createdAt":"04.03.2021"}]'),'Проверьте дату регистрации');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":706,"createdAt":null,"name":"x"}]'),'Проверьте дату регистрации');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":706,"createdAt":null},{"qrId":706,"createdAt":null}]'),'Клиент Quick Resto повторяется');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,(select jsonb_agg(jsonb_build_object('qrId',i,'createdAt',null)) from generate_series(1,5001)i)),'Проверьте пачку');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_missing(%L,0)',v),'Проверьте размер пачки');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',gen_random_uuid(),'[]'),'Заведение недоступно');
 delete from private.crm_guest_sources where venue_id=v;delete from private.crm_guest_qr_stats where venue_id=v;
 raise notice 'PASS: registration dates';
end $$;

-- Накопления: операции чеков. Чек учтён, если хоть одна его операция APPROVED — от
-- порядка страниц это не зависит; повтор не удваивает; поздняя отмена той же операции
-- снимает чек; чек под другим клиентом пересчитывает обоих; дата вне 2000…завтра —
-- пропуск, не ISO — отказ; полный проход закрывается только подтверждённым.
do $$
declare v uuid:=current_setting('test.vp')::uuid;x jsonb;s private.crm_guest_qr_stats;page jsonb;begin
 x:=public.crm_guest_qr_accrual_state(v);
 if x is distinct from '{"phase":"backfill","offset":0,"cursor":null,"cursorTranId":null,"fullReadAt":null,"fullPassRows":null,"fullPassSkipped":null,"lastPassRows":null,"lastPassSkipped":null,"lastRunAt":null}'::jsonb then raise exception 'initial state: %',x;end if;
 -- 9001 — две операции APPROVED одного чека (начисление и списание бонусов); 9002 —
 -- операция CANCELLED (APPROVED этого чека придёт на второй странице); 9003 — второй чек
 -- 801; 9004 — клиент 802; 9007 — возврат (сумма < 0) клиента 803; 9011 — операция
 -- APPROVED клиента 804 (CANCELLED этого чека придёт на второй странице); 9009 — дата до
 -- 2000 года (пропуск).
 page:=jsonb_build_array(
  pg_temp.acc(801,9001,'2026-11-20T18:00:00.000Z',1000),pg_temp.acc(801,9001,'2026-11-20T18:00:01.000Z',1000),
  pg_temp.acc(801,9002,'2026-11-25T18:00:00.000Z',500,false,'t9002c'),pg_temp.acc(801,9003,'2026-10-01T18:00:00.000Z',250.5),
  pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300,true,'t9004'),pg_temp.acc(803,9007,'2026-11-27T12:00:00.000Z',-200,true,'t9007'),
  pg_temp.acc(804,9011,'2026-11-26T12:00:00.000Z',700,true,'t9011a'),pg_temp.acc(801,9009,'1970-01-01T00:00:00.000Z',999));
 x:=public.crm_guest_qr_accruals_save(v,0,8,page,false);
 if x->>'offset' is distinct from '8' or x->>'phase' is distinct from 'backfill' or x->'cursor'<>'null' or x->>'skippedRows' is distinct from '1' or x->>'passRows' is distinct from '8' then raise exception 'first page: %',x;end if;
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=801;
 -- Две операции 9001 — один чек и одна сумма.
 if s.checks<>2 or s.turnover<>1250.5 or s.first_check_at<>'2026-10-01T18:00:00Z' or s.last_check_at<>'2026-11-20T18:00:00Z' then raise exception 'client 801: %',to_jsonb(s);end if;
 if (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=802)<>1 then raise exception 'client 802';end if;
 if (select turnover from private.crm_guest_qr_stats where venue_id=v and qr_id=803)<>-200 then raise exception 'refund total';end if;
 -- Та же страница ещё раз (проход заново с 0) — счёт тот же.
 x:=public.crm_guest_qr_accruals_save(v,0,8,page,false);
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=801;
 if x->>'saved' is distinct from '0' or s.checks<>2 or s.turnover<>1250.5 or (select count(*) from private.crm_guest_qr_checks where venue_id=v)<>7 then raise exception 'repeat doubled: % %',x,to_jsonb(s);end if;
 -- Страница не с того места, regTime не ISO, лишний ключ, нет tranId — отказ.
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,3,1,%L,false)',v,'[]'),'Чтение накоплений Quick Resto ушло дальше');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,8,0,%L,false)',v,jsonb_build_array(pg_temp.acc(801,9005,'2026-11-29T00:00:00Z',10))),'Проверьте страницу накоплений');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,8,1,%L,false)',v,jsonb_build_array(pg_temp.acc(801,9005,'2026-11-29',10))),'Проверьте строку накоплений');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,8,1,%L,false)',v,jsonb_build_array(pg_temp.acc(801,9005,'2026-11-29T00:00:00Z',10)||'{"x":1}')),'Проверьте строку накоплений');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,8,1,%L,false)',v,jsonb_build_array(pg_temp.acc(801,9005,'2026-11-29T00:00:00Z',10)-'tranId')),'Проверьте строку накоплений');
 -- Вторая страница: APPROVED чека 9002 (CANCELLED был раньше) и CANCELLED чека 9011
 -- (APPROVED был раньше) — оба чека учтены.
 x:=public.crm_guest_qr_accruals_save(v,8,2,jsonb_build_array(pg_temp.acc(801,9002,'2026-11-25T18:00:00.000Z',500,true,'t9002a'),pg_temp.acc(804,9011,'2026-11-26T12:05:00.000Z',700,false,'t9011c')),false);
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=801;
 if s.checks<>3 or s.turnover<>1750.5 or s.last_check_at<>'2026-11-25T18:00:00Z' then raise exception 'approve after cancel: %',to_jsonb(s);end if;
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=804;
 if s.checks<>1 or s.turnover<>700 or s.first_check_at<>'2026-11-26T12:00:00Z' then raise exception 'cancel op after approve: %',to_jsonb(s);end if;
 -- Конец полного прохода: без пустой страницы, с неверным числом строк — отказ.
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,10,1,%L,true,11)',v,jsonb_build_array(pg_temp.acc(801,9010,'2026-09-01T00:00:00Z',10))),'Полный проход накоплений Quick Resto не подтверждён');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,10,0,%L,true,9)',v,'[]'),'Число строк прохода накоплений Quick Resto не совпало');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,10,0,%L,true)',v,'[]'),'Число строк прохода накоплений Quick Resto не совпало');
 if public.crm_guest_qr_accrual_state(v)->>'phase'<>'backfill' then raise exception 'refused end changed the phase';end if;
 x:=public.crm_guest_qr_accruals_save(v,10,0,'[]',true,10);
 if x->>'phase' is distinct from 'incremental' or x->>'offset' is distinct from '0' or (x->>'cursor')::timestamptz<>'2026-11-28T12:00:00Z' or x->'fullReadAt'='null' or x->>'passRows' is distinct from '10' then raise exception 'last page: %',x;end if;
 x:=public.crm_guest_qr_accrual_state(v);
 if x->>'fullPassRows' is distinct from '10' or x->>'lastPassRows' is distinct from '10' or x->>'fullPassSkipped' is distinct from '1' or x->>'lastPassSkipped' is distinct from '1' then raise exception 'pass rows: %',x;end if;
 -- Порядок наоборот на другом чтении (9011: CANCELLED, затем APPROVED той же другой
 -- операции) — счёт тот же.
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(804,9011,'2026-11-26T12:05:00.000Z',700,false,'t9011c')));
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(804,9011,'2026-11-26T12:00:00.000Z',700,true,'t9011a')));
 if (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=804)<>1 then raise exception 'order of operations matters';end if;
 -- Дочитывание: новые строки, курсор сдвигается только в конце прохода; пустая страница не нужна.
 x:=public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(802,9006,'2026-11-30T10:00:00.000Z',100)),false);
 if x->>'offset' is distinct from '1' then raise exception 'incremental middle: %',x;end if;
 x:=public.crm_guest_qr_accruals_save(v,1,1,jsonb_build_array(pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300,true,'t9004')),true,2);
 if (x->>'cursor')::timestamptz<>'2026-11-30T10:00:00Z' or (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=802)<>2 then raise exception 'incremental end: %',x;end if;
 x:=public.crm_guest_qr_accrual_state(v);
 if x->>'lastRunAt' is null or x->>'fullPassRows' is distinct from '10' or x->>'lastPassRows' is distinct from '2' or x->>'lastPassSkipped' is distinct from '0' then raise exception 'state after incremental: %',x;end if;
 -- Единственная операция чека 9004 перечитана CANCELLED — чек снят; повтор ничего не
 -- меняет; снова APPROVED — возвращается.
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300,false,'t9004')));
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=802;
 if s.checks<>1 or s.turnover<>100 or s.first_check_at<>'2026-11-30T10:00:00Z' or not s.ever_checked then raise exception 'late cancel: %',to_jsonb(s);end if;
 x:=pg_temp.incr(v,jsonb_build_array(pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300,false,'t9004')));
 if x->>'saved' is distinct from '0' or (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=802)<>1 then raise exception 'repeated cancel changed: %',x;end if;
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300,true,'t9004')));
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=802;
 if s.checks<>2 or s.turnover<>400 then raise exception 'approved again: %',to_jsonb(s);end if;
 -- Операция перечитана под другим клиентом: пересчитываются оба, прежний может уйти в 0.
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(806,9007,'2026-11-27T12:00:00.000Z',-200,true,'t9007')));
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=803;
 if s.checks<>0 or s.turnover<>0 or s.first_check_at is not null or not s.ever_checked then raise exception 'old owner not recomputed: %',to_jsonb(s);end if;
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=806;
 if s.checks<>1 or s.turnover<>-200 then raise exception 'new owner not recomputed: %',to_jsonb(s);end if;
 raise notice 'PASS: accruals: operations order-independent, repeat does not double, late cancel uncounts, owner change recomputes both, full pass needs confirmation';
end $$;

-- Пустой полный проход и проход без операций не закрываются: иначе «без чеков» стали бы
-- все клиенты.
do $$
declare v uuid:=current_setting('test.vz')::uuid;begin
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,0,0,%L,true,0)',v,'[]'),'Полный проход накоплений Quick Resto пустой');
 -- Строки были, но все с невозможной датой — операций нет.
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(900,9201,'1999-12-31T00:00:00.000Z',100)),false);
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,1,0,%L,true,1)',v,'[]'),'Полный проход накоплений Quick Resto не дал ни одной операции');
 if private.crm_guest_qr_no_checks(v,901) or exists(select 1 from private.crm_guest_qr_accrual_reads where venue_id=v and full_read_at is not null) then raise exception 'empty pass completed';end if;
 -- Одна страница накоплений, проход не закончен — «неизвестно».
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(900,9200,'2026-11-30T12:00:00.000Z',100)),false);
 if private.crm_guest_qr_no_checks(v,901) then raise exception 'no checks before full read';end if;
 delete from private.crm_guest_qr_accrual_reads where venue_id=v;delete from private.crm_guest_qr_checks where venue_id=v;delete from private.crm_guest_qr_stats where venue_id=v;
 raise notice 'PASS: empty, operation-less or unfinished pass leaves «no checks» unknown';
end $$;

-- Курсор дочитывания: наибольший id операции (список Quick Resto — по id по убыванию)
-- двигается только в конце прохода и не назад; курсор времени — не позже закрытия прохода.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid;x jsonb;ahead text:=to_char((now()+interval '12 hours') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS".000Z"');begin
 insert into public.venues(account_id,name)values(a,'QA qr stats cursor')returning id into v;
 perform public.crm_guest_qr_accruals_save(v,0,2,jsonb_build_array(pg_temp.acc(901,9101,ahead,10,true,'105'),pg_temp.acc(902,9102,'2026-11-20T12:00:00.000Z',10,true,'104')),false);
 if public.crm_guest_qr_accrual_state(v)->'cursorTranId'<>'null' then raise exception 'tran cursor moved mid pass';end if;
 perform public.crm_guest_qr_accruals_save(v,2,1,jsonb_build_array(pg_temp.acc(903,9103,'2026-11-19T12:00:00.000Z',10,true,'103')),false);
 x:=public.crm_guest_qr_accruals_save(v,3,0,'[]',true,3);
 x:=public.crm_guest_qr_accrual_state(v);
 if x->>'cursorTranId' is distinct from '105' then raise exception 'tran cursor after full pass: %',x;end if;
 -- Касса со спешащими часами (regTime на 12 часов вперёд) не уводит курсор времени.
 if (x->>'cursor')::timestamptz>now() then raise exception 'cursor ahead of now: %',x;end if;
 -- Дочитывание из двух страниц: до закрытия курсор прежний.
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(901,9104,'2026-11-21T12:00:00.000Z',10,true,'107')),false);
 if public.crm_guest_qr_accrual_state(v)->>'cursorTranId'<>'105' then raise exception 'tran cursor moved before close';end if;
 perform public.crm_guest_qr_accruals_save(v,1,1,jsonb_build_array(pg_temp.acc(901,9105,'2026-11-21T11:00:00.000Z',10,true,'106')),true,2);
 if public.crm_guest_qr_accrual_state(v)->>'cursorTranId'<>'107' then raise exception 'tran cursor after incremental';end if;
 -- Проход заново с 0 не тащит id прерванного прохода; меньший id курсор не опускает;
 -- строковый id (не число) курсор не трогает.
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(901,9106,'2026-11-22T12:00:00.000Z',10,true,'999')),false);
 perform public.crm_guest_qr_accruals_save(v,0,2,jsonb_build_array(pg_temp.acc(901,9101,'2026-11-22T12:00:00.000Z',10,true,'100'),pg_temp.acc(901,9107,'2026-11-22T12:00:00.000Z',10,true,'x1')),true,2);
 if public.crm_guest_qr_accrual_state(v)->>'cursorTranId'<>'107' then raise exception 'tran cursor went back or kept an aborted pass: %',public.crm_guest_qr_accrual_state(v);end if;
 raise notice 'PASS: incremental cursor by operation id, time cursor capped at now';
end $$;

-- «С нами с»: самое раннее из карточки, регистрации в Quick Resto и первого чека.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vp')::uuid;g private.crm_guests;begin
 insert into private.crm_guests(account_id,venue_id,local_data,created_at)values(a,v,'{"name":"QA since"}','2026-11-01T00:00:00Z')returning * into g;
 if private.crm_guest_since(g)<>'2026-11-01T00:00:00Z' then raise exception 'since without links: %',private.crm_guest_since(g);end if;
 -- Клиент 801: первый чек 2026-10-01.
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,v,g.id,801);
 if private.crm_guest_since(g)<>'2026-10-01T18:00:00Z' then raise exception 'since by first check: %',private.crm_guest_since(g);end if;
 -- Регистрация раньше первого чека.
 perform public.crm_guest_qr_created_save(v,'[{"qrId":801,"createdAt":"2019-05-06T07:00:00.000Z"}]');
 if private.crm_guest_since(g)<>'2019-05-06T07:00:00Z' then raise exception 'since by registration: %',private.crm_guest_since(g);end if;
 -- Источник ещё раньше — он и есть «С нами с».
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at)values(a,g.id,'notion','qa-since-page','2018-01-02T00:00:00Z');
 if private.crm_guest_since(g)<>'2018-01-02T00:00:00Z' then raise exception 'since by origin: %',private.crm_guest_since(g);end if;
 delete from private.crm_guests where id=g.id;
 raise notice 'PASS: since takes Quick Resto registration and first check';
end $$;

-- Сохранение чтения: клиент без чеков в базовой группе не становится гостем, пока у него
-- нет чека; клиент со скидочной группой переносится и без чеков; привязка к известному
-- гостю по телефону (в том числе из Notion) и пометка пропавших — как раньше.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vp')::uuid;known uuid;notion uuid;facts jsonb;x jsonb;n0 bigint;begin
 -- Известные гости с телефонами клиентов 813 и 817; второй — из Notion.
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(a,v,'{"name":"QA known","contacts":"+7 903 111-22-33"}','9031112233')returning id into known;
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(a,v,'{"name":"QA notion","contacts":"+7 903 111-44-55"}','9031114455')returning id into notion;
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id)values(a,notion,'notion','qa-publish-page');
 -- 811 — без чеков, без группы; 812 — с чеком; 813 — без чеков, телефон известен;
 -- 815 — без чеков, Silver; 816 — без чеков, Welcome; 817 — без чеков, телефон гостя из Notion.
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(812,9101,'2026-11-30T11:00:00.000Z',700)));
 facts:=jsonb_build_array(pg_temp.fact(811,'QA no checks','+7 903 444-55-66'),pg_temp.fact(812,'QA with check',null),pg_temp.fact(813,'QA known in QR','8 903 111 22 33'),
  pg_temp.fact(815,'QA silver no checks',null,4),pg_temp.fact(816,'QA welcome no checks',null,1),pg_temp.fact(817,'QA notion in QR','+79031114455'));
 select count(*) into n0 from private.crm_guests where account_id=a;
 x:=pg_temp.publish(v,facts);
 if x->>'created' is distinct from '2' or x->>'skipped' is distinct from '2' or x->>'changed' is distinct from '2' then raise exception 'publish counts: %',x;end if;
 if exists(select 1 from private.crm_guest_links where venue_id=v and qr_id in(811,816)) or (select count(*) from private.crm_guests where account_id=a)<>n0+2
  or exists(select 1 from private.crm_guest_history h join private.crm_guests g on g.id=h.guest_id where g.account_id=a and h.after_data->>'name' in('QA no checks','QA welcome no checks')) then raise exception 'client without checks made a guest';end if;
 if (select guest_id from private.crm_guest_links where venue_id=v and qr_id=813) is distinct from known then raise exception 'phone match did not link';end if;
 if (select guest_id from private.crm_guest_links where venue_id=v and qr_id=817) is distinct from notion then raise exception 'phone match to a Notion guest did not link';end if;
 if not exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=812) then raise exception 'client with check not published';end if;
 if not exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=815) then raise exception 'discount group client skipped';end if;
 if (select (details->>'skipped')::integer from public.audit_logs where venue_id=v and action_code='crm.guest.source_updated' order by id desc limit 1)<>2 then raise exception 'audit lacks skipped';end if;
 -- Тот же источник, у 811 и 816 чеков нет — сохранение закрывается сразу.
 x:=pg_temp.publish(v,facts);
 if x->>'created' is distinct from '0' or x->>'version' is distinct from '1' then raise exception 'unchanged source republished: %',x;end if;
 -- У 811 появился чек: тот же источник переносит его.
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(811,9102,'2026-11-30T12:00:00.000Z',900)));
 x:=pg_temp.publish(v,facts);
 if x->>'created' is distinct from '1' or x->>'skipped' is distinct from '1' or x->>'version' is distinct from '2' or not exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=811) then raise exception 'client with a new check not published: %',x;end if;
 -- Факты чтения — по возрастанию id (как их сортирует обработчик).
 -- 812 пропал, 814 без чеков пришёл: 812 помечен пропавшим, 814 пропущен.
 x:=pg_temp.publish(v,jsonb_build_array(facts->0,facts->2,pg_temp.fact(814,'QA newcomer no checks',null),facts->3,facts->5));
 if x->>'skipped' is distinct from '1' or x->>'created' is distinct from '0' then raise exception 'missing publish counts: %',x;end if;
 if not (select missing from private.crm_guest_links where venue_id=v and qr_id=812) or (select missing from private.crm_guest_links where venue_id=v and qr_id=811)
  or exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=814) then raise exception 'missing marks broke';end if;
 raise notice 'PASS: publish skips base-group clients without checks and picks them up after a check';
end $$;

-- «Без чеков» — только после полного прохода: до него клиент без чеков переносится.
-- Проход старше двух суток пропуск не отменяет (иначе удалённые гости завелись бы
-- заново) — он запрещает только удаление. При неясной базовой группе (порог и скидка
-- общие) клиент с группой не пропускается.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid;x jsonb;f1 jsonb;f2 jsonb;f3 jsonb;begin
 insert into public.venues(account_id,name)values(a,'QA qr stats S')returning id into v;
 insert into public.sales_settings(account_id,venue_id)values(a,v)on conflict(venue_id)do nothing;
 f1:=pg_temp.fact(831,'QA before full pass',null,1);f2:=pg_temp.fact(832,'QA after full pass',null,1);f3:=pg_temp.fact(833,'QA stale pass',null);
 -- Накопления ещё не читали — клиент Welcome без чеков переносится.
 x:=pg_temp.publish(v,jsonb_build_array(f1));
 if x->>'created' is distinct from '1' or x->>'skipped' is distinct from '0' or not exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=831) then raise exception 'before full pass: %',x;end if;
 -- Полный проход закончен (чеки у другого клиента) — следующий без чеков пропускается.
 perform pg_temp.full_read(v,jsonb_build_array(pg_temp.acc(839,9501,'2026-11-30T12:00:00.000Z',100)));
 x:=pg_temp.publish(v,jsonb_build_array(f1,f2));
 if x->>'skipped' is distinct from '1' or exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=832) then raise exception 'after full pass: %',x;end if;
 if not private.crm_guest_qr_no_checks(v,832) then raise exception 'fresh pass: no checks expected';end if;
 -- Чек был, но его отменили (ever_checked, чеков 0) — клиент наш гость: не «без чеков» (474).
 begin
  insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,ever_checked)values((select account_id from public.venues where id=v),v,832,0,true)
   on conflict(venue_id,qr_id) do update set checks=0,ever_checked=true;
  if private.crm_guest_qr_no_checks(v,832) then raise exception 'ever checked client counted as without checks';end if;
  raise exception 'qa-ever-checked-rollback';
 exception when raise_exception then
  if sqlerrm<>'qa-ever-checked-rollback' then raise;end if;
 end;
 -- Неясная базовая группа: клиент с группой не пропускается, без группы — пропускается.
 if private.crm_guest_qr_skippable(v,832,7,private.crm_guest_qr_base_group('[{"id":7,"title":"A","discountPercent":0,"promotable":true,"threshold":0},{"id":9,"title":"B","discountPercent":0,"promotable":true,"threshold":0}]'))
  or not private.crm_guest_qr_skippable(v,832,null,null) then raise exception 'ambiguous base group';end if;
 -- Последний проход больше двух суток назад — пропуск по последнему полному проходу.
 update private.crm_guest_qr_accrual_reads set last_run_at=now()-interval '49 hours' where venue_id=v;
 if not private.crm_guest_qr_no_checks(v,832) then raise exception 'stale pass: last full pass must still count';end if;
 x:=pg_temp.publish(v,jsonb_build_array(f1,f2,f3));
 if x->>'created' is distinct from '0' or x->>'skipped' is distinct from '2' or exists(select 1 from private.crm_guest_links where venue_id=v and qr_id in(832,833)) then raise exception 'stale pass publish: %',x;end if;
 raise notice 'PASS: no checks after a full pass; a stale lane still skips';
end $$;

-- Удаление гостей без чеков: только нетронутые гости Quick Resto базовой группы; число
-- подтверждается; preview показывает, на чём оно держится.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vw')::uuid;vz uuid:=current_setting('test.vz')::uuid;u uuid:=current_setting('test.u')::uuid;
 g_plain uuid;g_plain2 uuid;g_welcome uuid;g_notion uuid;g_glide uuid;g_legacy uuid;g_res uuid;g_edit uuid;g_local uuid;g_note uuid;g_checks uuid;g_other uuid;
 g_friend uuid;g_notdup uuid;g_merged uuid;g_logins uuid;g_cars uuid;g_silver uuid;g_cancelled uuid;g_nogroup uuid;vq uuid;g_keyless uuid;
 g_face uuid;g_rules uuid;g_author uuid;g_archived uuid;keep uuid[];x jsonb;begin
 -- Гость «как из сохранения чтения»: карточка, связь, история source_created.
 create function pg_temp.qr_guest(v uuid,q bigint,k text default null,grp bigint default null) returns uuid language plpgsql as $f$
 declare g uuid;a uuid:=(select account_id from public.venues where id=v);begin
  insert into private.crm_guests(account_id,venue_id,phone_key)values(a,v,k)returning id into g;
  insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,v,g,q,pg_temp.fact(q,'QA cleanup '||q,null,grp)-'id');
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_name,reason)values(g,a,v,'source_created',1,'{}','Quick Resto','Первое подтверждённое чтение');
  return g;
 end $f$;
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts,groups)values(a,v,repeat('a',64),1,'qa','[]',pg_temp.groups());
 g_plain:=pg_temp.qr_guest(v,951,'9035557788');g_plain2:=pg_temp.qr_guest(v,952);g_welcome:=pg_temp.qr_guest(v,953,null,1);
 g_notion:=pg_temp.qr_guest(v,960);insert into private.crm_guest_origins(account_id,guest_id,source,external_id)values(a,g_notion,'notion','qa-cleanup-page');
 g_glide:=pg_temp.qr_guest(v,961);insert into private.crm_guest_origins(account_id,guest_id,source,external_id)values(a,g_glide,'glide','qa-cleanup-glide');
 g_legacy:=pg_temp.qr_guest(v,962);update private.crm_guests set legacy_id='qa-cleanup-legacy' where id=g_legacy;
 g_res:=pg_temp.qr_guest(v,963);insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel)values(a,v,g_res,current_date+30,now()+interval '30 days',120,2,'call');
 g_edit:=pg_temp.qr_guest(v,964);insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,actor_id,actor_name)values(g_edit,a,v,'updated',2,u,'QA');
 g_local:=pg_temp.qr_guest(v,965);update private.crm_guests set local_data='{"note":"любит у окна"}' where id=g_local;
 g_note:=pg_temp.qr_guest(v,966);insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,author_id)values(a,g_note,v,'QA заметка',u);
 g_checks:=pg_temp.qr_guest(v,967);
 -- Связь во втором заведении, где накопления ещё не прочитаны, — неизвестно, удалять нельзя.
 g_other:=pg_temp.qr_guest(v,968);insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vz,g_other,968);
 g_friend:=pg_temp.qr_guest(v,969);insert into private.crm_guest_friends(account_id,guest_a,guest_b,created_by)values(a,least(g_friend,g_checks),greatest(g_friend,g_checks),u);
 g_notdup:=pg_temp.qr_guest(v,970);insert into private.crm_guest_not_duplicates(account_id,guest_a,guest_b)values(a,least(g_notdup,g_res),greatest(g_notdup,g_res));
 g_merged:=pg_temp.qr_guest(v,971);insert into private.crm_guests(account_id,venue_id,archived_at,merged_into)values(a,v,now(),g_merged);
 g_logins:=pg_temp.qr_guest(v,972);update private.crm_guests set logins='[{"kind":"telegram","value":"qa"}]' where id=g_logins;
 g_cars:=pg_temp.qr_guest(v,973);update private.crm_guests set cars='{А123ВС77}' where id=g_cars;
 -- Отметка Face ID, согласие с правилами, автор карточки, архив — гость тронут.
 g_face:=pg_temp.qr_guest(v,977);update private.crm_guests set face_id=true where id=g_face;
 g_rules:=pg_temp.qr_guest(v,978);update private.crm_guests set rules_ack_at=now() where id=g_rules;
 g_author:=pg_temp.qr_guest(v,979);update private.crm_guests set created_by=u where id=g_author;
 g_archived:=pg_temp.qr_guest(v,980);update private.crm_guests set archived_at=now() where id=g_archived;
 -- Скидочная группа выставлена руками — гость наш и без чеков.
 g_silver:=pg_temp.qr_guest(v,974,null,4);
 -- Единственный чек был APPROVED, потом его отменили: чеков нет, но гость не удаляется.
 g_cancelled:=pg_temp.qr_guest(v,975);
 -- Вторая связь — в заведении без справочника групп (базовой группы нет), клиент с
 -- группой: «можно пропустить» неизвестно — гость не удаляется.
 insert into public.venues(account_id,name)values(a,'QA qr stats Q')returning id into vq;
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts,groups)values(a,vq,repeat('a',64),1,'qa','[]','[]');
 perform pg_temp.full_read(vq,jsonb_build_array(pg_temp.acc(990,9401,'2026-11-30T12:00:00.000Z',100)));
 g_nogroup:=pg_temp.qr_guest(v,976);
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,vq,g_nogroup,976,pg_temp.fact(976,'QA cleanup 976',null,1)-'id');
 -- Гость без ключа с тем же номером, что у удаляемого: номер переходит к нему.
 insert into private.crm_guests(account_id,venue_id,local_data,created_by)values(a,v,'{"name":"QA keyless","contacts":"+7 903 555-77-88"}',u)returning id into g_keyless;
 keep:=array[g_notion,g_glide,g_legacy,g_res,g_edit,g_local,g_note,g_checks,g_other,g_friend,g_notdup,g_merged,g_logins,g_cars,g_silver,g_cancelled,g_nogroup,g_keyless,g_face,g_rules,g_author,g_archived];
 -- До полного прочтения накоплений удалять некого.
 x:=public.crm_guest_qr_cleanup_preview(v);
 if x is distinct from '{"candidates":0,"clientsWithChecks":0,"checksCounted":0,"oldestCheckAt":null,"phase":"backfill","fullReadAt":null,"lastRunAt":null,"passRows":null,"skippedRows":null,"baseGroup":{"id":1,"title":"Welcome","discountPercent":0}}'::jsonb then raise exception 'preview before full read: %',x;end if;
 perform pg_temp.full_read(v,jsonb_build_array(pg_temp.acc(967,9301,'2026-11-30T12:00:00.000Z',100),pg_temp.acc(975,9302,'2026-11-29T12:00:00.000Z',100,true,'t975')));
 perform pg_temp.incr(v,jsonb_build_array(pg_temp.acc(975,9302,'2026-11-29T12:00:00.000Z',100,false,'t975')));
 if (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=975)<>0 then raise exception 'cancelled check still counted';end if;
 x:=public.crm_guest_qr_cleanup_preview(v);
 if x->>'candidates' is distinct from '3' or x->>'clientsWithChecks' is distinct from '1' or x->>'checksCounted' is distinct from '1' or x->>'passRows' is distinct from '2' or x->>'skippedRows' is distinct from '0' or x->'fullReadAt'='null'
  or (x->>'oldestCheckAt')::timestamptz is distinct from '2026-11-29T12:00:00Z' or x->>'phase' is distinct from 'incremental' or (x->>'lastRunAt')::timestamptz is distinct from now()
  or x->'baseGroup' is distinct from '{"id":1,"title":"Welcome","discountPercent":0}'::jsonb then raise exception 'preview: %',x;end if;
 -- Последний проход старше двух суток — удалять некого, пока полоса не дочитает.
 update private.crm_guest_qr_accrual_reads set last_run_at=now()-interval '3 days' where venue_id=v;
 x:=public.crm_guest_qr_cleanup_preview(v);
 if x->>'candidates' is distinct from '0' or (x->>'lastRunAt')::timestamptz is distinct from now()-interval '3 days' then raise exception 'stale preview: %',x;end if;
 perform pg_temp.fails(format('select public.crm_guest_qr_cleanup(%L,3)',v),'Гостей без чеков сейчас 0, а не 3');
 update private.crm_guest_qr_accrual_reads set last_run_at=now() where venue_id=v;
 -- Справочник без однозначной базовой группы: гость Welcome (953) не удаляется, без группы — да.
 update private.crm_guest_sources set groups='[{"id":1,"title":"Welcome","discountPercent":0,"promotable":true,"threshold":0},{"id":2,"title":"Welcome 2","discountPercent":0,"promotable":true,"threshold":0}]' where venue_id=v;
 x:=public.crm_guest_qr_cleanup_preview(v);
 if x->>'candidates' is distinct from '2' or x->'baseGroup' is distinct from 'null'::jsonb then raise exception 'ambiguous base preview: %',x;end if;
 update private.crm_guest_sources set groups=pg_temp.groups() where venue_id=v;
 -- Число не совпало — ничего не удалено.
 perform pg_temp.fails(format('select public.crm_guest_qr_cleanup(%L,4)',v),'Гостей без чеков сейчас 3, а не 4');
 if (select count(*) from private.crm_guests where id in(g_plain,g_plain2,g_welcome))<>3 then raise exception 'mismatch deleted guests';end if;
 if public.crm_guest_qr_cleanup(v,3)<>3 then raise exception 'cleanup count';end if;
 if exists(select 1 from private.crm_guests where id in(g_plain,g_plain2,g_welcome)) or exists(select 1 from private.crm_guest_links where venue_id=v and qr_id in(951,952,953))
  or exists(select 1 from private.crm_guest_history where guest_id in(g_plain,g_plain2,g_welcome)) then raise exception 'plain guests not deleted';end if;
 if (select count(*) from private.crm_guests where id=any(keep))<>cardinality(keep) then raise exception 'cleanup deleted a touched guest';end if;
 if (select phone_key from private.crm_guests where id=g_keyless) is distinct from '9035557788' then raise exception 'freed phone not handed over';end if;
 if (select count(*) from public.audit_logs where venue_id=v and action_code='crm.guest.deleted' and details=jsonb_build_object('count',3,'reason','Клиенты Quick Resto без чеков'))<>1 then raise exception 'cleanup audit row';end if;
 -- Статистика клиентов остаётся; повтор — удалять уже некого.
 if not exists(select 1 from private.crm_guest_qr_stats where venue_id=v and qr_id=967) then raise exception 'stats lost';end if;
 if public.crm_guest_qr_cleanup_preview(v)->>'candidates'<>'0' or public.crm_guest_qr_cleanup(v,0)<>0 then raise exception 'second cleanup';end if;
 raise notice 'PASS: cleanup deletes only untouched base-group Quick Resto guests without checks';
end $$;

-- Карточка гостя: qrStats — клиент связи в текущем заведении (та же, что qrId), даты —
-- рабочие даты заведения (474: чек в 01:30 — вечер накануне); число чеков и первый чек — только после полного прохода
-- накоплений; без связи — null; без права на подробности ключа нет.
do $$
declare u uuid:=current_setting('test.u')::uuid;a uuid:=current_setting('test.a')::uuid;va uuid;tz text;dsh integer;g uuid;plain uuid;nostats uuid;r uuid;m uuid;x jsonb;
 reg timestamptz:='2019-05-06T22:30:00Z';first_at timestamptz:='2024-01-01T10:00:00Z';last_at timestamptz:='2026-11-29T21:30:00Z';begin
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 va:=public.get_active_venue_id();
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(va) c;
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,va,'{"name":"QA detail stats"}')returning id into g;
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,va,'{"name":"QA detail plain"}')returning id into plain;
 -- Связь с клиентом, у которого нет строки статистики (не читали ни даты, ни чеков).
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,va,'{"name":"QA detail no stats"}')returning id into nostats;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,nostats,992);
 delete from private.crm_guest_qr_stats where venue_id=va and qr_id=992;
 -- Живая связь 990 и пропавшая 991 (у неё своя статистика — не должна попасть в карточку).
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,missing)values(a,va,g,990,false),(a,va,g,991,true);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,created_at_qr,created_read_at,checks,first_check_at,last_check_at,turnover,stats_at,ever_checked)
  values(a,va,990,reg,now(),3,first_at,last_at,4500,now(),true),(a,va,991,'2010-01-01T00:00:00Z',now(),9,'2010-01-01T00:00:00Z','2010-02-01T00:00:00Z',1,now(),true);
 -- Полный проход ещё не закончен: только регистрация и последний чек.
 delete from private.crm_guest_qr_accrual_reads where venue_id=va;
 x:=public.crm_guest_detail(va,g);
 if (x->>'qrId')::bigint<>990 or x->'qrStats' is distinct from jsonb_build_object('createdAt',private.crm_business_date(reg,tz,dsh),'checks',null,'firstCheckAt',null,'lastCheckAt',private.crm_business_date(last_at,tz,dsh)) then
  raise exception 'qrStats before full pass: %',x->'qrStats';end if;
 -- Ни статистики, ни полного прохода — null.
 if public.crm_guest_detail(va,nostats)->'qrStats' is distinct from 'null'::jsonb then raise exception 'qrStats without stats before full pass';end if;
 -- Полный проход закончен: число чеков и первый чек; оборота нет.
 insert into private.crm_guest_qr_accrual_reads(venue_id,account_id,phase,full_read_at,full_pass_rows)values(va,a,'incremental',now(),1);
 x:=public.crm_guest_detail(va,g);
 if x->'qrStats' is distinct from jsonb_build_object('createdAt',private.crm_business_date(reg,tz,dsh),'checks',3,'firstCheckAt',private.crm_business_date(first_at,tz,dsh),'lastCheckAt',private.crm_business_date(last_at,tz,dsh)) then
  raise exception 'qrStats after full pass: %',x->'qrStats';end if;
 -- Регистрация в 01:30 по Москве (22:30Z) — рабочий день накануне, не календарный 7 мая.
 if tz='Europe/Moscow' and dsh=9 and x->'qrStats'->>'createdAt' is distinct from '2019-05-06' then raise exception 'qrStats date not venue business date: %',x->'qrStats';end if;
 -- Полный проход закончен, а строки статистики нет — чеков 0.
 x:=public.crm_guest_detail(va,nostats);
 if x->'qrStats' is distinct from '{"createdAt":null,"checks":0,"firstCheckAt":null,"lastCheckAt":null}'::jsonb then raise exception 'qrStats without stats after full pass: %',x->'qrStats';end if;
 -- Без связи — null.
 x:=public.crm_guest_detail(va,plain);
 if x->'qrStats' is distinct from 'null'::jsonb then raise exception 'qrStats without link: %',x->'qrStats';end if;
 -- Без права на подробности ключа нет.
 insert into public.roles(venue_id,name,code)values(va,'QA guest viewer','qa_guest_viewer_qr')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code='crm.view_guests';
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-qr-stats-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,r,'active');
 perform set_config('request.jwt.claim.sub',m::text,true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_detail(va,g);
 -- Чеки — факты визитов (474): видны и без права на подробности; регистрация в Quick Resto — нет.
 if x->'qrStats'->>'checks'<>'3' or x->'qrStats'->>'lastCheckAt' is null or x->'qrStats'->'createdAt'<>'null'::jsonb or x->>'canDetails'<>'false' then
  raise exception 'qrStats without details permission: %',x;end if;
 perform set_config('request.jwt.claim.sub','',true);
 raise notice 'PASS: guest detail shows Quick Resto registration and checks';
end $$;

-- Права: сервисные функции — только service_role, таблицы закрыты.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_qr_created_save(uuid,jsonb)','public.crm_guest_qr_created_missing(uuid,integer)','public.crm_guest_qr_accrual_state(uuid)',
  'public.crm_guest_qr_accruals_save(uuid,integer,integer,jsonb,boolean,integer)','public.crm_guest_qr_cleanup_preview(uuid)','public.crm_guest_qr_cleanup(uuid,integer)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'privileges: %',f;end if;
 end loop;
 if has_function_privilege('service_role','private.crm_guest_qr_skippable(uuid,bigint,bigint,bigint)','execute') or has_table_privilege('authenticated','private.crm_guest_qr_checks','select') or has_table_privilege('service_role','private.crm_guest_qr_stats','select') then raise exception 'stats tables or helpers exposed';end if;
 raise notice 'PASS: privileges';
end $$;
rollback;
