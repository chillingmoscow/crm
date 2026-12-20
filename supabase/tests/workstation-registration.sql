-- Подключение станции кодом, ключ, вход по ПИНу и сессии (миграция 456). Всё откатывается.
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
 perform pg_temp.grant_perm(ha,c)from unnest(array['workstation.access'])c;
 perform pg_temp.grant_perm(dr,c)from unnest(array['crm.view_reservations','org.manage_venues','people.edit_staff'])c;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','ws-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,uk,ud,uh2,ub])u;
 insert into public.profiles(id,first_name,last_name,active_venue_id)select u,'QA',n,va from unnest(array[uh,uk,ud,uh2,ub],array['Хостес','Кальянщик','Директор','Хостес2','Бан'])x(u,n)
  on conflict(id)do update set active_venue_id=excluded.active_venue_id,first_name=excluded.first_name,last_name=excluded.last_name;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(uh,va,ha,'active','8801'),
  (uk,va,hk,'active','8802'),(ud,va,dr,'active','8804'),(ub,va,ha,'active','8806');
 -- Совпавший ПИН — старые данные: триггер ПИНа (469) такое не пропустит, вставка в обход триггеров.
 set local session_replication_role=replica;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status,terminal_pin)values(uh2,va,ha,'active','8804');
 set local session_replication_role=origin;
 update auth.users set banned_until=now()+interval '1 day' where id=ub;
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('va',va),('ha',ha),('hk',hk),('dr',dr),
  ('uh',uh),('uk',uk),('ud',ud),('uh2',uh2),('ub',ub))x(k,v);
end $$;

-- create_and_activate: директор создаёт станцию и получает код, компьютер подключается кодом.
do $$
declare r jsonb;a jsonb;l jsonb;e jsonb;w uuid;n integer;begin
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 r:=public.workstation_create(pg_temp.id('va'),'  Стойка у входа ');
 perform pg_temp.ok(r->>'code' ~ '^[0-9]{6}$','code of 6 digits: '||r::text);
 perform pg_temp.ok((r->>'expiresAt')::timestamptz between now()+interval '14 minutes' and now()+interval '15 minutes','code lives 15 minutes: '||r::text);
 w:=(r->>'stationId')::uuid;
 perform pg_temp.ok((select status='pending' and name='Стойка у входа' and key_hash is null and approved_by is null
  and activation_code_hash=pg_temp.h(r->>'code') and activation_issued_by=pg_temp.id('ud') from private.workstations where id=w),'created station pending, only hash stored');
 perform pg_temp.ok(not exists(select 1 from private.workstations where activation_code_hash=r->>'code'),'plain code stored');
 select count(*) into n from public.audit_logs where action_code='org.workstation.created' and entity_id=w and user_id=pg_temp.id('ud')
  and details->>'name'='Стойка у входа';
 perform pg_temp.ok(n=1,'audit created: '||n);
 l:=public.workstation_list(pg_temp.id('va'));
 select x into e from jsonb_array_elements(l) x where (x->>'id')::uuid=w;
 perform pg_temp.ok(e->>'status'='pending' and (e->>'codeExpiresAt')::timestamptz=(r->>'expiresAt')::timestamptz
  and not e ? 'code' and not e ? 'codeHash','list shows pending with code expiry: '||coalesce(e::text,'null'));
 perform pg_temp.fails(format('select public.workstation_create(%L,%L)',pg_temp.id('va'),'   '),'Название станции — от 1 до 60 символов');
 perform pg_temp.as_server();
 a:=public.workstation_activate(pg_temp.h(r->>'code'),pg_temp.h('k0'),'1.1.1.1');
 perform pg_temp.ok((a->>'stationId')::uuid=w and a->>'name'='Стойка у входа'
  and a->>'venueName'=(select name from public.venues where id=pg_temp.id('va')),'activate: '||a::text);
 perform pg_temp.ok((select status='active' and key_hash=pg_temp.h('k0') and prev_key_hash is null and lost_key_hash is null and new_key_seen
  and key_rotated_at>now()-interval '1 minute' and activation_code_hash is null and activation_expires_at is null
  and approved_by=pg_temp.id('ud') and approved_at is not null and last_ip='1.1.1.1' from private.workstations where id=w),'station active with key');
 a:=public.workstation_activate(pg_temp.h(r->>'code'),pg_temp.h('k9'),'1.1.1.1');
 perform pg_temp.ok(a->>'error'='Код не подошёл' and not a ? 'stationId','code works once: '||a::text);
 perform pg_temp.ok((select key_hash=pg_temp.h('k0') from private.workstations where id=w),'second activation overwrote key');
 -- Журнал — от того, кто выдал код; уведомление — владельцу, не самому выдавшему.
 select count(*) into n from public.audit_logs where action_code='org.workstation.activated' and entity_id=w and user_id=pg_temp.id('ud');
 perform pg_temp.ok(n=1,'audit activated by issuer: '||n);
 perform pg_temp.ok(exists(select 1 from public.notifications where type='org.workstation.activated' and entity_id=w and user_id=pg_temp.id('o')
  and title='Станция „Стойка у входа“ подключена' and pushed_at is null),'activated notification to owner');
 perform pg_temp.ok(not exists(select 1 from public.notifications where type='org.workstation.activated' and entity_id=w and user_id in(pg_temp.id('ud'),pg_temp.id('uh'))),
  'activated notification to issuer or hostess');
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 select x into e from jsonb_array_elements(public.workstation_list(pg_temp.id('va'))) x where (x->>'id')::uuid=w;
 perform pg_temp.ok(e->>'status'='active' and e->'codeExpiresAt'='null'::jsonb,'list after activation: '||e::text);
 perform set_config('test.w',w::text,true);
 raise notice 'PASS: create_and_activate';
end $$;

-- code_expires
do $$
declare r jsonb;a jsonb;w uuid;begin
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 r:=public.workstation_create(pg_temp.id('va'),'QA старый код');
 w:=(r->>'stationId')::uuid;
 update private.workstations set activation_expires_at=now()-interval '1 second' where id=w;
 perform pg_temp.as_server();
 a:=public.workstation_activate(pg_temp.h(r->>'code'),pg_temp.h('ke'),'10.1.1.3');
 perform pg_temp.ok(a->>'error'='Код не подошёл','expired code: '||a::text);
 perform pg_temp.ok((select status='pending' and key_hash is null from private.workstations where id=w),'expired code activated');
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 select x into a from jsonb_array_elements(public.workstation_list(pg_temp.id('va'))) x where (x->>'id')::uuid=w;
 perform pg_temp.ok(a->'codeExpiresAt'='null'::jsonb,'list shows expired code: '||a::text);
 -- Отзыв гасит код; отозванной станции новый код не выдать.
 r:=public.workstation_new_code(w);
 perform public.workstation_revoke(w);
 perform pg_temp.ok((select status='revoked' and activation_code_hash is null from private.workstations where id=w),'revoke clears code');
 perform pg_temp.fails(format('select public.workstation_new_code(%L)',w),'Станция отозвана');
 perform pg_temp.as_server();
 perform pg_temp.ok(public.workstation_activate(pg_temp.h(r->>'code'),pg_temp.h('ke'),'10.1.1.3')->>'error'='Код не подошёл','revoked station activated');
 raise notice 'PASS: code_expires';
end $$;

-- activation_limits: перебор кода с одного адреса и с многих.
do $$
declare r1 jsonb;r2 jsonb;r3 jsonb;a jsonb;w1 uuid;w2 uuid;i integer;n integer;begin
 delete from private.workstation_activation_misses;
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 r1:=public.workstation_create(pg_temp.id('va'),'QA лимит');
 w1:=(r1->>'stationId')::uuid;
 perform pg_temp.as_server();
 for i in 1..5 loop
  a:=public.workstation_activate(pg_temp.h('bad'||i),pg_temp.h('kx'),'10.7.7.1');
  perform pg_temp.ok(a->>'error'='Код не подошёл','miss '||i||': '||a::text);
 end loop;
 a:=public.workstation_activate(pg_temp.h(r1->>'code'),pg_temp.h('kl'),'10.7.7.1');
 perform pg_temp.ok(a->>'error'='Слишком много попыток, попробуйте через несколько минут','6th from ip1 even with valid code: '||a::text);
 perform pg_temp.ok((select status='pending' and key_hash is null from private.workstations where id=w1),'blocked ip activated the station');
 perform pg_temp.ok((select count(*) from private.workstation_activation_misses)=5,'refused attempt counted as a miss');
 -- Промахи старше 10 минут не считаются.
 update private.workstation_activation_misses set at=at-interval '11 minutes' where ip='10.7.7.1';
 a:=public.workstation_activate(pg_temp.h('bad6'),pg_temp.h('kx'),'10.7.7.1');
 perform pg_temp.ok(a->>'error'='Код не подошёл','old misses expire: '||a::text);
 update private.workstation_activation_misses set at=now() where ip='10.7.7.1';
 a:=public.workstation_activate(pg_temp.h(r1->>'code'),pg_temp.h('kl'),'10.7.7.2');
 perform pg_temp.ok((a->>'stationId')::uuid=w1,'other ip activates: '||a::text);
 -- Общий предел: 300 промахов по системе за 10 минут гасят все действующие коды.
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 r2:=public.workstation_create(pg_temp.id('va'),'QA сброс');
 w2:=(r2->>'stationId')::uuid;
 r3:=public.workstation_new_code(w1);
 delete from private.workstation_activation_misses;
 perform pg_temp.as_server();
 for i in 1..299 loop
  perform public.workstation_activate(pg_temp.h('spray'||i),pg_temp.h('kx'),'10.8.'||(i/200)||'.'||(i%200));
 end loop;
 perform pg_temp.ok((select activation_code_hash is not null from private.workstations where id=w2),'codes reset before 300');
 a:=public.workstation_activate(pg_temp.h('spray300'),pg_temp.h('kx'),'10.9.0.0');
 perform pg_temp.ok(a->>'error'='Код не подошёл','300th miss: '||a::text);
 perform pg_temp.ok(not exists(select 1 from private.workstations where activation_code_hash is not null or activation_expires_at is not null),'live codes left after reset');
 perform pg_temp.ok((select status from private.workstations where id=w2)='pending' and (select status from private.workstations where id=w1)='active',
  'reset changed station status');
 perform pg_temp.ok(not exists(select 1 from private.workstation_activation_misses),'misses not reset');
 a:=public.workstation_activate(pg_temp.h(r2->>'code'),pg_temp.h('kr'),'10.9.0.1');
 perform pg_temp.ok(a->>'error'='Код не подошёл','old code after reset: '||a::text);
 a:=public.workstation_activate(pg_temp.h(r3->>'code'),pg_temp.h('kr'),'10.9.0.1');
 perform pg_temp.ok(a->>'error'='Код не подошёл','old code of active station after reset: '||a::text);
 -- Одно уведомление каждому получателю и одна строка журнала на заведение, хоть станций две.
 perform pg_temp.ok((select count(*) from public.notifications where type='org.workstation.codes_reset' and user_id=pg_temp.id('o')
  and venue_id=pg_temp.id('va') and title='Коды подключения станций сброшены — выдайте новый'
  and link='/org/venues/'||pg_temp.id('va')||'?tab=workstations')=1,'codes_reset notification to owner once');
 perform pg_temp.ok((select count(*) from public.notifications where type='org.workstation.codes_reset' and user_id=pg_temp.id('ud'))=1,
  'codes_reset notification to director once');
 perform pg_temp.ok(not exists(select 1 from public.notifications where type='org.workstation.codes_reset' and user_id=pg_temp.id('uh')),
  'codes_reset notification to hostess');
 select count(*) into n from public.audit_logs where action_code='org.workstation.codes_reset' and venue_id=pg_temp.id('va') and user_id is null
  and jsonb_array_length(details->'stations')=2 and details->'stations' @> jsonb_build_array(jsonb_build_object('id',w1),jsonb_build_object('id',w2));
 perform pg_temp.ok(n=1,'audit codes_reset per venue: '||n);
 update private.workstations set status='revoked' where id in(w1,w2);
 raise notice 'PASS: activation_limits';
end $$;

-- reissue_code: заблокированная станция получает новый код; прежний ключ и входы закрыты.
do $$
declare w5 uuid;s uuid;r jsonb;a jsonb;t jsonb;n integer;begin
 perform pg_temp.as_server();
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at,key_hash,key_rotated_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA перевыдача',pg_temp.id('o'),now(),pg_temp.h('r1'),now())returning id into w5;
 s:=pg_temp.auth_session(pg_temp.id('uh'));
 perform public.workstation_session_open(w5,pg_temp.id('uh'),s);
 update private.workstations set status='blocked',close_reason='key_reuse',closed_at=now() where id=w5;
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 r:=public.workstation_new_code(w5);
 perform pg_temp.ok(r->>'code' ~ '^[0-9]{6}$' and (r->>'expiresAt')::timestamptz>now()+interval '14 minutes','new code: '||r::text);
 perform pg_temp.ok(exists(select 1 from public.audit_logs where action_code='org.workstation.code_issued' and entity_id=w5 and user_id=pg_temp.id('ud')),
  'audit code_issued');
 perform pg_temp.ok((select status='blocked' and key_hash=pg_temp.h('r1') from private.workstations where id=w5),'new code changed the station');
 -- Второй «Новый код» заменяет первый.
 a:=r;r:=public.workstation_new_code(w5);
 perform pg_temp.as_server();
 perform pg_temp.ok(public.workstation_activate(pg_temp.h(a->>'code'),pg_temp.h('r2'),'10.10.10.10')->>'error'='Код не подошёл','replaced code still works');
 a:=public.workstation_activate(pg_temp.h(r->>'code'),pg_temp.h('r2'),'10.10.10.10');
 perform pg_temp.ok((a->>'stationId')::uuid=w5,'reissue activate: '||a::text);
 perform pg_temp.ok((select status='active' and close_reason is null and closed_at is null and closed_by is null and key_hash=pg_temp.h('r2')
  and prev_key_hash is null and lost_key_hash is null and approved_by=pg_temp.id('ud') from private.workstations where id=w5),'station after reissue');
 perform pg_temp.ok((select count(*) from private.workstations where name='QA перевыдача')=1,'reissue created another station');
 t:=public.workstation_touch(w5,pg_temp.h('r1'),null,'10.10.10.10',null);
 perform pg_temp.ok(t->>'status'='unknown','old key after reissue: '||t::text);
 perform pg_temp.ok((select closed_at is not null and close_reason='replaced' from private.workstation_sessions where session_id=s),'open session closed as replaced');
 perform pg_temp.ok(not exists(select 1 from auth.sessions where id=s),'auth session of reissued station kept');
 t:=public.workstation_touch(w5,pg_temp.h('r2'),null,'10.10.10.10',null);
 perform pg_temp.ok(t->>'status'='ok','new key after reissue: '||t::text);
 update private.workstations set status='revoked' where id=w5;
 raise notice 'PASS: reissue_code';
end $$;

-- hostess_cannot_create: без org.manage_venues и в сессии станции (даже у владельца) — отказ.
do $$
declare w6 uuid;s uuid:=gen_random_uuid();r jsonb;begin
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('va'),'org.manage_venues'),'fixture: hostess holds org.manage_venues');
 perform pg_temp.fails(format('select public.workstation_create(%L,%L)',pg_temp.id('va'),'Домашний'),'Нет права');
 perform pg_temp.fails(format('select public.workstation_new_code(%L)',pg_temp.id('w')),'Нет права');
 perform pg_temp.fails(format('select public.workstation_revoke(%L)',pg_temp.id('w')),'Нет права');
 perform pg_temp.fails(format('select public.workstation_list(%L)',pg_temp.id('va')),'Нет права');
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.fails(format('select public.workstation_create(%L,%L)',pg_temp.id('va'),'Домашний'),'Нет права');
 -- Владелец вне станции может, в сессии станции — нет.
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 r:=public.workstation_create(pg_temp.id('va'),'QA владелец');
 perform pg_temp.ok(r ? 'code','owner off station creates: '||r::text);
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA станция владельца',pg_temp.id('o'),now())returning id into w6;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)
  values(s,pg_temp.id('a'),pg_temp.id('va'),w6,pg_temp.id('o'),private.crm_venue_today(pg_temp.id('va')));
 perform pg_temp.as_(pg_temp.id('o'),s);
 perform pg_temp.ok(public.is_station_session(),'fixture: owner station session');
 perform pg_temp.fails(format('select public.workstation_create(%L,%L)',pg_temp.id('va'),'Со станции'),'Нет права');
 perform pg_temp.fails(format('select public.workstation_new_code(%L)',pg_temp.id('w')),'Нет права');
 perform pg_temp.fails(format('select public.workstation_list(%L)',pg_temp.id('va')),'Нет права');
 update private.workstations set status='revoked' where id in(w6,(r->>'stationId')::uuid);
 raise notice 'PASS: hostess_cannot_create';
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
 -- pin_four_digits: ПИН — ровно 4 цифры; другой ввод не идёт в счёт неудач.
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'12345','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Введите ПИН из 4 цифр','5 digits: '||r::text);
 perform pg_temp.ok(public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'88O1','10.2.2.2')->>'error'='Введите ПИН из 4 цифр','letter in PIN');
 perform pg_temp.ok(public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'880','10.2.2.2')->>'error'='Введите ПИН из 4 цифр','3 digits');
 perform pg_temp.ok(public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'','10.2.2.2')->>'error'='Введите ПИН из 4 цифр','empty PIN');
 perform pg_temp.ok(public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'٨٨٠١','10.2.2.2')->>'error'='Введите ПИН из 4 цифр','non-ASCII digits');
 perform pg_temp.ok(public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),null,'10.2.2.2')->>'error'='Введите ПИН из 4 цифр','null PIN');
 perform pg_temp.ok((select cardinality(pin_fail_at)=0 and pin_locked_until is null from private.workstations where id=pg_temp.id('w')),'malformed PIN counted as failure');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8801','10.2.2.2');
 perform pg_temp.ok((r->>'userId')::uuid=pg_temp.id('uh') and r->>'email' like 'ws-%' and r->>'name'='QA Хостес','hostess PIN login: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('nope'),'8801','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Станция не узнана','unknown key: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8802','10.2.2.2');
 perform pg_temp.ok((r->>'noAccess')::boolean and not r ? 'userId' and not r ? 'error','unrestricted without shift: '||r::text);
 select * into c from private.crm_hall_clock(pg_temp.id('va'));
 st:=((d::timestamp+make_interval(hours=>c.day_start+2)) at time zone c.tz);
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)
  values(pg_temp.id('va'),pg_temp.id('uk'),pg_temp.id('ha'),'QA hostess shift',st,st+interval '6 hours',false);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8802','10.2.2.2');
 perform pg_temp.ok((r->>'noAccess')::boolean and not r ? 'userId' and not r ? 'error','unpublished shift: '||r::text);
 update public.schedule_shifts set published=true where user_id=pg_temp.id('uk') and title='QA hostess shift';
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8802','10.2.2.2');
 perform pg_temp.ok((r->>'userId')::uuid=pg_temp.id('uk'),'shift in restricted role today: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform pg_temp.ok(r->>'error'='У этого ПИНа несколько сотрудников — обратитесь к управляющему','duplicate PIN: '||r::text);
 update public.user_venue_roles set fired_at=now(),terminal_pin='8805' where user_id=pg_temp.id('uh2');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8805','10.2.2.2');
 perform pg_temp.ok(r->>'error'='Неверный ПИН','fired: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8806','10.2.2.2');
 perform pg_temp.ok((r->>'noAccess')::boolean,'banned: '||r::text);
 -- Без доступа к станции (ответ noAccess, в том числе заблокированная учётная запись) в счёт не идёт:
 -- три промаха добираем неверным ПИНом.
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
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
 set local session_replication_role=replica; -- совпавший ПИН в обход триггера 469
 update public.user_venue_roles set terminal_pin='8804' where user_id=pg_temp.id('ub');
 set local session_replication_role=origin;
 update public.user_venue_roles set fired_at=null,role_id=pg_temp.id('hk') where user_id=pg_temp.id('uh2');
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform pg_temp.ok(r->>'error'='У этого ПИНа несколько сотрудников — обратитесь к управляющему','mix ambiguous: '||r::text);
 r:=public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8805','10.2.2.2');
 perform pg_temp.ok((r->>'noAccess')::boolean and not r ? 'userId' and not r ? 'error','mix not eligible: '||r::text);
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'8804','10.2.2.2');
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
 perform public.workstation_pin_login(pg_temp.id('w'),pg_temp.h('k2'),'0000','10.2.2.2');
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

-- privileges: S — только service_role, A — только authenticated.
do $$
declare f text;begin
 foreach f in array array['public.workstation_activate(text,text,text)',
  'public.workstation_touch(uuid,text,text,text,uuid)','public.workstation_pin_login(uuid,text,text,text)',
  'public.workstation_session_open(uuid,uuid,uuid)','public.workstation_session_close(uuid,text,uuid)','public.workstation_flag_foreign(uuid)'] loop
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'EXECUTE'),'authenticated can execute '||f);
  perform pg_temp.ok(not has_function_privilege('anon',f,'EXECUTE'),'anon can execute '||f);
  perform pg_temp.ok(has_function_privilege('service_role',f,'EXECUTE'),'service_role cannot execute '||f);
 end loop;
 foreach f in array array['public.workstation_create(uuid,text)','public.workstation_new_code(uuid)',
  'public.workstation_revoke(uuid)','public.workstation_list(uuid)','public.workstation_context()'] loop
  perform pg_temp.ok(has_function_privilege('authenticated',f,'EXECUTE'),'authenticated cannot execute '||f);
  perform pg_temp.ok(not has_function_privilege('anon',f,'EXECUTE'),'anon can execute '||f);
  perform pg_temp.ok(not has_function_privilege('service_role',f,'EXECUTE'),'service_role can execute '||f);
 end loop;
 foreach f in array array['private.ws_block(uuid,text)','private.ws_match_pin(uuid,text)','private.ws_alert_recipients(uuid)',
  'private.ws_pin_eligible(uuid,uuid)','private.ws_pin_fail(uuid,text)','private.ws_issue_code(uuid,uuid)','private.ws_require_manager(uuid)',
  'private.ws_notify_venue(uuid,text,text,jsonb)'] loop
  perform pg_temp.ok(not has_function_privilege('authenticated',f,'EXECUTE') and not has_function_privilege('anon',f,'EXECUTE')
   and not has_function_privilege('service_role',f,'EXECUTE'),'private helper exposed: '||f);
 end loop;
 perform pg_temp.ok(not has_table_privilege('authenticated','private.workstation_activation_misses','select')
  and not has_table_privilege('anon','private.workstation_activation_misses','insert'),'activation misses exposed');
 -- Поток запросов убран целиком.
 perform pg_temp.ok(to_regclass('private.workstation_requests') is null and to_regclass('private.workstation_find_misses') is null,'request tables left');
 perform pg_temp.ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'workstation\_request\_%'),'request functions left');
 raise notice 'PASS: privileges';
end $$;
rollback;
