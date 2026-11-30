-- История резерва в боковой панели «Резервов» — без права на общий журнал.
--
-- Команда резервов пишет каждое изменение в audit_logs (432: crm.reservation.<глагол>,
-- entity_type = 'reservation', entity_id = резерв): кто создал, перенёс, пересадил,
-- продлил, закрыл, отменил. Хостес видит эту историю в панели резерва, но
-- audit_logs_select пускал только с org.view_audit. Расширяем единственную permissive-
-- политику OR-веткой, как для кандидата (354) и акта инвентаризации (366): события
-- конкретного резерва (entity_id задан) читаются с crm.view_reservations — если сам
-- резерв виден пользователю (reservations_select: активное заведение и право). Без
-- exists право в одном заведении открыло бы журналы резервов всех заведений аккаунта.
-- Ограничивающая crm_reservation_audit_read (432) остаётся как была.

begin;

drop policy if exists "audit_logs_select" on public.audit_logs;
create policy "audit_logs_select"
  on public.audit_logs for select
  using (
    account_id = (select public.get_active_account_id())
    and (
      (select public.has_permission('org.view_audit'))
      or (
        entity_type = 'candidate'
        and entity_id is not null
        and action_code like 'candidate.%'
        and (select public.has_permission('people.manage_candidates'))
      )
      or (
        entity_type = 'inventory_document'
        and entity_id is not null
        and action_code like 'inventory.%'
        and (select public.has_permission('inventory.view_results'))
        -- Журнал виден ровно тем, кто видит сам акт: documents_select (RLS
        -- подзапроса) уже учитывает заведение, view_all_venues и
        -- проверяющего из другого заведения (195, 210).
        and exists (select 1 from public.documents d where d.id = audit_logs.entity_id)
      )
      or (
        entity_type = 'reservation'
        and entity_id is not null
        and action_code like 'crm.reservation.%'
        and (select public.has_permission('crm.view_reservations'))
        -- Резерв виден по reservations_select (RLS подзапроса): активное заведение.
        and exists (select 1 from public.reservations r where r.id = audit_logs.entity_id)
      )
    )
  );

do $$begin
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='audit_logs' and policyname='audit_logs_select'
   and qual like '%crm.reservation.%' and qual like '%inventory_document%' and qual like '%candidate%') then
  raise exception 'audit_logs_select не обновилась';
 end if;
end $$;

commit;
