-- Изменение цен: отдельный рост цен на алкоголь.
--
-- percent — средний рост чека по всему меню; на прогноз доли алкоголя он не
-- влияет. Если подняли в основном бар, доля алкоголя растёт: при неизменных
-- продажах доля × (1 + рост алкоголя) / (1 + рост чека). alcohol_percent —
-- необязательный рост цен на алкоголь; пусто — как весь чек (на долю не
-- влияет). Ноль допустим: бар не дорожал, а чек вырос — доля падает.
begin;

alter table public.sales_price_changes
  add column if not exists alcohol_percent numeric(5, 2)
    check (alcohol_percent is null or alcohol_percent between -50 and 100);

comment on column public.sales_price_changes.alcohol_percent is
  'Рост цен на алкоголь, %. null — как весь чек (percent).';

-- Тело — из 418 (последняя версия в main и открытых PR), плюс alcohol_percent.
create or replace function public.sales_price_change_save(p_input jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_catalog as $$
declare a uuid := public.get_active_account_id(); v uuid := public.get_active_venue_id(); u uuid := auth.uid();
  d date; p numeric; al numeric; n text := trim(coalesce(p_input->>'note', '')); result uuid;
begin
  if u is null or a is null or v is null then raise exception 'Войдите в аккаунт и выберите заведение'; end if;
  if not public.has_permission('sales.plan') then raise exception 'Нет доступа к планам продаж'; end if;
  begin
    d := (p_input->>'date')::date; p := round((p_input->>'percent')::numeric, 2);
    al := round(nullif(p_input->>'alcohol_percent', '')::numeric, 2);
  exception when others then raise exception 'Проверьте дату и процент';
  end;
  if d is null or p is null or p = 0 or p < -50 or p > 100 then raise exception 'Изменение цен — от −50 до 100%%, не ноль'; end if;
  if al is not null and (al < -50 or al > 100) then raise exception 'Рост цен на алкоголь — от −50 до 100%%'; end if;
  if length(n) > 300 then raise exception 'Комментарий — до 300 символов'; end if;
  insert into public.sales_price_changes (account_id, venue_id, effective_on, percent, alcohol_percent, note, created_by)
  values (a, v, d, p, al, n, u) returning id into result;
  insert into public.audit_logs (account_id, venue_id, user_id, action_code, entity_type, entity_id, details)
  values (a, v, u, 'sales.price_change.created', 'sales_price_change', result,
    jsonb_build_object('date', d, 'percent', p, 'alcohol_percent', al, 'note', n));
  return result;
end $$;

notify pgrst, 'reload schema';
commit;
