-- Дополнительные номера сотрудника с комментарием о назначении («для звонков», «Telegram», «WhatsApp»).
-- Основной телефон остаётся в profiles.phone. Читают те, кому открыты данные сотрудников
-- (people.view_staff_details), пишет только RPC за people.edit_staff.
create table public.staff_extra_phones (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  phone text not null check (length(trim(phone)) between 5 and 32),
  label text not null default '' check (length(label) <= 100),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, id)
);
create index staff_extra_phones_user on public.staff_extra_phones (account_id, user_id, position);

alter table public.staff_extra_phones enable row level security;
create policy staff_extra_phones_select on public.staff_extra_phones for select to authenticated
  using (account_id = public.get_active_account_id() and public.has_permission('people.view_staff_details'));
revoke all on public.staff_extra_phones from public, anon, authenticated;
grant select on public.staff_extra_phones to authenticated;

-- Заменяет весь список номеров сотрудника одной командой.
create or replace function public.staff_set_extra_phones(p_user uuid, p_phones jsonb)
returns integer language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  acc uuid := public.get_active_account_id();
  item jsonb;
  n integer := 0;
  ph text;
  lb text;
begin
  if (select auth.uid()) is null or acc is null then raise exception 'Войдите в систему'; end if;
  if not public.has_permission('people.edit_staff') then raise exception 'Нет права редактировать сотрудников'; end if;
  if not exists (
    select 1 from public.user_venue_roles uvr join public.venues v on v.id = uvr.venue_id
    where uvr.user_id = p_user and v.account_id = acc
  ) then raise exception 'Сотрудник не найден'; end if;
  if p_phones is null or jsonb_typeof(p_phones) <> 'array' then raise exception 'Неверный список номеров'; end if;
  if jsonb_array_length(p_phones) > 10 then raise exception 'Не больше 10 дополнительных номеров'; end if;
  delete from public.staff_extra_phones where account_id = acc and user_id = p_user;
  for item in select * from jsonb_array_elements(p_phones) loop
    ph := trim(coalesce(item->>'phone', ''));
    lb := trim(coalesce(item->>'label', ''));
    if length(regexp_replace(ph, '[^0-9]', '', 'g')) < 5 then raise exception 'Номер телефона слишком короткий: %', ph; end if;
    if length(ph) > 32 then raise exception 'Номер телефона слишком длинный'; end if;
    if length(lb) > 100 then raise exception 'Комментарий не длиннее 100 символов'; end if;
    insert into public.staff_extra_phones (account_id, user_id, phone, label, position) values (acc, p_user, ph, lb, n);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.staff_set_extra_phones(uuid, jsonb) from public, anon;
grant execute on function public.staff_set_extra_phones(uuid, jsonb) to authenticated;

do $$ begin
  if not has_function_privilege('authenticated', 'public.staff_set_extra_phones(uuid,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.staff_set_extra_phones(uuid,jsonb)', 'execute')
     or has_table_privilege('authenticated', 'public.staff_extra_phones', 'insert') then
    raise exception 'Права на staff_extra_phones выданы неверно';
  end if;
end $$;
