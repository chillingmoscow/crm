-- Вид «По шаблонам» для сотрудников без права планирования (Павел, 29.11.2026).
--
-- Сотрудник видит опубликованный график команды через schedule_team_shifts()
-- (358), но без шаблона смены, а сами шаблоны таблица отдаёт только тем, кто
-- планирует или настраивает график. Поэтому вид «По шаблонам» был только у
-- управляющих.
--
-- 1. schedule_team_shifts() дополнительно отдаёт template_id (тип результата
--    меняется — функцию пересоздаём).
-- 2. schedule_team_templates() — действующие шаблоны заведения для сетки:
--    название, цвет, время по дням, подразделение. Без задач шаблона
--    (checklist_ids). Права на таблицу не расширяем (CLAUDE.md: «видеть ≠
--    планировать» — новые данные сотрудникам только узкими RPC).
--
-- Применять от supabase_admin, без `psql -1` (свои begin/commit).

begin;

drop function if exists public.schedule_team_shifts(timestamptz, timestamptz);
create function public.schedule_team_shifts(p_from timestamptz default null, p_to timestamptz default null)
returns table(
  id uuid, user_id uuid, casual_id uuid, casual_name text, casual_role_name text,
  role_id uuid, department_id uuid, title text, color text,
  starts_at timestamptz, ends_at timestamptz, version integer, updated_at timestamptz,
  template_id uuid
)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select s.id, s.user_id, s.payroll_employee_id, e.name, e.role_name,
         s.role_id, s.department_id, s.title, s.color,
         s.starts_at, s.ends_at, s.version, s.updated_at,
         s.template_id
    from public.schedule_shifts s
    left join public.payroll_employees e
      on e.venue_id = s.venue_id and e.id = s.payroll_employee_id
   where s.venue_id = public.get_active_venue_id()
     and s.published
     and (p_from is null or s.ends_at >= p_from)
     and (p_to is null or s.starts_at <= p_to)
     and exists (
       select 1 from public.user_venue_roles uvr
        where uvr.user_id = (select auth.uid())
          and uvr.venue_id = s.venue_id
          and uvr.status = 'active'
     )
   order by s.starts_at, s.id
$$;
revoke all on function public.schedule_team_shifts(timestamptz, timestamptz) from public, anon;
grant execute on function public.schedule_team_shifts(timestamptz, timestamptz) to authenticated;

create or replace function public.schedule_team_templates()
returns table(
  id uuid, venue_id uuid, name text, subtitle text, color text,
  start_time time, end_time time, variants jsonb,
  break_minutes integer, arrival_minutes integer,
  department_id uuid, role_id uuid, archived boolean, version integer, updated_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select t.id, t.venue_id, t.name, t.subtitle, t.color,
         t.start_time, t.end_time, t.variants,
         t.break_minutes, t.arrival_minutes,
         t.department_id, t.role_id, t.archived, t.version, t.updated_at
    from public.schedule_templates t
   where t.venue_id = public.get_active_venue_id()
     and not t.archived
     and exists (
       select 1 from public.user_venue_roles uvr
        where uvr.user_id = (select auth.uid())
          and uvr.venue_id = t.venue_id
          and uvr.status = 'active'
     )
   order by t.name, t.subtitle
$$;
revoke all on function public.schedule_team_templates() from public, anon;
grant execute on function public.schedule_team_templates() to authenticated;

do $$
begin
  if has_function_privilege('anon', 'public.schedule_team_shifts(timestamptz, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.schedule_team_templates()', 'execute')
     or not has_function_privilege('authenticated', 'public.schedule_team_shifts(timestamptz, timestamptz)', 'execute')
     or not has_function_privilege('authenticated', 'public.schedule_team_templates()', 'execute') then
    raise exception 'Права на функции общего графика выставлены неверно';
  end if;
end $$;

commit;
