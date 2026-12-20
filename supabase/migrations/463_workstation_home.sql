-- Рабочая станция: главная администратора смены.
-- Дизайн — docs/superpowers/specs/2026-11-30-workstation-home-design.md,
-- план — docs/superpowers/plans/2026-11-30-workstation-home.md (Task 1).
--
-- Что меняется:
--   * набор станции (permissions.station_only) расширяется до 11 кодов: к 7 crm.* из 455
--     добавляются schedule.review (задачи: просмотр и приёмка), kb.view_pages и
--     kb.comment_pages (база знаний: чтение и комментарии) и новое право payroll.hand_out
--     «Отмечать выдачу зарплаты на руки». schedule.view_all (черновики, «Просмотр» графика)
--     в набор не входит;
--   * private.workstation_home — какие блоки главной станции включены и в каком порядке,
--     одна строка на заведение; читает и меняет только SQL ниже;
--   * payroll_payout_rows.handed_out_at / handed_out_by — отметка «отдал(а) на руки».
--     Только отметка: деньги, финансы, state и issued строки она не трогает;
--   * RPC главной станции: station_home_blocks / station_home_set (настройка блоков),
--     station_home_metrics, station_home_shift, station_home_payouts,
--     station_payout_hand_out (данные блоков). Данные блоков — только в сессии станции
--     (private.ws_home_venue) и только за рабочий день станции из private.ws_context(), а
--     не за календарную дату: после полуночи до начала дня это ещё вчерашний день.
--
-- Журнал: org.workstation.home_changed (через private.ws_audit),
-- payroll.payout_plan.handed_out и payroll.payout_plan.hand_out_cancelled
-- (entity_type payroll_payout_plan, entity_id — план, details {rowId, employeeId, name, amount}).
--
-- Применять на проде под supabase_admin (как 456): функции ниже зовут private-функции
-- станции, которыми владеет supabase_admin.
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 463_workstation_home.sql

-- 1. Набор станции и новое право. Право получают системная роль владельца и все должности с
-- доступом к станции (раздел 7): переключатель «Доступ к рабочей станции» выдаёт оба права.
insert into public.permissions(code,module,description)
values('payroll.hand_out','workstation','Отмечать выдачу зарплаты на руки')
on conflict(code) do update set module=excluded.module,description=excluded.description;

update public.permissions set station_only=true
 where code in('schedule.review','kb.view_pages','kb.comment_pages','payroll.hand_out');

-- 2. Настройка главной станции: список [{block, enabled}] в порядке показа.
create table private.workstation_home(
 venue_id uuid primary key references public.venues(id) on delete cascade,
 account_id uuid not null,
 blocks jsonb not null check(jsonb_typeof(blocks)='array'),
 updated_by uuid,
 updated_at timestamptz not null default now(),
 -- Тенантность по docs/CONVENTIONS.md: аккаунт строки — аккаунт её заведения.
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
alter table private.workstation_home enable row level security;
revoke all on private.workstation_home from public,anon,authenticated;

-- 3. Отметка «отдал(а) на руки».
alter table public.payroll_payout_rows
 add column handed_out_at timestamptz,
 add column handed_out_by uuid references auth.users(id) on delete set null;
comment on column public.payroll_payout_rows.handed_out_at is 'Когда отмечено «отдал(а) на руки» на рабочей станции; деньги и состояние строки не меняет';
comment on column public.payroll_payout_rows.handed_out_by is 'Кто отметил «отдал(а) на руки» на рабочей станции';
create index payroll_payout_rows_handed_out_by_idx on public.payroll_payout_rows(handed_out_by) where handed_out_by is not null;

-- 4. Заведение и рабочий день блоков главной: только действующая сессия станции и только у
-- того, у кого сегодня доступ к станции.
create function private.ws_home_venue(out venue uuid,out business_date date)
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;begin
 c:=private.ws_context();
 if c.station is null or c.business_date is null then
  raise exception 'Доступно только на рабочей станции';
 end if;
 if not private.ws_has_access((select auth.uid()),c.venue,c.business_date) then
  raise exception 'Нет доступа к рабочей станции';
 end if;
 venue:=c.venue;business_date:=c.business_date;
end $$;

-- Проверка и приведение списка блоков: массив объектов {block, enabled}, block — один из
-- пяти кодов, без повторов, enabled — boolean. Лишние ключи отбрасываются.
create function private.ws_home_blocks_check(p jsonb) returns jsonb
 language plpgsql immutable set search_path=public,pg_catalog as $$
declare codes text[]:=array['metrics','shift','reservations','tasks','payouts'];begin
 if jsonb_typeof(p) is distinct from 'array'
  or exists(select 1 from jsonb_array_elements(p)x
   where jsonb_typeof(x) is distinct from 'object'
      or jsonb_typeof(x->'block') is distinct from 'string'
      or not ((x->>'block')=any(codes))
      or jsonb_typeof(x->'enabled') is distinct from 'boolean')
  or (select count(distinct x->>'block') from jsonb_array_elements(p)x)<>jsonb_array_length(p) then
  raise exception 'Неверный список блоков главного экрана';
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('block',x->>'block','enabled',(x->'enabled')::boolean) order by n)
  from jsonb_array_elements(p) with ordinality t(x,n)),'[]'::jsonb);
end $$;

-- Строки выплат наличными рабочего дня d заведения v в утверждённых планах (p_row — одна).
create function private.ws_home_payouts(v uuid,d date,p_row uuid) returns jsonb
 language sql stable security definer set search_path=public,pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object(
   'rowId',r.id,'planId',r.plan_id,'employeeId',r.employee_id,'name',e.name,
   'amount',r.amount,'issued',r.issued,'state',r.state,
   'handedOutAt',r.handed_out_at,'handedOutByName',private.ws_person_name(r.handed_out_by),
   'avatarUrl',(select pf.avatar_url from public.profiles pf where pf.id=e.local_user_id))
  order by e.name,r.id),'[]'::jsonb)
 from public.payroll_payout_rows r
 join public.payroll_payout_plans pl on pl.account_id=r.account_id and pl.id=r.plan_id
 join public.payroll_employees e on e.account_id=r.account_id and e.venue_id=r.venue_id and e.id=r.employee_id
 left join public.payroll_payout_settings ps on ps.venue_id=r.venue_id and ps.account_id=r.account_id
 where r.venue_id=v and r.pay_date=d and pl.venue_id=v and pl.state='approved'
   and coalesce(ps.schedules->pl.schedule->>'method',case when pl.schedule='transfer' then 'transfer' else 'cash' end)='cash'
   and (p_row is null or r.id=p_row)
$$;

-- Показатели блока «Показатели дня»: оборот, чеки, чаевые, депозиты — остальное из строки
-- «Смен» продаж (кальян, бар, сервис, такси, парковка…) станции не отдаём.
create function private.ws_home_metric_fields(j jsonb) returns jsonb
 language sql immutable set search_path=public,pg_catalog as $$
 select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) from jsonb_each(coalesce(j,'{}'::jsonb)) e(k,v)
 where k in('turnover','checks','tips','deposits')
$$;

revoke all on function private.ws_home_venue() from public,anon,authenticated,service_role;
revoke all on function private.ws_home_blocks_check(jsonb) from public,anon,authenticated,service_role;
revoke all on function private.ws_home_payouts(uuid,date,uuid) from public,anon,authenticated,service_role;
revoke all on function private.ws_home_metric_fields(jsonb) from public,anon,authenticated,service_role;

-- 5. Настройка блоков.
-- Чтение: в сессии станции — заведение станции (p_venue не важен); вне станции — тому, кто
-- управляет станциями заведения. Отдаёт список как сохранён ([] — не настроено); порядок по
-- умолчанию и новые блоки дописывает приложение.
create function public.station_home_blocks(p_venue uuid default null) returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare v uuid;begin
 if (private.ws_context()).station is not null then
  v:=(private.ws_home_venue()).venue;
 else
  perform private.ws_require_manager(p_venue);
  v:=p_venue;
 end if;
 return coalesce((select h.blocks from private.workstation_home h where h.venue_id=v),'[]'::jsonb);
end $$;

-- Сохранение: только вне станции (на станции org.manage_venues не действует), журнал — только
-- если список изменился.
create function public.station_home_set(p_venue uuid,p_blocks jsonb) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare uid uuid;b jsonb;prev jsonb;a uuid;begin
 uid:=private.ws_require_manager(p_venue);
 b:=private.ws_home_blocks_check(p_blocks);
 select account_id into a from public.venues where id=p_venue;
 select h.blocks into prev from private.workstation_home h where h.venue_id=p_venue for update;
 if prev is not distinct from b then return b;end if;
 insert into private.workstation_home(venue_id,account_id,blocks,updated_by,updated_at)
  values(p_venue,a,b,uid,now())
 on conflict(venue_id) do update set blocks=excluded.blocks,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
 perform private.ws_audit(p_venue,uid,'org.workstation.home_changed',null,jsonb_build_object('blocks',b));
 return b;
end $$;

-- 6. Данные блоков.
-- Показатели дня: строки «Смен» продаж за рабочий день и тот же день неделей раньше. Узко:
-- статус и только поля блока (оборот, чеки, чаевые, депозиты) — посчитанные и исправленные.
create function public.station_home_metrics() returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;begin
 c:=private.ws_home_venue();
 return jsonb_build_object(
  'businessDate',c.business_date,
  'today',(select jsonb_build_object('status',s.status,'calculated',private.ws_home_metric_fields(s.calculated),
     'overrides',private.ws_home_metric_fields(s.overrides))
    from public.sales_days s where s.venue_id=c.venue and s.business_date=c.business_date),
  'lastWeek',(select jsonb_build_object('status',s.status,'calculated',private.ws_home_metric_fields(s.calculated),
     'overrides',private.ws_home_metric_fields(s.overrides))
    from public.sales_days s where s.venue_id=c.venue and s.business_date=c.business_date-7));
end $$;

-- Смена сейчас: опубликованные смены с назначенным сотрудником, начавшиеся в рабочий день
-- станции (как schedule_team_shifts), с отметкой прихода из табеля. Отметка — как у «Смены
-- сейчас» на главной приложения (src/lib/home/shift-now.ts): привязанная к смене, а если
-- сверка её со сменой не связала (приход задолго до смены, несколько подходящих смен), —
-- отметка того же рабочего дня того же сотрудника: по payroll_employee_id смены или по
-- карточке сотрудника Quick Resto, связанной с пользователем смены (local_user_id).
create function public.station_home_shift() returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;begin
 c:=private.ws_home_venue();
 return coalesce((select jsonb_agg(x.j order by x.starts_at,x.name,x.id) from(
  select s.id,s.starts_at,n.name,jsonb_build_object(
    'shiftId',s.id,'userId',s.user_id,'casualId',s.payroll_employee_id,'name',n.name,
    'avatarUrl',p.avatar_url,'role',coalesce(r.name,e.role_name),'gender',p.gender,
    'startsAt',s.starts_at,'endsAt',s.ends_at,
    'arrivedAt',(select min(a.starts_at) from public.payroll_attendance a
      where a.venue_id=s.venue_id and a.business_date between c.business_date-1 and c.business_date
        and a.status in('confirmed','deviation','open','unplanned')
        and (a.shift_id=s.id
         or (a.shift_id is null and a.business_date=c.business_date and a.employee_id is not null
          -- Несвязанная отметка — только та, что пересекается со сменой: при двух сменах в день
          -- приход на первую не засчитывается второй.
          and a.starts_at<s.ends_at and (a.ends_at is null or a.ends_at>s.starts_at)
          and (a.employee_id=s.payroll_employee_id
           or (s.user_id is not null and exists(select 1 from public.payroll_employees pe
                where pe.venue_id=a.venue_id and pe.id=a.employee_id and pe.local_user_id=s.user_id))))))) j
  from private.ws_day_bounds(c.venue,c.business_date) b
  join public.schedule_shifts s on s.venue_id=c.venue and s.published and s.starts_at>=b.lo and s.starts_at<b.hi
   -- Свободная смена (никто не назначен) — не «кто работает».
   and (s.user_id is not null or s.payroll_employee_id is not null)
  left join public.profiles p on p.id=s.user_id
  left join public.payroll_employees e on e.venue_id=s.venue_id and e.id=s.payroll_employee_id
  left join public.roles r on r.id=s.role_id
  cross join lateral(select coalesce(nullif(trim(coalesce(p.first_name,'')||' '||coalesce(p.last_name,'')),''),e.name) as name) n
 ) x),'[]'::jsonb);
end $$;

-- Выплаты сегодня: наличные рабочего дня в утверждённых планах, только суммы.
-- Проверка права: пока payroll.hand_out в наборе станции, у вошедшего с доступом оно есть
-- всегда; отказ сработает, если право уберут из набора.
create function public.station_home_payouts() returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare c record;begin
 c:=private.ws_home_venue();
 if not public.has_permission('payroll.hand_out') then
  raise exception 'Нет права отмечать выдачу зарплаты';
 end if;
 return private.ws_home_payouts(c.venue,c.business_date,null);
end $$;

-- Отметка «Выдал(а)» / её снятие. Повтор уже стоящего состояния — без изменений и журнала.
create function public.station_payout_hand_out(p_row uuid,p_done boolean) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare c record;uid uuid:=(select auth.uid());r record;begin
 c:=private.ws_home_venue();
 if not public.has_permission('payroll.hand_out') then
  raise exception 'Нет права отмечать выдачу зарплаты';
 end if;
 if p_row is null or p_done is null
  or private.ws_home_payouts(c.venue,c.business_date,p_row)='[]'::jsonb then
  raise exception 'Эта выплата не относится к сегодняшней смене';
 end if;
 select pr.id,pr.account_id,pr.venue_id,pr.plan_id,pr.employee_id,pr.issued,pr.state,pr.handed_out_at,e.name
  into r
  from public.payroll_payout_rows pr
  join public.payroll_employees e on e.account_id=pr.account_id and e.venue_id=pr.venue_id and e.id=pr.employee_id
  where pr.id=p_row for update of pr;
 if p_done and r.state='planned' then
  raise exception 'Эта выплата ещё не выдана';
 end if;
 if p_done and r.handed_out_at is null then
  update public.payroll_payout_rows set handed_out_at=now(),handed_out_by=uid where id=p_row;
 elsif not p_done and r.handed_out_at is not null then
  update public.payroll_payout_rows set handed_out_at=null,handed_out_by=null where id=p_row;
 else
  return private.ws_home_payouts(c.venue,c.business_date,p_row)->0;
 end if;
 insert into public.audit_logs(account_id,legal_entity_id,venue_id,user_id,action_code,entity_type,entity_id,details)
 select r.account_id,v.default_legal_entity_id,r.venue_id,uid,
   case when p_done then 'payroll.payout_plan.handed_out' else 'payroll.payout_plan.hand_out_cancelled' end,
   'payroll_payout_plan',r.plan_id,
   jsonb_build_object('rowId',r.id,'employeeId',r.employee_id,'name',r.name,'amount',r.issued)
 from public.venues v where v.id=r.venue_id;
 return private.ws_home_payouts(c.venue,c.business_date,p_row)->0;
end $$;

-- Функции работают от пользователя (auth.uid() и сессия станции); у anon и ключа сервиса их нет.
revoke all on function public.station_home_blocks(uuid) from public,anon,service_role;
revoke all on function public.station_home_set(uuid,jsonb) from public,anon,service_role;
revoke all on function public.station_home_metrics() from public,anon,service_role;
revoke all on function public.station_home_shift() from public,anon,service_role;
revoke all on function public.station_home_payouts() from public,anon,service_role;
revoke all on function public.station_payout_hand_out(uuid,boolean) from public,anon,service_role;
grant execute on function public.station_home_blocks(uuid),public.station_home_set(uuid,jsonb),
 public.station_home_metrics(),public.station_home_shift(),public.station_home_payouts(),
 public.station_payout_hand_out(uuid,boolean) to authenticated;

-- 7. Право выдачи на руки — системной роли владельца (после функций: триггер журнала
-- role_permissions читает get_active_account_id).
insert into public.role_permissions(role_id,permission_id,granted)
select r.id,p.id,true from public.roles r cross join public.permissions p
 where r.code='owner' and p.code='payroll.hand_out'
on conflict(role_id,permission_id) do update set granted=excluded.granted;
-- Переключатель «Доступ к рабочей станции» на странице прав выдаёт оба права разом:
-- ролям, у которых доступ уже включён, — и выдачу на руки, иначе переключатель
-- показал бы «свой набор · 1 из 2», а «Выдал(а)» у их сотрудников не работал бы.
insert into public.role_permissions(role_id,permission_id,granted)
select rp.role_id,h.id,true from public.role_permissions rp
 join public.permissions a on a.id=rp.permission_id and a.code='workstation.access'
 cross join public.permissions h
 where h.code='payroll.hand_out' and rp.granted
on conflict(role_id,permission_id) do update set granted=excluded.granted;

-- 8. Проверка: состав набора станции и права. REVOKE/GRANT от не-владельца молча не меняют ничего.
do $$declare f text;o name;begin
 -- Функции выше зовут private-функции станции из 455/456 с правами своего владельца (того,
 -- кто применяет миграцию). PL/pgSQL связывает вызовы поздно: применённая не тем пользователем
 -- миграция пройдёт, а каждый блок станции упадёт с «permission denied».
 select pg_get_userbyid(proowner) into o from pg_proc where oid='public.station_home_shift()'::regprocedure;
 foreach f in array array['private.ws_context()','private.ws_has_access(uuid,uuid,date)','private.ws_day_bounds(uuid,date)',
  'private.ws_require_manager(uuid)','private.ws_audit(uuid,uuid,text,uuid,jsonb)','private.ws_person_name(uuid)'] loop
  if not has_function_privilege(o,f,'execute') then
   raise exception 'Владелец функций главной станции (%) не может вызвать %: применяйте 463 под supabase_admin',o,f;end if;
 end loop;
 if (select array_agg(code order by code) from public.permissions where station_only) is distinct from
   array['crm.cancel_reservation','crm.manage_guests','crm.manage_reservations','crm.view_guest_details',
         'crm.view_guests','crm.view_loyalty','crm.view_reservations',
         'kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review'] then
  raise exception 'Набор станции не совпадает с дизайном';end if;
 if exists(select 1 from public.role_permissions rp join public.permissions a on a.id=rp.permission_id
   where a.code='workstation.access' and rp.granted and not exists(
    select 1 from public.role_permissions x join public.permissions h on h.id=x.permission_id
     where x.role_id=rp.role_id and h.code='payroll.hand_out' and x.granted)) then
  raise exception 'Роль с доступом к станции без права выдачи на руки';end if;
 foreach f in array array['private.ws_home_venue()','private.ws_home_blocks_check(jsonb)','private.ws_home_payouts(uuid,date,uuid)',
  'private.ws_home_metric_fields(jsonb)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'Внутренняя функция станции доступна снаружи: %',f;end if;
 end loop;
 foreach f in array array['public.station_home_blocks(uuid)','public.station_home_set(uuid,jsonb)','public.station_home_metrics()',
  'public.station_home_shift()','public.station_home_payouts()','public.station_payout_hand_out(uuid,boolean)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Функция главной станции: права не применились: %',f;end if;
 end loop;
 if has_table_privilege('authenticated','private.workstation_home','select') or has_table_privilege('anon','private.workstation_home','select') then
  raise exception 'Настройка главной станции доступна снаружи';end if;
end $$;
