-- Первый неполный месяц официальной части — пропорционально РАБОЧИМ дням
-- пятидневки по производственному календарю: так считает бухгалтерия
-- (оформление с 03.11.2026: 19 из 20 дней, а не 28 из 30 календарных).
-- Проведённые выплаты не пересчитываются.

-- Отличия от «пн–пт минус праздники ст. 112 ТК» задаются переносами по
-- постановлениям Правительства (2026 — № 1466, 2027 — № 1187). Новый год
-- календаря добавляется сюда новой миграцией после выхода постановления.
create or replace function private.ru_working_day(p_day date)
returns boolean language sql immutable set search_path = public, pg_catalog as $$
  select case
    when p_day = any (array['2027-02-20']::date[]) then true
    when p_day = any (array[
      '2026-01-09','2026-03-09','2026-05-11','2026-12-31',
      '2027-02-22','2027-05-03','2027-05-10','2027-06-14','2027-11-05','2027-12-31'
    ]::date[]) then false
    when to_char(p_day, 'MM-DD') = any (array[
      '01-01','01-02','01-03','01-04','01-05','01-06','01-07','01-08',
      '02-23','03-08','05-01','05-09','06-12','11-04'
    ]) then false
    else extract(isodow from p_day) < 6
  end
$$;

-- Тело — из 383; days_paid и days_in_month теперь рабочие дни.
create or replace function private.payroll_official_gross(p_employment uuid, p_month date)
returns table(kind text, gross numeric, days_paid integer, days_in_month integer)
language sql stable set search_path = public, pg_catalog as $$
  with m as (
    select date_trunc('month', p_month::timestamp)::date as first_day,
           (date_trunc('month', p_month::timestamp) + interval '1 month')::date as next_day
  ), e as (
    select oe.id, oe.starts_on, oe.ends_on, pe.active, m.first_day, m.next_day,
           (select s.gross from public.payroll_official_salaries s
             where s.employment_id = oe.id and s.valid_from <= m.first_day
             order by s.valid_from desc limit 1) as salary
    from public.payroll_official_employments oe
    join public.payroll_employees pe
      on pe.account_id = oe.account_id and pe.venue_id = oe.venue_id and pe.id = oe.employee_id
    cross join m
    where oe.id = p_employment
      and oe.archived_at is null
      and oe.starts_on < m.next_day
      and (oe.ends_on is null or oe.ends_on >= m.first_day)
  ), k as (
    select e.*,
           case
             when (e.ends_on is not null and e.ends_on < e.next_day) or (not e.active and e.ends_on is null) then 'final'
             when e.starts_on > e.first_day then 'first'
             else 'full'
           end as kind,
           d.total, d.worked
    from e
    cross join lateral (
      select count(*)::int as total,
             (count(*) filter (where g.day::date >= e.starts_on))::int as worked
      from generate_series(e.first_day::timestamp, (e.next_day - 1)::timestamp, interval '1 day') g(day)
      where private.ru_working_day(g.day::date)
    ) d
  )
  select k.kind,
         case k.kind
           when 'final' then null
           when 'first' then round(k.salary * k.worked / k.total, 2)
           else k.salary
         end,
         case k.kind
           when 'final' then null
           when 'first' then k.worked
           else k.total
         end,
         k.total
  from k
$$;
