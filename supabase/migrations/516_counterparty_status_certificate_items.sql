-- ============================================================
-- 516_counterparty_status_certificate_items.sql
-- 1. Контрагенты: статус работы (основной / работаем / запасной / не работаем).
--    Группы остаются как есть — на них завязаны правила разнесения.
-- 2. Сертификаты привязываются к позициям номенклатуры (ингредиент, блюдо,
--    полуфабрикат): один сертификат — несколько позиций. Текстовое поле
--    «На какой товар» остаётся как уточнение.
-- Тело counterparties_audit_trigger взято из 387 (последняя версия в main).
-- ============================================================

alter table public.counterparties
  add column status text not null default 'working';
alter table public.counterparties
  add constraint counterparties_status_check
  check (status in ('main', 'working', 'backup', 'paused'));
comment on column public.counterparties.status is
  'Статус работы: main — основной, working — работаем, backup — запасной, paused — не работаем.';

create or replace function public.counterparties_audit_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_payload jsonb;
  v_changes jsonb := '[]'::jsonb;
begin
  if public.get_active_account_id() is null then
    return case when TG_OP = 'DELETE' then OLD else NEW end;
  end if;

  if TG_OP = 'INSERT' then
    if NEW.deleted_at is not null then return NEW; end if;
    v_payload := jsonb_build_object(
      'name',       NEW.name,
      'legal_form', NEW.legal_form,
      'inn',        NEW.inn
    );
    perform public.log_audit('finance.counterparty.created', 'counterparty', NEW.id, v_payload);
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    v_payload := jsonb_build_object(
      'name',       OLD.name,
      'legal_form', OLD.legal_form,
      'inn',        OLD.inn
    );
    begin
      perform public.log_audit('finance.counterparty.deleted', 'counterparty', OLD.id, v_payload);
    exception
      when foreign_key_violation then
        -- accounts удаляется в этой же транзакции — audit_logs всё
        -- равно каскадно удалится, тихо пропускаем (зеркало venues).
        null;
    end;
    return OLD;
  end if;

  if TG_OP = 'UPDATE' then
    if OLD.deleted_at is null and NEW.deleted_at is not null then
      perform public.log_audit(
        'finance.counterparty.archived', 'counterparty', NEW.id,
        jsonb_build_object('name', NEW.name, 'inn', NEW.inn)
      );
      return NEW;
    end if;
    if OLD.deleted_at is not null and NEW.deleted_at is null then
      perform public.log_audit(
        'finance.counterparty.restored', 'counterparty', NEW.id,
        jsonb_build_object('name', NEW.name, 'inn', NEW.inn)
      );
      return NEW;
    end if;

    if OLD.name is distinct from NEW.name then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'name', 'old', OLD.name, 'new', NEW.name
      ));
    end if;
    if OLD.legal_form is distinct from NEW.legal_form then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'legal_form', 'old', OLD.legal_form, 'new', NEW.legal_form
      ));
    end if;
    if OLD.inn is distinct from NEW.inn then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'inn', 'old', OLD.inn, 'new', NEW.inn
      ));
    end if;
    if OLD.kpp is distinct from NEW.kpp then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'kpp', 'old', OLD.kpp, 'new', NEW.kpp
      ));
    end if;
    if OLD.ogrn is distinct from NEW.ogrn then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'ogrn', 'old', OLD.ogrn, 'new', NEW.ogrn
      ));
    end if;
    if OLD.contact_person is distinct from NEW.contact_person then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'contact_person', 'old', OLD.contact_person, 'new', NEW.contact_person
      ));
    end if;
    if OLD.phone is distinct from NEW.phone then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'phone', 'old', OLD.phone, 'new', NEW.phone
      ));
    end if;
    if OLD.email is distinct from NEW.email then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'email', 'old', OLD.email, 'new', NEW.email
      ));
    end if;
    if OLD.address is distinct from NEW.address then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'address', 'old', OLD.address, 'new', NEW.address
      ));
    end if;
    if OLD.description is distinct from NEW.description then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'description', 'old', OLD.description, 'new', NEW.description
      ));
    end if;
    if OLD.group_id is distinct from NEW.group_id then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'group_id', 'old', OLD.group_id, 'new', NEW.group_id
      ));
    end if;

    -- 387: поставщик, условия поставок, контакты.
    if OLD.is_supplier is distinct from NEW.is_supplier then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'is_supplier', 'old', OLD.is_supplier, 'new', NEW.is_supplier
      ));
    end if;
    if OLD.payment_delay_days is distinct from NEW.payment_delay_days then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'payment_delay_days', 'old', OLD.payment_delay_days::text, 'new', NEW.payment_delay_days::text
      ));
    end if;
    if OLD.min_order_amount is distinct from NEW.min_order_amount then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'min_order_amount', 'old', OLD.min_order_amount::text, 'new', NEW.min_order_amount::text
      ));
    end if;
    if OLD.order_weekdays is distinct from NEW.order_weekdays then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'order_weekdays',
        'old', public.weekday_names(OLD.order_weekdays),
        'new', public.weekday_names(NEW.order_weekdays)
      ));
    end if;
    if OLD.delivery_weekdays is distinct from NEW.delivery_weekdays then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'delivery_weekdays',
        'old', public.weekday_names(OLD.delivery_weekdays),
        'new', public.weekday_names(NEW.delivery_weekdays)
      ));
    end if;
    if OLD.contacts is distinct from NEW.contacts then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'contacts',
        'old', public.contacts_summary(OLD.contacts),
        'new', public.contacts_summary(NEW.contacts)
      ));
    end if;

    -- 516: статус работы с контрагентом.
    if OLD.status is distinct from NEW.status then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'status',
        'old', case OLD.status when 'main' then 'Основной' when 'working' then 'Работаем' when 'backup' then 'Запасной' when 'paused' then 'Не работаем' end,
        'new', case NEW.status when 'main' then 'Основной' when 'working' then 'Работаем' when 'backup' then 'Запасной' when 'paused' then 'Не работаем' end
      ));
    end if;

    if jsonb_array_length(v_changes) > 0 then
      v_payload := jsonb_build_object(
        'name',    NEW.name,
        'changes', v_changes
      );
      perform public.log_audit('finance.counterparty.updated', 'counterparty', NEW.id, v_payload);
    end if;
    return NEW;
  end if;

  return NEW;
end;
$function$;

create table public.counterparty_certificate_items (
  account_id     uuid not null references public.accounts(id) on delete cascade,
  certificate_id uuid not null,
  ingredient_id  uuid not null,
  created_at     timestamptz not null default now(),
  primary key (certificate_id, ingredient_id),
  constraint counterparty_certificate_items_certificate_fkey
    foreign key (account_id, certificate_id)
    references public.counterparty_certificates(account_id, id) on delete cascade,
  constraint counterparty_certificate_items_ingredient_fkey
    foreign key (account_id, ingredient_id)
    references public.ingredients(account_id, id) on delete cascade
);

comment on table public.counterparty_certificate_items is
  'Позиции номенклатуры, на которые выдан сертификат, декларация или лицензия.';

-- Композитные FK — композитные индексы (cascade delete).
create index counterparty_certificate_items_certificate_idx
  on public.counterparty_certificate_items (account_id, certificate_id);
create index counterparty_certificate_items_ingredient_idx
  on public.counterparty_certificate_items (account_id, ingredient_id);

alter table public.counterparty_certificate_items enable row level security;

create policy "counterparty_certificate_items_select"
  on public.counterparty_certificate_items for select
  to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and (select public.has_permission('finance.view_counterparties'))
  );
create policy "counterparty_certificate_items_insert"
  on public.counterparty_certificate_items for insert
  to authenticated
  with check (
    account_id = (select public.get_active_account_id())
    and (select public.has_permission('finance.manage_counterparties'))
  );
create policy "counterparty_certificate_items_delete"
  on public.counterparty_certificate_items for delete
  to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and (select public.has_permission('finance.manage_counterparties'))
  );

grant select, insert, delete on public.counterparty_certificate_items to authenticated;
revoke all on public.counterparty_certificate_items from anon;

do $$
begin
  if not has_table_privilege('authenticated', 'public.counterparty_certificate_items', 'SELECT') then
    raise exception 'Нет права чтения привязок сертификатов у authenticated: применяйте миграцию от владельца (supabase_admin)';
  end if;
  if has_table_privilege('anon', 'public.counterparty_certificate_items', 'SELECT') then
    raise exception 'Привязки сертификатов доступны анониму: применяйте миграцию от владельца (supabase_admin)';
  end if;
end
$$;
