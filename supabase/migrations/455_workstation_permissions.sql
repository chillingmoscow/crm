-- Рабочая станция заведения, часть 1: доступ к станции и набор станции.
-- Дизайн — docs/superpowers/specs/2026-11-30-workstation-v2-design.md, §1
-- (заменяет правило «ограниченной роли» этапа 0а, 2026-11-28-workstation-design.md).
--
-- Что меняется:
--   * permissions.station_only — «входит в набор станции»: 7 прав на резервы, гостей и
--     просмотр лояльности; настройка программ и ручная правка баланса — не в наборе;
--   * новое право workstation.access «Доступ к рабочей станции заведения» — при выкатке
--     только системной роли владельца (как и все права, раздел 7), остальным включают вручную;
--   * private.workstations / private.workstation_sessions — станции и входы на них
--     (открывать и закрывать входы будет следующая миграция);
--   * правило private.ws_perm_in встраивается в has_permission, list_my_permissions,
--     has_venue_permission и в кэш 237 (pgrst_pre_request), поэтому все существующие
--     политики начинают соблюдать его без переписывания;
--   * is_account_owner в сессии станции — false: владелец на станции не владелец; политики
--     с прямым owner_id = auth.uid() переведены на is_account_owner (раздел 6а);
--   * заведение сессии станции подменяет активное заведение профиля;
--   * уведомления о гостях получают и те, у кого доступ к станции (видят их на станции).
--
-- Правило (дизайн §1):
--   обычная сессия            → права своей роли в заведении, без исключений;
--   сессия станции — session_id из JWT есть в private.workstation_sessions. Обычной она не
--   становится никогда:
--     вход недействующий (закрыт, рабочий день записи не сегодняшний, станция не active,
--     заведение в архиве)   → никаких прав, ни набора, ни своих;
--     другое заведение        → нет;
--     иначе                   → право входит в набор станции И у человека в V доступ к
--                               станции: своя роль с workstation.access или опубликованная
--                               смена этого рабочего дня в роли с workstation.access
--                               (и в том и в другом случае — не уволен).
--   Другие права в сессии станции не действуют никогда — ни свои, ни владельца аккаунта.
--
-- Обходы мимо has_permission. Политики с прямым owner_id переведены на is_account_owner
-- (раздел 6а), CRM-функции 431–449 идут через is_account_owner / has_permission /
-- has_venue_permission — закрыто правкой этих функций. Функции, которые смотрят владельца
-- или role_permissions напрямую и служат допуском (candidate_venue_permission — найм,
-- увольнение, возврат; inventory_deduction_user_can_post — списания;
-- cash_control_notification_visible — уведомления кассы), в сессии станции отвечают «нет»
-- (раздел 6б); аккаунт и заведение со станции не создаются и через complete_owner_onboarding
-- (триггер, раздел 6б). Прочие функции с owner_id / role_permissions выбирают получателей
-- уведомлений, раздают права новым должностям или уже проверяют has_permission до этого;
-- crm_guest_import_legacy (431) вызывает только сервис. get_user_venues отдаёт владельцу на
-- станции названия всех заведений аккаунта — принято (только названия).
-- Права «своё» из 454 (своя зарплата, свои допродажи) в набор станции не входят; что из 454
-- идёт мимо has_permission, закрыто в разделе 6в.
--
-- Применять на проде одной транзакцией под supabase_admin:
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 455_workstation_permissions.sql
-- Итоговая проверка (раздел 8) при оставшейся политике с прямым owner_id бросает исключение,
-- и вся миграция откатывается целиком — станция не выходит с открытым обходом владельца.

-- 1. Набор станции и право доступа.
alter table public.permissions add column station_only boolean not null default false;
comment on column public.permissions.station_only is 'Входит в набор станции: действует в сессии рабочей станции у того, у кого доступ к станции';
update public.permissions set station_only=true where code in(
 'crm.view_reservations','crm.manage_reservations','crm.cancel_reservation',
 'crm.view_guests','crm.view_guest_details','crm.manage_guests','crm.view_loyalty');

insert into public.permissions(code,module,description)
values('workstation.access','workstation','Доступ к рабочей станции заведения')
on conflict(code) do update set module=excluded.module,description=excluded.description;

-- 2. Станции и входы на них. Отзыв — жёсткий статус, а не archived_at: запись остаётся для
-- журнала, восстановления нет.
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
 -- Вход, открытый на станции, обычным не становится никогда. Действующий (не закрыт,
 -- станция active, заведение не в архиве, рабочий день записи — сегодняшний) — с датой;
 -- недействующий — станция и её заведение без даты: в нём нет никаких прав, ни набора
 -- станции, ни своих (иначе скопированный токен станции после конца дня работал бы как
 -- обычный вход). Экран станции по workstation_context = null закроет такой вход.
 select w.id,w.venue_id,w.account_id,
   case when s.user_id=auth.uid() and s.closed_at is null and w.status='active' and v.archived_at is null
     and s.business_date=private.crm_venue_today(w.venue_id) then s.business_date end
  into station,venue,account,business_date
  from private.workstation_sessions s
  join private.workstations w on w.id=s.workstation_id
  join public.venues v on v.id=w.venue_id
 where s.session_id=sid::uuid;
end $$;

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

-- Доступ к станции у u в заведении v: своя роль с workstation.access или опубликованная
-- смена рабочего дня d в роли с workstation.access. d = null — только своя роль (так
-- выбираются получатели уведомлений о гостях: им не важно, есть ли сегодня смена).
create function private.ws_has_access(u uuid,v uuid,d date) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select u is not null and v is not null and (
  -- Доступ даёт только действующему сотруднику заведения: уволенному ничего не дают ни
  -- должность, ни оставшаяся в графике смена.
  exists(select 1 from public.user_venue_roles uvr
   join public.role_permissions rp on rp.role_id=uvr.role_id and rp.granted
   join public.permissions p on p.id=rp.permission_id and p.code='workstation.access'
   where uvr.user_id=u and uvr.venue_id=v and uvr.status='active' and uvr.fired_at is null)
  or (d is not null and exists(select 1 from public.user_venue_roles m
    where m.user_id=u and m.venue_id=v and m.status='active' and m.fired_at is null)
   and exists(select 1 from private.ws_day_bounds(v,d)b
   join public.schedule_shifts s on s.user_id=u and s.venue_id=v and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
   join public.role_permissions rp on rp.role_id=s.role_id and rp.granted
   join public.permissions p on p.id=rp.permission_id and p.code='workstation.access')))
$$;

-- Само правило для одного кода; контекст станции (st, sv, sd) передаётся, чтобы
-- has_permission не искал сессию дважды.
create function private.ws_perm_in(u uuid,v uuid,code text,st uuid,sv uuid,sd date) returns boolean
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
begin
 if u is null or v is null or code is null then return false;end if;
 if st is null then return private.ws_own(u,v,code);end if;
 -- Недействующий вход станции (sd = null) — никаких прав.
 if sd is null or v is distinct from sv then return false;end if;
 return exists(select 1 from public.permissions p where p.code=ws_perm_in.code and p.station_only)
  and private.ws_has_access(u,v,sd);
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
declare c record;begin
 if u is null or v is null then return;end if;
 c:=private.ws_context();
 if c.station is null then
  return query
   select p.code from public.user_venue_roles uvr
    join public.role_permissions rp on rp.role_id=uvr.role_id and rp.granted
    join public.permissions p on p.id=rp.permission_id
   where uvr.user_id=u and uvr.venue_id=v and uvr.status='active';
  return;
 end if;
 if c.business_date is null or v<>c.venue or not private.ws_has_access(u,v,c.business_date) then return;end if;
 return query select p.code from public.permissions p where p.station_only;
end $$;

-- Для текстов отказа в обычной сессии: право из набора станции, и у человека есть доступ
-- к станции сегодня — «Только с рабочей станции заведения»; иначе — обычное «нет права».
create function private.ws_perm_raw(u uuid,v uuid,code text) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $$
 select u is not null and v is not null
  and exists(select 1 from public.permissions p where p.code=$3 and p.station_only)
  and private.ws_has_access(u,v,private.crm_venue_today(v))
$$;

revoke all on function private.ws_context() from public,anon,authenticated,service_role;
revoke all on function private.ws_day_bounds(uuid,date) from public,anon,authenticated,service_role;
revoke all on function private.ws_own(uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_has_access(uuid,uuid,date) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm_in(uuid,uuid,text,uuid,uuid,date) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm(uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on function private.ws_has(text) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm_set(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_perm_raw(uuid,uuid,text) from public,anon,authenticated,service_role;
-- На проде has_permission, get_active_venue_id/get_active_account_id и is_account_owner
-- принадлежат postgres (SECURITY DEFINER), а эти функции создаёт supabase_admin: без явного
-- права postgres не может их вызвать («permission denied for function ws_context»). Локально
-- владелец везде postgres, и строки ниже ничего не меняют.
grant execute on function private.ws_context() to postgres;
grant execute on function private.ws_has(text) to postgres;
grant execute on function private.ws_perm_set(uuid,uuid) to postgres;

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

-- Владелец аккаунта в сессии станции — не владелец: иначе проверки «только владелец»
-- (настройки и исключения гостей, чужие заметки, удаление заведений и ролей) открывались
-- бы со станции. Контекст станции ищется только для владельца — у остальных ответ false
-- без поиска сессии.
create or replace function public.is_account_owner(p_account_id uuid)
returns boolean language sql stable security definer set search_path=public,pg_catalog as $fn$
  select case
    when not exists (select 1 from public.accounts where id = p_account_id and owner_id = auth.uid()) then false
    else (private.ws_context()).station is null
  end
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

-- 5. Гости: уведомления (решение Павла 30.11.2026) — прежним получателям и тем, у кого
-- доступ к станции в заведении по своей роли (без учёта смены). В обычной сессии видны по
-- прежнему правилу (crm_guest_recipient_own — тело 292); в сессии станции — в её
-- заведении тем, у кого доступ сегодня. Web push для crm.guest.* выключен в 292
-- (pushed_at=now()), других каналов нет.
create function private.crm_guest_recipient_own(v uuid,u uuid) returns boolean
 language sql stable security definer set search_path='' as $fn$
 select u is not null and exists(select 1 from public.venues ve join public.accounts a on a.id=ve.account_id join auth.users au on au.id=u
  where ve.id=v and ve.archived_at is null and(au.banned_until is null or au.banned_until<=now())
   and(a.owner_id=u or exists(select 1 from public.user_venue_roles m join public.roles r on r.id=m.role_id join public.role_permissions rp on rp.role_id=r.id and rp.granted
    join public.permissions p on p.id=rp.permission_id and p.code='crm.view_guests'
    where m.user_id=u and m.venue_id=v and m.status='active' and m.fired_at is null and(r.venue_id=v or r.venue_id is null))))
$fn$;
revoke all on function private.crm_guest_recipient_own(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function private.crm_guest_recipient(v uuid,u uuid) returns boolean
 language sql stable security definer set search_path='' as $fn$
 select private.crm_guest_recipient_own(v,u)
  or (u is not null and exists(select 1 from public.venues ve join auth.users au on au.id=u
   where ve.id=v and ve.archived_at is null and(au.banned_until is null or au.banned_until<=now())
    and exists(select 1 from public.user_venue_roles m where m.user_id=u and m.venue_id=v and m.status='active' and m.fired_at is null))
   and private.ws_has_access(u,v,null))
$fn$;
revoke all on function private.crm_guest_recipient(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.crm_guest_notification_visible(p_venue uuid)
returns boolean language sql stable security definer set search_path='' as $fn$
 select case when c.station is null then private.crm_guest_recipient_own(p_venue,(select auth.uid()))
  else c.business_date is not null and p_venue=c.venue and private.ws_has_access((select auth.uid()),p_venue,c.business_date)
 end
 from private.ws_context() c
$fn$;

-- 6. «Зал» и гости: в обычной сессии с доступом к станции — «Только с рабочей станции заведения».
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

-- Проверку устройства делает правило прав (набор станции); функция остаётся ради вызовов
-- в «Зале» (437, 445).
create or replace function private.crm_hall_device_allowed(p_venue uuid) returns boolean
 language sql stable set search_path=public,pg_catalog as $fn$
 select true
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

-- Доступ к гостю из «Гостей» и «Резервов» (тело 444): в обычной сессии при доступе к станции —
-- тот же текст «Только с рабочей станции заведения».
create or replace function private.crm_guest_people_access(v uuid,details boolean) returns uuid language plpgsql stable set search_path='' as $fn$
declare a uuid:=public.get_active_account_id();off_station boolean;begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к гостям';end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then
  raise exception 'Заведение изменилось. Обновите страницу';
 end if;
 off_station:=(private.ws_context()).station is null;
 if not(public.has_permission('crm.view_guests') or public.has_permission('crm.view_reservations')) then
  raise exception '%',case when off_station and (private.ws_perm_raw(auth.uid(),v,'crm.view_guests') or private.ws_perm_raw(auth.uid(),v,'crm.view_reservations'))
   then 'Только с рабочей станции заведения' else 'Нет доступа к гостям' end;
 end if;
 if details and not public.has_permission('crm.view_guest_details') then
  raise exception '%',case when off_station and private.ws_perm_raw(auth.uid(),v,'crm.view_guest_details')
   then 'Только с рабочей станции заведения' else 'Нет права на подробности гостя' end;
 end if;
 return a;
end $fn$;
revoke all on function private.crm_guest_people_access(uuid,boolean) from public,anon,authenticated,service_role;

-- 6б. Проверки прав мимо has_permission. Эти функции смотрят владельца аккаунта или
-- role_permissions напрямую и служат допуском к действию — в сессии станции они отвечают
-- «нет» (там действует только набор станции, а он их не касается). Остальные функции с
-- owner_id / role_permissions — отбор получателей уведомлений, триггеры раздачи прав, или
-- допуск в них уже идёт через has_permission / is_account_owner; список — в отчёте ревью
-- (.superpowers/sdd/2026-11-30-workstation-v2/final-fix-report.md).

-- Найм, увольнение и возврат сотрудника, должности из анкеты (тело 261).
create or replace function private.candidate_venue_permission(u uuid,v uuid,p text) returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $fn$
 select (private.ws_context()).station is null
  and exists(select 1 from public.venues venue join public.accounts a on a.id=venue.account_id where venue.id=v and venue.archived_at is null and (a.owner_id=u or exists(
 select 1 from public.user_venue_roles m join public.role_permissions rp on rp.role_id=m.role_id join public.permissions perm on perm.id=rp.permission_id
 where m.user_id=u and m.venue_id=v and m.status='active' and m.fired_at is null and rp.granted and perm.code=p)))
$fn$;
revoke all on function private.candidate_venue_permission(uuid,uuid,text) from public,anon,authenticated,service_role;

-- Проведение и отмена списаний (тело 309).
create or replace function private.inventory_deduction_user_can_post(p_user uuid, p_venue uuid)
 returns boolean language sql stable security definer set search_path=public,pg_catalog as $fn$
  select p_user is not null and p_venue is not null and (private.ws_context()).station is null and exists (
    select 1
    from public.user_venue_roles uvr
    join public.venues ve on ve.id = uvr.venue_id and ve.archived_at is null
    join public.role_permissions rp on rp.role_id = uvr.role_id and rp.granted
    join public.permissions p on p.id = rp.permission_id
    where uvr.user_id = p_user
      and uvr.venue_id = p_venue
      and uvr.status = 'active'
      and p.code = 'inventory.post_deductions'
  )
$fn$;
revoke all on function private.inventory_deduction_user_can_post(uuid, uuid) from public, anon, authenticated, service_role;

-- Уведомления о расхождении кассы (тело 290): на станции не видны. Отбор получателей
-- (cash_control_finance_recipient) не меняется — его вызывает и проведение дня.
create or replace function public.cash_control_notification_visible(p_venue uuid) returns boolean
 language sql stable security definer set search_path='' as $fn$
 select (private.ws_context()).station is null and private.cash_control_finance_recipient(p_venue,auth.uid())
$fn$;
revoke all on function public.cash_control_notification_visible(uuid) from public,anon;
grant execute on function public.cash_control_notification_visible(uuid) to authenticated;

-- Аккаунт и заведение со станции не заводят — и мимо политик: complete_owner_onboarding
-- (SECURITY DEFINER) создаёт аккаунт и заведение без проверки прав.
create function private.ws_refuse_station_insert() returns trigger
 language plpgsql security definer set search_path=public,pg_catalog as $fn$
begin
 if (private.ws_context()).station is not null then raise exception 'Со станции это недоступно';end if;
 return new;
end $fn$;
revoke all on function private.ws_refuse_station_insert() from public,anon,authenticated,service_role;
create trigger accounts_refuse_station_insert before insert on public.accounts
 for each row execute function private.ws_refuse_station_insert();
create trigger venues_refuse_station_insert before insert on public.venues
 for each row execute function private.ws_refuse_station_insert();

-- 6а. Политики, где владелец проверялся прямым owner_id = auth.uid(), — через
-- is_account_owner, который в сессии станции отвечает false. Вне станции смысл тот же.
-- Пересоздаём целиком, а не replace() по тексту: на проде политики хранят uid(), локально
-- auth.uid(). Не трогаем: accounts_select (свой аккаунт видит и любой сотрудник),
-- accounts_update_owner (ещё и has_permission('org.manage_account') — на станции его нет),
-- storage avatars_* (owner_id там — автор файла, а не владелец аккаунта).
create function public.is_station_session() returns boolean
 language sql stable security definer set search_path=public,pg_catalog as $fn$
 select (private.ws_context()).station is not null
$fn$;
revoke all on function public.is_station_session() from public,anon;
grant execute on function public.is_station_session() to authenticated;

-- Новый аккаунт со станции не заводят.
create policy accounts_insert_not_station on public.accounts as restrictive for insert to authenticated
 with check (not (select public.is_station_session()));

-- Снимаем по факту, а не по известным именам: на проде политика могла называться иначе,
-- и пропущенная по имени оставила бы обход владельца. Ниже пересоздаём нужные.
-- Незнакомая политика — расхождение прода с миграциями: отказ до того, как что-то снято
-- (миграция идёт одной транзакцией), чтобы её разобрали руками, а не потеряли молча.
do $$declare p record;bad text;begin
 select string_agg(format('%s.%s (%s, %s)',tablename,policyname,cmd,permissive),', ' order by tablename,policyname) into bad
  from pg_policies where schemaname='public'
   and tablename in('integration_connections','integration_external_snapshots','integration_import_runs','external_entity_links','departments','roles')
   and (qual like '%owner_id%' or with_check like '%owner_id%')
   and policyname not in(
    'integration_connections_owner_select','integration_connections_owner_insert','integration_connections_owner_update',
    'integration_external_snapshots_owner_select','integration_external_snapshots_owner_insert','integration_external_snapshots_owner_update',
    'integration_import_runs_owner_select','integration_import_runs_owner_insert','integration_import_runs_owner_update',
    'external_entity_links_owner_select','external_entity_links_owner_insert','external_entity_links_owner_update',
    'departments_select_archived_owner','roles_select_archived_owner');
 if bad is not null then raise exception 'Незнакомая политика с прямой проверкой владельца, разберите до выкатки: %',bad;end if;
 for p in select tablename,policyname from pg_policies where schemaname='public'
   and tablename in('integration_connections','integration_external_snapshots','integration_import_runs','external_entity_links','departments','roles')
   and (qual like '%owner_id%' or with_check like '%owner_id%') loop
  execute format('drop policy %I on public.%I',p.policyname,p.tablename);
 end loop;
end $$;

do $$declare t text;begin
 foreach t in array array['integration_connections','integration_external_snapshots','integration_import_runs','external_entity_links'] loop
  execute format('drop policy if exists %I on public.%I',t||'_owner_select',t);
  execute format('drop policy if exists %I on public.%I',t||'_owner_insert',t);
  execute format('drop policy if exists %I on public.%I',t||'_owner_update',t);
  execute format('create policy %I on public.%I for select using (public.is_account_owner(account_id))',t||'_owner_select',t);
  execute format('create policy %I on public.%I for insert with check (public.is_account_owner(account_id))',t||'_owner_insert',t);
  execute format('create policy %I on public.%I for update using (public.is_account_owner(account_id))',t||'_owner_update',t);
 end loop;
end $$;

drop policy if exists departments_select_archived_owner on public.departments;
create policy departments_select_archived_owner on public.departments for select
 using (archived_at is not null and public.is_account_owner(public.venue_account_id(venue_id)));

drop policy if exists roles_select_archived_owner on public.roles;
create policy roles_select_archived_owner on public.roles for select
 using (archived_at is not null and venue_id is not null and public.is_account_owner(public.venue_account_id(venue_id)));

-- 6в. «Своё» из 454 (payroll.view_own «Видит свою зарплату», sales.view_own_upsells «Видит
-- свои допродажи») в набор станции не входит, поэтому на станции не действует. Допуски 454
-- payroll_read, payroll_own_employee_ids, sales_my_upsells идут через has_permission и на
-- станции отвечают «нет» без правки; candidate_create_role — через candidate_venue_permission
-- (раздел 6б). Мимо has_permission в 454 остаются два места, их закрываем здесь:
--   * seed_default_venue_roles_impl — заводит должности (с правами «своего») заведению без
--     должностей по вызову любого участника аккаунта (seed_default_venue_roles, 229);
--   * комментарий к зарплате (staff.payroll_comment): 454 проверяет право получателя на
--     вставке по правам роли, а на станции своя зарплата не видна — не виден и комментарий.

-- Тело — из 454, плюс отказ в сессии станции.
create or replace function public.seed_default_venue_roles_impl(p_venue_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $fn$
begin
  if (private.ws_context()).station is not null then
    raise exception 'Со станции это недоступно';
  end if;
  -- Как и presets: у заведения с должностями ничего не делаем. Иначе любой сотрудник
  -- через публичную seed_default_venue_roles вернул бы снятые с должностей права.
  if exists (select 1 from public.roles where venue_id = p_venue_id) then
    return;
  end if;
  perform public.seed_default_venue_roles_presets(p_venue_id);
  insert into public.role_permissions(role_id, permission_id, granted)
  select r.id, p.id, true
    from public.roles r
    cross join public.permissions p
   where r.venue_id = p_venue_id
     and p.code in ('payroll.view_own', 'sales.view_own_upsells')
  on conflict (role_id, permission_id) do update set granted = true;
end $fn$;
revoke all on function public.seed_default_venue_roles_impl(uuid) from public, anon, authenticated;
grant execute on function public.seed_default_venue_roles_impl(uuid) to service_role;

create policy payroll_comment_notification_select on public.notifications as restrictive for select to authenticated
 using (type <> 'staff.payroll_comment' or not (select public.is_station_session()));
create policy payroll_comment_notification_update on public.notifications as restrictive for update to authenticated
 using (type <> 'staff.payroll_comment' or not (select public.is_station_session()))
 with check (type <> 'staff.payroll_comment' or not (select public.is_station_session()));

-- 7. Право доступа — системной роли владельца (владелец может всё), остальным — нет.
-- После функций выше: триггер журнала role_permissions читает get_active_account_id.
insert into public.role_permissions(role_id,permission_id,granted)
select r.id,p.id,true from public.roles r cross join public.permissions p
 where r.code='owner' and p.code='workstation.access'
on conflict(role_id,permission_id) do update set granted=excluded.granted;

-- 8. Проверка: состав реестра и права. REVOKE/GRANT от не-владельца молча не меняют ничего.
do $$declare f text;begin
 if (select array_agg(code order by code) from public.permissions where station_only) is distinct from
   array['crm.cancel_reservation','crm.manage_guests','crm.manage_reservations','crm.view_guest_details',
         'crm.view_guests','crm.view_loyalty','crm.view_reservations'] then
  raise exception 'Набор станции не совпадает с дизайном';end if;
 if exists(select 1 from public.roles r where r.code='owner' and not exists(select 1 from public.role_permissions rp
   join public.permissions p on p.id=rp.permission_id and p.code='workstation.access' where rp.role_id=r.id and rp.granted)) then
  raise exception 'Право доступа к станции не выдано роли владельца';end if;
 foreach f in array array['private.ws_context()','private.ws_day_bounds(uuid,date)','private.ws_own(uuid,uuid,text)',
  'private.ws_has_access(uuid,uuid,date)','private.ws_perm_in(uuid,uuid,text,uuid,uuid,date)','private.ws_perm(uuid,uuid,text)',
  'private.ws_has(text)','private.ws_perm_set(uuid,uuid)','private.ws_perm_raw(uuid,uuid,text)','private.crm_hall_access(uuid,text)',
  'private.crm_hall_device_allowed(uuid)','private.crm_guest_access(uuid,text[])','private.crm_guest_recipient(uuid,uuid)',
  'private.crm_guest_recipient_own(uuid,uuid)','private.crm_guest_people_access(uuid,boolean)',
  'private.candidate_venue_permission(uuid,uuid,text)','private.inventory_deduction_user_can_post(uuid,uuid)',
  'private.ws_refuse_station_insert()','public.seed_default_venue_roles_impl(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Внутренняя функция станции доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['public.has_permission(text)','public.list_my_permissions()','public.has_venue_permission(uuid,text)',
  'public.is_account_owner(uuid)','public.get_active_venue_id()','public.get_active_account_id()','public.crm_guest_notification_visible(uuid)',
  'public.is_station_session()','public.cash_control_notification_visible(uuid)'] loop
  if not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию станции не применились: %',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.workstations','select') or has_table_privilege('authenticated','private.workstation_sessions','select')
  or has_table_privilege('anon','private.workstations','select') or has_table_privilege('anon','private.workstation_sessions','select') then
  raise exception 'Таблицы станций доступны снаружи';end if;
 if has_function_privilege('anon','public.is_station_session()','execute') then raise exception 'is_station_session доступна anon';end if;
 -- Ни одна политика public не проверяет владельца в обход is_account_owner, кроме оставленных
 -- выше. Отказ, а не предупреждение: такая политика открыла бы владельцу со станции всё, что
 -- она охраняет. Миграция применяется одной транзакцией (см. шапку) и откатится целиком.
 if exists(select 1 from pg_policies where schemaname='public' and (qual like '%owner_id%' or with_check like '%owner_id%')
   and policyname not in('accounts_select','accounts_update_owner','accounts_insert_owner')) then
  raise exception 'Осталась политика с прямой проверкой владельца: %',(select string_agg(policyname,', ') from pg_policies
   where schemaname='public' and (qual like '%owner_id%' or with_check like '%owner_id%') and policyname not in('accounts_select','accounts_update_owner','accounts_insert_owner'));
 end if;
end $$;
