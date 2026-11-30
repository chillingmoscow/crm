-- Регистрация станции, ключ, вход по ПИНу и сессии (миграция 451). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/workstation-registration.sql
begin;
-- Действовать от имени пользователя u в сессии session (session_id из JWT GoTrue).
create function pg_temp.as_(u uuid,session uuid) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'session_id',session,'role','authenticated')::text,true),
  set_config('app.ctx_ready','0',true);
$f$;
-- Сервер (service_role): без пользователя.
create function pg_temp.as_server() returns void language sql as $f$
 select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','{"role":"service_role"}',true),
  set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.h(k text) returns text language sql as $f$ select encode(sha256(convert_to(k,'utf8')),'hex') $f$;
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;
create function pg_temp.auth_session(u uuid) returns uuid language sql as $f$
 insert into auth.sessions(id,user_id,created_at,updated_at)values(gen_random_uuid(),u,now(),now())returning id
$f$;

-- Фикстура: аккаунт seed-владельца, заведение va (seed); роли; пользователи с ПИНами.
do $$
declare o uuid;a uuid;va uuid;ha uuid;hk uuid;dr uuid;uh uuid:=gen_random_uuid();uk uuid:=gen_random_uuid();
 ud uuid:=gen_random_uuid();uh2 uuid:=gen_random_uuid();ub uuid:=gen_random_uuid();begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.roles(venue_id,name,code)values(va,'QA hostess','qa_hostess')returning id into ha;
 insert into public.roles(venue_id,name,code)values(va,'QA hookah','qa_hookah')returning id into hk;
 insert into public.roles(venue_id,name,code)values(va,'QA director','qa_director')returning id into dr;
 delete from public.role_permissions where role_id in(ha,hk,dr);
 update public.roles set station_only=true where id=ha;
 perform pg_temp.grant_perm(ha,c)from unnest(array['crm.view_reservations','crm.view_guests','org.manage_venues'])c;
 perform pg_temp.grant_perm(dr,c)from unnest(array['crm.view_reservations','org.manage_venues','people.edit_staff'])c;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','ws-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,uk,ud,uh2,ub])u;
 insert into public.profiles(id,first_name,last_name,active_venue_id)select u,'QA',n,va from unnest(array[uh,uk,ud,uh2,ub],array['Хостес','Кальянщик','Директор','Хостес2','Бан'])x(u,n)
  on conflict(id)do update set active_venue_id=excluded.active_venue_id,first_name=excluded.first_name,last_name=excluded.last_name;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(uh,va,ha,'active','8801'),
  (uk,va,hk,'active','8802'),(ud,va,dr,'active','8804'),(uh2,va,ha,'active','8804'),(ub,va,ha,'active','8806');
 update auth.users set banned_until=now()+interval '1 day' where id=ub;
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('va',va),('ha',ha),('hk',hk),('dr',dr),
  ('uh',uh),('uk',uk),('ud',ud),('uh2',uh2),('ub',ub))x(k,v);
end $$;

-- request_flow
do $$
declare r jsonb;f jsonb;p jsonb;w uuid;n integer;begin
 perform pg_temp.as_server();
 r:=public.workstation_request_create('Стойка','10.1.1.1',pg_temp.h('poll1'));
 perform pg_temp.ok(r->>'code' ~ '^[0-9]{4}$','request code: '||r::text);
 perform pg_temp.ok((r->>'expiresAt')::timestamptz>now()+interval '9 minutes','request expires in 10 minutes');
 perform set_config('test.req',r->>'requestId',true);
 -- Поллинг до решения — pending; чужой poll_hash ничего не раскрывает.
 p:=public.workstation_request_poll(pg_temp.id('req'),pg_temp.h('poll1'),pg_temp.h('k0'));
 perform pg_temp.ok(p->>'status'='pending','poll before decision: '||p::text);
 p:=public.workstation_request_poll(pg_temp.id('req'),pg_temp.h('other'),pg_temp.h('kx'));
 perform pg_temp.ok(p->>'status'='expired' and p->'workstationId' is null,'poll with foreign hash: '||p::text);
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 f:=public.workstation_request_find(pg_temp.id('va'),r->>'code');
 perform pg_temp.ok(f->>'name'='Стойка' and f->>'ip'='10.1.1.1' and (f->>'requestId')::uuid=pg_temp.id('req'),'request_find: '||f::text);
 perform pg_temp.ok(public.workstation_request_find(pg_temp.id('va'),'abcd')->>'error'='Запрос с таким кодом не найден или истёк','find unknown code');
 w:=public.workstation_request_decide(pg_temp.id('req'),pg_temp.id('va'),true,'Стойка у входа');
 perform pg_temp.ok((select status='active' and name='Стойка у входа' and approved_by=pg_temp.id('ud') and key_hash is null
  from private.workstations where id=w),'decide: station active');
 perform pg_temp.ok((select status='approved' and workstation_id=w from private.workstation_requests where id=pg_temp.id('req')),'decide: request approved');
 select count(*) into n from public.audit_logs where action_code='org.workstation.approved' and entity_id=w and user_id=pg_temp.id('ud');
 perform pg_temp.ok(n=1,'audit org.workstation.approved: '||n);
 -- Уведомление о новой станции — владельцу, но не самому подтвердившему и не ограниченной роли.
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.approved' and entity_id=w and user_id=pg_temp.id('o') and pushed_at is null),
  'approved notification to owner');
 perform pg_temp.ok(not exists(select 1 from public.notifications where type='org.workstation.approved' and entity_id=w and user_id in(pg_temp.id('ud'),pg_temp.id('uh'))),
  'approved notification to actor or restricted role');
 perform pg_temp.fails(format('select public.workstation_request_decide(%L,%L,true,null)',pg_temp.id('req'),pg_temp.id('va')),'Запрос с таким кодом не найден или истёк');
 perform pg_temp.as_server();
 p:=public.workstation_request_poll(pg_temp.id('req'),pg_temp.h('other'),pg_temp.h('kx'));
 perform pg_temp.ok(p->>'status'='expired','approved poll with foreign hash: '||p::text);
 p:=public.workstation_request_poll(pg_temp.id('req'),pg_temp.h('poll1'),pg_temp.h('k0'));
 perform pg_temp.ok(p->>'status'='approved' and (p->>'workstationId')::uuid=w,'poll approved: '||p::text);
 perform pg_temp.ok((select key_hash=pg_temp.h('k0') from private.workstations where id=w),'poll wrote key');
 p:=public.workstation_request_poll(pg_temp.id('req'),pg_temp.h('poll1'),pg_temp.h('k9'));
 perform pg_temp.ok(p->>'status'='expired','second poll: '||p::text);
 perform pg_temp.ok((select key_hash=pg_temp.h('k0') from private.workstations where id=w),'second poll overwrote key');
 perform set_config('test.w',w::text,true);
 -- Отклонение.
 r:=public.workstation_request_create('Ноутбук','10.1.1.2',pg_temp.h('poll2'));
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.ok(public.workstation_request_decide((r->>'requestId')::uuid,pg_temp.id('va'),false,null) is null,'reject returns null');
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='org.workstation.rejected' and details->>'requestId'=r->>'requestId'),'audit rejected');
 perform pg_temp.as_server();
 p:=public.workstation_request_poll((r->>'requestId')::uuid,pg_temp.h('poll2'),pg_temp.h('kr'));
 perform pg_temp.ok(p->>'status'='rejected','poll rejected: '||p::text);
 raise notice 'PASS: request_flow';
end $$;

-- request_expires
do $$
declare r jsonb;p jsonb;begin
 perform pg_temp.as_server();
 r:=public.workstation_request_create('Старый','10.1.1.3',pg_temp.h('poll3'));
 update private.workstation_requests set expires_at=now()-interval '1 second' where id=(r->>'requestId')::uuid;
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.ok(public.workstation_request_find(pg_temp.id('va'),r->>'code')->>'error'='Запрос с таким кодом не найден или истёк','find expired');
 perform pg_temp.fails(format('select public.workstation_request_decide(%L,%L,true,null)',r->>'requestId',pg_temp.id('va')),'Запрос с таким кодом не найден или истёк');
 perform pg_temp.as_server();
 p:=public.workstation_request_poll((r->>'requestId')::uuid,pg_temp.h('poll3'),pg_temp.h('ke'));
 perform pg_temp.ok(p->>'status'='expired','poll expired: '||p::text);
 raise notice 'PASS: request_expires';
end $$;

-- request_rate_limit
do $$
declare i integer;begin
 perform pg_temp.as_server();
 for i in 1..5 loop perform public.workstation_request_create('Спам '||i,'10.9.9.9',pg_temp.h('spam'||i));end loop;
 perform pg_temp.fails(format('select public.workstation_request_create(%L,%L,%L)','Спам 6','10.9.9.9',pg_temp.h('spam6')),'Слишком много запросов');
 perform public.workstation_request_create('Другой адрес','10.9.9.10',pg_temp.h('spam7'));
 perform pg_temp.fails(format('select public.workstation_request_create(%L,%L,%L)','','10.9.9.11',pg_temp.h('spam8')),'Название станции');
 raise notice 'PASS: request_rate_limit';
end $$;

-- request_find_limit: перебор кодов управляющим упирается в лимит промахов.
do $$
declare r jsonb;i integer;begin
 perform pg_temp.as_server();
 r:=public.workstation_request_create('Перебор','10.1.1.9',pg_temp.h('poll9'));
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 perform pg_temp.ok((public.workstation_request_find(pg_temp.id('va'),r->>'code')->>'requestId')::uuid=(r->>'requestId')::uuid,'hit does not count');
 for i in 1..10 loop
  perform pg_temp.ok(public.workstation_request_find(pg_temp.id('va'),'x'||i)->>'error'='Запрос с таким кодом не найден или истёк','miss '||i);
 end loop;
 perform pg_temp.fails(format('select public.workstation_request_find(%L,%L)',pg_temp.id('va'),r->>'code'),'Слишком много попыток, попробуйте через несколько минут');
 -- Через 10 минут промахи не считаются.
 update private.workstation_find_misses set at=at-interval '11 minutes' where user_id=pg_temp.id('o');
 perform pg_temp.ok(public.workstation_request_find(pg_temp.id('va'),r->>'code') ? 'requestId','limit expires');
 -- Лимит — на пользователя: у директора свой счёт.
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.ok(public.workstation_request_find(pg_temp.id('va'),r->>'code') ? 'requestId','limit is per user');
 -- Промахи старше суток чистит создание запроса.
 update private.workstation_find_misses set at=now()-interval '25 hours' where user_id=pg_temp.id('o');
 perform pg_temp.as_server();
 perform public.workstation_request_create('Чистка','10.1.1.8',pg_temp.h('poll8'));
 perform pg_temp.ok(not exists(select 1 from private.workstation_find_misses where user_id=pg_temp.id('o')),'old misses kept');
 raise notice 'PASS: request_find_limit';
end $$;

-- restricted_cannot_approve
do $$
declare r jsonb;begin
 perform pg_temp.as_server();
 r:=public.workstation_request_create('Домашний','10.1.1.4',pg_temp.h('poll4'));
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('va'),'org.manage_venues'),'fixture: restricted holds org.manage_venues');
 perform pg_temp.fails(format('select public.workstation_request_find(%L,%L)',pg_temp.id('va'),r->>'code'),'Подтверждать станции может только управляющий или владелец');
 perform pg_temp.fails(format('select public.workstation_request_decide(%L,%L,true,null)',r->>'requestId',pg_temp.id('va')),'Подтверждать станции может только управляющий или владелец');
 perform pg_temp.fails(format('select public.workstation_revoke(%L)',pg_temp.id('w')),'Подтверждать станции может только управляющий или владелец');
 perform pg_temp.fails(format('select public.workstation_list(%L)',pg_temp.id('va')),'Подтверждать станции может только управляющий или владелец');
 -- Без права — тот же отказ.
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.fails(format('select public.workstation_request_find(%L,%L)',pg_temp.id('va'),r->>'code'),'Подтверждать станции может только управляющий или владелец');
 raise notice 'PASS: restricted_cannot_approve';
end $$;

-- key_rotation_lost_response
do $$
declare t jsonb;n integer;begin
 perform pg_temp.as_server();
 update private.workstations set key_rotated_at=now()-interval '16 minutes',last_ip='10.1.1.1' where id=pg_temp.id('w');
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k0'),pg_temp.h('k1'),'10.1.1.1',null);
 perform pg_temp.ok(t->>'status'='rotate' and (t->>'venueId')::uuid=pg_temp.id('va') and t->>'name'='Стойка у входа','touch rotates: '||t::text);
 -- Параллельный запрос со старым ключом в первые 30 секунд — ok, без новой смены.
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k0'),pg_temp.h('kz'),'10.1.1.1',null);
 perform pg_temp.ok(t->>'status'='ok','old key within 30 s: '||t::text);
 perform pg_temp.ok((select key_hash=pg_temp.h('k1') from private.workstations where id=pg_temp.id('w')),'old key within 30 s rotated');
 -- Ответ со сменой потерялся: старый ключ, новый ещё не предъявлен — другой новый ключ.
 update private.workstations set key_rotated_at=now()-interval '31 seconds' where id=pg_temp.id('w');
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k0'),pg_temp.h('k2'),'10.1.1.1',null);
 perform pg_temp.ok(t->>'status'='rotate','lost response re-rotates: '||t::text);
 perform pg_temp.ok((select status='active' and key_hash=pg_temp.h('k2') and prev_key_hash=pg_temp.h('k0') and lost_key_hash=pg_temp.h('k1')
  from private.workstations where id=pg_temp.id('w')),'station after lost response');
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k2'),pg_temp.h('k3'),'10.1.1.1',null);
 perform pg_temp.ok(t->>'status'='ok','new key accepted, no rotation within 15 min: '||t::text);
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('never'),null,'10.1.1.1',null);
 perform pg_temp.ok(t->>'status'='unknown' and t->'venueId' is null,'foreign key unknown: '||t::text);
 perform pg_temp.ok((select status='active' from private.workstations where id=pg_temp.id('w')),'unknown key blocked the station');
 -- Смена адреса пишется в журнал и ничего не блокирует.
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k2'),null,'10.2.2.2',null);
 perform pg_temp.ok(t->>'status'='ok','touch from new ip: '||t::text);
 select count(*) into n from public.audit_logs where action_code='org.workstation.ip_changed' and entity_id=pg_temp.id('w')
  and details->>'from'='10.1.1.1' and details->>'to'='10.2.2.2';
 perform pg_temp.ok(n=1,'audit ip_changed: '||n);
 perform pg_temp.ok((select last_ip='10.2.2.2' and last_seen_at>now()-interval '1 minute' from private.workstations where id=pg_temp.id('w')),'last_ip/last_seen_at');
 -- Вторая смена адреса в течение часа — без новой записи, адрес обновляется.
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k2'),null,'10.5.5.5',null);
 perform pg_temp.ok((select count(*) from public.audit_logs where action_code='org.workstation.ip_changed' and entity_id=pg_temp.id('w'))=1,'ip_changed more than once an hour');
 perform pg_temp.ok((select last_ip='10.5.5.5' from private.workstations where id=pg_temp.id('w')),'last_ip not updated');
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k2'),null,'10.2.2.2',null);
 raise notice 'PASS: key_rotation_lost_response';
end $$;

-- lost_key_clone_blocks: клон предъявил старый ключ первым и получил новый; законный
-- браузер приходит с ключом, заменённым при «потерянном ответе», — блокировка.
do $$
declare w4 uuid;t jsonb;begin
 perform pg_temp.as_server();
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA терраса',pg_temp.id('ud'),now(),pg_temp.h('l1'),now()-interval '16 minutes')returning id into w4;
 t:=public.workstation_touch(w4,pg_temp.h('l1'),pg_temp.h('l2'),'10.6.6.6',null);
 perform pg_temp.ok(t->>'status'='rotate','clone fixture rotate: '||t::text);
 update private.workstations set key_rotated_at=now()-interval '31 seconds' where id=w4;
 t:=public.workstation_touch(w4,pg_temp.h('l1'),pg_temp.h('l3'),'10.6.6.6',null);
 perform pg_temp.ok(t->>'status'='rotate','clone gets a new key: '||t::text);
 t:=public.workstation_touch(w4,pg_temp.h('l2'),null,'10.6.6.6',null);
 perform pg_temp.ok(t->>'status'='blocked','lost key presented: '||t::text);
 perform pg_temp.ok((select status='blocked' and close_reason='key_reuse' from private.workstations where id=w4),'lost key blocks as key_reuse');
 -- Обычная смена ключа забывает ключ, заменённый при «потерянном ответе».
 update private.workstations set status='active',close_reason=null,closed_at=null,key_hash=pg_temp.h('l3'),prev_key_hash=pg_temp.h('l1'),
  lost_key_hash=pg_temp.h('l2'),new_key_seen=false,key_rotated_at=now()-interval '16 minutes' where id=w4;
 t:=public.workstation_touch(w4,pg_temp.h('l3'),pg_temp.h('l4'),'10.6.6.6',null);
 perform pg_temp.ok(t->>'status'='rotate' and (select lost_key_hash is null and key_hash=pg_temp.h('l4') from private.workstations where id=w4),
  'normal rotation clears lost key: '||t::text);
 t:=public.workstation_touch(w4,pg_temp.h('l2'),null,'10.6.6.6',null);
 perform pg_temp.ok(t->>'status'='unknown','forgotten lost key: '||t::text);
 update private.workstations set status='revoked' where id=w4;
 raise notice 'PASS: lost_key_clone_blocks';
end $$;

-- key_reuse_blocks
do $$
declare w2 uuid;t jsonb;s uuid;n integer;begin
 perform pg_temp.as_server();
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA бар',pg_temp.id('ud'),now(),pg_temp.h('b1'),now())returning id into w2;
 s:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(w2,pg_temp.id('uh'),s);
 perform pg_temp.ok((select key_rotated_at is null from private.workstations where id=w2),'session_open resets key_rotated_at');
 t:=public.workstation_touch(w2,pg_temp.h('b1'),pg_temp.h('b2'),'10.3.3.3',s);
 perform pg_temp.ok(t->>'status'='rotate','rotation right after PIN login: '||t::text);
 t:=public.workstation_touch(w2,pg_temp.h('b2'),null,'10.3.3.3',s);
 perform pg_temp.ok(t->>'status'='ok','new key presented: '||t::text);
 -- В первые 30 секунд после смены старый ключ ещё принимается (запросы в пути).
 t:=public.workstation_touch(w2,pg_temp.h('b1'),pg_temp.h('b3'),'10.3.3.3',null);
 perform pg_temp.ok(t->>'status'='ok' and (select status='active' from private.workstations where id=w2),'old key within 30 s: '||t::text);
 update private.workstations set key_rotated_at=now()-interval '31 seconds' where id=w2;
 t:=public.workstation_touch(w2,pg_temp.h('b1'),pg_temp.h('b3'),'10.3.3.3',null);
 perform pg_temp.ok(t->>'status'='blocked','old key after new one was used: '||t::text);
 perform pg_temp.ok((select status='blocked' and close_reason='key_reuse' and closed_at is not null from private.workstations where id=w2),'station blocked');
 perform pg_temp.ok(not exists(select 1 from private.workstation_sessions where workstation_id=w2 and (closed_at is null or close_reason<>'blocked')),'sessions closed as blocked');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=s),'auth session of blocked station deleted');
 select count(*) into n from public.audit_logs where action_code='org.workstation.blocked' and entity_id=w2 and details->>'reason'='key_reuse';
 perform pg_temp.ok(n=1,'audit blocked: '||n);
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.blocked' and entity_id=w2 and user_id=pg_temp.id('ud')
  and title like '%использован на двух компьютерах%'),'blocked notification to director');
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.blocked' and entity_id=w2 and user_id=pg_temp.id('o')),'blocked notification to owner');
 perform pg_temp.ok(not exists(select 1 from public.notifications where type='org.workstation.blocked' and entity_id=w2 and user_id=pg_temp.id('uh')),'blocked notification to restricted');
 -- Заблокированная станция отвечает «blocked» и на текущий ключ.
 t:=public.workstation_touch(w2,pg_temp.h('b2'),null,'10.3.3.3',null);
 perform pg_temp.ok(t->>'status'='blocked','blocked station: '||t::text);
 raise notice 'PASS: key_reuse_blocks';
end $$;

-- session_lost_and_foreign_browser
do $$
declare w3 uuid;t jsonb;s uuid;n integer;begin
 perform pg_temp.as_server();
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA гардероб',pg_temp.id('ud'),now(),pg_temp.h('c1'),now())returning id into w3;
 s:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(w3,pg_temp.id('uh'),s);
 update private.workstations set key_rotated_at=now() where id=w3;
 t:=public.workstation_touch(w3,pg_temp.h('c1'),null,'10.4.4.4',s);
 perform pg_temp.ok(t->>'status'='ok','touch with live session: '||t::text);
 -- Строка auth.sessions исчезла (выход на всех устройствах): закрывается только вход.
 delete from auth.sessions where id=s;
 t:=public.workstation_touch(w3,pg_temp.h('c1'),null,'10.4.4.4',s);
 perform pg_temp.ok(t->>'status'='ok','session vanished keeps station: '||t::text);
 perform pg_temp.ok((select closed_at is not null and close_reason='session_lost' from private.workstation_sessions where session_id=s),'lost session closed');
 perform pg_temp.ok((select status='active' from private.workstations where id=w3),'lost session blocked the station');
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='org.workstation.logout' and entity_id=w3 and user_id=pg_temp.id('uh')
  and details->>'reason'='session_lost'),'audit logout session_lost');
 perform pg_temp.ok(not exists(select 1 from public.notifications where type='org.workstation.blocked' and entity_id=w3),'lost session notified as blocked');
 -- Повторное использование refresh-токена: сессия жива, но GoTrue отозвал все её токены.
 s:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(w3,pg_temp.id('uh'),s);
 insert into auth.refresh_tokens(token,user_id,revoked,session_id,created_at,updated_at)
  values('qa-rt-'||s||'-1',pg_temp.id('uh')::text,true,s,now(),now()),('qa-rt-'||s||'-2',pg_temp.id('uh')::text,false,s,now(),now());
 t:=public.workstation_touch(w3,pg_temp.h('c1'),null,'10.4.4.4',s);
 perform pg_temp.ok(t->>'status'='ok','live refresh token: '||t::text);
 update auth.refresh_tokens set revoked=true where session_id=s;
 t:=public.workstation_touch(w3,pg_temp.h('c1'),null,'10.4.4.4',s);
 -- Закрывается только вход, станция работает дальше.
 perform pg_temp.ok(t->>'status'='ok','refresh token family revoked keeps station: '||t::text);
 perform pg_temp.ok((select status='active' and close_reason is null from private.workstations where id=w3),'session reuse must not block');
 perform pg_temp.ok((select closed_at is not null and close_reason='session_reuse' from private.workstation_sessions where session_id=s),'reused session closed');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=s),'reused auth session deleted');
 select count(*) into n from public.audit_logs where action_code='org.workstation.logout' and entity_id=w3 and user_id=pg_temp.id('uh')
  and details->>'reason'='session_reuse';
 perform pg_temp.ok(n=1,'audit logout session_reuse: '||n);
 perform pg_temp.ok(not exists(select 1 from public.audit_logs where action_code='org.workstation.blocked' and entity_id=w3),'session reuse audited as blocked');
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.session_reuse' and entity_id=w3 and user_id=pg_temp.id('ud')
  and title='Вход станции «QA гардероб» открыт на другом устройстве — вход закрыт'
  and link='/org/venues/'||pg_temp.id('va')||'?tab=workstations'),'session_reuse notification');
 perform pg_temp.ok(not exists(select 1 from public.notifications where type='org.workstation.blocked' and entity_id=w3),'session reuse notified as blocked');
 -- Повторный touch по закрытому входу ничего больше не пишет.
 t:=public.workstation_touch(w3,pg_temp.h('c1'),null,'10.4.4.4',s);
 perform pg_temp.ok(t->>'status'='ok','touch after reuse: '||t::text);
 perform pg_temp.ok((select count(*) from public.notifications where type='org.workstation.session_reuse' and entity_id=w3 and user_id=pg_temp.id('ud'))=1,'reuse notified twice');
 -- Сессия станции пришла из чужого браузера.
 update private.workstations set status='active',close_reason=null,closed_at=null where id=w3;
 s:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(w3,pg_temp.id('uh'),s);
 perform public.workstation_flag_foreign(s);
 perform pg_temp.ok((select status='blocked' and close_reason='foreign_browser' from private.workstations where id=w3),'foreign browser blocks');
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.blocked' and entity_id=w3 and user_id=pg_temp.id('ud')
  and title like '%перенесён в другой браузер — станция заблокирована'),'foreign browser notification');
 perform pg_temp.ok((select close_reason='foreign_browser' from private.workstation_sessions where session_id=s),'foreign session reason');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=s),'foreign auth session deleted');
 raise notice 'PASS: session_lost_and_foreign_browser';
end $$;

-- pin_login_rules
do $$
declare r jsonb;c record;d date:=private.crm_venue_today(pg_temp.id('va'));st timestamptz;i integer;n integer;begin
 perform pg_temp.as_server();
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok((r->>'userId')::uuid=pg_temp.id('uh') and r->>'email' like 'ws-%' and r->>'name'='QA Хостес','restricted PIN login: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('nope'),'8801','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Станция не узнана','unknown key: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8802','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Рабочая станция нужна только для работы в зале','unrestricted without shift: '||r::text);
 select * into c from private.crm_hall_clock(pg_temp.id('va'));
 st:=((d::timestamp+make_interval(hours=>c.day_start+2)) at time zone c.tz);
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)
  values(pg_temp.id('va'),pg_temp.id('uk'),pg_temp.id('ha'),'QA hostess shift',st,st+interval '6 hours',false);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8802','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Рабочая станция нужна только для работы в зале','unpublished shift: '||r::text);
 update public.schedule_shifts set published=true where user_id=pg_temp.id('uk') and title='QA hostess shift';
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8802','10.2.2.2');
 perform pg_temp.ok((r->>'userId')::uuid=pg_temp.id('uk'),'shift in restricted role today: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform pg_temp.ok(r->>'error'='У этого ПИНа несколько сотрудников — обратитесь к управляющему','duplicate PIN: '||r::text);
 update public.user_venue_roles set fired_at=now(),terminal_pin='8805' where user_id=pg_temp.id('uh2');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8805','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Неверный ПИН','fired: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8806','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Неверный ПИН','banned: '||r::text);
 -- Пятая неудача за 15 минут закрывает ввод, удачный вход между ними счёт не сбрасывает.
 -- Неудачи старше 15 минут не считаются.
 perform pg_temp.ok((select cardinality(pin_fail_at)=0 and pin_locked_until>now() from private.workstations where id=pg_temp.id('w')),
  'five failures in window lock');
 update private.workstations set pin_locked_until=null,
  pin_fail_at=array[now()-interval '20 minutes',now()-interval '16 minutes',now()-interval '1 minute',now()-interval '1 minute'] where id=pg_temp.id('w');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok(r ? 'userId' and (select cardinality(pin_fail_at)=4 from private.workstations where id=pg_temp.id('w')),'success keeps failures: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Неверный ПИН','old failures expire: '||r::text);
 perform pg_temp.ok((select cardinality(pin_fail_at)=3 and pin_locked_until is null from private.workstations where id=pg_temp.id('w')),'window drops old failures');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok(r ? 'userId','success between guesses: '||r::text);
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Неверный ПИН','5th in window keeps its text: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok(r->>'error' like 'Слишком много неверных ПИНов%','alternating with valid login still locks: '||r::text);
 update private.workstations set pin_locked_until=null,pin_fail_at='{}' where id=pg_temp.id('w');
 delete from public.audit_logs where action_code='org.workstation.pin_locked' and entity_id=pg_temp.id('w');
 delete from public.notifications where type='org.workstation.pin_locked' and entity_id=pg_temp.id('w');
 for i in 1..5 loop
  r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
  perform pg_temp.ok(r->>'error'='Неверный ПИН','wrong PIN '||i||': '||r::text);
 end loop;
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok(r->>'error' like 'Слишком много неверных ПИНов. Попробуйте через _ мин.','locked: '||r::text);
 select count(*) into n from public.audit_logs where action_code='org.workstation.pin_locked' and entity_id=pg_temp.id('w');
 perform pg_temp.ok(n=1,'audit pin_locked: '||n);
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.pin_locked' and entity_id=pg_temp.id('w') and user_id=pg_temp.id('ud')),
  'pin_locked notification to director');
 update private.workstations set pin_locked_until=null where id=pg_temp.id('w');
 -- Любой неуспех идёт в счётчик: общий ПИН и «станция не нужна» тоже (иначе ответы
 -- подсказывают, чей ПИН).
 update auth.users set banned_until=null where id=pg_temp.id('ub');
 update public.user_venue_roles set terminal_pin='8804' where user_id=pg_temp.id('ub');
 update public.user_venue_roles set fired_at=null,role_id=pg_temp.id('hk') where user_id=pg_temp.id('uh2');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform pg_temp.ok(r->>'error'='У этого ПИНа несколько сотрудников — обратитесь к управляющему','mix ambiguous: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8805','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Рабочая станция нужна только для работы в зале','mix not eligible: '||r::text);
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8805','10.2.2.2');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform pg_temp.ok(r->>'error'='У этого ПИНа несколько сотрудников — обратитесь к управляющему','mix 5th keeps its text: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok(r->>'error' like 'Слишком много неверных ПИНов%','mixed failures lock: '||r::text);
 select count(*) into n from public.audit_logs where action_code='org.workstation.pin_locked' and entity_id=pg_temp.id('w');
 perform pg_temp.ok(n=2,'audit pin_locked after mix: '||n);
 update private.workstations set pin_locked_until=null where id=pg_temp.id('w');
 raise notice 'PASS: pin_login_rules';
end $$;

-- session_replace
do $$
declare s1 uuid;s2 uuid;n integer;begin
 perform pg_temp.as_server();
 s1:=pg_temp.auth_session(pg_temp.id('uh'));s2:=pg_temp.auth_session(pg_temp.id('uk'));
 perform public.workstation_session_open(pg_temp.id('w'),pg_temp.id('uh'),s1);
 perform pg_temp.ok((select business_date=private.crm_venue_today(pg_temp.id('va')) and closed_at is null from private.workstation_sessions where session_id=s1),'session opened');
 perform pg_temp.as_(pg_temp.id('uh'),s1);
 perform pg_temp.ok((public.workstation_context()->>'stationId')::uuid=pg_temp.id('w') and public.workstation_context()->>'userName'='QA Хостес'
  and public.workstation_context()->>'stationName'='Стойка у входа','workstation_context: '||public.workstation_context()::text);
 perform pg_temp.as_server();
 perform public.workstation_session_open(pg_temp.id('w'),pg_temp.id('uk'),s2);
 perform pg_temp.ok((select closed_at is not null and close_reason='replaced' from private.workstation_sessions where session_id=s1),'previous session replaced');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=s1),'replaced auth session deleted');
 perform pg_temp.ok(exists(select 1 from auth.sessions where id=s2),'new auth session kept');
 select count(*) into n from public.audit_logs where action_code='org.workstation.login' and entity_id=pg_temp.id('w') and user_id=pg_temp.id('uk');
 perform pg_temp.ok(n=1,'audit login: '||n);
 perform pg_temp.as_(pg_temp.id('uh'),s1);
 perform pg_temp.ok(public.workstation_context() is null,'replaced session still in context');
 -- workstation_list: активная станция первой, с тем, кто сейчас вошёл.
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.ok((public.workstation_list(pg_temp.id('va'))->0->>'id')::uuid=pg_temp.id('w')
  and public.workstation_list(pg_temp.id('va'))->0->>'activeUser'='QA Кальянщик'
  and public.workstation_list(pg_temp.id('va'))->0->>'approvedBy'='QA Директор','workstation_list: '||public.workstation_list(pg_temp.id('va'))::text);
 perform set_config('test.s2',s2::text,true);
 -- Ручной выход.
 perform pg_temp.as_server();
 s1:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(pg_temp.id('w'),pg_temp.id('uh'),s1);
 perform public.workstation_session_close(s1,'manual');
 perform pg_temp.ok((select close_reason='manual' from private.workstation_sessions where session_id=s1),'manual close');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=s1),'manual close deletes auth session');
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='org.workstation.logout' and user_id=pg_temp.id('uh') and details->>'reason'='manual'),'audit logout');
 perform pg_temp.fails(format('select public.workstation_session_close(%L,%L)',gen_random_uuid(),'whatever'),'Неизвестная причина закрытия входа');
 -- Вход по ПИНу закрывает прежний вход браузера, только если он этой станции.
 s1:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(pg_temp.id('w'),pg_temp.id('uh'),s1);
 perform public.workstation_session_close(s1,'replaced',gen_random_uuid());
 perform pg_temp.ok((select closed_at is null from private.workstation_sessions where session_id=s1) and exists(select 1 from auth.sessions where id=s1),
  'other station closed the session');
 perform public.workstation_session_close(s1,'replaced',pg_temp.id('w'));
 perform pg_temp.ok((select close_reason='replaced' from private.workstation_sessions where session_id=s1) and not exists(select 1 from auth.sessions where id=s1),
  'replaced close');
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='org.workstation.logout' and details->>'sessionId'=s1::text and details->>'reason'='replaced'),
  'audit logout replaced');
 -- Обычный вход (не станции) этой функцией не закрыть.
 s1:=pg_temp.auth_session(pg_temp.id('ud'));
 perform public.workstation_session_close(s1,'manual');
 perform pg_temp.ok(exists(select 1 from auth.sessions where id=s1),'session_close deleted a non-station session');
 -- Открыть вход станции можно только тому, кому она нужна для работы.
 perform pg_temp.fails(format('select public.workstation_session_open(%L,%L,%L)',pg_temp.id('w'),pg_temp.id('ud'),s1),
  'Рабочая станция нужна только для работы в зале');
 s2:=pg_temp.auth_session(pg_temp.id('uk'));
 perform public.workstation_session_open(pg_temp.id('w'),pg_temp.id('uk'),s2);
 perform set_config('test.s2',s2::text,true);
 raise notice 'PASS: session_replace';
end $$;

-- revoke_closes_sessions
do $$
declare t jsonb;begin
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 perform pg_temp.ok(public.workstation_context() is not null,'fixture: S2 open');
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform public.workstation_revoke(pg_temp.id('w'));
 perform pg_temp.ok((select status='revoked' and closed_by=pg_temp.id('ud') from private.workstations where id=pg_temp.id('w')),'station revoked');
 perform pg_temp.ok((select close_reason='revoked' from private.workstation_sessions where session_id=pg_temp.id('s2')),'S2 closed revoked');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=pg_temp.id('s2')),'S2 auth session deleted');
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='org.workstation.revoked' and entity_id=pg_temp.id('w') and user_id=pg_temp.id('ud')),'audit revoked');
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 perform pg_temp.ok(public.workstation_context() is null,'revoked station context');
 perform pg_temp.as_server();
 t:=public.workstation_touch(pg_temp.id('w'),pg_temp.h('k2'),null,'10.2.2.2',null);
 perform pg_temp.ok(t->>'status'='revoked','revoked touch: '||t::text);
 perform pg_temp.ok(public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2')->>'error'='Станция не узнана','revoked PIN login');
 perform pg_temp.fails(format('select public.workstation_session_open(%L,%L,%L)',pg_temp.id('w'),pg_temp.id('uh'),gen_random_uuid()),'Станция не узнана');
 raise notice 'PASS: revoke_closes_sessions';
end $$;

-- privileges
do $$
declare f text;begin
 foreach f in array array['public.workstation_request_create(text,text,text)','public.workstation_request_poll(uuid,text,text)',
  'public.workstation_touch(uuid,text,text,text,uuid)','public.workstation_pin_login(uuid,text,text,text)',
  'public.workstation_session_open(uuid,uuid,uuid)','public.workstation_session_close(uuid,text,uuid)','public.workstation_flag_foreign(uuid)'] loop
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'EXECUTE'),'authenticated can execute '||f);
  perform pg_temp.ok(not has_function_privilege('anon',f,'EXECUTE'),'anon can execute '||f);
  perform pg_temp.ok(has_function_privilege('service_role',f,'EXECUTE'),'service_role cannot execute '||f);
 end loop;
 foreach f in array array['public.workstation_request_find(uuid,text)','public.workstation_request_decide(uuid,uuid,boolean,text)',
  'public.workstation_revoke(uuid)','public.workstation_list(uuid)','public.workstation_context()'] loop
  perform pg_temp.ok(has_function_privilege('authenticated',f,'EXECUTE'),'authenticated cannot execute '||f);
  perform pg_temp.ok(not has_function_privilege('anon',f,'EXECUTE'),'anon can execute '||f);
 end loop;
 foreach f in array array['private.ws_block(uuid,text)','private.ws_match_pin(uuid,text)','private.ws_alert_recipients(uuid)',
  'private.ws_pin_eligible(uuid,uuid)','private.ws_pin_fail(uuid,text)'] loop
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'EXECUTE') and not has_function_privilege('anon',f,'EXECUTE'),'private helper exposed: '||f);
 end loop;
 perform pg_temp.ok(not has_table_privilege('authenticated','private.workstation_requests','select') and not has_table_privilege('anon','private.workstation_requests','select'),
  'workstation_requests exposed');
 raise notice 'PASS: privileges';
end $$;
rollback;
