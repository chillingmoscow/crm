-- Акты списания, приготовления и переработки: таблицы и права (заход I, задача 1).
-- Дизайн: docs/superpowers/specs/2026-12-19-stock-acts-design.md. Все записи — только через RPC
-- (следующие миграции), поэтому у пользователей на таблицах только SELECT.
--  * новые права stock.create_acts, stock.create_processing, stock.post_acts (модуль «Документы»);
--  * первые два входят в набор станции (permissions.station_only: было 12 кодов, станет 14).
begin;

-- 1. Права. Модуль inventory_documents: новые custom_manager/custom_admin получают их триггером 206.
insert into public.permissions (code, module, description) values
  ('stock.create_acts', 'inventory_documents', 'Оформлять списания и приготовления (свои акты до проведения)'),
  ('stock.create_processing', 'inventory_documents', 'Оформлять переработку и шаблоны переработки'),
  ('stock.post_acts', 'inventory_documents', 'Проводить акты списания, приготовления и переработки из Sheerly')
on conflict (code) do update set module = excluded.module, description = excluded.description;

update public.permissions set station_only = true where code in ('stock.create_acts', 'stock.create_processing');

-- 2. Таблицы.
create table public.stock_acts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  venue_id uuid not null,
  kind text not null check (kind in ('writeoff', 'cooking', 'processing')),
  status text not null default 'saved' check (status in
    ('saved', 'send_failed', 'send_unknown', 'pending', 'posting', 'posted', 'rejected', 'deleted')),
  business_date date not null,
  occurred_at timestamptz not null default now(),
  comment text,
  -- Автор; удалённый профиль не удаляет акт — автор становится «Удалённый сотрудник».
  created_by uuid references public.profiles(id) on delete set null,
  request_key uuid,
  posted_by uuid references public.profiles(id) on delete set null,
  posted_at timestamptz,
  rejected_by uuid references public.profiles(id) on delete set null,
  rejected_at timestamptz,
  reject_reason text,
  payer_pool text check (payer_pool in ('shared', 'department', 'personal', 'excluded')),
  payer_key uuid,
  payer_applied_at timestamptz,
  last_error text,
  revision integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, id),
  unique (venue_id, created_by, request_key),
  foreign key (account_id, venue_id) references public.venues(account_id, id) on delete cascade
);
create index stock_acts_venue_date on public.stock_acts (account_id, venue_id, business_date desc);
create index stock_acts_venue_status on public.stock_acts (account_id, venue_id, status);
create index stock_acts_created_by on public.stock_acts (created_by);
create index stock_acts_posted_by on public.stock_acts (posted_by) where posted_by is not null;
create index stock_acts_rejected_by on public.stock_acts (rejected_by) where rejected_by is not null;

create table public.stock_act_lines (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  act_id uuid not null,
  position integer not null,
  role text not null default 'out' check (role in ('out', 'in')),
  product_id uuid not null,
  product_name text not null,
  unit_name text,
  measure_unit_id integer,
  quantity numeric not null check (quantity > 0 and quantity <= 10000),
  reason_external_id bigint,
  my_fault boolean not null default false,
  store_external_id bigint,
  unique (account_id, id),
  foreign key (account_id, act_id) references public.stock_acts(account_id, id) on delete cascade,
  foreign key (account_id, product_id) references public.ingredients(account_id, id)
);
create index stock_act_lines_act on public.stock_act_lines (account_id, act_id, position);
create index stock_act_lines_product on public.stock_act_lines (account_id, product_id);

create table public.stock_act_photos (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  act_id uuid not null,
  line_id uuid,
  file_id uuid not null references public.account_files(id) on delete cascade,
  position integer not null default 0,
  foreign key (account_id, act_id) references public.stock_acts(account_id, id) on delete cascade,
  foreign key (account_id, line_id) references public.stock_act_lines(account_id, id) on delete cascade
);
create index stock_act_photos_act on public.stock_act_photos (account_id, act_id, position);
create index stock_act_photos_line on public.stock_act_photos (account_id, line_id) where line_id is not null;
create index stock_act_photos_file on public.stock_act_photos (file_id);

create table public.stock_act_qr_docs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  act_id uuid not null,
  store_external_id bigint not null,
  reason_external_id bigint,
  qr_external_id bigint,
  qr_number text,
  processed boolean not null default false,
  deleted boolean not null default false,
  synced_at timestamptz,
  unique (account_id, qr_external_id),
  foreign key (account_id, act_id) references public.stock_acts(account_id, id) on delete cascade
);
create index stock_act_qr_docs_act on public.stock_act_qr_docs (account_id, act_id);

create table public.stock_discard_reasons (
  account_id uuid not null,
  venue_id uuid not null,
  external_id bigint not null,
  title text not null,
  withdraw boolean not null default true,
  deleted boolean not null default false,
  hidden boolean not null default false,
  photo_required boolean not null default true,
  -- Объект причины из справочника Quick Resto целиком: уходит в акт как есть.
  raw jsonb not null default '{}'::jsonb,
  synced_at timestamptz not null default now(),
  primary key (venue_id, external_id),
  foreign key (account_id, venue_id) references public.venues(account_id, id) on delete cascade
);
create index stock_discard_reasons_account_venue on public.stock_discard_reasons (account_id, venue_id);

-- category_rules: [{"groupId": uuid, "storeExternalId": number}] — категория каталога → склад.
create table public.stock_store_rules (
  account_id uuid not null,
  venue_id uuid primary key,
  default_store_external_id bigint,
  category_rules jsonb not null default '[]'::jsonb check (jsonb_typeof(category_rules) = 'array'),
  foreign key (account_id, venue_id) references public.venues(account_id, id) on delete cascade
);
create index stock_store_rules_account_venue on public.stock_store_rules (account_id, venue_id);

comment on table public.stock_acts is
  'Акты списания, приготовления и переработки, созданные в Sheerly и отправленные в Quick Resto черновиками. Записи — только через RPC.';

-- 3. RLS: прямых INSERT/UPDATE/DELETE нет, читают через одну политику на таблицу.
alter table public.stock_acts enable row level security;
alter table public.stock_act_lines enable row level security;
alter table public.stock_act_photos enable row level security;
alter table public.stock_act_qr_docs enable row level security;
alter table public.stock_discard_reasons enable row level security;
alter table public.stock_store_rules enable row level security;

revoke all on public.stock_acts, public.stock_act_lines, public.stock_act_photos, public.stock_act_qr_docs,
  public.stock_discard_reasons, public.stock_store_rules from public, anon, authenticated, service_role;
grant select on public.stock_acts, public.stock_act_lines, public.stock_act_photos, public.stock_act_qr_docs,
  public.stock_discard_reasons, public.stock_store_rules to authenticated, service_role;
-- Серверный код (cron-синхронизация причин, чтение и запись актов вне RPC) пишет admin-клиентом.
grant insert, update, delete on public.stock_acts, public.stock_act_lines, public.stock_act_photos, public.stock_act_qr_docs,
  public.stock_discard_reasons, public.stock_store_rules to service_role;

create policy stock_acts_read on public.stock_acts for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and ((select public.has_permission('stock.post_acts')) or created_by = (select auth.uid()))
  );

-- Строки, фото и документы Quick Resto видны вместе с актом (подзапрос применяет политику акта).
create policy stock_act_lines_read on public.stock_act_lines for select to authenticated
  using (exists (select 1 from public.stock_acts a where a.account_id = stock_act_lines.account_id and a.id = stock_act_lines.act_id));
create policy stock_act_photos_read on public.stock_act_photos for select to authenticated
  using (exists (select 1 from public.stock_acts a where a.account_id = stock_act_photos.account_id and a.id = stock_act_photos.act_id));
create policy stock_act_qr_docs_read on public.stock_act_qr_docs for select to authenticated
  using (exists (select 1 from public.stock_acts a where a.account_id = stock_act_qr_docs.account_id and a.id = stock_act_qr_docs.act_id));

create policy stock_discard_reasons_read on public.stock_discard_reasons for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and ((select public.has_permission('stock.create_acts')) or (select public.has_permission('stock.post_acts')))
  );
create policy stock_store_rules_read on public.stock_store_rules for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and ((select public.has_permission('stock.create_acts')) or (select public.has_permission('stock.post_acts')))
  );

-- 4. Выдача по умолчанию (после таблиц и функций: триггер журнала role_permissions читает активный аккаунт).
-- Оформлять списания и приготовления — всем должностям.
insert into public.role_permissions (role_id, permission_id, granted)
select r.id, p.id, true from public.roles r cross join public.permissions p
 where p.code = 'stock.create_acts'
on conflict (role_id, permission_id) do update set granted = true where not public.role_permissions.granted;

-- Проводить акты и оформлять переработку — тем, у кого есть inventory.adjust_results.
insert into public.role_permissions (role_id, permission_id, granted)
select rp.role_id, n.id, true
  from public.role_permissions rp
  join public.permissions o on o.id = rp.permission_id and o.code = 'inventory.adjust_results'
  cross join public.permissions n
 where rp.granted and n.code in ('stock.post_acts', 'stock.create_processing')
on conflict (role_id, permission_id) do update set granted = true where not public.role_permissions.granted;

-- Новые должности (в том числе пресеты нового заведения) сразу получают право оформлять списания и
-- приготовления: «всем должностям» должно действовать и после этой миграции. Остальные два права
-- новым custom_manager/custom_admin даёт триггер 206 по модулю inventory_documents.
create or replace function private.roles_default_stock_create_acts() returns trigger
language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  insert into public.role_permissions (role_id, permission_id, granted)
  select new.id, p.id, true from public.permissions p where p.code = 'stock.create_acts'
  on conflict (role_id, permission_id) do nothing;
  return new;
end;
$$;
revoke all on function private.roles_default_stock_create_acts() from public, anon, authenticated, service_role;
create trigger roles_default_stock_create_acts
  after insert on public.roles
  for each row execute function private.roles_default_stock_create_acts();

-- 5. Проверка: набор станции и права. REVOKE/GRANT от не-владельца молча не меняют ничего.
do $$
declare t text;
begin
  if (select array_agg(code order by code) from public.permissions where station_only) is distinct from
     array['crm.cancel_reservation','crm.delete_reservations','crm.manage_guests','crm.manage_reservations',
           'crm.view_guest_details','crm.view_guests','crm.view_loyalty','crm.view_reservations',
           'kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review',
           'stock.create_acts','stock.create_processing'] then
    raise exception 'Набор станции не совпадает с дизайном';
  end if;
  if exists (select 1 from public.permissions where code = 'stock.post_acts' and station_only) then
    raise exception 'stock.post_acts не должен входить в набор станции';
  end if;
  if has_function_privilege('anon', 'private.roles_default_stock_create_acts()', 'execute')
     or has_function_privilege('authenticated', 'private.roles_default_stock_create_acts()', 'execute') then
    raise exception 'Триггерная функция выдачи прав доступна снаружи';
  end if;
  foreach t in array array['stock_acts','stock_act_lines','stock_act_photos','stock_act_qr_docs','stock_discard_reasons','stock_store_rules'] loop
    if has_table_privilege('authenticated', 'public.' || t, 'INSERT')
       or has_table_privilege('authenticated', 'public.' || t, 'UPDATE')
       or has_table_privilege('authenticated', 'public.' || t, 'DELETE')
       or has_table_privilege('anon', 'public.' || t, 'SELECT')
       or not has_table_privilege('authenticated', 'public.' || t, 'SELECT')
       or not has_table_privilege('service_role', 'public.' || t, 'INSERT')
       or not has_table_privilege('service_role', 'public.' || t, 'UPDATE')
       or not has_table_privilege('service_role', 'public.' || t, 'DELETE')
       or not has_table_privilege('service_role', 'public.' || t, 'SELECT') then
      raise exception 'Права на % не применились', t;
    end if;
  end loop;
end $$;

commit;
