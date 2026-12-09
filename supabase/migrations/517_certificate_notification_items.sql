-- ============================================================
-- 517_certificate_notification_items.sql
-- Напоминание об истекающем сертификате называет позиции номенклатуры
-- (связь из 516), а не только устаревший текст «На какой товар».
-- Тело функции взято из 388 (последняя версия в main); меняется только v_body.
-- ============================================================

create or replace function public.enqueue_counterparty_certificate_notifications()
returns integer
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_inserted integer := 0;
  v_count    integer;
  r          record;
  v_days     integer;
  v_kind     text;
  v_title    text;
  v_body     text;
  v_items    text;
  v_total    integer;
begin
  for r in
    -- «Сегодня» — в поясе аккаунта (как у повторяющихся платежей, 378):
    -- cron идёт в 00:05 по Москве, а это ещё вчера по UTC.
    with due as (
      select c.id,
             c.valid_until,
             t.today,
             (c.valid_until - t.today) as days_left
        from public.counterparty_certificates c
        join public.counterparties cp
          on cp.account_id = c.account_id and cp.id = c.counterparty_id
        cross join lateral (select private.finance_account_today(c.account_id) as today) t
       where c.valid_until is not null
         and cp.deleted_at is null
         and c.valid_until <= t.today + 30
         -- Давно истёкшие записи (внесли «для истории») рассылку не запускают.
         and c.valid_until >= t.today - 7
         and (
           c.notified_30_for is distinct from c.valid_until
           or (c.valid_until <= t.today + 7 and c.notified_7_for is distinct from c.valid_until)
         )
       for update of c skip locked
    )
    update public.counterparty_certificates c
       set notified_30_for = due.valid_until,
           notified_7_for  = case when due.days_left <= 7 then due.valid_until else c.notified_7_for end
      from due
     where c.id = due.id
    returning c.id, c.account_id, c.counterparty_id, c.kind, c.number, c.product, c.valid_until, due.today,
              (select name from public.counterparties x
                where x.account_id = c.account_id and x.id = c.counterparty_id) as counterparty_name
  loop
    v_days := r.valid_until - r.today;
    v_kind := case r.kind
      when 'conformity_certificate' then 'Сертификат соответствия'
      when 'conformity_declaration' then 'Декларация о соответствии'
      when 'alcohol_license'        then 'Лицензия на алкоголь'
      else 'Документ'
    end;
    v_title := case
      when v_days < 0 then 'Просрочен: '
      when v_days = 0 then 'Истекает сегодня: '
      else 'Истекает через ' || v_days || ' дн.: '
    end || lower(left(v_kind, 1)) || substr(v_kind, 2) || ', ' || r.counterparty_name;
    -- Позиции номенклатуры (516): первые три по алфавиту и «и ещё N».
    select count(*),
           string_agg(name, ', ' order by name) filter (where rn <= 3)
      into v_total, v_items
      from (
        select i.name, row_number() over (order by i.name) as rn
          from public.counterparty_certificate_items ci
          join public.ingredients i
            on i.account_id = ci.account_id and i.id = ci.ingredient_id
         where ci.account_id = r.account_id and ci.certificate_id = r.id
      ) q;
    if v_total > 3 then
      v_items := v_items || ' и ещё ' || (v_total - 3);
    end if;
    v_body := concat_ws(' · ',
      v_kind || coalesce(' № ' || r.number, ''),
      case when v_items is not null then 'на «' || v_items || '»'
           when r.product is not null then 'на «' || r.product || '»' end,
      'действует до ' || to_char(r.valid_until, 'DD.MM.YYYY')
    );

    insert into public.notifications
      (user_id, type, category, title, body, link, entity_type, entity_id, payload)
    select distinct uvr.user_id,
           'finance.certificate_expiring',
           'finance',
           v_title,
           v_body,
           '/finance/counterparties/' || r.counterparty_id || '?tab=documents',
           'counterparty_certificate',
           r.id,
           jsonb_build_object(
             'counterparty_id', r.counterparty_id,
             'valid_until', r.valid_until,
             'days_left', v_days
           )
      from public.user_venue_roles uvr
      join public.venues v on v.id = uvr.venue_id
      join public.role_permissions rp on rp.role_id = uvr.role_id and rp.granted
      join public.permissions p on p.id = rp.permission_id
     where v.account_id = r.account_id
       and v.archived_at is null
       and uvr.status = 'active'
       and p.code = 'finance.view_counterparties';
    get diagnostics v_count = row_count;
    v_inserted := v_inserted + v_count;
  end loop;

  return v_inserted;
end;
$$;

revoke all on function public.enqueue_counterparty_certificate_notifications() from public, anon, authenticated;
grant execute on function public.enqueue_counterparty_certificate_notifications() to service_role;

do $$
begin
  if has_function_privilege('anon', 'public.enqueue_counterparty_certificate_notifications()', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.enqueue_counterparty_certificate_notifications()', 'EXECUTE')
  then
    raise exception 'Права на рассылку напоминаний о сертификатах не сняты: применяйте миграцию от владельца (supabase_admin)';
  end if;
end
$$;
