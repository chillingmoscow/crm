-- Статистика клиентов Quick Resto (миграция 467): даты регистрации, чеки из накоплений,
-- «С нами с», сохранение чтения без клиентов без чеков, удаление гостей без чеков.
-- Всё откатывается; Quick Resto не вызывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-qr-stats.sql
begin;

-- Факт клиента Quick Resto в форме чтения гостей.
create function pg_temp.fact(id bigint,name text,contacts text) returns jsonb language sql as $f$
 select jsonb_build_object('id',id,'name',name,'contacts',contacts,'groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb)
$f$;
-- Сохранение чтения гостей заведения v до конца (crm_guest_publish + crm_guest_publish_next).
create function pg_temp.publish(v uuid,facts jsonb) returns jsonb language plpgsql as $f$
declare a uuid:=(select account_id from public.venues where id=v);provider text:=private.finance_execution_provider(a,v);j uuid;lease uuid:=gen_random_uuid();outcome jsonb;begin
 insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
  select a,v,'running','verify',jsonb_array_length(facts),jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now()
  from public.sales_settings where venue_id=v returning id into j;
 outcome:=public.crm_guest_publish(j,lease,facts,provider,'[]','[]');
 while not (outcome->>'done')::boolean loop outcome:=public.crm_guest_publish_next(j,lease);end loop;
 return outcome;
end $f$;
-- Строка накоплений.
create function pg_temp.acc(q bigint,o bigint,t text,total numeric,ok boolean default true) returns jsonb language sql as $f$
 select jsonb_build_object('qrId',q,'orderId',o,'regTime',t,'total',total,'approved',ok)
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

-- Даты регистрации: пачка, null не стирает дату, список ещё не прочитанных клиентов.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vw')::uuid;x jsonb;begin
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts)
  values(a,v,repeat('a',64),1,'qa',jsonb_build_array(pg_temp.fact(701,'QA a',null),pg_temp.fact(702,'QA b',null),pg_temp.fact(703,'QA c',null)));
 x:=public.crm_guest_qr_created_missing(v,10);
 if x is distinct from '{"ids":[703,702,701],"remaining":3}'::jsonb then raise exception 'missing before: %',x;end if;
 x:=public.crm_guest_qr_created_save(v,'[{"qrId":701,"createdAt":"2021-03-04T05:06:07.000Z"},{"qrId":702,"createdAt":null}]');
 if x->>'saved' is distinct from '2' then raise exception 'created save: %',x;end if;
 if (select created_at_qr from private.crm_guest_qr_stats where venue_id=v and qr_id=701) is distinct from '2021-03-04T05:06:07Z'::timestamptz
  or (select created_at_qr from private.crm_guest_qr_stats where venue_id=v and qr_id=702) is not null
  or (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=701)<>0 then raise exception 'created rows wrong';end if;
 -- Повтор без даты не стирает прочитанную дату.
 perform public.crm_guest_qr_created_save(v,'[{"qrId":701,"createdAt":null}]');
 if (select created_at_qr from private.crm_guest_qr_stats where venue_id=v and qr_id=701) is distinct from '2021-03-04T05:06:07Z'::timestamptz then raise exception 'null erased the date';end if;
 x:=public.crm_guest_qr_created_missing(v,10);
 if x is distinct from '{"ids":[703],"remaining":1}'::jsonb then raise exception 'missing after: %',x;end if;
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":704,"createdAt":"04.03.2021"}]'),'Проверьте дату регистрации');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":704,"createdAt":"2099-01-01T00:00:00Z"}]'),'Проверьте дату регистрации');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":704,"createdAt":null,"name":"x"}]'),'Проверьте дату регистрации');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,'[{"qrId":704,"createdAt":null},{"qrId":704,"createdAt":null}]'),'Клиент Quick Resto повторяется');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',v,(select jsonb_agg(jsonb_build_object('qrId',i,'createdAt',null)) from generate_series(1,5001)i)),'Проверьте пачку');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_missing(%L,0)',v),'Проверьте размер пачки');
 perform pg_temp.fails(format('select public.crm_guest_qr_created_save(%L,%L)',gen_random_uuid(),'[]'),'Заведение недоступно');
 delete from private.crm_guest_sources where venue_id=v;delete from private.crm_guest_qr_stats where venue_id=v;
 raise notice 'PASS: registration dates';
end $$;

-- Накопления: разные чеки APPROVED, отменённые не считаются, повтор не удваивает.
do $$
declare v uuid:=current_setting('test.vp')::uuid;x jsonb;s private.crm_guest_qr_stats;page jsonb;begin
 x:=public.crm_guest_qr_accrual_state(v);
 if x is distinct from '{"phase":"backfill","offset":0,"cursor":null,"fullReadAt":null,"lastRunAt":null}'::jsonb then raise exception 'initial state: %',x;end if;
 -- Чек 9001 — начисление и списание бонусов (две операции, одна строка); 9002 — отменён;
 -- 9003 — второй чек того же клиента; 9004 — другой клиент.
 page:=jsonb_build_array(
  pg_temp.acc(801,9001,'2026-11-20T18:00:00.000Z',1000),pg_temp.acc(801,9001,'2026-11-20T18:00:01.000Z',1000),
  pg_temp.acc(801,9002,'2026-11-25T18:00:00.000Z',500,false),pg_temp.acc(801,9003,'2026-10-01T18:00:00.000Z',250.5),
  pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300));
 x:=public.crm_guest_qr_accruals_save(v,0,6,page,false);
 if x->>'offset' is distinct from '6' or x->>'phase' is distinct from 'backfill' or x->'cursor'<>'null' then raise exception 'first page: %',x;end if;
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=801;
 if s.checks<>2 or s.turnover<>1250.5 or s.first_check_at<>'2026-10-01T18:00:00Z' or s.last_check_at<>'2026-11-20T18:00:00Z' then raise exception 'client 801: %',to_jsonb(s);end if;
 if (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=802)<>1 then raise exception 'client 802';end if;
 -- Та же страница ещё раз (проход заново с 0) — счёт тот же.
 perform public.crm_guest_qr_accruals_save(v,0,6,page,false);
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=801;
 if s.checks<>2 or s.turnover<>1250.5 or (select count(*) from private.crm_guest_qr_checks where venue_id=v)<>4 then raise exception 'repeat doubled: %',to_jsonb(s);end if;
 -- Страница не с того места — отказ; верная следующая — последняя в проходе.
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,3,1,%L,false)',v,'[]'),'Чтение накоплений Quick Resto ушло дальше');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,6,1,%L,true)',v,jsonb_build_array(pg_temp.acc(801,9005,'2026-11-29',10))),'Проверьте строку накоплений');
 perform pg_temp.fails(format('select public.crm_guest_qr_accruals_save(%L,6,0,%L,true)',v,jsonb_build_array(pg_temp.acc(801,9005,'2026-11-29T00:00:00Z',10))),'Проверьте страницу накоплений');
 -- Отменённый чек позже пришёл APPROVED — учитывается один раз.
 x:=public.crm_guest_qr_accruals_save(v,6,2,jsonb_build_array(pg_temp.acc(801,9002,'2026-11-25T18:00:00.000Z',500),pg_temp.acc(801,9002,'2026-11-25T18:00:00.000Z',500,false)),true);
 if x->>'phase' is distinct from 'incremental' or x->>'offset' is distinct from '0' or (x->>'cursor')::timestamptz<>'2026-11-28T12:00:00Z' or x->'fullReadAt'='null' then raise exception 'last page: %',x;end if;
 select * into s from private.crm_guest_qr_stats where venue_id=v and qr_id=801;
 if s.checks<>3 or s.turnover<>1750.5 or s.last_check_at<>'2026-11-25T18:00:00Z' then raise exception 'late approve: %',to_jsonb(s);end if;
 -- Дочитывание: новые строки, курсор сдвигается только в конце прохода.
 x:=public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(802,9006,'2026-11-30T10:00:00.000Z',100)),false);
 if (x->>'cursor')::timestamptz<>'2026-11-28T12:00:00Z' or x->>'offset' is distinct from '1' then raise exception 'incremental middle: %',x;end if;
 x:=public.crm_guest_qr_accruals_save(v,1,1,jsonb_build_array(pg_temp.acc(802,9004,'2026-11-28T12:00:00.000Z',300)),true);
 if (x->>'cursor')::timestamptz<>'2026-11-30T10:00:00Z' or (select checks from private.crm_guest_qr_stats where venue_id=v and qr_id=802)<>2 then raise exception 'incremental end: %',x;end if;
 if (public.crm_guest_qr_accrual_state(v)->>'lastRunAt') is null then raise exception 'last run not stored';end if;
 raise notice 'PASS: accruals count distinct approved checks, repeat does not double';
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

-- Сохранение чтения: клиент без чеков не становится гостем, пока у него нет чека;
-- привязка к известному гостю по телефону и пометка пропавших — как раньше.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vp')::uuid;known uuid;facts jsonb;x jsonb;n0 bigint;begin
 -- Известный гость с телефоном клиента 813.
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(a,v,'{"name":"QA known","contacts":"+7 903 111-22-33"}','9031112233')returning id into known;
 -- 811 — без чеков, 812 — с чеком (802 из накоплений выше — другой клиент), 813 — без чеков, но телефон известен.
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(812,9101,'2026-11-30T11:00:00.000Z',700)),true);
 facts:=jsonb_build_array(pg_temp.fact(811,'QA no checks','+7 903 444-55-66'),pg_temp.fact(812,'QA with check',null),pg_temp.fact(813,'QA known in QR','8 903 111 22 33'));
 select count(*) into n0 from private.crm_guests where account_id=a;
 x:=pg_temp.publish(v,facts);
 if x->>'created' is distinct from '1' or x->>'skipped' is distinct from '1' or x->>'changed' is distinct from '1' then raise exception 'publish counts: %',x;end if;
 if exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=811) or (select count(*) from private.crm_guests where account_id=a)<>n0+1
  or exists(select 1 from private.crm_guest_history h join private.crm_guests g on g.id=h.guest_id where g.account_id=a and h.after_data->>'name'='QA no checks') then raise exception 'client without checks made a guest';end if;
 if (select guest_id from private.crm_guest_links where venue_id=v and qr_id=813) is distinct from known then raise exception 'phone match did not link';end if;
 if not exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=812) then raise exception 'client with check not published';end if;
 if (select (details->>'skipped')::integer from public.audit_logs where venue_id=v and action_code='crm.guest.source_updated' order by id desc limit 1)<>1 then raise exception 'audit lacks skipped';end if;
 -- Тот же источник, у клиента 811 чеков нет — сохранение закрывается сразу.
 x:=pg_temp.publish(v,facts);
 if x->>'created' is distinct from '0' or x->>'version' is distinct from '1' then raise exception 'unchanged source republished: %',x;end if;
 -- У 811 появился чек: тот же источник переносит его.
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(811,9102,'2026-11-30T12:00:00.000Z',900)),true);
 x:=pg_temp.publish(v,facts);
 if x->>'created' is distinct from '1' or x->>'skipped' is distinct from '0' or x->>'version' is distinct from '2' or not exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=811) then raise exception 'client with a new check not published: %',x;end if;
 -- 812 пропал, 814 без чеков пришёл: 812 помечен пропавшим, 814 пропущен.
 x:=pg_temp.publish(v,jsonb_build_array(facts->0,facts->2,pg_temp.fact(814,'QA newcomer no checks',null)));
 if x->>'skipped' is distinct from '1' or x->>'created' is distinct from '0' then raise exception 'missing publish counts: %',x;end if;
 if not (select missing from private.crm_guest_links where venue_id=v and qr_id=812) or (select missing from private.crm_guest_links where venue_id=v and qr_id=811)
  or exists(select 1 from private.crm_guest_links where venue_id=v and qr_id=814) then raise exception 'missing marks broke';end if;
 raise notice 'PASS: publish skips clients without checks and picks them up after a check';
end $$;

-- Пока накопления не прочитаны целиком — как раньше: клиент без чеков становится гостем.
do $$
declare v uuid:=current_setting('test.vz')::uuid;a uuid:=current_setting('test.a')::uuid;begin
 insert into public.sales_settings(account_id,venue_id)values(a,v)on conflict(venue_id)do nothing;
 -- Одна страница накоплений, проход не закончен.
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(900,9200,'2026-11-30T12:00:00.000Z',100)),false);
 if private.crm_guest_qr_no_checks(v,901) then raise exception 'no checks before full read';end if;
 delete from private.crm_guest_qr_accrual_reads where venue_id=v;delete from private.crm_guest_qr_checks where venue_id=v;delete from private.crm_guest_qr_stats where venue_id=v;
 raise notice 'PASS: unknown until the first full read';
end $$;

-- Удаление гостей без чеков: только нетронутые гости Quick Resto; число подтверждается.
do $$
declare a uuid:=current_setting('test.a')::uuid;v uuid:=current_setting('test.vw')::uuid;vz uuid:=current_setting('test.vz')::uuid;u uuid:=current_setting('test.u')::uuid;
 g_plain uuid;g_plain2 uuid;g_notion uuid;g_res uuid;g_edit uuid;g_local uuid;g_note uuid;g_checks uuid;g_other uuid;g_keyless uuid;x uuid;n integer;
 qr bigint:=950;begin
 -- Гость «как из сохранения чтения»: карточка, связь, история source_created.
 create function pg_temp.qr_guest(v uuid,q bigint,k text default null) returns uuid language plpgsql as $f$
 declare g uuid;a uuid:=(select account_id from public.venues where id=v);begin
  insert into private.crm_guests(account_id,venue_id,phone_key)values(a,v,k)returning id into g;
  insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,v,g,q,jsonb_build_object('name','QA cleanup '||q));
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_name,reason)values(g,a,v,'source_created',1,'{}','Quick Resto','Первое подтверждённое чтение');
  return g;
 end $f$;
 g_plain:=pg_temp.qr_guest(v,951,'9035557788');g_plain2:=pg_temp.qr_guest(v,952);
 g_notion:=pg_temp.qr_guest(v,953);insert into private.crm_guest_origins(account_id,guest_id,source,external_id)values(a,g_notion,'notion','qa-cleanup-page');
 g_res:=pg_temp.qr_guest(v,954);insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel)values(a,v,g_res,current_date+30,now()+interval '30 days',120,2,'call');
 g_edit:=pg_temp.qr_guest(v,955);insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,actor_id,actor_name)values(g_edit,a,v,'updated',2,u,'QA');
 g_local:=pg_temp.qr_guest(v,956);update private.crm_guests set local_data='{"note":"любит у окна"}' where id=g_local;
 g_note:=pg_temp.qr_guest(v,957);insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,author_id)values(a,g_note,v,'QA заметка',u);
 g_checks:=pg_temp.qr_guest(v,958);
 -- Связь во втором заведении, где накопления ещё не прочитаны, — неизвестно, удалять нельзя.
 g_other:=pg_temp.qr_guest(v,959);insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vz,g_other,959);
 -- Гость без ключа с тем же номером, что у удаляемого: номер переходит к нему.
 insert into private.crm_guests(account_id,venue_id,local_data,created_by)values(a,v,'{"name":"QA keyless","contacts":"+7 903 555-77-88"}',u)returning id into g_keyless;
 -- До полного прочтения накоплений удалять некого.
 if public.crm_guest_qr_cleanup_preview(v)<>0 then raise exception 'cleanup before full read';end if;
 perform public.crm_guest_qr_accruals_save(v,0,1,jsonb_build_array(pg_temp.acc(958,9301,'2026-11-30T12:00:00.000Z',100)),true);
 n:=public.crm_guest_qr_cleanup_preview(v);
 if n<>2 then raise exception 'preview: % (want 2)',n;end if;
 -- Число не совпало — ничего не удалено.
 perform pg_temp.fails(format('select public.crm_guest_qr_cleanup(%L,3)',v),'Гостей без чеков сейчас 2, а не 3');
 if (select count(*) from private.crm_guests where id in(g_plain,g_plain2))<>2 then raise exception 'mismatch deleted guests';end if;
 if public.crm_guest_qr_cleanup(v,2)<>2 then raise exception 'cleanup count';end if;
 if exists(select 1 from private.crm_guests where id in(g_plain,g_plain2)) or exists(select 1 from private.crm_guest_links where venue_id=v and qr_id in(951,952))
  or exists(select 1 from private.crm_guest_history where guest_id in(g_plain,g_plain2)) then raise exception 'plain guests not deleted';end if;
 if (select count(*) from private.crm_guests where id in(g_notion,g_res,g_edit,g_local,g_note,g_checks,g_other,g_keyless))<>8 then raise exception 'cleanup deleted a touched guest';end if;
 if (select phone_key from private.crm_guests where id=g_keyless) is distinct from '9035557788' then raise exception 'freed phone not handed over';end if;
 if (select count(*) from public.audit_logs where venue_id=v and action_code='crm.guest.deleted' and details=jsonb_build_object('count',2,'reason','Клиенты Quick Resto без чеков'))<>1 then raise exception 'cleanup audit row';end if;
 -- Статистика клиентов остаётся; повтор — удалять уже некого.
 if not exists(select 1 from private.crm_guest_qr_stats where venue_id=v and qr_id=958) then raise exception 'stats lost';end if;
 if public.crm_guest_qr_cleanup_preview(v)<>0 or public.crm_guest_qr_cleanup(v,0)<>0 then raise exception 'second cleanup';end if;
 raise notice 'PASS: cleanup deletes only untouched Quick Resto guests without checks';
end $$;

-- Права: сервисные функции — только service_role, таблицы закрыты.
do $$declare f text;begin
 foreach f in array array['public.crm_guest_qr_created_save(uuid,jsonb)','public.crm_guest_qr_created_missing(uuid,integer)','public.crm_guest_qr_accrual_state(uuid)',
  'public.crm_guest_qr_accruals_save(uuid,integer,integer,jsonb,boolean)','public.crm_guest_qr_cleanup_preview(uuid)','public.crm_guest_qr_cleanup(uuid,integer)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'privileges: %',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.crm_guest_qr_checks','select') or has_table_privilege('service_role','private.crm_guest_qr_stats','select') then raise exception 'stats tables exposed';end if;
 raise notice 'PASS: privileges';
end $$;
rollback;
