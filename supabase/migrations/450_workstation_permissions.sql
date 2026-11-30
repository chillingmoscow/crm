-- Рабочая станция заведения, этап 0а, часть 1: рабочие права действуют только на станции.
-- Дизайн — docs/superpowers/specs/2026-11-28-workstation-design.md, §1, §3, §4.
--
-- Что меняется:
--   * permissions.station_only — «рабочее» право (брони, «Зал», гости, лояльность);
--   * roles.station_only — роль «работает только с рабочей станции»; владельцу нельзя,
--     меняется только через role_set_station_only;
--   * private.workstations / private.workstation_sessions — станции и входы на них
--     (открывать и закрывать входы будет следующая миграция);
--   * правило private.ws_perm встраивается в has_permission, list_my_permissions,
--     has_venue_permission и в кэш 237 (pgrst_pre_request), поэтому все существующие
--     политики по crm.* начинают соблюдать ограничение без переписывания;
--   * заведение сессии станции подменяет активное заведение профиля;
--   * уведомления о гостях и записи журнала crm.* ограниченной роли — только на станции.
--
-- Правило (дизайн §1, §3 «широкие права», §4):
--   сессия станции заведения V (по session_id из JWT, запись не закрыта, станция active,
--   заведение не в архиве, рабочий день записи = сегодняшний рабочий день V):
--     другое заведение                → нет;
--     своя роль ограничена            → права своей роли ∪ рабочие права ролей
--                                       сегодняшних опубликованных смен;
--     своя роль не ограничена         → только рабочие права ролей смен (ПИН не открывает
--                                       широкие права);
--   обычная сессия: права своей роли, кроме рабочих, если роль ограничена.
--
-- Замер (локальная база, без кэша 237: 1000 вызовов has_permission в одном запросе, аргумент
-- зависит от строки; до — прежние тела has_permission/get_active_venue_id в той же
-- транзакции; по 5 прогонов на код, три серии):
--   seed-владелец, обычная сессия      до  95–170 мс   после 30–56 мс
--   ограниченная роль, обычная сессия                   после 38–43 мс
--   ограниченная роль, сессия станции                   после 81–88 мс
-- Быстрее прежнего: старое тело вызывало get_active_venue_id внутри соединения, новое
-- (private.ws_has) считает заведение и контекст станции один раз. Сессия станции дороже
-- обычной на поиск сессии и проверку ограничения роли, но не дороже прежнего пути.

-- 1. Признаки.
alter table public.permissions add column station_only boolean not null default false;
update public.permissions set station_only=true where code in(
 'crm.view_reservations','crm.manage_reservations','crm.cancel_reservation',
 'crm.view_guests','crm.view_guest_details','crm.manage_guests',
 'crm.view_loyalty','crm.manage_loyalty','crm.adjust_loyalty_balance');
do $$begin
 if (select count(*) from public.permissions where station_only)<>9 then raise exception 'Не все рабочие права найдены в реестре';end if;
end $$;

alter table public.roles add column station_only boolean not null default false;

-- Владельца ограничить нельзя: иначе аккаунт может остаться без входа вне станции.
create function private.roles_station_only_guard() returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
 if new.station_only and new.code='owner' then raise exception 'Владельцу нельзя ограничить вход';end if;
 return new;
end $$;
revoke all on function private.roles_station_only_guard() from public,anon,authenticated,service_role;
create trigger roles_station_only_guard before insert or update of station_only,code on public.roles
 for each row execute function private.roles_station_only_guard();

-- Переключатель меняется только через role_set_station_only: иначе ограниченная роль
-- с правом на роли сняла бы ограничение с себя прямым UPDATE.
revoke update on public.roles from anon,authenticated;
grant update(name,code,comment,icon,created_at,updated_at,created_by,updated_by,icon_color,department_id,venue_id,archived_at,archived_by)
 on public.roles to authenticated;

-- 2. Станции и входы на них. Отзыв — жёсткий статус, а не archived_at: запись остаётся для
-- журнала, восстановления нет («вернуть — зарегистрировать заново», дизайн §2).
create table private.workstations(
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 venue_id uuid not null,
 name text not null check(length(trim(name)) between 1 and 60),
 status text not null default 'active' check(status in('active','revoked','blocked')),
 approved_by uuid,
 approved_at timestamptz,
 key_hash text,
 prev_key_hash text,
 new_key_seen boolean not null default true,
 key_rotated_at timestamptz,
 last_seen_at timestamptz,
 last_ip text,
 -- Времена неверных ПИНов за последние 15 минут: окно, а не счётчик подряд, — иначе
 -- удачный вход между догадками обнулял бы перебор.
 pin_fail_at timestamptz[] not null default '{}',
 pin_locked_until timestamptz,
 closed_by uuid,
 closed_at timestamptz,
 close_reason text,
 created_at timestamptz not null default now(),
 unique(account_id,id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
create index workstations_account_venue_idx on private.workstations(account_id,venue_id);

create table private.workstation_sessions(
 session_id uuid primary key,
 account_id uuid not null,
 venue_id uuid not null,
 workstation_id uuid not null,
 user_id uuid not null references public.profiles(id) on delete cascade,
 business_date date not null,
 opened_at timestamptz not null default now(),
 closed_at timestamptz,
 close_reason text check(close_reason in('manual','replaced','day_end','revoked','blocked','foreign_browser','session_lost')),
 -- Тенантность (docs/CONVENTIONS.md): станция того же аккаунта.
 foreign key(account_id,workstation_id) references private.workstations(account_id,id) on delete cascade
);
create index workstation_sessions_account_station_idx on private.workstation_sessions(account_id,workstation_id);
create index workstation_sessions_open_idx on private.workstation_sessions(workstation_id) where closed_at is null;
create index workstation_sessions_user_idx on private.workstation_sessions(user_id);

alter table private.workstations enable row level security;
alter table private.workstation_sessions enable row level security;
revoke all on private.workstations,private.workstation_sessions from public,anon,authenticated;

-- 3. Контекст сессии станции. Без кэша — по session_id из JWT; с кэшем 237 — из GUC,
-- которые выставляет pgrst_pre_request.
create function private.ws_context(out station uuid,out venue uuid,out account uuid,out business_date date)
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare sid text;begin
 if current_setting('app.ctx_ready',true)='1' then
  station:=nullif(current_setting('app.ws_station',true),'')::uuid;
  venue:=nullif(current_setting('app.ws_venue',true),'')::uuid;
  account:=nullif(current_setting('app.ws_account',true),'')::uuid;
  business_date:=nullif(current_setting('app.ws_date',true),'')::date;
  return;
 end if;
 sid:=auth.jwt()->>'session_id';
 if sid is null or sid!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' or auth.uid() is null then return;end if;
 select w.id,w.venue_id,w.account_id,s.business_date into station,venue,account,business_date
  from private.workstation_sessions s
  join private.workstations w on w.id=s.workstation_id
  join public.venues v on v.id=w.venue_id
 where s.session_id=sid::uuid and s.user_id=auth.uid() and s.closed_at is null
   and w.status='active' and v.archived_at is null
   and s.business_date=private.crm_venue_today(w.venue_id);
end $$;

-- Своя активная роль пользователя в заведении ограничена станцией. Отбор строки — тот же,
-- что у права (ws_own, ws_perm_in: только status='active', без fired_at): ограничение
-- действует всегда, когда действует право, и не может оказаться слабее его.
create function private.ws_role_restricted(u uuid,v uuid) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from public.user_venue_roles uvr join public.roles r on r.id=uvr.role_id
  where uvr.user_id=u and uvr.venue_id=v and uvr.status='active' and r.station_only)
$$;

-- Границы рабочего дня d заведения v: смена относится к дню, в который началась.
create function private.ws_day_bounds(v uuid,d date,out lo timestamptz,out hi timestamptz)
 language sql stable set search_path=public,pg_catalog as $$
 select (d::timestamp+make_interval(hours=>c.day_start)) at time zone c.tz,
        ((d+1)::timestamp+make_interval(hours=>c.day_start)) at time zone c.tz
 from private.crm_hall_clock(v)c
$$;

-- Право по своей роли (прежний has_permission).
create function private.ws_own(u uuid,v uuid,code text) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from public.user_venue_roles uvr
  join public.role_permissions rp on rp.role_id=uvr.role_id
  join public.permissions p on p.id=rp.permission_id
  where uvr.user_id=u and uvr.venue_id=v and uvr.status='active' and p.code=$3 and rp.granted)
$$;

-- Рабочее право по роли опубликованной смены рабочего дня d.
create function private.ws_shift(u uuid,v uuid,code text,d date) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from private.ws_day_bounds(v,d)b
  join public.schedule_shifts s on s.user_id=u and s.venue_id=v and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
  join public.role_permissions rp on rp.role_id=s.role_id and rp.granted
  join public.permissions p on p.id=rp.permission_id and p.code=$3 and p.station_only)
$$;

-- Само правило для одного кода; контекст станции (st, sv, sd) передаётся, чтобы
-- has_permission не искал сессию дважды.
create function private.ws_perm_in(u uuid,v uuid,code text,st uuid,sv uuid,sd date) returns boolean
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare ws boolean;own boolean;begin
 if u is null or v is null or code is null then return false;end if;
 if st is not null and v is distinct from sv then return false;end if;
 select p.station_only into ws from public.permissions p where p.code=ws_perm_in.code;
 if ws is null then return false;end if;
 own:=exists(select 1 from public.user_venue_roles uvr
  join public.role_permissions rp on rp.role_id=uvr.role_id and rp.granted
  join public.permissions p on p.id=rp.permission_id and p.code=ws_perm_in.code
  where uvr.user_id=u and uvr.venue_id=v and uvr.status='active');
 if st is null then
  return own and (not ws or not private.ws_role_restricted(u,v));
 end if;
 if private.ws_role_restricted(u,v) then
  return own or (ws and private.ws_shift(u,v,code,sd));
 end if;
 return ws and private.ws_shift(u,v,code,sd);
end $$;

create function private.ws_perm(u uuid,v uuid,code text) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select private.ws_perm_in(u,v,code,c.station,c.venue,c.business_date) from private.ws_context()c
$$;

-- has_permission без кэша: контекст станции один раз, заведение — из него или из профиля
-- (тот же отбор, что в get_active_venue_id).
create function private.ws_has(code text) returns boolean
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;u uuid:=auth.uid();v uuid;begin
 if u is null then return false;end if;
 c:=private.ws_context();
 if c.station is not null then v:=c.venue;
 else
  select p.active_venue_id into v from public.profiles p join public.venues ve on ve.id=p.active_venue_id
   where p.id=u and ve.archived_at is null
     and exists(select 1 from public.user_venue_roles uvr where uvr.user_id=u and uvr.venue_id=p.active_venue_id and uvr.status='active');
 end if;
 return private.ws_perm_in(u,v,code,c.station,c.venue,c.business_date);
end $$;

-- То же правило сразу для всех кодов: для list_my_permissions и кэша 237.
create function private.ws_perm_set(u uuid,v uuid) returns setof text
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;restricted boolean;begin
 if u is null or v is null then return;end if;
 c:=private.ws_context();
 if c.station is not null and v<>c.venue then return;end if;
 restricted:=private.ws_role_restricted(u,v);
 return query
  select p.code from public.user_venue_roles uvr
   join public.role_permissions rp on rp.role_id=uvr.role_id and rp.granted
   join public.permissions p on p.id=rp.permission_id
  where uvr.user_id=u and uvr.venue_id=v and uvr.status='active'
    and case when c.station is null then not p.station_only or not restricted else restricted end
  union
  select p.code from private.ws_day_bounds(v,c.business_date)b
   join public.schedule_shifts s on s.user_id=u and s.venue_id=v and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
   join public.role_permissions rp on rp.role_id=s.role_id and rp.granted
   join public.permissions p on p.id=rp.permission_id and p.station_only
  where c.station is not null;
end $$;

-- «Есть ли право вообще» без учёта станции — для текстов отказа: человек без права видит
-- «нет права», с правом вне станции — «только с рабочей станции».
create function private.ws_perm_raw(u uuid,v uuid,code text) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select u is not null and v is not null and (private.ws_own(u,v,code) or private.ws_shift(u,v,code,private.crm_venue_today(v)))
$$;

-- Для политики журнала: заведения, где роль текущего пользователя ограничена станцией,
-- кроме заведения его сессии станции (там рабочие разделы открыты). Журнал crm.* этих
-- заведений ему не виден, даже если активное заведение — другое, неограниченное.
-- Без аргументов, чтобы authenticated не получил вопрос «ограничена ли роль у пользователя X».
create function private.ws_restricted_venues() returns uuid[]
 language sql stable security definer set search_path=public,pg_catalog as $$
 select coalesce(array_agg(distinct uvr.venue_id),'{}'::uuid[])
  from public.user_venue_roles uvr join public.roles r on r.id=uvr.role_id and r.station_only
 where uvr.user_id=(select auth.uid()) and uvr.status='active'
   and uvr.venue_id is distinct from (private.ws_context()).venue
$$;

revoke all on function private.ws_context() from public,anon,authenticated,service_role;
revoke all on function private.ws_role_restricted(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_day_bounds(uuid,date) from public,anon,authenticated,service_role;
revoke all on function private.ws_own(uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_shift(uuid,uuid,text,date) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm_in(uuid,uuid,text,uuid,uuid,date) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm(uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_has(text) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm_set(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm_raw(uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_restricted_venues() from public,anon,authenticated,service_role;
grant execute on function private.ws_restricted_venues() to authenticated;

-- 4. Helper-функции прав и заведения: ветка кэша как в 237, иначе — правило станции.
create or replace function public.has_permission(permission_code text)
returns boolean language sql stable security definer set search_path=public,pg_catalog as $fn$
  select case
    when current_setting('app.ctx_ready', true) = '1'
      -- Кэш собран тем же правилом (ws_perm_set в pgrst_pre_request).
      then strpos(coalesce(current_setting('app.perms', true), ',,'), ',' || permission_code || ',') > 0
    else private.ws_has(permission_code)
  end
$fn$;

create or replace function public.list_my_permissions()
returns text[] language sql stable security definer set search_path=public,pg_catalog as $fn$
  select coalesce(array_agg(distinct c order by c), '{}')
  from private.ws_perm_set(auth.uid(), public.get_active_venue_id()) c
$fn$;

-- Владелец аккаунта — как раньше, но только вне станции: в сессии станции широкие права
-- не открываются, и она работает строго в своём заведении. Контекст станции — один раз.
create or replace function public.has_venue_permission(p_venue_id uuid, p_permission_code text)
returns boolean language sql stable security definer set search_path=public,pg_catalog as $fn$
 select (select auth.uid()) is not null and exists(select 1 from public.venues v,private.ws_context() c where v.id=p_venue_id and v.archived_at is null and(
  (c.station is null and exists(select 1 from public.accounts ac where ac.id=v.account_id and ac.owner_id=(select auth.uid())))
  or private.ws_perm_in((select auth.uid()),p_venue_id,p_permission_code,c.station,c.venue,c.business_date)))
$fn$;

-- Сессия станции работает в заведении станции, что бы ни было выбрано в профиле
-- (активное заведение профиля общее для всех входов человека).
create or replace function public.get_active_venue_id()
returns uuid language sql stable security definer set search_path=public,pg_catalog as $fn$
  select case
    when current_setting('app.ctx_ready', true) = '1'
      then nullif(current_setting('app.venue_id', true), '')::uuid
    else coalesce((private.ws_context()).venue, (
      select p.active_venue_id
        from public.profiles p
        join public.venues v on v.id = p.active_venue_id
       where p.id = auth.uid()
         and v.archived_at is null
         and exists (
           select 1
             from public.user_venue_roles uvr
            where uvr.user_id = auth.uid()
              and uvr.venue_id = p.active_venue_id
              and uvr.status = 'active'
         )
    ))
  end
$fn$;

create or replace function public.get_active_account_id()
returns uuid language sql stable security definer set search_path=public,pg_catalog as $fn$
  select case
    when current_setting('app.ctx_ready', true) = '1'
      then nullif(current_setting('app.account_id', true), '')::uuid
    else coalesce((private.ws_context()).account, (
      select v.account_id
        from public.profiles p
        join public.venues v on v.id = p.active_venue_id
       where p.id = auth.uid()
         and v.archived_at is null
         and exists (
           select 1
             from public.user_venue_roles uvr
            where uvr.user_id = auth.uid()
              and uvr.venue_id = p.active_venue_id
              and uvr.status = 'active'
         )
    ))
  end
$fn$;

-- Кэш 237: сначала контекст станции (по JWT), заведение — из него или из профиля,
-- права — тем же правилом, что list_my_permissions.
create or replace function private.pgrst_pre_request()
returns void language plpgsql security definer set search_path=public,pg_catalog as $fn$
declare
  c         record;
  v_venue   uuid;
  v_account uuid;
  v_perms   text;
begin
  -- Анонимный запрос: контекст не считаем и маркер не ставим, чтобы политики
  -- пошли прежним путём.
  if auth.uid() is null then
    return;
  end if;
  -- Повторный вызов в той же транзакции считает заново, а не читает свой же кэш.
  perform set_config('app.ctx_ready', '0', true);

  c := private.ws_context();
  if c.station is not null then
    v_venue := c.venue;
    v_account := c.account;
  else
    select p.active_venue_id, v.account_id
      into v_venue, v_account
      from public.profiles p
      join public.venues v on v.id = p.active_venue_id
     where p.id = auth.uid()
       and v.archived_at is null
       and exists (
         select 1
           from public.user_venue_roles uvr
          where uvr.user_id = auth.uid()
            and uvr.venue_id = p.active_venue_id
            and uvr.status = 'active'
       );
  end if;

  -- Права одной строкой в запятых с обеих сторон: `,a.b,c.d,` (см. 237).
  select ',' || coalesce(string_agg(distinct x, ',' order by x), '') || ','
    into v_perms
    from private.ws_perm_set(auth.uid(), v_venue) x;

  perform set_config('app.ws_station', coalesce(c.station::text, ''),       true);
  perform set_config('app.ws_venue',   coalesce(c.venue::text, ''),         true);
  perform set_config('app.ws_account', coalesce(c.account::text, ''),       true);
  perform set_config('app.ws_date',    coalesce(c.business_date::text, ''), true);
  perform set_config('app.venue_id',   coalesce(v_venue::text, ''),   true);
  perform set_config('app.account_id', coalesce(v_account::text, ''), true);
  perform set_config('app.perms',      coalesce(v_perms, ',,'),       true);
  perform set_config('app.ctx_ready',  '1',                           true);
end
$fn$;

-- 5. Гости: уведомления ограниченной роли — только в сессии станции этого заведения
-- (crm_emit_guest_event не трогаем: получатели те же, а web push для них уже выключен
-- в 292 через pushed_at=now(); других каналов для crm.guest.* нет).
create or replace function public.crm_guest_notification_visible(p_venue uuid)
returns boolean language sql stable security definer set search_path='' as $fn$
 select private.crm_guest_recipient(p_venue,auth.uid())
  and (not private.ws_role_restricted(auth.uid(),p_venue) or coalesce((private.ws_context()).venue=p_venue,false))
$fn$;

-- Журнал: события crm.* заведения, где роль ограничена, видны только на станции этого
-- заведения — по заведению строки, а не по активному: иначе с правом org.view_audit в
-- другом заведении журнал ограниченного открывался бы. Отдельная restrictive-политика,
-- а не правка audit_logs_select: org.view_audit не рабочее право и вне станции остаётся.
-- Массив считается один раз на запрос (InitPlan).
create policy audit_logs_crm_station on public.audit_logs as restrictive for select to authenticated
 using(action_code not like 'crm.%' or venue_id is null or not (venue_id = any((select private.ws_restricted_venues())::uuid[])));

-- 6. «Зал» и гости: с правом вне станции — «Только с рабочей станции заведения».
create or replace function private.crm_hall_access(v uuid,code text) returns uuid
 language plpgsql stable set search_path=public,pg_catalog as $fn$
declare a uuid:=public.get_active_account_id();begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к залу';end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then raise exception 'Заведение изменилось или недоступно';end if;
 if not public.has_permission(code) then
  -- На самой станции «только со станции» не подсказка: там отказ — обычное «нет права».
  raise exception '%',case when (private.ws_context()).station is null and private.ws_perm_raw(auth.uid(),v,code) then 'Только с рабочей станции заведения'
   else case code when 'crm.cancel_reservation' then 'Нет права отменять брони' when 'crm.manage_reservations' then 'Нет права менять брони' else 'Нет доступа к залу' end end;
 end if;
 return a;
end $fn$;

-- Устройство — станция заведения, если роль ограничена; неограниченным ролям — как раньше.
create or replace function private.crm_hall_device_allowed(p_venue uuid) returns boolean
 language sql stable set search_path=public,pg_catalog as $fn$
 select not private.ws_role_restricted(auth.uid(),p_venue) or coalesce((private.ws_context()).venue=p_venue,false)
$fn$;

create or replace function private.crm_guest_access(v uuid,codes text[]) returns uuid language plpgsql set search_path='' as $fn$
declare a uuid:=public.get_active_account_id();begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к гостям';end if;
 if not exists(select 1 from unnest(codes)c where public.has_permission(c)) then
  raise exception '%',case when (private.ws_context()).station is null and exists(select 1 from unnest(codes)c where private.ws_perm_raw(auth.uid(),v,c))
   then 'Только с рабочей станции заведения' else 'Нет доступа к гостям' end;
 end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then raise exception 'Заведение изменилось или недоступно';end if;
 return a;
end $fn$;

revoke all on function private.crm_hall_access(uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.crm_hall_device_allowed(uuid) from public,anon,authenticated,service_role;
revoke all on function private.crm_guest_access(uuid,text[]) from public,anon,authenticated,service_role;

-- 7. Переключатель роли. Ограниченная роль не может менять ни своё, ни чужое ограничение.
create function public.role_set_station_only(p_role uuid,p_value boolean) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $fn$
declare r public.roles;uid uuid:=auth.uid();begin
 if uid is null then raise exception 'Нет права менять роли';end if;
 if p_value is null then raise exception 'Укажите, ограничить ли роль';end if;
 select * into r from public.roles where id=p_role for update;
 if not found then raise exception 'Роль не найдена';end if;
 if r.code='owner' then raise exception 'Владельцу нельзя ограничить вход';end if;
 if r.venue_id is null then raise exception 'Роль не найдена';end if;
 -- Право и ограничение — по заведению самой роли (и ограничение ещё по активному).
 if private.ws_role_restricted(uid,r.venue_id) or private.ws_role_restricted(uid,public.get_active_venue_id()) then
  raise exception 'Ограниченная роль не может менять это ограничение';end if;
 if not public.has_venue_permission(r.venue_id,'people.manage_roles') then raise exception 'Нет права менять роли';end if;
 if r.archived_at is not null then raise exception 'Роль не найдена';end if;
 if r.station_only=p_value then return;end if;
 update public.roles set station_only=p_value where id=p_role;
 perform public.log_audit('role.station_only_changed','role',p_role,jsonb_build_object('name',r.name,'code',r.code,'station_only',p_value));
end $fn$;
revoke all on function public.role_set_station_only(uuid,boolean) from public,anon;
grant execute on function public.role_set_station_only(uuid,boolean) to authenticated;

-- Ограниченная роль не меняет роли с ограничением: свою, ограниченного коллеги и не
-- назначает ограниченную. Ограничение смотрится по заведению строки (прежнему и новому)
-- и по активному. Сервер и системные записи (auth.uid() пуст) — без проверки.
create function private.uvr_station_role_guard() returns trigger
 language plpgsql security definer set search_path=public,pg_catalog as $fn$
declare uid uuid:=auth.uid();begin
 if uid is null then return new;end if;
 if tg_op='UPDATE' and (new.role_id,new.user_id,new.venue_id) is not distinct from (old.role_id,old.user_id,old.venue_id) then return new;end if;
 if not(private.ws_role_restricted(uid,new.venue_id) or private.ws_role_restricted(uid,public.get_active_venue_id())
  or (tg_op='UPDATE' and private.ws_role_restricted(uid,old.venue_id))) then return new;end if;
 if new.user_id=uid
  or exists(select 1 from public.roles where id=new.role_id and station_only)
  or (tg_op='UPDATE' and (old.user_id=uid or exists(select 1 from public.roles where id=old.role_id and station_only))) then
  raise exception 'Ограниченная роль не может менять роли с ограничением по станции';
 end if;
 return new;
end $fn$;
revoke all on function private.uvr_station_role_guard() from public,anon,authenticated,service_role;
create trigger uvr_station_role_guard before insert or update of role_id,user_id,venue_id on public.user_venue_roles
 for each row execute function private.uvr_station_role_guard();

-- 8. Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего.
do $$declare f text;begin
 foreach f in array array['private.ws_context()','private.ws_role_restricted(uuid,uuid)','private.ws_day_bounds(uuid,date)',
  'private.ws_own(uuid,uuid,text)','private.ws_shift(uuid,uuid,text,date)','private.ws_perm_in(uuid,uuid,text,uuid,uuid,date)','private.ws_perm(uuid,uuid,text)','private.ws_has(text)','private.ws_perm_set(uuid,uuid)',
  'private.ws_perm_raw(uuid,uuid,text)','private.crm_hall_access(uuid,text)','private.crm_hall_device_allowed(uuid)',
  'private.crm_guest_access(uuid,text[])','private.uvr_station_role_guard()','private.roles_station_only_guard()'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Внутренняя функция станции доступна снаружи: %',f;end if;
 end loop;
 if has_function_privilege('anon','private.ws_restricted_venues()','execute') or not has_function_privilege('authenticated','private.ws_restricted_venues()','execute') then
  raise exception 'Права на проверку журнала станции не применились';end if;
 foreach f in array array['public.role_set_station_only(uuid,boolean)','public.has_permission(text)','public.list_my_permissions()',
  'public.has_venue_permission(uuid,text)','public.get_active_venue_id()','public.get_active_account_id()','public.crm_guest_notification_visible(uuid)'] loop
  if has_function_privilege('anon',f,'execute') and f='public.role_set_station_only(uuid,boolean)' or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на функцию станции не применились: %',f;end if;
 end loop;
 if has_column_privilege('authenticated','public.roles','station_only','update') or has_column_privilege('anon','public.roles','station_only','update')
  or not has_column_privilege('authenticated','public.roles','name','update') or not has_column_privilege('authenticated','public.roles','archived_at','update') then
  raise exception 'Права на колонки ролей не применились';end if;
 if has_table_privilege('authenticated','private.workstations','select') or has_table_privilege('authenticated','private.workstation_sessions','select')
  or has_table_privilege('anon','private.workstations','select') or has_table_privilege('anon','private.workstation_sessions','select') then
  raise exception 'Таблицы станций доступны снаружи';end if;
end $$;
