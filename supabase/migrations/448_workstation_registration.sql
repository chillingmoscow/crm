-- Рабочая станция заведения, этап 0а, часть 2: регистрация по коду, ключ станции,
-- вход по ПИНу и сессии станции. Дизайн — docs/superpowers/specs/2026-11-28-workstation-design.md,
-- §2, §3, §5. Таблицы станций и правило прав — миграция 447.
--
-- Что появляется:
--   * private.workstation_requests — запросы «сделать станцией» с 4-значным кодом, живут 10 минут;
--   * серверные функции (только service_role, их зовёт сервер Next по ключу сервиса):
--     workstation_request_create / _poll, workstation_touch, workstation_pin_login,
--     workstation_session_open / _close, workstation_flag_foreign;
--   * функции для управляющего (authenticated): workstation_request_find / _decide,
--     workstation_revoke, workstation_list, workstation_context.
--
-- Секреты в базу не приходят: ключ станции и секрет поллинга — sha256 hex, считает сервер Next.
--
-- Ключ (дизайн §2 «Как ловим копирование»): ключ меняется при входе по ПИНу и не чаще раза
-- в 15 минут. Сервер помнит предыдущий ключ и принимает его, пока новый ни разу не
-- предъявлен; старый ключ после того, как новым уже пользовались, — два браузера с одним
-- ключом, станция блокируется. Первые 30 секунд после смены старый ключ принимается молча
-- (параллельные запросы Next). Ключ, заменённый при «потерянном ответе», запоминается:
-- его предъявление — тоже два браузера.
--
-- Вход станции: пропавшая строка auth.sessions закрывает только этот вход (выход на всех
-- устройствах, срок сессии). Отозванное GoTrue семейство refresh-токенов при живой сессии
-- (токен входа предъявили снова — входом пользуется ещё одно устройство) тоже закрывает
-- только вход и сообщает управляющему: станцию не блокирует, ключ станции не скомпрометирован.
--
-- Функции удаляют строки auth.sessions (закрытый вход станции должен перестать работать
-- сразу, а не по истечении JWT) и читают auth.refresh_tokens и auth.users: владелец функций
-- должен иметь эти права. Локально это postgres; на проде применять под supabase_admin —
-- проверка в конце миграции.
--
-- Тексты отказов — по-русски: сервер показывает их пользователю как есть.

-- 1. Запросы на регистрацию.
create table private.workstation_requests(
 id uuid primary key default gen_random_uuid(),
 code text not null check(code ~ '^[0-9]{4}$'),
 name text not null check(length(trim(name)) between 1 and 60),
 ip text,
 poll_hash text not null check(poll_hash ~ '^[0-9a-f]{64}$'),
 status text not null default 'pending' check(status in('pending','approved','rejected','claimed')),
 account_id uuid,
 venue_id uuid,
 workstation_id uuid,
 decided_by uuid,
 decided_at timestamptz,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '10 minutes',
 -- Тенантность (docs/CONVENTIONS.md): станция того же аккаунта. Пока запрос не решён,
 -- account_id и workstation_id пусты; MATCH SIMPLE (по умолчанию) не проверяет строку,
 -- где пуста хоть одна колонка, а подтверждённый запрос заполняет обе сразу.
 foreign key(account_id,workstation_id) references private.workstations(account_id,id) on delete cascade
);
-- Код однозначен среди ожидающих: управляющий вводит его с экрана компьютера.
create unique index workstation_requests_pending_code_uidx on private.workstation_requests(code) where status='pending';
create index workstation_requests_ip_idx on private.workstation_requests(ip,created_at);
create index workstation_requests_created_idx on private.workstation_requests(created_at);
create index workstation_requests_account_station_idx on private.workstation_requests(account_id,workstation_id);
alter table private.workstation_requests enable row level security;
revoke all on private.workstation_requests from public,anon,authenticated;

-- Промахи управляющего при поиске запроса по коду: не больше 10 за 10 минут, иначе
-- 4-значный код перебирается (чужой компьютер подтвердили бы по угаданному коду).
create table private.workstation_find_misses(
 user_id uuid not null,
 at timestamptz not null default now()
);
create index workstation_find_misses_user_idx on private.workstation_find_misses(user_id,at);
alter table private.workstation_find_misses enable row level security;
revoke all on private.workstation_find_misses from public,anon,authenticated;

-- Ключ, который заменили при «потерянном ответе»: если его предъявят позже, им пользуется
-- второй браузер (клон получил новый ключ раньше законного). Время последней записи
-- о смене адреса — чтобы писать её не чаще раза в час.
alter table private.workstations add column lost_key_hash text,add column ip_logged_at timestamptz;

-- Повторное использование refresh-токена (GoTrue отозвал всё семейство) — своя причина.
alter table private.workstation_sessions drop constraint workstation_sessions_close_reason_check,
 add constraint workstation_sessions_close_reason_check
 check(close_reason in('manual','replaced','day_end','revoked','blocked','foreign_browser','session_lost','session_reuse'));

-- 2. Внутренние помощники.

-- Имя человека для полосы станции, списка и журнала.
create function private.ws_person_name(u uuid) returns text
 language sql stable security definer set search_path=public,pg_catalog as $$
 select nullif(trim(coalesce(p.first_name,'')||' '||coalesce(p.last_name,'')),'') from public.profiles p where p.id=u
$$;

-- Строка журнала события станции: аккаунт и юрлицо — заведения, код — org.workstation.*.
create function private.ws_audit(p_venue uuid,p_user uuid,p_code text,p_entity uuid,p_details jsonb) returns void
 language sql security definer set search_path=public,pg_catalog as $$
 insert into public.audit_logs(account_id,legal_entity_id,venue_id,user_id,action_code,entity_type,entity_id,details)
 select v.account_id,v.default_legal_entity_id,v.id,p_user,p_code,'workstation',p_entity,coalesce(p_details,'{}'::jsonb)
 from public.venues v where v.id=p_venue
$$;

-- Кому сообщать о станциях заведения: владелец аккаунта и все, у кого org.manage_venues
-- в заведении без ограниченной роли (дизайн §2 «Станции на виду»).
create function private.ws_alert_recipients(p_venue uuid) returns setof uuid
 language sql stable security definer set search_path=public,pg_catalog as $$
 select ac.owner_id from public.venues v join public.accounts ac on ac.id=v.account_id where v.id=p_venue and ac.owner_id is not null
 union
 select uvr.user_id from public.user_venue_roles uvr
  where uvr.venue_id=p_venue and uvr.status='active' and uvr.fired_at is null
    and private.ws_own(uvr.user_id,p_venue,'org.manage_venues') and not private.ws_role_restricted(uvr.user_id,p_venue)
$$;

-- Уведомление о станции получателям (кроме того, кто сам это сделал). pushed_at null —
-- пуш разошлёт общий диспетчер.
create function private.ws_notify(p_station uuid,p_type text,p_title text,p_actor uuid) returns void
 language sql security definer set search_path=public,pg_catalog as $$
 insert into public.notifications(user_id,venue_id,type,category,title,link,actor_user_id,entity_type,entity_id,payload)
 select r,w.venue_id,p_type,'system',p_title,'/org/venues/'||w.venue_id||'?tab=workstations',p_actor,'workstation',w.id,
  jsonb_build_object('stationName',w.name,'preview_kind','generic')
 from private.workstations w,private.ws_alert_recipients(w.venue_id) r
 where w.id=p_station and r is distinct from p_actor
$$;

-- Закрыть открытые входы станции: запись сессии и сам вход GoTrue.
create function private.ws_close_sessions(p_station uuid,p_reason text,p_except uuid default null) returns integer
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare n integer;begin
 with c as(
  update private.workstation_sessions set closed_at=now(),close_reason=p_reason
   where workstation_id=p_station and closed_at is null and session_id is distinct from p_except
  returning session_id,user_id),
 d as(delete from auth.sessions a using c where a.id=c.session_id and a.user_id=c.user_id)
 select count(*) into n from c;
 return n;
end $$;

-- Блокировка станции: все входы закрываются, событие в журнал, уведомление получателям.
create function private.ws_block(p_station uuid,p_reason text) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;n integer;begin
 if p_reason not in('key_reuse','foreign_browser') then raise exception 'Неизвестная причина блокировки станции';end if;
 select * into w from private.workstations where id=p_station for update;
 if not found or w.status<>'active' then return;end if;
 update private.workstations set status='blocked',closed_at=now(),closed_by=null,close_reason=p_reason where id=p_station;
 n:=private.ws_close_sessions(p_station,'blocked');
 perform private.ws_audit(w.venue_id,null,'org.workstation.blocked',w.id,
  jsonb_build_object('name',w.name,'reason',p_reason,'closedSessions',n,'lastIp',w.last_ip));
 perform private.ws_notify(w.id,'org.workstation.blocked',
  case p_reason when 'key_reuse' then 'Ключ станции «'||w.name||'» использован на двух компьютерах — станция заблокирована'
   else 'Вход станции «'||w.name||'» перенесён в другой браузер — станция заблокирована' end,null);
end $$;

-- Кто из сотрудников заведения вводит этот ПИН. Сейчас — ПИН терминала Quick Resto;
-- переход на свой ПИН (дизайн §3) меняет только эту функцию.
create function private.ws_match_pin(p_venue uuid,p_pin text) returns setof uuid
 language sql stable security definer set search_path=public,pg_catalog as $$
 select distinct uvr.user_id from public.user_venue_roles uvr join auth.users u on u.id=uvr.user_id
  where uvr.venue_id=p_venue and uvr.status='active' and uvr.fired_at is null
    and uvr.terminal_pin is not null and uvr.terminal_pin=p_pin
    and (u.banned_until is null or u.banned_until<=now())
$$;

-- Станция нужна для работы: ограниченная роль или опубликованная смена в ограниченной роли
-- в этот рабочий день заведения (дизайн §3). Одно правило для входа по ПИНу и открытия сессии.
create function private.ws_pin_eligible(u uuid,v uuid) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select private.ws_role_restricted(u,v) or exists(
  select 1 from private.ws_day_bounds(v,private.crm_venue_today(v)) b
   join public.schedule_shifts s on s.user_id=u and s.venue_id=v and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
   join public.roles r on r.id=s.role_id and r.station_only)
$$;

-- Неудачная попытка ПИНа (любая: неизвестный, общий у нескольких, не нужна станция) —
-- в счёт, иначе разные ответы подсказывают, чей это ПИН. Пятая за 15 минут закрывает ввод.
-- Окно, а не «подряд»: удачный вход счёт не сбрасывает, иначе перебор чередовали бы
-- со своим ПИНом.
create function private.ws_pin_fail(p_station uuid,p_ip text) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;f timestamptz[];begin
 select * into w from private.workstations where id=p_station for update;
 f:=array(select x from unnest(w.pin_fail_at) x where x>now()-interval '15 minutes' order by x)||now();
 if cardinality(f)>=5 then
  update private.workstations set pin_fail_at='{}',pin_locked_until=now()+interval '5 minutes' where id=w.id;
  perform private.ws_audit(w.venue_id,null,'org.workstation.pin_locked',w.id,
   jsonb_build_object('name',w.name,'ip',p_ip,'failures',5,'windowMinutes',15,'lockedMinutes',5));
  perform private.ws_notify(w.id,'org.workstation.pin_locked',
   'На станции «'||w.name||'» 5 раз за 15 минут ввели неверный ПИН — ввод закрыт на 5 минут',null);
 else
  update private.workstations set pin_fail_at=f where id=w.id;
 end if;
end $$;

-- Подтверждать, отзывать и видеть станции — управляющий или владелец, но не обладатель
-- ограниченной роли, даже если право у неё есть (дизайн §2).
create function private.ws_require_manager(p_venue uuid) returns uuid
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare uid uuid:=auth.uid();begin
 if uid is null or p_venue is null or not public.has_venue_permission(p_venue,'org.manage_venues')
  or private.ws_role_restricted(uid,p_venue) then
  raise exception 'Подтверждать станции может только управляющий или владелец';
 end if;
 return uid;
end $$;

-- 3. Регистрация по коду.

create function public.workstation_request_create(p_name text,p_ip text,p_poll_hash text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare nm text:=trim(coalesce(p_name,''));c text;r private.workstation_requests;i integer:=0;begin
 if length(nm) not between 1 and 60 then raise exception 'Название станции — от 1 до 60 символов';end if;
 if p_poll_hash is null or p_poll_hash!~'^[0-9a-f]{64}$' then raise exception 'Не удалось создать запрос';end if;
 -- Один запрос за раз: лимиты и выбор кода без гонок.
 perform pg_advisory_xact_lock(hashtext('workstation_request_create'));
 update private.workstation_requests set status='rejected' where status='pending' and expires_at<=now();
 delete from private.workstation_requests where created_at<now()-interval '1 day' and status<>'approved';
 delete from private.workstation_find_misses where at<now()-interval '1 day';
 if (select count(*) from private.workstation_requests where ip is not distinct from p_ip and created_at>now()-interval '10 minutes')>=5
  or (select count(*) from private.workstation_requests where status='pending')>=1000 then
  raise exception 'Слишком много запросов, попробуйте через несколько минут';
 end if;
 loop
  c:=lpad(floor(random()*10000)::int::text,4,'0');
  exit when not exists(select 1 from private.workstation_requests where status='pending' and code=c);
  i:=i+1;
  if i>100 then raise exception 'Слишком много запросов, попробуйте через несколько минут';end if;
 end loop;
 insert into private.workstation_requests(code,name,ip,poll_hash)values(c,nm,p_ip,p_poll_hash)returning * into r;
 return jsonb_build_object('requestId',r.id,'code',r.code,'expiresAt',r.expires_at);
end $$;

-- Заведение указывает подтверждающий: вводит код с экрана компьютера на вкладке заведения.
-- Аноним не видит ни одного заведения, а список чужих запросов никому не показывается.
-- Промах возвращается в {error}, а не исключением: иначе откатилась бы запись промаха,
-- и лимит перебора кодов не работал бы.
create function public.workstation_request_find(p_venue uuid,p_code text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare uid uuid;r private.workstation_requests;begin
 uid:=private.ws_require_manager(p_venue);
 -- Параллельные запросы одного пользователя не должны проскочить мимо счёта промахов.
 perform pg_advisory_xact_lock(hashtextextended('ws_find:'||uid::text,0));
 delete from private.workstation_find_misses where user_id=uid and at<=now()-interval '10 minutes';
 if (select count(*) from private.workstation_find_misses where user_id=uid)>=10 then
  raise exception 'Слишком много попыток, попробуйте через несколько минут';
 end if;
 select * into r from private.workstation_requests where status='pending' and code=trim(coalesce(p_code,'')) and expires_at>now();
 if not found then
  insert into private.workstation_find_misses(user_id)values(uid);
  return jsonb_build_object('error','Запрос с таким кодом не найден или истёк');
 end if;
 return jsonb_build_object('requestId',r.id,'name',r.name,'ip',r.ip,'createdAt',r.created_at);
end $$;

create function public.workstation_request_decide(p_request uuid,p_venue uuid,p_approve boolean,p_name text) returns uuid
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare uid uuid;r private.workstation_requests;a uuid;nm text;w uuid;begin
 uid:=private.ws_require_manager(p_venue);
 if p_approve is null then raise exception 'Укажите, подтвердить ли запрос';end if;
 select * into r from private.workstation_requests where id=p_request for update;
 if not found or r.status<>'pending' or r.expires_at<=now() then raise exception 'Запрос с таким кодом не найден или истёк';end if;
 select account_id into a from public.venues where id=p_venue and archived_at is null;
 if a is null then raise exception 'Заведение не найдено';end if;
 if not p_approve then
  update private.workstation_requests set status='rejected',account_id=a,venue_id=p_venue,decided_by=uid,decided_at=now() where id=r.id;
  perform private.ws_audit(p_venue,uid,'org.workstation.rejected',null,
   jsonb_build_object('requestId',r.id,'name',r.name,'code',r.code,'ip',r.ip));
  return null;
 end if;
 nm:=coalesce(nullif(trim(coalesce(p_name,'')),''),r.name);
 if length(nm)>60 then raise exception 'Название станции — от 1 до 60 символов';end if;
 insert into private.workstations(account_id,venue_id,name,status,approved_by,approved_at,last_ip)
  values(a,p_venue,nm,'active',uid,now(),r.ip)returning id into w;
 update private.workstation_requests set status='approved',account_id=a,venue_id=p_venue,workstation_id=w,decided_by=uid,decided_at=now() where id=r.id;
 perform private.ws_audit(p_venue,uid,'org.workstation.approved',w,
  jsonb_build_object('name',nm,'requestId',r.id,'requestName',r.name,'code',r.code,'ip',r.ip));
 perform private.ws_notify(w,'org.workstation.approved','Новая рабочая станция «'||nm||'»',uid);
 return w;
end $$;

-- Компьютер опрашивает свой запрос секретом поллинга. Неверный секрет и неизвестный запрос
-- неотличимы (expired). Ключ записывается один раз — при первом опросе после подтверждения.
create function public.workstation_request_poll(p_request uuid,p_poll_hash text,p_key_hash text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare r private.workstation_requests;begin
 select * into r from private.workstation_requests where id=p_request and poll_hash=p_poll_hash for update;
 if not found then return jsonb_build_object('status','expired');end if;
 if r.status='pending' then
  return jsonb_build_object('status',case when r.expires_at>now() then 'pending' else 'expired' end);
 elsif r.status='rejected' then
  return jsonb_build_object('status','rejected');
 elsif r.status='claimed' then
  return jsonb_build_object('status','expired');
 end if;
 if p_key_hash is null or p_key_hash!~'^[0-9a-f]{64}$' then raise exception 'Не удалось получить ключ станции';end if;
 update private.workstation_requests set status='claimed' where id=r.id;
 -- Станцию успели отозвать до первого опроса — ключ не выдаём.
 update private.workstations set key_hash=p_key_hash,prev_key_hash=null,lost_key_hash=null,new_key_seen=true,key_rotated_at=now(),last_seen_at=now()
  where id=r.workstation_id and status='active' and key_hash is null;
 if not found then return jsonb_build_object('status','expired');end if;
 return jsonb_build_object('status','approved','workstationId',r.workstation_id);
end $$;

-- 4. Ключ станции на каждом запросе.
create function public.workstation_touch(p_station uuid,p_key_hash text,p_new_key_hash text,p_ip text,p_session uuid) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;st text;s private.workstation_sessions;begin
 if p_new_key_hash is not null and p_new_key_hash!~'^[0-9a-f]{64}$' then raise exception 'Неверный ключ станции';end if;
 select * into w from private.workstations where id=p_station for update;
 if not found or p_key_hash is null or (p_key_hash is distinct from w.key_hash and p_key_hash is distinct from w.prev_key_hash
   and p_key_hash is distinct from w.lost_key_hash) then
  return jsonb_build_object('status','unknown');
 end if;
 if w.status<>'active' then st:=w.status;
 else
  st:='ok';
  if p_session is not null then
   select * into s from private.workstation_sessions where session_id=p_session and workstation_id=w.id and closed_at is null for update;
  end if;
  if s.session_id is not null then
   if not exists(select 1 from auth.sessions where id=p_session) then
    -- Вход исчез (выход на всех устройствах, срок сессии GoTrue): закрыть только его,
    -- станцию не блокировать — это не доказывает второго устройства.
    update private.workstation_sessions set closed_at=now(),close_reason='session_lost' where session_id=p_session;
    perform private.ws_audit(w.venue_id,s.user_id,'org.workstation.logout',w.id,
     jsonb_build_object('name',w.name,'sessionId',p_session,'reason','session_lost'));
   elsif exists(select 1 from auth.refresh_tokens where session_id=p_session)
     and not exists(select 1 from auth.refresh_tokens where session_id=p_session and not revoked) then
    -- GoTrue отозвал всё семейство refresh-токенов: уже заменённый токен предъявили снова,
    -- входом пользуется ещё одно устройство. Закрываем вход и сообщаем; станцию не
    -- блокируем — ключ станции этим не скомпрометирован, на ней можно войти заново.
    update private.workstation_sessions set closed_at=now(),close_reason='session_reuse' where session_id=p_session;
    delete from auth.sessions where id=p_session and user_id=s.user_id;
    perform private.ws_audit(w.venue_id,s.user_id,'org.workstation.logout',w.id,
     jsonb_build_object('name',w.name,'sessionId',p_session,'reason','session_reuse'));
    perform private.ws_notify(w.id,'org.workstation.session_reuse',
     'Вход станции «'||w.name||'» открыт на другом устройстве — вход закрыт',null);
   end if;
  end if;
  if st='blocked' then null;
  elsif p_key_hash=w.lost_key_hash then
   -- Ключ, заменённый при «потерянном ответе», всё-таки предъявили: его получил другой
   -- браузер, а новый ключ забрал клон.
   perform private.ws_block(w.id,'key_reuse');
   st:='blocked';
  elsif p_key_hash=w.key_hash then
   if not w.new_key_seen then update private.workstations set new_key_seen=true where id=w.id;end if;
   if (w.key_rotated_at is null or w.key_rotated_at<now()-interval '15 minutes') and p_new_key_hash is not null then
    update private.workstations set prev_key_hash=key_hash,key_hash=p_new_key_hash,lost_key_hash=null,new_key_seen=false,key_rotated_at=now() where id=w.id;
    st:='rotate';
   end if;
  elsif w.key_rotated_at>now()-interval '30 seconds' then
   -- Запросы, отправленные до смены ключа, ещё в пути (Next шлёт их параллельно).
   null;
  elsif w.new_key_seen then
   -- Старый ключ пришёл после того, как новым уже пользовались: ключом пользуются два браузера.
   perform private.ws_block(w.id,'key_reuse');
   st:='blocked';
  elsif p_new_key_hash is not null then
   -- Ответ со сменой потерялся: выдать другой новый ключ, предыдущий не трогать, а
   -- заменённый запомнить — если его предъявят, ключом пользуются двое.
   update private.workstations set lost_key_hash=key_hash,key_hash=p_new_key_hash,key_rotated_at=now() where id=w.id;
   st:='rotate';
  end if;
  if st<>'blocked' then
   update private.workstations set last_seen_at=now(),last_ip=coalesce(p_ip,last_ip) where id=w.id;
   -- Смена адреса ничего не блокирует; в журнал — не чаще раза в час.
   if p_ip is not null and w.last_ip is not null and p_ip<>w.last_ip
    and (w.ip_logged_at is null or w.ip_logged_at<=now()-interval '60 minutes') then
    update private.workstations set ip_logged_at=now() where id=w.id;
    perform private.ws_audit(w.venue_id,null,'org.workstation.ip_changed',w.id,jsonb_build_object('name',w.name,'from',w.last_ip,'to',p_ip));
   end if;
  end if;
 end if;
 return jsonb_build_object('status',st,'venueId',w.venue_id,'accountId',w.account_id,'name',w.name);
end $$;

-- 5. Вход по ПИНу. Ошибки возвращаются в {error}, а не исключением: иначе откатились бы
-- счётчик неверных ПИНов, блокировка ввода и блокировка станции при чужом ключе.
create function public.workstation_pin_login(p_station uuid,p_key_hash text,p_pin text,p_ip text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare t jsonb;w private.workstations;users uuid[];u uuid;em text;begin
 t:=public.workstation_touch(p_station,p_key_hash,null,p_ip,null);
 if t->>'status'='blocked' then return jsonb_build_object('error','Станция заблокирована');end if;
 if t->>'status' not in('ok','rotate') then return jsonb_build_object('error','Станция не узнана');end if;
 select * into w from private.workstations where id=p_station for update;
 if w.pin_locked_until>now() then
  return jsonb_build_object('error','Слишком много неверных ПИНов. Попробуйте через '
   ||greatest(1,ceil(extract(epoch from w.pin_locked_until-now())/60))::int||' мин.');
 end if;
 if coalesce(trim(p_pin),'')='' then return jsonb_build_object('error','Введите ПИН');end if;
 select array_agg(m) into users from private.ws_match_pin(w.venue_id,trim(p_pin)) m;
 if users is null then
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','Неверный ПИН');
 end if;
 if cardinality(users)>1 then
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','У этого ПИНа несколько сотрудников — обратитесь к управляющему');
 end if;
 u:=users[1];
 if not private.ws_pin_eligible(u,w.venue_id) then
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','Рабочая станция нужна только для работы в зале');
 end if;
 select email into em from auth.users where id=u;
 return jsonb_build_object('userId',u,'email',em,'name',private.ws_person_name(u));
end $$;

-- 6. Сессии станции. Открывает сервер после входа по ПИНу (сессию GoTrue он создаёт сам).
create function public.workstation_session_open(p_station uuid,p_user uuid,p_session uuid) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;n integer;begin
 select * into w from private.workstations where id=p_station for update;
 if not found or w.status<>'active' then raise exception 'Станция не узнана';end if;
 if not exists(select 1 from public.user_venue_roles where user_id=p_user and venue_id=w.venue_id and status='active' and fired_at is null) then
  raise exception 'Сотрудник не работает в этом заведении';
 end if;
 if not private.ws_pin_eligible(p_user,w.venue_id) then raise exception 'Рабочая станция нужна только для работы в зале';end if;
 if not exists(select 1 from auth.sessions where id=p_session and user_id=p_user) then raise exception 'Вход не найден';end if;
 if exists(select 1 from private.workstation_sessions where session_id=p_session) then raise exception 'Этот вход уже открыт на станции';end if;
 -- Другой человек ввёл свой ПИН: прежний вход на станции закрывается (дизайн §3).
 n:=private.ws_close_sessions(w.id,'replaced',p_session);
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)
  values(p_session,w.account_id,w.venue_id,w.id,p_user,private.crm_venue_today(w.venue_id));
 -- Ключ меняется при каждом входе по ПИНу: следующий touch с новым ключом сменит его сразу.
 update private.workstations set key_rotated_at=null where id=w.id;
 perform private.ws_audit(w.venue_id,p_user,'org.workstation.login',w.id,
  jsonb_build_object('name',w.name,'sessionId',p_session,'replacedSessions',n));
end $$;

-- p_station — закрыть, только если это вход именно этой станции (вход по ПИНу закрывает
-- прежний вход браузера как «replaced»; вход другой станции оставляет её touch).
create function public.workstation_session_close(p_session uuid,p_reason text,p_station uuid default null) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare s private.workstation_sessions;nm text;begin
 if p_reason is null or p_reason not in('manual','day_end','replaced') then raise exception 'Неизвестная причина закрытия входа';end if;
 -- Только вход станции и только его владельца: чужой вход этой функцией не закрыть.
 select * into s from private.workstation_sessions where session_id=p_session for update;
 if not found then return;end if;
 if p_station is not null and s.workstation_id is distinct from p_station then return;end if;
 delete from auth.sessions where id=p_session and user_id=s.user_id;
 if s.closed_at is not null then return;end if;
 update private.workstation_sessions set closed_at=now(),close_reason=p_reason where session_id=p_session;
 select name into nm from private.workstations where id=s.workstation_id;
 perform private.ws_audit(s.venue_id,s.user_id,'org.workstation.logout',s.workstation_id,
  jsonb_build_object('name',nm,'sessionId',p_session,'reason',p_reason));
end $$;

-- Сессия станции пришла из другого браузера (не с ключом этой станции).
create function public.workstation_flag_foreign(p_session uuid) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare st uuid;u uuid;begin
 update private.workstation_sessions set closed_at=now(),close_reason='foreign_browser'
  where session_id=p_session and closed_at is null returning workstation_id,user_id into st,u;
 if st is null then return;end if;
 delete from auth.sessions where id=p_session and user_id=u;
 perform private.ws_block(st,'foreign_browser');
end $$;

-- 7. Управление станциями (authenticated).
create function public.workstation_revoke(p_station uuid) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare w private.workstations;uid uuid;n integer;begin
 select * into w from private.workstations where id=p_station for update;
 if not found then raise exception 'Станция не найдена';end if;
 uid:=private.ws_require_manager(w.venue_id);
 if w.status='revoked' then return;end if;
 update private.workstations set status='revoked',closed_by=uid,closed_at=now(),close_reason='revoked' where id=w.id;
 n:=private.ws_close_sessions(w.id,'revoked');
 perform private.ws_audit(w.venue_id,uid,'org.workstation.revoked',w.id,
  jsonb_build_object('name',w.name,'previousStatus',w.status,'closedSessions',n));
end $$;

create function public.workstation_list(p_venue uuid) returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare d date;begin
 perform private.ws_require_manager(p_venue);
 d:=private.crm_venue_today(p_venue);
 return coalesce((select jsonb_agg(jsonb_build_object(
   'id',w.id,'name',w.name,'status',w.status,'approvedBy',private.ws_person_name(w.approved_by),'approvedAt',w.approved_at,
   'lastSeenAt',w.last_seen_at,'lastIp',w.last_ip,'closeReason',w.close_reason,
   'activeUser',case when w.status='active' then(select private.ws_person_name(s.user_id) from private.workstation_sessions s
     where s.workstation_id=w.id and s.closed_at is null and s.business_date=d order by s.opened_at desc limit 1)end)
   order by w.status<>'active',w.approved_at desc nulls last,w.created_at desc)
  from private.workstations w where w.venue_id=p_venue),'[]'::jsonb);
end $$;

-- Для полосы станции: где и кто вошёл. null — обычная сессия.
create function public.workstation_context() returns jsonb
 language sql stable security definer set search_path=public,pg_catalog as $$
 select case when c.station is null then null else jsonb_build_object('stationId',c.station,'stationName',w.name,
  'venueId',c.venue,'venueName',v.name,'userName',private.ws_person_name((select auth.uid()))) end
 from private.ws_context() c
 left join private.workstations w on w.id=c.station
 left join public.venues v on v.id=c.venue
$$;

-- 8. Права.
revoke all on function private.ws_person_name(uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_audit(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function private.ws_alert_recipients(uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_notify(uuid,text,text,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_close_sessions(uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_block(uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_match_pin(uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_require_manager(uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_pin_eligible(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_pin_fail(uuid,text) from public,anon,authenticated,service_role;

revoke all on function public.workstation_request_create(text,text,text) from public,anon,authenticated;
revoke all on function public.workstation_request_poll(uuid,text,text) from public,anon,authenticated;
revoke all on function public.workstation_touch(uuid,text,text,text,uuid) from public,anon,authenticated;
revoke all on function public.workstation_pin_login(uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.workstation_session_open(uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.workstation_session_close(uuid,text,uuid) from public,anon,authenticated;
revoke all on function public.workstation_flag_foreign(uuid) from public,anon,authenticated;
grant execute on function public.workstation_request_create(text,text,text),public.workstation_request_poll(uuid,text,text),
 public.workstation_touch(uuid,text,text,text,uuid),public.workstation_pin_login(uuid,text,text,text),
 public.workstation_session_open(uuid,uuid,uuid),public.workstation_session_close(uuid,text,uuid),public.workstation_flag_foreign(uuid)
 to service_role;

revoke all on function public.workstation_request_find(uuid,text) from public,anon;
revoke all on function public.workstation_request_decide(uuid,uuid,boolean,text) from public,anon;
revoke all on function public.workstation_revoke(uuid) from public,anon;
revoke all on function public.workstation_list(uuid) from public,anon;
revoke all on function public.workstation_context() from public,anon;
grant execute on function public.workstation_request_find(uuid,text),public.workstation_request_decide(uuid,uuid,boolean,text),
 public.workstation_revoke(uuid),public.workstation_list(uuid),public.workstation_context() to authenticated,service_role;

-- REVOKE/GRANT от не-владельца молча не меняют ничего — проверяем результат.
do $$declare f text;begin
 foreach f in array array['private.ws_person_name(uuid)','private.ws_audit(uuid,uuid,text,uuid,jsonb)','private.ws_alert_recipients(uuid)',
  'private.ws_notify(uuid,text,text,uuid)','private.ws_close_sessions(uuid,text,uuid)','private.ws_block(uuid,text)',
  'private.ws_match_pin(uuid,text)','private.ws_require_manager(uuid)','private.ws_pin_eligible(uuid,uuid)','private.ws_pin_fail(uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция станции доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['public.workstation_request_create(text,text,text)','public.workstation_request_poll(uuid,text,text)',
  'public.workstation_touch(uuid,text,text,text,uuid)','public.workstation_pin_login(uuid,text,text,text)',
  'public.workstation_session_open(uuid,uuid,uuid)','public.workstation_session_close(uuid,text,uuid)','public.workstation_flag_foreign(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then
   raise exception 'Серверная функция станции: права не применились: %',f;end if;
 end loop;
 foreach f in array array['public.workstation_request_find(uuid,text)','public.workstation_request_decide(uuid,uuid,boolean,text)',
  'public.workstation_revoke(uuid)','public.workstation_list(uuid)','public.workstation_context()'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Функция управления станциями: права не применились: %',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.workstation_requests','select') or has_table_privilege('anon','private.workstation_requests','select') then
  raise exception 'Запросы станций доступны снаружи';end if;
 if has_table_privilege('authenticated','private.workstation_find_misses','select') or has_table_privilege('anon','private.workstation_find_misses','insert') then
  raise exception 'Промахи поиска запросов доступны снаружи';end if;
 -- Функции закрывают входы GoTrue и читают его таблицы с правами владельца. Без этих прав
 -- закрытый вход станции жил бы до конца JWT, а проверка повторного токена падала бы.
 if not has_table_privilege(current_user,'auth.sessions','DELETE')
  or not has_table_privilege(current_user,'auth.refresh_tokens','SELECT')
  or not has_table_privilege(current_user,'auth.users','SELECT') then
  raise exception 'У роли % нет прав на auth.sessions (DELETE), auth.refresh_tokens и auth.users (SELECT): применяйте миграцию под supabase_admin',current_user;
 end if;
end $$;
