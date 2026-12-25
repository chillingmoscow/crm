-- Позиции чека, которые не учитываются в оплате труда.
--
-- На мероприятии могут пробить фиктивные позиции. Гость их оплатил, поэтому
-- оборот смены, статистика и чаевые остаются прежними, а процент с продаж и
-- допродажи за них начислять нельзя. «Исправить показатели» не подходит: оно
-- меняет сам оборот. Удержание тоже: это штраф, и допродажи оно не исправляет.
--
-- Исключается позиция чека целиком — блюдо вместе с модификаторами. Сумма и
-- количество запоминаются в момент исключения, поэтому повторная загрузка
-- смены и пересчёт месяца их не теряют. Сумма — без сервисного сбора: его доля
-- берётся по чеку, как в обороте смены.

begin;

create table public.payroll_sales_exclusions (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null references public.accounts(id) on delete cascade,
 venue_id uuid not null references public.venues(id) on delete cascade,
 day_id uuid not null references public.sales_days(id) on delete cascade,
 business_date date not null,
 order_id bigint not null,
 -- Номер строки чека, с которой начинается позиция.
 line_no integer not null check (line_no > 0),
 title text not null,
 quantity numeric not null check (quantity > 0),
 amount numeric(14,2) not null check (amount >= 0),
 -- Какую базу процента уменьшает сумма; оборот уменьшается всегда.
 part text not null check (part in ('bar','hookah')),
 -- Состав для допродаж: [{product_id, kind, quantity}].
 items jsonb not null check (jsonb_typeof(items) = 'array'),
 reason text not null check (length(trim(reason)) between 3 and 1000),
 created_by uuid references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),
 restored_by uuid references public.profiles(id) on delete set null,
 restored_at timestamptz,
 unique (account_id, id)
);
create unique index payroll_sales_exclusions_live
 on public.payroll_sales_exclusions(venue_id, business_date, order_id, line_no) where restored_at is null;
create index payroll_sales_exclusions_day on public.payroll_sales_exclusions(day_id);
create index payroll_sales_exclusions_account on public.payroll_sales_exclusions(account_id, venue_id, business_date);
create index payroll_sales_exclusions_created_by on public.payroll_sales_exclusions(created_by);
create index payroll_sales_exclusions_restored_by on public.payroll_sales_exclusions(restored_by);

alter table public.payroll_sales_exclusions enable row level security;
revoke all on public.payroll_sales_exclusions from public, anon, authenticated, service_role;
grant select on public.payroll_sales_exclusions to authenticated, service_role;
create policy payroll_sales_exclusions_read on public.payroll_sales_exclusions for select to authenticated using (
 account_id = (select public.get_active_account_id())
 and venue_id = (select public.get_active_venue_id())
 and (select public.has_permission('sales.view_shifts')));

alter table public.sales_events drop constraint sales_events_kind_check;
alter table public.sales_events add constraint sales_events_kind_check
 check (kind in ('adjustment','sync','import','exclusion'));

-- Смена активного заведения для того, кому можно менять основание оплаты.
create function private.payroll_exclusion_day(p_day uuid) returns public.sales_days
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare d public.sales_days;
begin
 if auth.uid() is null or not public.has_permission('sales.view_shifts')
    or not public.has_permission('sales.adjust_shifts') or not public.has_permission('payroll.review') then
  raise exception 'Нет права исключать позиции из оплаты труда';
 end if;
 select * into d from public.sales_days
 where id = p_day and account_id = public.get_active_account_id() and venue_id = public.get_active_venue_id();
 if not found then raise exception 'Смена недоступна';end if;
 return d;
end $$;

-- Позиции чека: блюдо и следующие за ним модификаторы — одна позиция.
-- Чаевых, депозитов и парковки здесь нет: в базу процента они не входят.
create function private.payroll_check_positions(p_venue uuid, p_date date, p_order bigint)
returns table (line_no integer, title text, quantity numeric, amount numeric, modifiers jsonb, items jsonb)
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare job uuid;r record;s public.sales_settings;total numeric;share numeric := 0;
begin
 select * into s from public.sales_settings where venue_id = p_venue;
 if not found then raise exception 'Продажи не настроены';end if;
 job := private.sales_upsell_job_for(p_venue, p_date);
 if job is null then raise exception 'Чеки этой смены ещё не загружены. Обновите смену и повторите';end if;
 select x.order_data, x.detail_data, j.payload into r
 from public.sales_sync_receipts x join public.sales_sync_jobs j on j.id = x.job_id
 where x.job_id = job and x.order_id = p_order;
 if not found or r.detail_data is null then raise exception 'Чек № % не найден в этой смене', p_order;end if;
 if coalesce((r.order_data->>'returned')::boolean, false) or coalesce((r.order_data->>'deleted')::boolean, false)
    or coalesce((r.detail_data->>'returned')::boolean, false) or coalesce((r.detail_data->>'deleted')::boolean, false)
    or lower(coalesce(r.order_data->>'status', '')) in ('cancelled','canceled','returned','deleted','void','voided','refunded') then
  raise exception 'Чек № % отменён, в оплате труда его уже нет', p_order;
 end if;
 if r.order_data->>'payer_id' is not null and coalesce(r.payload->'staff_ids', '[]'::jsonb) @> jsonb_build_array((r.order_data->>'payer_id')::bigint) then
  raise exception 'Чек № % — чек сотрудника, в оплате труда его уже нет', p_order;
 end if;

 select sum((l->>'amount')::numeric) into total from jsonb_array_elements(r.detail_data->'lines') l
 where not s.tip_products ? (l->>'product_id') and not s.deposit_products ? (l->>'product_id')
  and not (l->>'product_id')::bigint = any(s.parking_product_ids);
 if total > 0 then share := least(1, greatest(0, coalesce((r.detail_data->>'service')::numeric, 0) / total));end if;

 return query
 with lines as (
  select n::integer as n, (l->>'product_id')::bigint as pid, l->>'kind' as kind,
   (l->>'quantity')::numeric as q, (l->>'amount')::numeric as a
  from jsonb_array_elements(r.detail_data->'lines') with ordinality t(l, n)
 ), grouped as (
  select l.*, max(case when l.kind is distinct from 'modifier' then l.n end) over (order by l.n) as head from lines l
 ), named as (
  select g.n, g.pid, g.kind, g.q, g.a, coalesce(g.head, g.n) as head,
   coalesce(i.name, 'Позиция ' || g.pid) as name
  from grouped g left join lateral (
   select x.name from public.ingredients x
   where x.account_id = s.account_id and x.external_id = g.pid::text
   order by (x.kind::text = g.kind) desc nulls last limit 1) i on true
  where not s.tip_products ? g.pid::text and not s.deposit_products ? g.pid::text
   and not g.pid = any(s.parking_product_ids)
 )
 select n.head, max(n.name) filter (where n.n = n.head), max(n.q) filter (where n.n = n.head),
  round(sum(n.a) * (1 - share), 2),
  coalesce(jsonb_agg(jsonb_build_object('title', n.name, 'quantity', n.q) order by n.n) filter (where n.n <> n.head), '[]'::jsonb),
  coalesce(jsonb_agg(jsonb_build_object('product_id', n.pid, 'kind', n.kind, 'quantity', n.q) order by n.n) filter (where n.a > 0 and n.q > 0), '[]'::jsonb)
 from named n group by n.head
 having max(n.q) filter (where n.n = n.head) > 0 and sum(n.a) >= 0
 order by n.head;
end $$;

-- После исключения или возврата день пересчитывается: сначала допродажи,
-- затем зарплата (её ещё раз поставит обработчик допродаж).
create function private.payroll_exclusion_requeue(p_venue uuid, p_date date) returns void
language plpgsql security definer set search_path = public, pg_catalog as $$
declare dep uuid;
begin
 for dep in
  select u.department_id from public.sales_upsell_departments u
  join public.departments d on d.id = u.department_id and d.venue_id = u.venue_id and d.archived_at is null
  join public.sales_settings q on q.venue_id = u.venue_id and q.account_id = u.account_id and q.enabled
  where u.venue_id = p_venue
 loop
  perform private.sales_request_upsell_day(dep, p_date, true);
 end loop;
 update public.payroll_source_days d
 set state = case when d.state = 'loading' then d.state else 'pending' end,
  error = case when d.state = 'loading' then d.error end,
  resync_requested = (d.state = 'loading')
 where d.venue_id = p_venue and d.business_date = p_date and d.state in ('complete','error','loading');
end $$;

create function private.payroll_exclusion_log(p_day public.sales_days, p_ids uuid[], p_restored boolean, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_catalog as $$
declare details jsonb;who text;
begin
 select jsonb_build_object('restored', p_restored, 'date', p_day.business_date,
  'orders', (select jsonb_agg(distinct x.order_id) from public.payroll_sales_exclusions x where x.id = any(p_ids)),
  'quantity', sum(e.quantity), 'amount', sum(e.amount),
  'items', (select jsonb_agg(jsonb_build_object('title', t.title, 'quantity', t.q) order by t.title)
   from (select x.title, sum(x.quantity) q from public.payroll_sales_exclusions x where x.id = any(p_ids) group by x.title) t))
 into details from public.payroll_sales_exclusions e where e.id = any(p_ids);
 select concat_ws(' ', first_name, last_name) into who from public.profiles where id = auth.uid();
 insert into public.sales_events(day_id, actor_id, actor_name, kind, changes, reason)
 values (p_day.id, auth.uid(), who, 'exclusion', jsonb_build_object('exclusion', details), coalesce(p_reason, ''));
 perform public.log_audit(case when p_restored then 'sales.payroll_exclusion.restored' else 'sales.payroll_exclusion.created' end,
  'sales_day', p_day.id, details || jsonb_build_object('reason', p_reason));
end $$;

create function public.payroll_exclusion_check(p_day uuid, p_order bigint) returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare d public.sales_days;
begin
 d := private.payroll_exclusion_day(p_day);
 return coalesce((select jsonb_agg(jsonb_build_object('line', p.line_no, 'title', p.title, 'quantity', p.quantity,
   'amount', p.amount, 'modifiers', p.modifiers,
   'excluded', exists (select 1 from public.payroll_sales_exclusions e where e.venue_id = d.venue_id
     and e.business_date = d.business_date and e.order_id = p_order and e.line_no = p.line_no and e.restored_at is null)) order by p.line_no)
  from private.payroll_check_positions(d.venue_id, d.business_date, p_order) p), '[]'::jsonb);
end $$;

create function public.payroll_exclusion_create(p_day uuid, p_order bigint, p_lines integer[], p_part text, p_reason text) returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare d public.sales_days;ids uuid[];wanted integer;
begin
 d := private.payroll_exclusion_day(p_day);
 perform 1 from public.sales_days where id = d.id for update;
 select count(distinct x) into wanted from unnest(p_lines) x;
 if coalesce(wanted, 0) = 0 or wanted > 200 then raise exception 'Выберите позиции чека';end if;
 if p_part is null or p_part not in ('bar','hookah') then raise exception 'Выберите, из чего вычесть сумму';end if;
 if p_reason is null or length(trim(p_reason)) not between 3 and 1000 then raise exception 'Укажите причину';end if;
 if exists (select 1 from public.payroll_sales_exclusions e where e.venue_id = d.venue_id and e.business_date = d.business_date
   and e.order_id = p_order and e.line_no = any(p_lines) and e.restored_at is null) then
  raise exception 'Часть позиций уже исключена. Откройте чек ещё раз';
 end if;
 with added as (
  insert into public.payroll_sales_exclusions(account_id, venue_id, day_id, business_date, order_id, line_no, title, quantity, amount, part, items, reason, created_by)
  select d.account_id, d.venue_id, d.id, d.business_date, p_order, p.line_no, p.title, p.quantity, p.amount, p_part, p.items, trim(p_reason), auth.uid()
  from private.payroll_check_positions(d.venue_id, d.business_date, p_order) p where p.line_no = any(p_lines)
  returning id
 ) select array_agg(id) into ids from added;
 if coalesce(cardinality(ids), 0) <> wanted then raise exception 'Чек изменился. Откройте его ещё раз';end if;
 perform private.payroll_exclusion_log(d, ids, false, trim(p_reason));
 perform private.payroll_exclusion_requeue(d.venue_id, d.business_date);
 return wanted;
end $$;

create function public.payroll_exclusion_restore(p_day uuid, p_ids uuid[]) returns integer
language plpgsql security definer set search_path = public, pg_catalog as $$
declare d public.sales_days;ids uuid[];
begin
 d := private.payroll_exclusion_day(p_day);
 with back as (
  update public.payroll_sales_exclusions set restored_at = now(), restored_by = auth.uid()
  where day_id = d.id and id = any(p_ids) and restored_at is null returning id
 ) select array_agg(id) into ids from back;
 if ids is null then raise exception 'Эти позиции уже возвращены';end if;
 perform private.payroll_exclusion_log(d, ids, true, null);
 perform private.payroll_exclusion_requeue(d.venue_id, d.business_date);
 return cardinality(ids);
end $$;

revoke all on function private.payroll_exclusion_day(uuid) from public, anon, authenticated;
revoke all on function private.payroll_check_positions(uuid, date, bigint) from public, anon, authenticated;
revoke all on function private.payroll_exclusion_requeue(uuid, date) from public, anon, authenticated;
revoke all on function private.payroll_exclusion_log(public.sales_days, uuid[], boolean, text) from public, anon, authenticated;
revoke all on function public.payroll_exclusion_check(uuid, bigint) from public, anon;
revoke all on function public.payroll_exclusion_create(uuid, bigint, integer[], text, text) from public, anon;
revoke all on function public.payroll_exclusion_restore(uuid, uuid[]) from public, anon;
grant execute on function public.payroll_exclusion_check(uuid, bigint) to authenticated;
grant execute on function public.payroll_exclusion_create(uuid, bigint, integer[], text, text) to authenticated;
grant execute on function public.payroll_exclusion_restore(uuid, uuid[]) to authenticated;

do $$
begin
 if has_function_privilege('anon', 'public.payroll_exclusion_check(uuid, bigint)', 'execute')
    or has_function_privilege('anon', 'public.payroll_exclusion_create(uuid, bigint, integer[], text, text)', 'execute')
    or has_function_privilege('anon', 'public.payroll_exclusion_restore(uuid, uuid[])', 'execute')
    or has_function_privilege('authenticated', 'private.payroll_check_positions(uuid, date, bigint)', 'execute')
    or has_function_privilege('authenticated', 'private.payroll_exclusion_requeue(uuid, date)', 'execute')
    or has_table_privilege('authenticated', 'public.payroll_sales_exclusions', 'insert')
    or not has_function_privilege('authenticated', 'public.payroll_exclusion_create(uuid, bigint, integer[], text, text)', 'execute') then
  raise exception 'Исключения из оплаты труда: права выданы неверно';
 end if;
end $$;

commit;
