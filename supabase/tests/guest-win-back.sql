-- «Кого вернуть» (миграция 500): вкладки и порядок, скрытие после «Связались» (срок
-- contactSnoozeDays или следующий визит — что раньше), «Не беспокоить», объединённый и
-- архивный гость не видны, повтор ключа запроса, заметка «Связались (…)», журнал, порог в
-- правилах статусов, перенос при объединении, права. Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-win-back.sql
begin;

create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'FAIL: ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'FAIL: ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',current_setting(u),true),set_config('app.ctx_ready','0',true)
$f$;

-- Фикстуры: заведение B аккаунта владельца (seed) — активное у владельца; не-владелец с
-- правами на гостей и подробности в B.
do $$
declare u uuid;a uuid;vb uuid;r uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name)values(a,'QA win back B')returning id into vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u,vb,'00000000-0000-0000-0000-000000000001','active');
 update public.profiles set active_venue_id=vb where id=u;
 if public.get_active_venue_id() is distinct from vb then raise exception 'FAIL: active venue B';end if;
 insert into public.roles(venue_id,name,code)values(vb,'QA win back','qa_win_back')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in('crm.view_guests','crm.view_guest_details');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-winback-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',vb)on conflict(id)do update set active_venue_id=vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,vb,r,'active');
 perform set_config('test.a',a::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);perform set_config('test.role',r::text,true);
 perform set_config('test.today',private.crm_venue_today(vb)::text,true);
end $$;
create function pg_temp.today() returns date language sql as $f$ select current_setting('test.today')::date $f$;
create function pg_temp.vb() returns uuid language sql as $f$ select current_setting('test.vb')::uuid $f$;
-- Начало рабочего дня заведения B в рабочую дату d.
create function pg_temp.bd_start(d date) returns timestamptz language sql as $f$
 select (d::timestamp+make_interval(hours=>k.day_start)) at time zone k.tz from private.crm_hall_clock(pg_temp.vb()) k
$f$;
-- Гость B со строкой метрик: статус, последний визит (дней назад), визиты за 12 месяцев, средний чек.
create function pg_temp.g(name text,status text,days int,v12 int,avg numeric default null,phone text default null) returns uuid language plpgsql as $f$
declare id uuid;begin
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)
  values(current_setting('test.a')::uuid,pg_temp.vb(),jsonb_build_object('name',name,'photoPath','qa/'||name||'.jpg'),phone) returning crm_guests.id into id;
 insert into private.crm_guest_metrics(account_id,venue_id,guest_id,visits_total,visits_12m,visits_90d,visits_prev_90d,last_visit,interval_days,avg_check_12m,status,status_since,brief)
  values(current_setting('test.a')::uuid,pg_temp.vb(),id,greatest(v12,1),v12,0,0,pg_temp.today()-days,7,avg,status,pg_temp.today()-1,'{"items":["Кальян"],"loves":["Чай"],"table":null}');
 return id;
end $f$;
create function pg_temp.wb(tab text,page int default 0,size int default 50) returns jsonb language sql as $f$
 select public.crm_guest_win_back(pg_temp.vb(),tab,page,size)
$f$;
create function pg_temp.names(tab text) returns text language sql as $f$
 select string_agg(e->>'name',',' order by n) from jsonb_array_elements(pg_temp.wb(tab)->'rows') with ordinality x(e,n) where e->>'name' like 'QA WB%'
$f$;
create function pg_temp.cmd(action text,g uuid,channel text default null,outcome text default null,req uuid default gen_random_uuid()) returns jsonb language sql as $f$
 select public.crm_guest_contact_command(pg_temp.vb(),action,g,channel,outcome,req)
$f$;
create function pg_temp.gid(name text) returns uuid language sql as $f$
 select id from private.crm_guests where account_id=current_setting('test.a')::uuid and local_data->>'name'=name
$f$;
create function pg_temp.rules(statuses jsonb default null) returns jsonb language sql as $f$
 select '{"autoRead":false,"intervalMinutes":60,"birthdayToday":false,"birthdayUpcoming":false,"leadDays":14,"groupTransitions":false,"groupId":4,"birthdayHour":0,"birthdayMinute":0,"groupHour":0,"groupMinute":0}'::jsonb
  ||case when statuses is null then '{}'::jsonb else jsonb_build_object('statuses',statuses) end
$f$;
create function pg_temp.save(statuses jsonb default null) returns uuid language sql as $f$
 select public.crm_guest_save_rules(pg_temp.vb(),(select coalesce(max(version),0) from private.crm_guest_rules where venue_id=pg_temp.vb()),pg_temp.rules(statuses),'QA win back')
$f$;

-- 1. Вкладки, порядок, число на вкладках, строка.
do $$
declare x jsonb;r jsonb;g uuid;m uuid;begin
 perform pg_temp.as_user('test.u');
 -- «Остывают»: визиты за 12 месяцев, затем средний чек (по убыванию).
 perform pg_temp.g('QA WB c1','cooling',30,10,1000);
 g:=pg_temp.g('QA WB c2','cooling',30,10,2000,'9001234567');
 perform pg_temp.g('QA WB c3','cooling',30,12,500);
 perform pg_temp.g('QA WB c4','cooling',30,10,null);
 -- «Не вернулись»: последний визит, недавние сначала.
 perform pg_temp.g('QA WB n1','not_returned',40,1);perform pg_temp.g('QA WB n2','not_returned',35,1);
 -- «Ходят реже»: визиты за 12 месяцев.
 perform pg_temp.g('QA WB s1','slowing',5,8);perform pg_temp.g('QA WB s2','slowing',5,15);
 -- «Пропали»: последний визит не старше 180 дней, недавние сначала.
 perform pg_temp.g('QA WB l1','lost',100,2);perform pg_temp.g('QA WB l2','lost',181,2);perform pg_temp.g('QA WB l3','lost',50,2);perform pg_temp.g('QA WB l4','lost',180,2);
 -- Другие статусы — ни в одной вкладке.
 perform pg_temp.g('QA WB active','active',3,20);perform pg_temp.g('QA WB new','new',3,1);perform pg_temp.g('QA WB one','one_time',200,1);
 -- Объединённый и архивный — не видны.
 m:=pg_temp.g('QA WB merged','cooling',30,50,9000);update private.crm_guests set merged_into=g,archived_at=now() where id=m;
 m:=pg_temp.g('QA WB archived','cooling',30,50,9000);update private.crm_guests set archived_at=now() where id=m;
 if pg_temp.names('cooling') is distinct from 'QA WB c3,QA WB c2,QA WB c1,QA WB c4' then raise exception 'FAIL: cooling order %',pg_temp.names('cooling');end if;
 if pg_temp.names('not_returned') is distinct from 'QA WB n2,QA WB n1' then raise exception 'FAIL: not_returned order %',pg_temp.names('not_returned');end if;
 if pg_temp.names('slowing') is distinct from 'QA WB s2,QA WB s1' then raise exception 'FAIL: slowing order %',pg_temp.names('slowing');end if;
 if pg_temp.names('lost') is distinct from 'QA WB l3,QA WB l1,QA WB l4' then raise exception 'FAIL: lost order/180 days %',pg_temp.names('lost');end if;
 x:=pg_temp.wb('cooling');
 if x->>'tab' is distinct from 'cooling' or (x->>'total')::int<>4 or x->'counts' is distinct from '{"cooling":4,"not_returned":2,"slowing":2,"lost":3}'::jsonb then raise exception 'FAIL: counts %',x-'rows';end if;
 if public.crm_guest_win_back_count(pg_temp.vb())<>4 then raise exception 'FAIL: count';end if;
 -- Строка.
 select e into r from jsonb_array_elements(x->'rows') e where e->>'id'=g::text;
 if r->>'name' is distinct from 'QA WB c2' or r->>'photoPath' is distinct from 'qa/QA WB c2.jpg' or r->>'phone' is distinct from '+79001234567'
  or r->>'status' is distinct from 'cooling' or r->'statusSince'<>'null' or (r->>'intervalDays')::numeric<>7 or r->>'lastVisit' is distinct from (pg_temp.today()-30)::text
  or r->'visits12m'<>'10' or (r->>'avgCheck12m')::numeric<>2000 or r->'brief'->'loves' is distinct from '["Чай"]' or r->'lastContact'<>'null' then raise exception 'FAIL: row %',r;end if;
 -- statusSince — по правилу чтения статуса (после первого полного пересчёта — видна).
 insert into private.crm_guest_metrics_runs(venue_id,refreshed_at,first_refreshed_at)values(pg_temp.vb(),'2020-01-01Z','2020-01-01Z');
 select e into r from jsonb_array_elements(pg_temp.wb('cooling')->'rows') e where e->>'id'=g::text;
 if r->>'statusSince' is distinct from (pg_temp.today()-1)::text then raise exception 'FAIL: statusSince %',r;end if;
 -- Страницы.
 x:=pg_temp.wb('cooling',1,25);
 if jsonb_array_length(x->'rows')<>0 or (x->>'total')::int<>4 then raise exception 'FAIL: page 2 %',x;end if;
 perform pg_temp.fails($q$select pg_temp.wb('active')$q$,'Проверьте вкладку и страницу');
 perform pg_temp.fails($q$select pg_temp.wb('cooling',0,10)$q$,'Проверьте вкладку и страницу');
 perform pg_temp.fails($q$select pg_temp.wb(null)$q$,'Проверьте вкладку и страницу');
 -- today ответа — рабочая дата заведения сейчас.
 if pg_temp.wb('cooling')->>'today' is distinct from pg_temp.today()::text then raise exception 'FAIL: today is not venue business date';end if;
 raise notice 'PASS: tabs, order, counts, row, today';
end $$;

-- 2. «Связались»: контакт, заметка, журнал, скрытие, повтор ключа.
do $$
declare g uuid:=pg_temp.gid('QA WB c1');g2 uuid:=pg_temp.gid('QA WB c3');req uuid:=gen_random_uuid();x jsonb;y jsonb;n int;
 oa uuid;ov uuid;og uuid;oreq uuid:=gen_random_uuid();begin
 perform pg_temp.as_user('test.u');
 x:=pg_temp.cmd('contacted',g,'call','  обещал прийти  ',req);
 if x->>'guestId' is distinct from g::text or x->>'channel'<>'call' or x->>'outcome'<>'обещал прийти' or x->>'id' is null then raise exception 'FAIL: contacted answer %',x;end if;
 if (select count(*) from private.crm_guest_contacts c where c.guest_id=g and c.venue_id=pg_temp.vb() and c.author_id=current_setting('test.u')::uuid and c.request_id=req)<>1 then raise exception 'FAIL: contact row';end if;
 if not exists(select 1 from private.crm_guest_notes n where n.guest_id=g and n.venue_id=pg_temp.vb() and n.body='Связались (звонок): обещал прийти'
  and n.author_id=current_setting('test.u')::uuid and n.deleted_at is null) then raise exception 'FAIL: note';end if;
 if (select count(*) from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.contacted' and l.details->>'name'='QA WB c1'
  and l.details->>'channel'='call' and l.details->>'outcome'='обещал прийти')<>1 then raise exception 'FAIL: audit contacted';end if;
 if exists(select 1 from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.note_added') then raise exception 'FAIL: second audit row';end if;
 -- Скрыт из вкладки и счётчика.
 if pg_temp.names('cooling') is distinct from 'QA WB c3,QA WB c2,QA WB c4' or public.crm_guest_win_back_count(pg_temp.vb())<>3 then raise exception 'FAIL: hidden after contact %',pg_temp.names('cooling');end if;
 -- Повтор с тем же ключом и вводом — прежний ответ, без второго контакта, заметки и журнала.
 if pg_temp.cmd('contacted',g,'call','обещал прийти',req) is distinct from x then raise exception 'FAIL: repeat answer';end if;
 -- Поправленный ввод с тем же ключом — записанный контакт с repeated.
 y:=pg_temp.cmd('contacted',g,'telegram','другой итог',req);
 if y is distinct from x||'{"repeated":true}' then raise exception 'FAIL: repeat with changed input %',y;end if;
 if (select count(*) from private.crm_guest_contacts c where c.guest_id=g)<>1 or (select count(*) from private.crm_guest_notes n where n.guest_id=g)<>1
  or (select count(*) from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.contacted')<>1 then raise exception 'FAIL: repeat wrote twice';end if;
 -- Тот же ключ для другого действия или гостя — отказ.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,null,null,%L::uuid)','dnd_set',g,req),'Запрос уже использован для другого изменения');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L,null,%L::uuid)','contacted',g2,'call',req),'Запрос уже использован для другого изменения');
 -- Чужой сотрудник с тем же ключом — отказ.
 perform pg_temp.as_user('test.m');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L,%L,%L::uuid)','contacted',g,'call','обещал прийти',req),'Запрос уже использован для другого изменения');
 perform pg_temp.as_user('test.u');
 -- Без итога — заметка «Связались (Telegram)».
 x:=pg_temp.cmd('contacted',g2,'telegram','   ');
 if x->'outcome'<>'null' or not exists(select 1 from private.crm_guest_notes n where n.guest_id=g2 and n.body='Связались (Telegram)') then raise exception 'FAIL: contact without outcome %',x;end if;
 perform pg_temp.cmd('contacted',pg_temp.gid('QA WB s1'),'whatsapp','ок');
 perform pg_temp.cmd('contacted',pg_temp.gid('QA WB n1'),'other',null);
 if not exists(select 1 from private.crm_guest_notes n where n.guest_id=pg_temp.gid('QA WB s1') and n.body='Связались (WhatsApp): ок')
  or not exists(select 1 from private.crm_guest_notes n where n.guest_id=pg_temp.gid('QA WB n1') and n.body='Связались (другое)') then raise exception 'FAIL: channel labels';end if;
 -- Ключи старше 30 дней команда удаляет сама, только своего аккаунта; свежие остаются.
 update private.crm_guest_contact_requests set created_at=now()-interval '31 days' where id=req;
 insert into public.accounts(name,owner_id)values('QA win back other',current_setting('test.m')::uuid)returning id into oa;
 insert into public.venues(account_id,name)values(oa,'QA win back other')returning id into ov;
 insert into private.crm_guests(account_id,venue_id,local_data)values(oa,ov,'{"name":"QA WB other"}')returning id into og;
 insert into private.crm_guest_contact_requests(id,account_id,venue_id,guest_id,actor_id,action,input_hash,result,created_at)
  values(oreq,oa,ov,og,null,'dnd_set','x','{}',now()-interval '31 days');
 perform pg_temp.cmd('contacted',pg_temp.gid('QA WB s2'),'call',null);
 if exists(select 1 from private.crm_guest_contact_requests where id=req) then raise exception 'FAIL: old request key kept';end if;
 if not exists(select 1 from private.crm_guest_contact_requests where id=oreq) then raise exception 'FAIL: other account request key removed';end if;
 if (select count(*) from private.crm_guest_contact_requests where created_at>now()-interval '1 hour')<4 then raise exception 'FAIL: fresh request keys removed';end if;
 -- Проверки ввода.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L)','contacted',g,'sms'),'Выберите, как связались с гостем');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid)','contacted',g),'Выберите, как связались с гостем');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L,%L)','contacted',g,'call',repeat('я',301)),'Итог разговора — до 300 знаков');
 perform pg_temp.cmd('contacted',pg_temp.gid('QA WB c4'),'call',repeat('я',300));
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L)','dnd_set',g,'call'),'Проверьте действие с гостем');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid)','bogus',g),'Проверьте действие с гостем');
 perform pg_temp.fails(format('select public.crm_guest_contact_command(%L::uuid,%L,%L::uuid,%L,null,null)',pg_temp.vb(),'contacted',g,'call'),'Проверьте действие с гостем');
 -- Объединённый и архивный гость — недоступен.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L)','contacted',pg_temp.gid('QA WB merged'),'call'),'Гость недоступен');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L)','contacted',pg_temp.gid('QA WB archived'),'call'),'Гость недоступен');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid)','dnd_set',pg_temp.gid('QA WB archived')),'Гость недоступен');
 raise notice 'PASS: contacted (contact, note, audit, hidden, repeat)';
end $$;

-- 3. Скрытие: срок contactSnoozeDays или следующий визит — что раньше; «связывались» в строке.
do $$
declare g uuid:=pg_temp.gid('QA WB c1');c timestamptz;r jsonb;t timestamptz;bd date;begin
 perform pg_temp.as_user('test.u');
 -- Срок — по рабочим датам: контакт в рабочий день D скрывает гостя по D+14 включительно
 -- (14 дней со следующего рабочего дня), с D+15 — виден. Контакт в первую секунду рабочего
 -- дня сегодня−14 — ещё скрыт (по моменту было бы «прошло 14 суток» — виден); в последнюю
 -- секунду рабочего дня сегодня−15 — уже виден, в строке последний контакт.
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-14) where guest_id=g;
 if pg_temp.names('cooling') like '%QA WB c1%' then raise exception 'FAIL: visible on contact date + snooze (start of day)';end if;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-13)-interval '1 second' where guest_id=g;
 if pg_temp.names('cooling') like '%QA WB c1%' then raise exception 'FAIL: visible on contact date + snooze (end of day)';end if;
 update private.crm_guest_contacts set created_at=pg_temp.bd_start(pg_temp.today()-14)-interval '1 second' where guest_id=g returning created_at into c;
 select private.crm_business_date(c,k.tz,k.day_start) into bd from private.crm_hall_clock(pg_temp.vb()) k;
 if bd<>pg_temp.today()-15 then raise exception 'FAIL: fixture contact date %',bd;end if;
 select e into r from jsonb_array_elements(pg_temp.wb('cooling')->'rows') e where e->>'id'=g::text;
 if r is null or (r->'lastContact'->>'at')::timestamptz is distinct from c or r->'lastContact'->>'channel'<>'call' or r->'lastContact'->>'outcome'<>'обещал прийти' then
  raise exception 'FAIL: visible after snooze with last contact %',r;end if;
 -- Дата контакта — рабочая дата заведения (как остальные даты гостя).
 select private.crm_business_date(c,k.tz,k.day_start) into bd from private.crm_hall_clock(pg_temp.vb()) k;
 if r->'lastContact'->>'date' is distinct from bd::text then raise exception 'FAIL: contact business date %',r;end if;
 if public.crm_guest_win_back_count(pg_temp.vb())<>(pg_temp.wb('cooling')->'counts'->>'cooling')::int then raise exception 'FAIL: count differs from tab';end if;
 -- Порог в правилах: 20 дней — снова скрыт. Сохранение одного порога контакта статусы не пересчитывает.
 select m.computed_at into t from private.crm_guest_metrics m where m.venue_id=pg_temp.vb() and m.guest_id=g;
 if (private.crm_guest_status_rules(pg_temp.vb())->>'contactSnoozeDays')::int<>14 then raise exception 'FAIL: default contactSnoozeDays';end if;
 perform pg_temp.save('{"contactSnoozeDays":20}');
 if public.crm_guest_configuration(pg_temp.vb())->'statusRules'->'contactSnoozeDays'<>'20' then raise exception 'FAIL: rule saved';end if;
 if pg_temp.names('cooling') like '%QA WB c1%' then raise exception 'FAIL: snooze rule not applied';end if;
 if (select m.computed_at from private.crm_guest_metrics m where m.venue_id=pg_temp.vb() and m.guest_id=g) is distinct from t then raise exception 'FAIL: snooze change refreshed statuses';end if;
 -- Следующий визит после контакта — виден раньше срока; визит в рабочий день контакта — нет.
 update private.crm_guest_contacts set created_at=now()-interval '3 days' where guest_id=g returning created_at into c;
 select private.crm_business_date(c,k.tz,k.day_start) into bd from private.crm_hall_clock(pg_temp.vb()) k;
 update private.crm_guest_metrics set last_visit=bd where venue_id=pg_temp.vb() and guest_id=g;
 if pg_temp.names('cooling') like '%QA WB c1%' then raise exception 'FAIL: visit on contact day unhides';end if;
 update private.crm_guest_metrics set last_visit=bd+1 where venue_id=pg_temp.vb() and guest_id=g;
 if pg_temp.names('cooling') not like '%QA WB c1%' then raise exception 'FAIL: next visit does not unhide';end if;
 -- Пороги: 1–90, целое.
 perform pg_temp.fails($q$select pg_temp.save('{"contactSnoozeDays":0}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"contactSnoozeDays":91}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.fails($q$select pg_temp.save('{"contactSnoozeDays":2.5}')$q$,'Проверьте пороги статусов гостей');
 perform pg_temp.save('{"contactSnoozeDays":90}');
 -- Смена порога статуса по-прежнему пересчитывает. Пересчёт уберёт строки метрик гостей без
 -- визитов (фикстуры) — проверка во вложенном блоке, который откатывается.
 begin
  perform pg_temp.save('{"contactSnoozeDays":90,"coolingMinDays":40}');
  if exists(select 1 from private.crm_guest_metrics m where m.venue_id=pg_temp.vb() and m.guest_id=g and m.computed_at=t) then raise exception 'FAIL: status rule change did not refresh';end if;
  raise exception 'QA rollback refresh';
 exception when raise_exception then if sqlerrm<>'QA rollback refresh' then raise;end if;
 end;
 raise notice 'PASS: snooze by days or next visit, contactSnoozeDays rule';
end $$;

-- 4. «Не беспокоить»: ни в одной вкладке, в карточке, журнал, снятие, повтор.
do $$
declare g uuid:=pg_temp.gid('QA WB c3');req uuid:=gen_random_uuid();x jsonb;begin
 perform pg_temp.as_user('test.u');
 if public.crm_guest_detail(pg_temp.vb(),g)->'dnd'<>'false' then raise exception 'FAIL: detail dnd false';end if;
 x:=pg_temp.cmd('dnd_set',g,null,null,req);
 if x is distinct from jsonb_build_object('guestId',g,'dnd',true) then raise exception 'FAIL: dnd_set answer %',x;end if;
 if public.crm_guest_detail(pg_temp.vb(),g)->'dnd'<>'true' then raise exception 'FAIL: detail dnd true';end if;
 if pg_temp.names('cooling') like '%QA WB c3%' then raise exception 'FAIL: dnd guest in list';end if;
 -- Гость не появится и после срока скрытия контакта.
 update private.crm_guest_contacts set created_at=now()-interval '200 days' where guest_id=g;
 if pg_temp.names('cooling') like '%QA WB c3%' then raise exception 'FAIL: dnd guest in list after snooze';end if;
 if (select count(*) from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.dnd_set' and l.details->>'name'='QA WB c3')<>1 then raise exception 'FAIL: audit dnd_set';end if;
 -- Повтор ключа — прежний ответ; новый ключ — состояние то же, журнал без второй строки.
 if pg_temp.cmd('dnd_set',g,null,null,req) is distinct from x then raise exception 'FAIL: dnd repeat';end if;
 perform pg_temp.cmd('dnd_set',g);
 if (select count(*) from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.dnd_set')<>1 then raise exception 'FAIL: dnd_set twice in audit';end if;
 -- «Связались» с гостем, который просил не беспокоить, — отказ.
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L)','contacted',g,'call'),'Гость просил не беспокоить');
 -- Снятие: снова в списке, журнал.
 x:=pg_temp.cmd('dnd_clear',g);
 if x is distinct from jsonb_build_object('guestId',g,'dnd',false) or public.crm_guest_detail(pg_temp.vb(),g)->'dnd'<>'false' then raise exception 'FAIL: dnd_clear %',x;end if;
 if pg_temp.names('cooling') not like '%QA WB c3%' then raise exception 'FAIL: guest not back after dnd_clear';end if;
 if (select count(*) from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.dnd_cleared')<>1 then raise exception 'FAIL: audit dnd_cleared';end if;
 perform pg_temp.cmd('dnd_clear',g);
 if (select count(*) from public.audit_logs l where l.entity_id=g and l.action_code='crm.guest.dnd_cleared')<>1 then raise exception 'FAIL: dnd_cleared twice in audit';end if;
 -- Снять можно и у гостя в архиве.
 perform pg_temp.cmd('dnd_set',pg_temp.gid('QA WB n2'));
 update private.crm_guests set archived_at=now() where id=pg_temp.gid('QA WB n2');
 if pg_temp.cmd('dnd_clear',pg_temp.gid('QA WB n2'))->>'dnd'<>'false' then raise exception 'FAIL: dnd_clear archived';end if;
 raise notice 'PASS: do not disturb';
end $$;

-- 5. Объединение: контакты и «Не беспокоить» второй карточки — у оставляемой.
do $$
declare k uuid:=pg_temp.gid('QA WB s2');d uuid:=pg_temp.gid('QA WB s1');begin
 perform pg_temp.as_user('test.u');
 perform pg_temp.cmd('dnd_set',d);
 update private.crm_guests set merged_into=k,archived_at=now() where id=d;
 if exists(select 1 from private.crm_guest_contacts c where c.guest_id=d) or not exists(select 1 from private.crm_guest_contacts c where c.guest_id=k and c.channel='whatsapp')
  or exists(select 1 from private.crm_guest_dnd x where x.guest_id=d) or not exists(select 1 from private.crm_guest_dnd x where x.guest_id=k) then raise exception 'FAIL: merge did not move contacts/dnd';end if;
 if pg_temp.names('slowing') is not null then raise exception 'FAIL: merged/dnd in slowing %',pg_temp.names('slowing');end if;
 raise notice 'PASS: merge moves contacts and dnd';
end $$;

-- 6. Права: не-владелец с подробностями — да; без подробностей — «Нет доступа к гостям»;
-- другое заведение — отказ; anon — нет EXECUTE.
do $$
declare f text;g uuid:=pg_temp.gid('QA WB c2');begin
 perform pg_temp.as_user('test.m');
 if public.crm_guest_win_back_count(pg_temp.vb())<1 or jsonb_array_length(pg_temp.wb('cooling')->'rows')<1 then raise exception 'FAIL: staff with details';end if;
 if pg_temp.cmd('dnd_set',g)->>'dnd'<>'true' then raise exception 'FAIL: staff dnd_set';end if;
 update public.role_permissions set granted=false where role_id=current_setting('test.role')::uuid and permission_id=(select id from public.permissions where code='crm.view_guest_details');
 perform pg_temp.fails($q$select pg_temp.wb('cooling')$q$,'Нет доступа к гостям');
 perform pg_temp.fails($q$select public.crm_guest_win_back_count(pg_temp.vb())$q$,'Нет доступа к гостям');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid)','dnd_clear',g),'Нет доступа к гостям');
 perform pg_temp.fails(format('select pg_temp.cmd(%L,%L::uuid,%L)','contacted',g,'call'),'Нет доступа к гостям');
 if public.crm_guest_detail(pg_temp.vb(),g)->'dnd'<>'null' then raise exception 'FAIL: dnd shown without details';end if;
 perform pg_temp.as_user('test.u');
 perform pg_temp.fails(format('select public.crm_guest_win_back(%L::uuid,%L)',(select id from public.venues where account_id=current_setting('test.a')::uuid and id<>pg_temp.vb() and archived_at is null limit 1),'cooling'),'Заведение изменилось или недоступно');
 foreach f in array array['public.crm_guest_win_back(uuid,text,integer,integer)','public.crm_guest_win_back_count(uuid)','public.crm_guest_contact_command(uuid,text,uuid,text,text,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'FAIL: privileges %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_win_back_pool(uuid,uuid)','private.crm_guest_win_back_merge()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'FAIL: internal %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_contacts','private.crm_guest_dnd','private.crm_guest_contact_requests'] loop
  if has_table_privilege('anon',f,'select') or has_table_privilege('authenticated',f,'select') or has_table_privilege('authenticated',f,'insert') or has_table_privilege('service_role',f,'select')
   or not (select relrowsecurity from pg_class where oid=f::regclass) then raise exception 'FAIL: table %',f;end if;
 end loop;
 raise notice 'PASS: privileges';
end $$;

rollback;
