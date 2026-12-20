begin;
-- Гости: полоса 11 фонового обработчика Quick Resto — даты регистрации клиентов и чеки
-- из накоплений (src/lib/guests/qr-stats.ts, данные и правила — в 467).
--
-- Порядок выката: сначала приложение (route.ts знает полосу 11), потом эта миграция.
-- Старый route.ts получил бы полосу 11 и отвечал 500 «Не удалось выбрать очередь» на
-- каждом двенадцатом тике (так было с 389/390).

-- 1. Ротация: 12 полос. Новая полоса — три места: модуль здесь, ограничение номера
-- полосы (389 забыла его — 390) и проверка в route.ts. Тело — из 389, меняется только
-- число полос.
alter table private.sales_worker_rotation drop constraint sales_worker_rotation_lane_check;
alter table private.sales_worker_rotation
  add constraint sales_worker_rotation_lane_check check (lane between 0 and 11);

create or replace function public.sales_next_worker_lane()
returns integer
language sql
security definer
set search_path = ''
as $$
  insert into private.sales_worker_rotation as rotation(id, lane)
  values (true, 0)
  on conflict (id) do update set lane = (rotation.lane + 1) % 12
  returning lane
$$;
revoke all on function public.sales_next_worker_lane() from public, anon, authenticated;
grant execute on function public.sales_next_worker_lane() to service_role;

-- 2. Состояние чтения накоплений: когда заведение последний раз выбрано полосой
-- (по очереди между заведениями) и когда закончилось последнее перечитывание
-- накоплений до конца списка. Раз в неделю обработчик перечитывает список целиком —
-- так находятся поздние отмены чеков (дочитывание идёт только по новым строкам).
alter table private.crm_guest_qr_accrual_reads add column picked_at timestamptz;
alter table private.crm_guest_qr_accrual_reads add column reread_at timestamptz;

-- 3. Следующее заведение для полосы: живое, с прочитанными гостями Quick Resto и
-- включённым обновлением гостей, без паузы Quick Resto у аккаунта (ответ 429 —
-- sales_settings.provider_retry_at). По очереди: дольше всех не выбранное — первым.
-- {"venueId","accountId","provider","timezone","dayStartHour","rereadAt"} или null.
-- rereadAt — последнее чтение накоплений до конца списка (полный проход или
-- перечитывание).
create function public.crm_guest_qr_next_venue() returns jsonb language plpgsql security definer set search_path='' as $$
declare r record;begin
 select s.venue_id,s.account_id,s.provider,ss.timezone,ss.day_start_hour,greatest(q.reread_at,q.full_read_at) reread into r
  from private.crm_guest_sources s
  join public.venues v on v.id=s.venue_id and v.account_id=s.account_id and v.archived_at is null
  join public.sales_settings ss on ss.account_id=s.account_id and ss.venue_id=s.venue_id
  join lateral(select p.config from private.crm_guest_rules p where p.venue_id=s.venue_id order by p.version desc limit 1) p on coalesce((p.config->>'autoRead')::boolean,false)
  left join private.crm_guest_qr_accrual_reads q on q.venue_id=s.venue_id
  where not exists(select 1 from public.sales_settings x where x.account_id=s.account_id and x.provider_retry_at>now())
  order by q.picked_at nulls first,s.venue_id limit 1;
 if r.venue_id is null then return null;end if;
 insert into private.crm_guest_qr_accrual_reads(venue_id,account_id,picked_at) values(r.venue_id,r.account_id,now())
  on conflict(venue_id) do update set picked_at=excluded.picked_at;
 return jsonb_build_object('venueId',r.venue_id,'accountId',r.account_id,'provider',r.provider,'timezone',r.timezone,'dayStartHour',r.day_start_hour,'rereadAt',r.reread);
end $$;
revoke all on function public.crm_guest_qr_next_venue() from public,anon,authenticated;
grant execute on function public.crm_guest_qr_next_venue() to service_role;

-- 4. Перечитывание накоплений до конца списка закончено: обработчик вызывает после
-- crm_guest_qr_accruals_save с пустой страницей и p_last в фазе дочитывания. Отметка
-- нужна только расписанию: не дошла — следующий проход снова читает список целиком.
create function public.crm_guest_qr_accrual_reread_done(p_venue uuid) returns void language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);begin
 update private.crm_guest_qr_accrual_reads set reread_at=now()
  where venue_id=p_venue and account_id=a and phase='incremental' and read_offset=0 and last_run_at>now()-interval '10 minutes';
 if not found then raise exception 'Перечитывание накоплений Quick Resto не закончено';end if;
end $$;
revoke all on function public.crm_guest_qr_accrual_reread_done(uuid) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_accrual_reread_done(uuid) to service_role;

-- 5. Проверка прав и ограничения: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$declare f text;begin
 foreach f in array array['public.sales_next_worker_lane()','public.crm_guest_qr_next_venue()','public.crm_guest_qr_accrual_reread_done(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then
   raise exception 'Права на функцию обработчика не применились: % (применяйте миграцию от владельца, supabase_admin)',f;
  end if;
 end loop;
 if (select pg_get_constraintdef(oid) from pg_constraint where conname='sales_worker_rotation_lane_check' and conrelid='private.sales_worker_rotation'::regclass) not like '%lane <= 11%' then
  raise exception 'Ограничение номера полосы обработчика не обновлено';
 end if;
end $$;
commit;
