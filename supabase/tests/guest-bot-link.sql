-- Связь гостей с ботом (миграция 522): подключение, порции снимков бота (crm_bot_apply) —
-- новый гость, связь по карте Quick Resto, по подтверждённому телефону, неподтверждённый
-- телефон не склеивает, два гостя бота с одним телефоном в порции, повтор порции без дублей,
-- обновление снимка без истории, removed, объединённый гость, курсор; профиль из бота в
-- карточке (crm_guest_bot_profile) и права. Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-bot-link.sql
begin;

create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'FAIL: ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'FAIL: ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;
create function pg_temp.eq(got jsonb,want jsonb,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL: % — % вместо %',what,coalesce(got::text,'null'),coalesce(want::text,'null');end if;end $f$;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',current_setting(u),true),set_config('app.ctx_ready','0',true)
$f$;
-- Снимок гостя бота (формат GuestSnapshot из спеки).
create function pg_temp.snap(bot text,phone text,verified boolean,first text,last text default null,cards jsonb default '[]',
 birth text default null,sex text default null,changed text default '2026-12-10T12:00:00Z') returns jsonb language sql as $f$
 select jsonb_build_object('botId',bot,'telegramId','1'||bot,'phone',phone,'phoneVerified',verified,'firstName',first,'lastName',last,
  'birthDate',birth,'sex',sex,'registeredAt','2026-03-01T18:20:00Z','changedAt',changed,'cards',cards,
  'taste',jsonb_build_object('strength',6,'likedDirections',jsonb_build_array('Ягодные'),'dislikedDirections','[]'::jsonb,'sour','like','cool',null,'wishlist','[]'::jsonb,'dismissed','[]'::jsonb),
  'mixes',jsonb_build_array(jsonb_build_object('mixId','88','name','Ягодный лёд','servedAt','2026-11-30T20:15:00Z','venueId',1,'rating',5,'review','Огонь','dislikes','[]'::jsonb)),
  'favorites','[]'::jsonb)
$f$;
create function pg_temp.a() returns uuid language sql as $f$ select current_setting('test.a')::uuid $f$;
create function pg_temp.vb() returns uuid language sql as $f$ select current_setting('test.vb')::uuid $f$;
create function pg_temp.origin_guest(bot text) returns uuid language sql as $f$
 select guest_id from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id=bot
$f$;
create function pg_temp.apply(guests jsonb,removed jsonb,after text,cur text) returns jsonb language sql as $f$
 select public.crm_bot_apply(pg_temp.a(),guests,removed,after,cur)
$f$;

-- Фикстуры: заведение B аккаунта владельца (seed) — активное у владельца; не-владелец
-- с правом на гостей, но без подробностей; подключение к боту; гости CRM.
do $$
declare u uuid;a uuid;vb uuid;r uuid;m uuid;g uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 if exists(select 1 from private.crm_guests where account_id=a and phone_key like '999777%') then raise exception 'FAIL: телефоны теста уже заняты';end if;
 insert into public.venues(account_id,name)values(a,'QA bot link B')returning id into vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u,vb,'00000000-0000-0000-0000-000000000001','active');
 update public.profiles set active_venue_id=vb where id=u;
 if public.get_active_venue_id() is distinct from vb then raise exception 'FAIL: active venue B';end if;
 insert into public.roles(venue_id,name,code)values(vb,'QA bot link','qa_bot_link')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in('crm.view_guests');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-botlink-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',vb)on conflict(id)do update set active_venue_id=vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,vb,r,'active');
 perform set_config('test.a',a::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 -- Подключение: заведение CRM — B, заведение бота — 1. Прежнее подключение аккаунта (если
 -- его завела другая сессия на общем стенде) заменяется внутри отката.
 delete from public.crm_bot_connections where account_id=a;
 insert into public.crm_bot_connections(account_id,venue_id,bot_venue_id,base_url,key_encrypted,key_iv,key_tag)
  values(a,vb,1,'https://bot.example.invalid','x','y','z');
 -- G1: гость с картой Quick Resto 777001 в B, без даты рождения.
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,vb,'{"name":"Карта Квик"}')returning id into g;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vb,g,777001);
 perform set_config('test.g1',g::text,true);
 -- G9: карта 777009 в B, но в снимке она у заведения бота 2 — не связывается.
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,vb,'{"name":"Чужая карта"}')returning id into g;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vb,g,777009);
 perform set_config('test.g9',g::text,true);
 -- G2: гость с телефоном 9997770003.
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(a,vb,'{"name":"Телефон Три","contacts":"+79997770003"}','9997770003')returning id into g;
 perform set_config('test.g2',g::text,true);
 -- G3: гость с телефоном 9997770006 (его же присылают двое из бота).
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)values(a,vb,'{"name":"Телефон Шесть","contacts":"+79997770006"}','9997770006')returning id into g;
 perform set_config('test.g3',g::text,true);
 -- G4: в него потом «объединят» G2.
 insert into private.crm_guests(account_id,venue_id,local_data)values(a,vb,'{"name":"Оставшийся"}')returning id into g;
 perform set_config('test.g4',g::text,true);
end $$;

-- 1. Первая порция: все случаи сопоставления сразу.
do $$
declare res jsonb;g private.crm_guests;n integer;h private.crm_guest_history;begin
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 perform set_config('test.n0',n::text,true);
 res:=pg_temp.apply(jsonb_build_array(
   pg_temp.snap('b1','9997770001',true,'Анна','Иванова',birth=>'1995-04-12',sex=>'f'),
   pg_temp.snap('b2',null,false,'Борис',cards=>'[{"venueId":2,"qrId":777009},{"venueId":1,"qrId":777001}]',birth=>'1990-07-05'),
   pg_temp.snap('b3','9997770003',true,'Вера'),
   pg_temp.snap('b4','9997770003',false,'Галина',sex=>'m'),
   pg_temp.snap('b5','9997770005',true,'Дмитрий'),
   pg_temp.snap('b6','9997770005',true,'Евгений'),
   pg_temp.snap('b7','9997770006',true,'Жанна'),
   pg_temp.snap('b8','9997770006',true,'Зоя'),
   pg_temp.snap('b9','123',true,'Плохой телефон'),
   pg_temp.snap('',null,false,'Без ключа'),
   pg_temp.snap('b10',null,false,'Без ключа')-'botId'),
  '[]',null,'10');
 perform pg_temp.eq(res,'{"created":5,"linked":3,"updated":0,"removed":0,"skipped":3}','итог первой порции');
 if (select cursor from public.crm_bot_connections where account_id=pg_temp.a()) is distinct from '10' then raise exception 'FAIL: курсор не записан';end if;

 -- b1: новый гость — анкета из снимка, ключ телефона, снимок целиком, история «Бот».
 select * into g from private.crm_guests where id=pg_temp.origin_guest('b1');
 perform pg_temp.eq(g.local_data,'{"name":"Анна Иванова","contacts":"+79997770001","day":12,"month":4,"year":1995,"gender":"Женский"}','анкета нового гостя');
 if g.phone_key is distinct from '9997770001' or g.venue_id is distinct from pg_temp.vb() then raise exception 'FAIL: ключ или заведение нового гостя';end if;
 perform pg_temp.eq((select data from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b1'),
  pg_temp.snap('b1','9997770001',true,'Анна','Иванова',birth=>'1995-04-12',sex=>'f'),'снимок целиком');
 if (select source_created_at<>'2026-03-01T18:20:00Z'::timestamptz or source_updated_at<>'2026-12-10T12:00:00Z'::timestamptz from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b1') then
  raise exception 'FAIL: даты снимка';end if;
 select * into h from private.crm_guest_history where guest_id=g.id;
 if h.action<>'source_created' or h.actor_name<>'Бот' or h.venue_id<>pg_temp.vb() then raise exception 'FAIL: история нового гостя %',to_jsonb(h);end if;

 -- b2: связь по карте заведения бота 1, а не 2; имя не перезаписано, пустая дата рождения дополнена.
 if pg_temp.origin_guest('b2') is distinct from current_setting('test.g1')::uuid then raise exception 'FAIL: связь по карте Quick Resto';end if;
 perform pg_temp.eq((select local_data from private.crm_guests where id=current_setting('test.g1')::uuid),'{"name":"Карта Квик","day":5,"month":7,"year":1990}','анкета связанного по карте');
 if not exists(select 1 from private.crm_guest_history where guest_id=current_setting('test.g1')::uuid and action='source_linked' and actor_name='Бот') then raise exception 'FAIL: история связи по карте';end if;
 if exists(select 1 from private.crm_guest_origins where guest_id=current_setting('test.g9')::uuid) then raise exception 'FAIL: карта чужого заведения бота связана';end if;

 -- b3: связь по подтверждённому телефону, анкета не тронута.
 if pg_temp.origin_guest('b3') is distinct from current_setting('test.g2')::uuid then raise exception 'FAIL: связь по телефону';end if;
 perform pg_temp.eq((select local_data from private.crm_guests where id=current_setting('test.g2')::uuid),'{"name":"Телефон Три","contacts":"+79997770003"}','анкета связанного по телефону');

 -- b4: неподтверждённый телефон не склеивает — новый гость без ключа телефона.
 select * into g from private.crm_guests where id=pg_temp.origin_guest('b4');
 if g.id=current_setting('test.g2')::uuid or g.phone_key is not null then raise exception 'FAIL: неподтверждённый телефон склеил или занял ключ';end if;
 perform pg_temp.eq(g.local_data,'{"name":"Галина","contacts":"+79997770003","gender":"Мужской"}','анкета гостя с неподтверждённым телефоном');

 -- b5, b6: один подтверждённый телефон в порции — ключ у первого, второй — отдельный гость без ключа.
 if pg_temp.origin_guest('b5')=pg_temp.origin_guest('b6') then raise exception 'FAIL: два гостя бота склеены в одного';end if;
 if (select phone_key from private.crm_guests where id=pg_temp.origin_guest('b5')) is distinct from '9997770005' then raise exception 'FAIL: ключ первого';end if;
 if (select phone_key from private.crm_guests where id=pg_temp.origin_guest('b6')) is not null then raise exception 'FAIL: ключ второго';end if;
 if not exists(select 1 from private.crm_guest_history where guest_id=pg_temp.origin_guest('b6') and action='phone_conflict') then raise exception 'FAIL: конфликт телефона второго';end if;

 -- b7, b8: телефон гостя CRM — связывается только первый.
 if pg_temp.origin_guest('b7') is distinct from current_setting('test.g3')::uuid then raise exception 'FAIL: b7 по телефону';end if;
 if pg_temp.origin_guest('b8')=current_setting('test.g3')::uuid or (select phone_key from private.crm_guests where id=pg_temp.origin_guest('b8')) is not null then raise exception 'FAIL: b8 склеен с G3';end if;

 -- Невалидные снимки пропущены без записи.
 if exists(select 1 from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id in('b9','b10','')) then raise exception 'FAIL: невалидный снимок записан';end if;
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 if n<>current_setting('test.n0')::integer+5 then raise exception 'FAIL: гостей % вместо %',n,current_setting('test.n0')::integer+5;end if;
 raise notice 'PASS: первая порция — создание, карта, телефон, неподтверждённый, общий телефон, невалидные';
end $$;

-- 2. Повтор той же порции (бот отдал её снова) — без дублей и без истории.
do $$
declare res jsonb;h integer;o integer;g integer;begin
 select count(*) into h from private.crm_guest_history where account_id=pg_temp.a();
 select count(*) into o from private.crm_guest_origins where account_id=pg_temp.a() and source='bot';
 select count(*) into g from private.crm_guests where account_id=pg_temp.a();
 res:=pg_temp.apply(jsonb_build_array(
   pg_temp.snap('b1','9997770001',true,'Анна','Иванова',birth=>'1995-04-12',sex=>'f'),
   pg_temp.snap('b2',null,false,'Борис',cards=>'[{"venueId":2,"qrId":777009},{"venueId":1,"qrId":777001}]',birth=>'1990-07-05'),
   pg_temp.snap('b3','9997770003',true,'Вера'),
   pg_temp.snap('b4','9997770003',false,'Галина',sex=>'m'),
   pg_temp.snap('b5','9997770005',true,'Дмитрий'),
   pg_temp.snap('b6','9997770005',true,'Евгений'),
   pg_temp.snap('b7','9997770006',true,'Жанна'),
   pg_temp.snap('b8','9997770006',true,'Зоя'),
   pg_temp.snap('b9','123',true,'Плохой телефон')),
  '[]','10','10');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":0,"removed":0,"skipped":1}','итог повтора');
 if h<>(select count(*) from private.crm_guest_history where account_id=pg_temp.a()) or o<>(select count(*) from private.crm_guest_origins where account_id=pg_temp.a() and source='bot')
  or g<>(select count(*) from private.crm_guests where account_id=pg_temp.a()) then raise exception 'FAIL: повтор порции что-то добавил';end if;
 raise notice 'PASS: повтор порции идемпотентен';
end $$;

-- 3. Обновление снимка — без истории; анкета не меняется.
do $$
declare res jsonb;h integer;ld jsonb;begin
 select count(*) into h from private.crm_guest_history where account_id=pg_temp.a();
 select local_data into ld from private.crm_guests where id=pg_temp.origin_guest('b1');
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b1','9997770001',true,'Анюта','Петрова',birth=>'1995-04-12',sex=>'f',changed=>'2026-12-11T09:00:00Z')),'[]','10','11');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":1,"removed":0,"skipped":0}','итог обновления');
 if (select data->>'firstName' from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b1') is distinct from 'Анюта'
  or (select source_updated_at from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b1') is distinct from '2026-12-11T09:00:00Z'::timestamptz then raise exception 'FAIL: снимок не обновлён';end if;
 perform pg_temp.eq((select local_data from private.crm_guests where id=pg_temp.origin_guest('b1')),ld,'анкета после обновления снимка');
 if h<>(select count(*) from private.crm_guest_history where account_id=pg_temp.a()) then raise exception 'FAIL: обновление снимка записало историю';end if;
 raise notice 'PASS: обновление снимка';
end $$;

-- 4. removed — снимок заменён отметкой «удалён», связь ключа с гостем и гость остались;
-- профиль из бота — null; повторный removed не считается; бот вернул гостя — снимок
-- возвращается в ту же карточку, новой нет.
do $$
declare res jsonb;g uuid:=pg_temp.origin_guest('b4');n integer;d jsonb;begin
 perform pg_temp.as_user('test.u');
 if public.crm_guest_bot_profile(pg_temp.vb(),g) is null then raise exception 'FAIL: профиль до removed пуст';end if;
 res:=pg_temp.apply('[]','["b4","нет-такого"]','11','12r');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":0,"removed":1,"skipped":0}','итог removed');
 if pg_temp.origin_guest('b4') is distinct from g then raise exception 'FAIL: связь ключа бота с гостем потеряна';end if;
 select data into d from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b4';
 if d->'removed'<>'true' or d->'removedAt' is null or d?'botId' or d?'phone' or d?'taste' then raise exception 'FAIL: отметка removed: %',d;end if;
 if not exists(select 1 from private.crm_guests where id=g and archived_at is null) then raise exception 'FAIL: гость удалён вместе со снимком';end if;
 perform pg_temp.eq(public.crm_guest_bot_profile(pg_temp.vb(),g),null,'профиль удалённого ботом снимка');
 res:=pg_temp.apply('[]','["b4"]','12r','12s');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":0,"removed":0,"skipped":0}','итог повторного removed');
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b4',null,false,'Вернулся')),'[]','12s','12');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":1,"removed":0,"skipped":0}','итог: бот вернул гостя');
 if pg_temp.origin_guest('b4') is distinct from g or n<>(select count(*) from private.crm_guests where account_id=pg_temp.a()) then raise exception 'FAIL: вернувшийся гость бота завёл новую карточку';end if;
 if (select count(*) from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b4')<>1 then raise exception 'FAIL: второй снимок ключа';end if;
 perform pg_temp.eq(public.crm_guest_bot_profile(pg_temp.vb(),g)->'telegram','true','профиль вернувшегося гостя');
 raise notice 'PASS: removed и возвращение';
end $$;

-- 5. Гость объединён (G2 → G4), снимок ещё у G2 — следующая порция обновляет оставшегося.
do $$
declare res jsonb;n integer;begin
 update private.crm_guests set archived_at=now(),merged_into=current_setting('test.g4')::uuid,phone_key=null where id=current_setting('test.g2')::uuid;
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b3','9997770003',true,'Вера',changed=>'2026-12-12T09:00:00Z')),'[]','12','13');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":1,"removed":0,"skipped":0}','итог после объединения');
 if pg_temp.origin_guest('b3') is distinct from current_setting('test.g4')::uuid then raise exception 'FAIL: снимок не перешёл к оставшемуся';end if;
 if n<>(select count(*) from private.crm_guests where account_id=pg_temp.a()) then raise exception 'FAIL: заведён новый гость';end if;
 raise notice 'PASS: объединённый гость';
end $$;

-- 6. Неверный курсор — отказ без записи; нет подключения — отказ.
do $$begin
 perform pg_temp.fails($q$select pg_temp.apply(jsonb_build_array(pg_temp.snap('b20',null,false,'Новый')),'[]','10','99')$q$,'Курсор бота изменился — порция пропущена');
 perform pg_temp.fails($q$select pg_temp.apply(jsonb_build_array(pg_temp.snap('b20',null,false,'Новый')),'[]',null,'99')$q$,'Курсор бота изменился — порция пропущена');
 if pg_temp.origin_guest('b20') is not null or (select cursor from public.crm_bot_connections where account_id=pg_temp.a())<>'13' then raise exception 'FAIL: порция с неверным курсором записана';end if;
 perform pg_temp.fails($q$select public.crm_bot_apply(gen_random_uuid(),'[]','[]',null,'1')$q$,'Подключение к боту не найдено');
 raise notice 'PASS: курсор';
end $$;

-- 6б. Правки ревью: карта гостя с другим снимком бота, телефон подтверждён позже, цепочка до
-- архива, настоящее объединение, пустая дата рождения JSON null.
do $$
declare res jsonb;g private.crm_guests;arch uuid;k uuid;n integer;begin
 -- Карта 777001 уже у G1 со снимком b2: b12 с той же картой — новый гость без ключа и конфликт.
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b12','9997770012',true,'Карта Занята',cards=>'[{"venueId":1,"qrId":777001}]')),'[]','13','14');
 perform pg_temp.eq(res,'{"created":1,"linked":0,"updated":0,"removed":0,"skipped":0}','итог: карта у другого гостя бота');
 select * into g from private.crm_guests where id=pg_temp.origin_guest('b12');
 if g.id=current_setting('test.g1')::uuid or g.phone_key is not null then raise exception 'FAIL: карта склеила второго гостя бота или ключ занят';end if;
 if not exists(select 1 from private.crm_guest_history where guest_id=g.id and action='phone_conflict' and reason like 'Эта карта Quick Resto уже связана с другим гостем бота%') then raise exception 'FAIL: конфликт карты не записан';end if;

 -- Телефон подтвердили позже: ключ ставится связанному гостю.
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b13','9997770013',false,'Позже')),'[]','14','15');
 if (select phone_key from private.crm_guests where id=pg_temp.origin_guest('b13')) is not null then raise exception 'FAIL: ключ до подтверждения';end if;
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b13','9997770013',true,'Позже')-'telegramId'||'{"telegramId":null}'),'[]','15','16');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":1,"removed":0,"skipped":0}','итог: телефон подтверждён');
 if (select phone_key from private.crm_guests where id=pg_temp.origin_guest('b13')) is distinct from '9997770013' then raise exception 'FAIL: ключ после подтверждения не поставлен';end if;

 -- Снимок у архивного (не объединённого) гостя и карта архивного гостя — пропуск.
 insert into private.crm_guests(account_id,venue_id,local_data,archived_at)values(pg_temp.a(),pg_temp.vb(),'{"name":"Архив"}',now())returning id into arch;
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,data)values(pg_temp.a(),arch,'bot','b14','{}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(pg_temp.a(),pg_temp.vb(),arch,777007);
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b14',null,false,'Архив'),pg_temp.snap('b15',null,false,'Карта архива',cards=>'[{"venueId":1,"qrId":777007}]')),'[]','16','17');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":0,"removed":0,"skipped":2}','итог: архив');
 if (select data from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b14')<>'{}' or pg_temp.origin_guest('b15') is not null
  or n<>(select count(*) from private.crm_guests where account_id=pg_temp.a()) then raise exception 'FAIL: снимок прицеплен к архиву';end if;

 -- Пустая дата рождения JSON null дополняется при связи по карте.
 insert into private.crm_guests(account_id,venue_id,local_data)values(pg_temp.a(),pg_temp.vb(),'{"name":"Пустой ДР","day":null,"month":null,"year":null}')returning id into k;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(pg_temp.a(),pg_temp.vb(),k,777008);
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b16',null,false,'ДР',cards=>'[{"venueId":1,"qrId":777008}]',birth=>'1988-02-03')),'[]','17','18');
 perform pg_temp.eq(res,'{"created":0,"linked":1,"updated":0,"removed":0,"skipped":0}','итог: пустой ДР');
 perform pg_temp.eq((select local_data from private.crm_guests where id=k),'{"name":"Пустой ДР","day":3,"month":2,"year":1988}','дата рождения поверх JSON null');

 -- Настоящее объединение владельцем: G3 (снимок b7) → K; снимок b7 обновляется у K.
 insert into private.crm_guests(account_id,venue_id,local_data)values(pg_temp.a(),pg_temp.vb(),'{"name":"Оставить"}')returning id into k;
 perform pg_temp.as_user('test.u');
 perform public.crm_guest_merge(pg_temp.vb(),k,current_setting('test.g3')::uuid,gen_random_uuid());
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b7','9997770006',true,'Жанна',changed=>'2026-12-13T09:00:00Z')),'[]','18','19');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":1,"removed":0,"skipped":0}','итог: настоящее объединение');
 if pg_temp.origin_guest('b7') is distinct from k or n<>(select count(*) from private.crm_guests where account_id=pg_temp.a()) then raise exception 'FAIL: снимок после объединения не у оставшегося';end if;
 raise notice 'PASS: правки ревью — карта, телефон позже, архив, пустой ДР, объединение';
end $$;

-- 6в. Телефон подтверждён позже, а в анкете связанного гостя другой номер — ключ не ставится;
-- тот же номер — ставится.
do $$
declare res jsonb;g1 uuid;g2 uuid;begin
 insert into private.crm_guests(account_id,venue_id,local_data)values(pg_temp.a(),pg_temp.vb(),'{"name":"Другой номер","contacts":"+79997770021"}')returning id into g1;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(pg_temp.a(),pg_temp.vb(),g1,777021);
 insert into private.crm_guests(account_id,venue_id,local_data)values(pg_temp.a(),pg_temp.vb(),'{"name":"Тот же номер","contacts":"+79997770023"}')returning id into g2;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(pg_temp.a(),pg_temp.vb(),g2,777023);
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b17','9997770022',false,'Б17',cards=>'[{"venueId":1,"qrId":777021}]'),
  pg_temp.snap('b18','9997770023',false,'Б18',cards=>'[{"venueId":1,"qrId":777023}]')),'[]','19','20');
 perform pg_temp.eq(res,'{"created":0,"linked":2,"updated":0,"removed":0,"skipped":0}','итог: связь по картам');
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b17','9997770022',true,'Б17',cards=>'[{"venueId":1,"qrId":777021}]'),
  pg_temp.snap('b18','9997770023',true,'Б18',cards=>'[{"venueId":1,"qrId":777023}]')),'[]','20','21');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":2,"removed":0,"skipped":0}','итог: телефоны подтверждены');
 if (select phone_key from private.crm_guests where id=g1) is not null then raise exception 'FAIL: ключ поставлен по чужому номеру анкеты';end if;
 if (select phone_key from private.crm_guests where id=g2) is distinct from '9997770023' then raise exception 'FAIL: ключ того же номера не поставлен';end if;
 raise notice 'PASS: ключ телефона только для того же номера';
end $$;

-- 6г. Ревью PR: перерегистрация в боте с новым ключом и тем же подтверждённым телефоном —
-- та же карточка (удалённый ботом снимок не мешает); ключ, пришедший в одной порции и
-- снимком, и в removed, не удаляется.
do $$
declare res jsonb;g uuid;n integer;begin
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b30','9997770030',true,'Перерег')),'[]','21','22');
 perform pg_temp.eq(res,'{"created":1,"linked":0,"updated":0,"removed":0,"skipped":0}','итог: первая регистрация');
 g:=pg_temp.origin_guest('b30');
 res:=pg_temp.apply('[]','["b30"]','22','23');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":0,"removed":1,"skipped":0}','итог: удалён в боте');
 select count(*) into n from private.crm_guests where account_id=pg_temp.a();
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b31','9997770030',true,'Перерег')),'[]','23','24');
 perform pg_temp.eq(res,'{"created":0,"linked":1,"updated":0,"removed":0,"skipped":0}','итог: перерегистрация');
 if pg_temp.origin_guest('b31') is distinct from g then raise exception 'FAIL: перерегистрация завела другую карточку';end if;
 if n<>(select count(*) from private.crm_guests where account_id=pg_temp.a()) then raise exception 'FAIL: заведён новый гость';end if;
 -- Снимок и removed одного ключа в одной порции — снимок остаётся.
 res:=pg_temp.apply(jsonb_build_array(pg_temp.snap('b31','9997770030',true,'Перерег',changed=>'2026-12-14T09:00:00Z')),'["b31"]','24','25');
 perform pg_temp.eq(res,'{"created":0,"linked":0,"updated":1,"removed":0,"skipped":0}','итог: снимок и removed в одной порции');
 if (select data->'removed' from private.crm_guest_origins where account_id=pg_temp.a() and source='bot' and external_id='b31') is not null then
  raise exception 'FAIL: свежий снимок удалён той же порцией';end if;
 raise notice 'PASS: перерегистрация и removed в одной порции';
end $$;

-- 7. Профиль из бота в карточке: с правом — без телефона и ДР; без снимка и без права — null.
do $$
declare p jsonb;begin
 perform pg_temp.as_user('test.u');
 p:=public.crm_guest_bot_profile(pg_temp.vb(),pg_temp.origin_guest('b1'));
 perform pg_temp.eq(p-'taste'-'mixes'-'favorites'-'tz','{"changedAt":"2026-12-11T09:00:00Z","telegram":true}','профиль: шапка');
 -- Пояс — по правилу crm_hall_clock: настройки продаж, затем заведение, затем Москва.
 perform pg_temp.eq(p->'tz',to_jsonb(coalesce((select s.timezone from public.sales_settings s where s.venue_id=pg_temp.vb()),
  (select v.timezone from public.venues v where v.id=pg_temp.vb()),'Europe/Moscow')),'профиль: пояс заведения');
 perform pg_temp.eq(p->'taste'->'strength','6','профиль: крепость');
 perform pg_temp.eq(jsonb_array_length(p->'mixes')::text::jsonb,'1','профиль: миксы');
 perform pg_temp.eq(p->'favorites','[]','профиль: избранное');
 if p?|array['phone','birthDate','phoneVerified'] then raise exception 'FAIL: профиль отдаёт телефон или ДР';end if;
 perform pg_temp.eq(public.crm_guest_bot_profile(pg_temp.vb(),current_setting('test.g9')::uuid),null,'профиль без снимка');
 perform pg_temp.eq(public.crm_guest_bot_profile(pg_temp.vb(),pg_temp.origin_guest('b13'))->'telegram','false','профиль без Telegram — false');
 perform pg_temp.eq(public.crm_guest_bot_profile(pg_temp.vb(),gen_random_uuid()),null,'профиль чужого гостя');
 perform pg_temp.as_user('test.m');
 perform pg_temp.eq(public.crm_guest_bot_profile(pg_temp.vb(),pg_temp.origin_guest('b1')),null,'профиль без права на подробности');
 raise notice 'PASS: профиль из бота';
end $$;

-- 8. Права: сервер — да, пользователи — нет; таблица подключений закрыта.
do $$begin
 if has_function_privilege('anon','public.crm_bot_apply(uuid,jsonb,jsonb,text,text)','execute')
  or has_function_privilege('authenticated','public.crm_bot_apply(uuid,jsonb,jsonb,text,text)','execute')
  or not has_function_privilege('service_role','public.crm_bot_apply(uuid,jsonb,jsonb,text,text)','execute') then raise exception 'FAIL: права crm_bot_apply';end if;
 if has_function_privilege('anon','public.crm_guest_bot_profile(uuid,uuid)','execute')
  or not has_function_privilege('authenticated','public.crm_guest_bot_profile(uuid,uuid)','execute') then raise exception 'FAIL: права crm_guest_bot_profile';end if;
 if has_table_privilege('anon','public.crm_bot_connections','select') or has_table_privilege('authenticated','public.crm_bot_connections','select')
  or has_table_privilege('authenticated','public.crm_bot_connections','update') or not has_table_privilege('service_role','public.crm_bot_connections','update')
  or has_table_privilege('anon','public.crm_bot_connections','insert') or has_table_privilege('authenticated','public.crm_bot_connections','insert')
  or has_table_privilege('anon','public.crm_bot_connections','delete') or has_table_privilege('authenticated','public.crm_bot_connections','delete')
  or not (select relrowsecurity from pg_class where oid='public.crm_bot_connections'::regclass) then raise exception 'FAIL: права таблицы подключений';end if;
 -- Адрес бота: только https, http — лишь локально.
 begin update public.crm_bot_connections set base_url='http://bot.example.com' where account_id=pg_temp.a();raise exception 'FAIL: http на внешний адрес принят';
 exception when check_violation then null;end;
 begin update public.crm_bot_connections set base_url='http://localhost.evil.com' where account_id=pg_temp.a();raise exception 'FAIL: http на localhost.evil.com принят';
 exception when check_violation then null;end;
 begin update public.crm_bot_connections set base_url='http://localhost:80@evil.com' where account_id=pg_temp.a();raise exception 'FAIL: адрес с @ принят';
 exception when check_violation then null;end;
 begin update public.crm_bot_connections set base_url='https://user@evil.com' where account_id=pg_temp.a();raise exception 'FAIL: https с @ принят';
 exception when check_violation then null;end;
 update public.crm_bot_connections set base_url='http://127.0.0.1:3001' where account_id=pg_temp.a();
 update public.crm_bot_connections set base_url='http://localhost/api' where account_id=pg_temp.a();
 update public.crm_bot_connections set base_url='https://bot.example.com/x' where account_id=pg_temp.a();
 raise notice 'PASS: права';
end $$;

rollback;
