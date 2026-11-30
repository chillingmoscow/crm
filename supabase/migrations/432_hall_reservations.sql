begin;
-- Столы заведения и брони для экрана «Зал».
-- Бронь хранит только факты (booked/seated/finished/cancelled/no_show + время прихода и
-- ухода); «скоро придут», «опаздывают» и прочее считаются при показе. Пересечение броней
-- на одном столе запрещает база — исключающим ограничением по каждому столу брони.
create extension if not exists btree_gist with schema extensions;

-- 1. Справочник столов. Зал стола — зал того же заведения (композитный ключ).
alter table public.venue_halls add constraint venue_halls_venue_id_id_key unique(venue_id,id);

create table public.venue_tables (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 venue_id uuid not null,
 hall_id uuid not null,
 code text not null check(length(trim(code)) between 1 and 8),
 name text not null check(length(trim(name)) between 1 and 60),
 min_guests integer not null default 1 check(min_guests between 1 and 60),
 max_guests integer not null check(max_guests>=min_guests and max_guests<=60),
 console text check(console in('ps4','ps5')),
 is_vip boolean not null default false,
 vip_hour_price numeric(12,2) check(vip_hour_price>=0),
 sort_order integer not null default 0,
 -- «Не используется сегодня»: рабочая дата, на которую стол закрыт.
 closed_on date,
 archived_at timestamptz,
 archived_by uuid references public.profiles(id) on delete set null,
 created_by uuid default auth.uid() references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(account_id,id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(venue_id,hall_id) references public.venue_halls(venue_id,id)
);
create unique index venue_tables_code on public.venue_tables(venue_id,lower(code)) where archived_at is null;
create index venue_tables_scope on public.venue_tables(account_id,venue_id,sort_order);
create index venue_tables_hall on public.venue_tables(venue_id,hall_id);
create index venue_tables_creator on public.venue_tables(created_by);
create index venue_tables_archiver on public.venue_tables(archived_by);

-- Кто архивировал — всегда текущий пользователь, не значение из запроса.
create function public.venue_tables_touch() returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
 if tg_op='UPDATE' then new.updated_at:=now();end if;
 if new.archived_at is null then new.archived_by:=null;
 elsif tg_op='INSERT' or old.archived_at is null then new.archived_by:=auth.uid();
 else new.archived_by:=old.archived_by;end if;
 return new;
end $$;
revoke all on function public.venue_tables_touch() from public,anon,authenticated,service_role;
create trigger venue_tables_touch before insert or update on public.venue_tables for each row execute function public.venue_tables_touch();

-- 2. Брони и их столы.
create table public.reservations (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 venue_id uuid not null,
 guest_id uuid,
 -- Рабочая дата по sales_settings (бронь на 01:00 — вечер предыдущего дня).
 business_date date not null,
 starts_at timestamptz not null,
 duration_min integer not null check(duration_min between 30 and 900),
 party_size integer not null check(party_size between 1 and 60),
 state text not null default 'booked' check(state in('booked','seated','finished','cancelled','no_show')),
 confirmed boolean not null default true,
 arrived_at timestamptz,
 finished_at timestamptz,
 late_min integer check(late_min>=0),
 channel text not null check(channel in('call','telegram','whatsapp','instagram','walk_in')),
 wishes text check(length(wishes)<=2000),
 wants jsonb not null default '{}' check(jsonb_typeof(wants)='object'),
 cars text[] not null default '{}',
 hookah jsonb check(jsonb_typeof(hookah)='object'),
 rules_ack boolean not null default false,
 deposit jsonb check(jsonb_typeof(deposit)='object'),
 -- Отменённая через «Отменить» сразу после создания: не бронь, в статистику не идёт.
 voided boolean not null default false,
 revision integer not null default 1 check(revision>0),
 created_by uuid references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(account_id,id),
 check(state not in('seated','finished') or arrived_at is not null),
 check(state<>'finished' or finished_at is not null),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,guest_id) references private.crm_guests(account_id,id) on delete set null(guest_id)
);
-- Экран «Зал» читает брони дня заведения на каждом обновлении.
create index reservations_day on public.reservations(account_id,venue_id,business_date);
create index reservations_guest on public.reservations(account_id,guest_id);
create index reservations_creator on public.reservations(created_by);
-- «Гости ещё сидят» (crm_hall_open_seats) — сидящие брони заведения любой давности.
create index reservations_seated on public.reservations(account_id,venue_id) where state='seated' and not voided;

-- Период занятости стола: booked — [начало, конец); seated — [пришли, конец);
-- finished — укорочен до ухода. active=false у отменённых, неявок и voided.
-- Пересадка сидящих: строка прежнего стола закрывается в момент пересадки
-- (released_at, период [пришли, пересадка) — история, стол с этого момента
-- свободен), новый стол получает строку с since = момент пересадки. Текущие
-- столы брони — строки с released_at is null; период открытой строки считается
-- по брони и since (crm_hall_table_bounds), закрытой — не меняется.
create table public.reservation_tables (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null,
 reservation_id uuid not null,
 table_id uuid not null,
 period tstzrange not null,
 active boolean not null default true,
 since timestamptz,
 released_at timestamptz,
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade,
 foreign key(account_id,table_id) references public.venue_tables(account_id,id),
 constraint reservation_tables_no_overlap exclude using gist(table_id with =,period with &&) where(active)
);
create unique index reservation_tables_open on public.reservation_tables(reservation_id,table_id) where released_at is null;
create index reservation_tables_reservation on public.reservation_tables(account_id,reservation_id);
create index reservation_tables_table on public.reservation_tables(account_id,table_id);
-- Удаление заведения навсегда. Брони — история гостей сети (визиты, опоздания, неявки):
-- заведение, где уже были гости или прошли брони, навсегда не удаляется — остаётся в
-- архиве (решение Павла 29.11.2026). Без истории удаляются только будущие брони «ждём» и
-- отменённые созданием (voided). Они уходят первыми, до каскада по столам: строки столов
-- брони держат стол, и порядок каскадов иначе упирается в эту ссылку.
create function public.venues_purge_reservations() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare today date:=coalesce(private.crm_venue_today(old.id),current_date);n integer;begin
 -- Аккаунт удаляется целиком (каскад от accounts): его строки уже нет — история уходит с ним.
 if not exists(select 1 from public.accounts where id=old.account_id) then
  delete from public.reservations where account_id=old.account_id and venue_id=old.id;return old;
 end if;
 select count(*) into n from public.reservations r where r.account_id=old.account_id and r.venue_id=old.id and not r.voided
  and(r.state<>'booked' or r.business_date<today);
 if n>0 then raise exception 'Удалить заведение навсегда нельзя: в нём есть история броней (%). Оставьте его в архиве',n;end if;
 delete from public.reservations where account_id=old.account_id and venue_id=old.id;
 return old;
end $$;
revoke all on function public.venues_purge_reservations() from public,anon,authenticated,service_role;
create trigger venues_purge_reservations before delete on public.venues for each row execute function public.venues_purge_reservations();

-- Стол с гостями и бронями не убирают из зала молча: в архив — нельзя, пока за ним
-- сидят или на него есть брони с сегодняшнего рабочего дня; «Не используется сегодня» —
-- пока сидят или есть брони на этот день. Хостес сначала пересаживает гостей.
-- SECURITY DEFINER: брони видны только в активном заведении, а карточку правят из любого.
create function public.venue_tables_guard_bookings() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare today date:=private.crm_venue_today(new.venue_id);archiving boolean:=old.archived_at is null and new.archived_at is not null;
 closing boolean:=new.closed_on is not null and new.closed_on is distinct from old.closed_on;n integer;begin
 if not(archiving or closing) then return new;end if;
 if (archiving or new.closed_on=today) and exists(select 1 from public.reservation_tables x join public.reservations r on r.id=x.reservation_id
   where x.table_id=new.id and x.active and x.released_at is null and r.state='seated' and not r.voided) then
  raise exception 'За столом % сидят гости — сначала закройте стол в «Зале» или пересадите их',new.code;
 end if;
 select count(distinct r.id) into n from public.reservation_tables x join public.reservations r on r.id=x.reservation_id
  where x.table_id=new.id and x.active and x.released_at is null and r.state='booked' and not r.voided
   and case when archiving then r.business_date>=today else r.business_date=new.closed_on end;
 if n>0 then raise exception 'На стол % есть брони (%) — сначала пересадите их за другой стол',new.code,n;end if;
 return new;
end $$;
revoke all on function public.venue_tables_guard_bookings() from public,anon,authenticated,service_role;
create trigger venue_tables_guard_bookings before update of archived_at,closed_on on public.venue_tables for each row execute function public.venue_tables_guard_bookings();

-- Идемпотентность команды и материал для «Отменить» (последнее действие автора).
create table private.crm_reservation_requests (
 id uuid primary key,
 seq bigint generated always as identity,
 account_id uuid not null,
 venue_id uuid not null,
 actor_id uuid references public.profiles(id) on delete set null,
 action text not null,
 reservation_id uuid,
 input_hash text not null,
 result jsonb not null,
 before_state jsonb,
 reverted_at timestamptz,
 created_at timestamptz not null default now(),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade,
 foreign key(account_id,reservation_id) references public.reservations(account_id,id) on delete cascade
);
create index crm_reservation_requests_reservation on private.crm_reservation_requests(account_id,reservation_id,seq desc);
create index crm_reservation_requests_scope on private.crm_reservation_requests(account_id,venue_id);
create index crm_reservation_requests_actor on private.crm_reservation_requests(actor_id);
alter table private.crm_reservation_requests enable row level security;
revoke all on private.crm_reservation_requests from public,anon,authenticated,service_role;
revoke all on sequence private.crm_reservation_requests_seq_seq from public,anon,authenticated,service_role;

-- Право в данном заведении — как has_permission, но для заведения из строки, а не для
-- активного: карточку любого заведения, которым человек управляет, можно править, не
-- переключая активное. Владелец аккаунта — во всех его заведениях. Архивное заведение
-- не правит никто (как раньше: активное заведение архивным не бывает) — сначала
-- восстановить. SECURITY DEFINER: политики user_venue_roles и venues иначе смотрят друг в друга.
create function public.has_venue_permission(p_venue_id uuid,p_permission_code text) returns boolean language sql stable security definer set search_path=public,pg_catalog as $$
 select (select auth.uid()) is not null and exists(select 1 from public.venues v where v.id=p_venue_id and v.archived_at is null and(
  exists(select 1 from public.accounts ac where ac.id=v.account_id and ac.owner_id=(select auth.uid()))
  or exists(select 1 from public.user_venue_roles uvr join public.role_permissions rp on rp.role_id=uvr.role_id join public.permissions p on p.id=rp.permission_id
   where uvr.user_id=(select auth.uid()) and uvr.venue_id=p_venue_id and uvr.status='active' and p.code=p_permission_code and rp.granted)))
$$;
-- authenticated — для политик столов и залов (политика вызывает функцию от имени пользователя).
revoke all on function public.has_venue_permission(uuid,text) from public,anon,service_role;
grant execute on function public.has_venue_permission(uuid,text) to authenticated;

-- 3. RLS. Столы правятся из карточки заведения прямыми запросами (org.manage_venues в
-- этом заведении); читают их и хостес «Зала». Брони и их столы — только чтение, запись —
-- через команду.
alter table public.venue_tables enable row level security;
alter table public.reservations enable row level security;
alter table public.reservation_tables enable row level security;
revoke all on public.venue_tables,public.reservations,public.reservation_tables from public,anon,authenticated;
grant select,delete on public.venue_tables to authenticated;
grant insert(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order,closed_on) on public.venue_tables to authenticated;
grant update(hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order,closed_on,archived_at,archived_by) on public.venue_tables to authenticated;
-- Номера машин брони — подробности гостя: crm_hall_day отдаёт их только с правом на
-- подробности, поэтому колонку cars прямым запросом и живым каналом (realtime отдаёт
-- только колонки, доступные подписчику) не читает никто.
grant select(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,confirmed,arrived_at,finished_at,late_min,
 channel,wishes,wants,hookah,rules_ack,deposit,voided,revision,created_by,created_at,updated_at) on public.reservations to authenticated;
grant select on public.reservation_tables to authenticated;
grant all on public.venue_tables,public.reservations,public.reservation_tables to service_role;

create policy venue_tables_select on public.venue_tables for select to authenticated using(
 account_id=(select public.get_active_account_id())
 and((venue_id=(select public.get_active_venue_id()) and(select public.has_permission('crm.view_reservations')))
  or public.has_venue_permission(venue_id,'org.manage_venues')));
create policy venue_tables_insert on public.venue_tables for insert to authenticated with check(
 account_id=(select public.get_active_account_id()) and public.has_venue_permission(venue_id,'org.manage_venues'));
create policy venue_tables_update on public.venue_tables for update to authenticated using(
 account_id=(select public.get_active_account_id()) and public.has_venue_permission(venue_id,'org.manage_venues'))
 with check(account_id=(select public.get_active_account_id()) and public.has_venue_permission(venue_id,'org.manage_venues'));
-- Удалить можно только стол из архива (сначала архив — потом удаление, как в карточке заведения).
create policy venue_tables_delete on public.venue_tables for delete to authenticated using(
 account_id=(select public.get_active_account_id()) and public.has_venue_permission(venue_id,'org.manage_venues') and archived_at is not null);
-- Залы заведения: правка — по тому же праву, что и столы (раньше — по коду системной роли
-- owner/manager/admin, а с 138 системная роль одна, и управляющий с правом на заведения
-- зал завести не мог). Видят залы участники заведения и те, кто им управляет.
-- Только authenticated (раньше — public): anon с правом SELECT на таблицу иначе
-- вычислял бы has_venue_permission без права EXECUTE.
alter policy venue_halls_select on public.venue_halls to authenticated using(
 exists(select 1 from public.user_venue_roles uvr where uvr.venue_id=venue_halls.venue_id and uvr.user_id=(select auth.uid()) and uvr.status='active')
 or public.has_venue_permission(venue_id,'org.manage_venues'));
alter policy venue_halls_insert on public.venue_halls to authenticated with check(public.has_venue_permission(venue_id,'org.manage_venues'));
alter policy venue_halls_update on public.venue_halls to authenticated using(public.has_venue_permission(venue_id,'org.manage_venues'))
 with check(public.has_venue_permission(venue_id,'org.manage_venues'));
alter policy venue_halls_delete on public.venue_halls to authenticated using(public.has_venue_permission(venue_id,'org.manage_venues'));
create policy reservations_select on public.reservations for select to authenticated using(
 account_id=(select public.get_active_account_id()) and venue_id=(select public.get_active_venue_id())
 and(select public.has_permission('crm.view_reservations')));
create policy reservation_tables_select on public.reservation_tables for select to authenticated using(
 account_id=(select public.get_active_account_id()) and(select public.has_permission('crm.view_reservations'))
 and exists(select 1 from public.reservations r where r.id=reservation_tables.reservation_id and r.venue_id=(select public.get_active_venue_id())));
-- Журнал броней — заведения и права «Зала» (как журнал гостей).
create policy crm_reservation_audit_read on public.audit_logs as restrictive for select to authenticated using(
 action_code not like 'crm.reservation.%'
 or(account_id=(select public.get_active_account_id()) and venue_id=(select public.get_active_venue_id()) and(select public.has_permission('crm.view_reservations'))));

-- 4. Внутренние функции.
-- Точка проверки рабочей станции. Сейчас пропускает всех; содержимое заменит дизайн
-- рабочей станции (docs/superpowers/specs/2026-11-28-workstation-design.md).
-- Заведение — то, чьей станцией должно быть устройство. Вызывается после проверки права:
-- без права — «нет права», с правом вне станции — «только с рабочей станции».
create function private.crm_hall_device_allowed(p_venue uuid) returns boolean language sql stable set search_path=public,pg_catalog as $$
 select true
$$;
revoke all on function private.crm_hall_device_allowed(uuid) from public,anon,authenticated,service_role;

-- Доступ к залу: пользователь, активное заведение аккаунта и право.
create function private.crm_hall_access(v uuid,code text) returns uuid language plpgsql stable set search_path=public,pg_catalog as $$
declare a uuid:=public.get_active_account_id();begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к залу';end if;
 if v is distinct from public.get_active_venue_id() or not exists(select 1 from public.venues where id=v and account_id=a and archived_at is null) then raise exception 'Заведение изменилось или недоступно';end if;
 if not public.has_permission(code) then
  raise exception '%',case code when 'crm.cancel_reservation' then 'Нет права отменять брони' when 'crm.manage_reservations' then 'Нет права менять брони' else 'Нет доступа к залу' end;
 end if;
 return a;
end $$;
revoke all on function private.crm_hall_access(uuid,text) from public,anon,authenticated,service_role;

-- Пояс, начало рабочего дня и рабочая дата заведения — private.crm_hall_clock,
-- crm_business_date и crm_venue_today (431): одно «сегодня» для гостей и «Зала».
-- Конец рабочей даты: начало следующего рабочего дня по местному времени (исключительно).
-- Зеркало на экране — businessDayEndMin (src/lib/hall/time.ts).
create function private.crm_business_day_end(d date,tz text,day_start integer) returns timestamptz language sql immutable set search_path=public,pg_catalog as $$
 select ((d+1)::timestamp+make_interval(hours=>day_start)) at time zone tz
$$;
revoke all on function private.crm_business_day_end(date,text,integer) from public,anon,authenticated,service_role;
-- Записанное опоздание. 15 минут стол держат за гостем: столько опозданием не считается.
-- Больше — только если хостес подтвердила («Опоздали на N мин»): «Пришли» могли нажать
-- позже, чем гости пришли. Без подтверждения опоздание не записывается. Единственное место
-- порога в базе; зеркало — recordedLateness (src/lib/hall/status.ts), общие примеры —
-- src/lib/hall/lateness.vectors.json.
create function private.crm_recorded_late(raw integer,confirmed boolean) returns integer language sql immutable set search_path=public,pg_catalog as $$
 select case when raw>15 and confirmed is true then raw else 0 end
$$;
revoke all on function private.crm_recorded_late(integer,boolean) from public,anon,authenticated,service_role;

-- Единственное правило «какой период бронь держит на столе» (зеркало —
-- src/lib/hall/table-period.ts, общие примеры — src/lib/hall/table-period.vectors.json):
-- бронь — [начало, конец); сидят — [пришли, max(пришли, конец)); ушли — до ухода,
-- но не дольше брони; стол, взятый позже (since: пересадка, правка), — не раньше since.
-- Границы, а не диапазон: у пустого периода остаётся, где он.
create function private.crm_hall_table_bounds(state text,starts timestamptz,dur integer,arrived timestamptz,finished timestamptz,since timestamptz,out lo timestamptz,out hi timestamptz) language sql immutable set search_path=public,pg_catalog as $$
 select greatest(b.lo,coalesce(since,b.lo)),greatest(b.lo,coalesce(since,b.lo),b.hi) from(select
  case when state in('seated','finished') then arrived else starts end lo,
  case state when 'seated' then greatest(arrived,starts+make_interval(mins=>dur))
   when 'finished' then greatest(arrived,least(starts+make_interval(mins=>dur),finished))
   else starts+make_interval(mins=>dur) end hi)b
$$;
revoke all on function private.crm_hall_table_bounds(text,timestamptz,integer,timestamptz,timestamptz,timestamptz) from public,anon,authenticated,service_role;

-- Начатые часы отрезка брони за столом для депозита. Отрезок — по тому же правилу
-- периода (crm_hall_table_bounds), в его «бронь»-прочтении: от начала брони или с
-- момента, когда стол взят (since), до конца брони, а у стола, отпущенного пересадкой, —
-- не дольше пересадки (released). От прихода не зависит: опоздание депозит не снижает,
-- ранний приход не увеличивает — как у брони без пересадки. Зеркало — depositStintHours
-- (src/lib/hall/deposit.ts), общие примеры — src/lib/hall/deposit.vectors.json.
create function private.crm_deposit_stint_hours(starts timestamptz,dur integer,since timestamptz,released timestamptz) returns integer language sql immutable set search_path=public,pg_catalog as $$
 select ceil(greatest(0,extract(epoch from least(b.hi,coalesce(released,b.hi))-b.lo))/3600.0)::integer
 from private.crm_hall_table_bounds('booked',starts,dur,null,null,since)b
$$;
revoke all on function private.crm_deposit_stint_hours(timestamptz,integer,timestamptz,timestamptz) from public,anon,authenticated,service_role;

-- Депозит VIP (src/lib/hall/deposit.ts): сумма по отрезкам брони за VIP-столами —
-- цена часа × начатые часы отрезка (crm_deposit_stint_hours). Пересадка с VIP оставляет
-- депозит за время брони за VIP до пересадки, на VIP — с момента пересадки. Читает
-- строки столов брони — считается после их записи.
-- При пересчёте ручная сумма с причиной сохраняет поблажку: «без депозита» (0)
-- остаётся 0, иначе та же скидка в рублях от новой расчётной. Без VIP-столов депозита
-- нет (возврат на VIP — расчёт заново, без прежней скидки).
create function private.crm_reservation_deposit(old jsonb,p_reservation uuid,starts timestamptz,dur integer) returns jsonb language sql stable set search_path=public,pg_catalog as $$
 select case when c.calc=0 then null
  when old is null or old->>'reason' is null then jsonb_build_object('calculated',c.calc,'final',c.calc,'reason',null,'changedBy',null)
  when (old->>'final')::numeric=0 then old||jsonb_build_object('calculated',c.calc)
  else old||jsonb_build_object('calculated',c.calc,'final',trim_scale(greatest(0,c.calc-((old->>'calculated')::numeric-(old->>'final')::numeric)))) end
 from(select trim_scale(coalesce(sum(t.vip_hour_price*private.crm_deposit_stint_hours(starts,dur,x.since,x.released_at)),0)) calc
  from public.reservation_tables x join public.venue_tables t on t.id=x.table_id and t.is_vip and t.vip_hour_price is not null
  where x.reservation_id=p_reservation and x.active)c
$$;
revoke all on function private.crm_reservation_deposit(jsonb,uuid,timestamptz,integer) from public,anon,authenticated,service_role;

-- Первая бронь, с которой пересекается период на этих столах, — текстом для хостес.
create function private.crm_hall_conflict(v uuid,p_reservation uuid,tables uuid[],per tstzrange,tz text) returns text language sql stable set search_path=public,pg_catalog as $$
 select format('Стол %s уже занят в это время: %s, %s–%s',t.code,
   case when r.guest_id is null then 'гость без брони' else private.crm_guest_name(g,v) end,
   to_char(lower(x.period) at time zone tz,'HH24:MI'),to_char(upper(x.period) at time zone tz,'HH24:MI'))
 from public.reservation_tables x join public.venue_tables t on t.id=x.table_id join public.reservations r on r.id=x.reservation_id
 left join private.crm_guests g on g.id=r.guest_id
 where x.table_id=any(tables) and x.active and x.reservation_id is distinct from p_reservation and x.period&&per
 order by lower(x.period),t.sort_order,t.code limit 1
$$;
revoke all on function private.crm_hall_conflict(uuid,uuid,uuid[],tstzrange,text) from public,anon,authenticated,service_role;
-- «Гости ещё сидят»: столы заведения, за которыми сидят гости незакрытой брони — любой
-- рабочей даты (стол, который забыли закрыть вчера, занят и сегодня). Единственное
-- правило: им пользуются «ещё занят» (crm_hall_occupied), гости с прошлых дней на
-- сегодняшнем экране (carryOver в crm_hall_day) и строка «не закрыто».
create function private.crm_hall_open_seats(p_account uuid,p_venue uuid) returns table(reservation_id uuid,table_id uuid,business_date date) language sql stable set search_path=public,pg_catalog as $$
 select x.reservation_id,x.table_id,r.business_date from public.reservations r join public.reservation_tables x on x.reservation_id=r.id
 where r.account_id=p_account and r.venue_id=p_venue and r.state='seated' and not r.voided and x.active and x.released_at is null
$$;
revoke all on function private.crm_hall_open_seats(uuid,uuid) from public,anon,authenticated,service_role;
-- Стол, за которым ещё сидят другие гости (засиделись после конца брони — период их
-- уже не держит, но размещать туда нельзя, пока стол не закрыт).
create function private.crm_hall_occupied(p_account uuid,p_venue uuid,p_reservation uuid,tables uuid[]) returns text language sql stable set search_path=public,pg_catalog as $$
 select t.code from private.crm_hall_open_seats(p_account,p_venue)o join public.venue_tables t on t.id=o.table_id
 where o.table_id=any(tables) and o.reservation_id is distinct from p_reservation
 order by t.sort_order,t.code limit 1
$$;
revoke all on function private.crm_hall_occupied(uuid,uuid,uuid,uuid[]) from public,anon,authenticated,service_role;
-- Периоды столов брони после команды (читаются до записи): оставшиеся столы — со
-- своим since; новые при пересадке или правке брони (moved) — не раньше «сейчас»
-- (прошлое за новым столом бронь не занимала); при создании — от начала брони.
create function private.crm_hall_table_periods(p_reservation uuid,tables uuid[],state text,starts timestamptz,dur integer,arrived timestamptz,finished timestamptz,moved boolean) returns table(table_id uuid,since timestamptz,period tstzrange) language sql stable set search_path=public,pg_catalog as $$
 select u.id,s.since,tstzrange(b.lo,b.hi) from unnest(tables)u(id)
 cross join lateral(select case when o.id is not null then o.since when moved then now() end since
  from(select 1)z left join public.reservation_tables o on o.reservation_id=p_reservation and o.table_id=u.id and o.released_at is null)s
 cross join lateral private.crm_hall_table_bounds(state,starts,dur,arrived,finished,s.since)b
$$;
revoke all on function private.crm_hall_table_periods(uuid,uuid[],text,timestamptz,integer,timestamptz,timestamptz,boolean) from public,anon,authenticated,service_role;
-- Первое пересечение по столам брони, каждый стол — со своим периодом.
create function private.crm_hall_tables_conflict(v uuid,p_reservation uuid,tables uuid[],state text,starts timestamptz,dur integer,arrived timestamptz,finished timestamptz,moved boolean,tz text) returns text language sql stable set search_path=public,pg_catalog as $$
 select c.m from private.crm_hall_table_periods(p_reservation,tables,state,starts,dur,arrived,finished,moved)p
  cross join lateral(select private.crm_hall_conflict(v,p_reservation,array[p.table_id],p.period,tz) m)c
 where c.m is not null order by lower(p.period) limit 1
$$;
revoke all on function private.crm_hall_tables_conflict(uuid,uuid,uuid[],text,timestamptz,integer,timestamptz,timestamptz,boolean,text) from public,anon,authenticated,service_role;

-- История гостя по броням аккаунта: seated/finished — визит, late_min > 0 — опоздание;
-- voided не считается. Набором — для экрана «Зал» (одна группировка на все брони дня).
create function private.crm_guest_stats_many(p_account uuid,p_guests uuid[]) returns table(guest_id uuid,stats jsonb) language sql stable set search_path=public,pg_catalog as $$
 select r.guest_id,jsonb_build_object(
  'visits',count(*)filter(where r.state in('seated','finished')),
  'late',count(*)filter(where r.state in('seated','finished') and r.late_min>0),
  'avgLate',coalesce(round(avg(r.late_min)filter(where r.state in('seated','finished') and r.late_min>0))::integer,0),
  'noshow',count(*)filter(where r.state='no_show'),
  'cancel',count(*)filter(where r.state='cancelled'),
  'lastVisit',max(r.business_date)filter(where r.state in('seated','finished')))
 from public.reservations r where r.account_id=p_account and r.guest_id=any(p_guests) and not r.voided group by r.guest_id
$$;
revoke all on function private.crm_guest_stats_many(uuid,uuid[]) from public,anon,authenticated,service_role;
create function private.crm_guest_stats(p_account uuid,p_guest uuid) returns jsonb language sql stable set search_path=public,pg_catalog as $$
 select coalesce((select s.stats from private.crm_guest_stats_many(p_account,array[p_guest])s),
  '{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'::jsonb)
$$;
revoke all on function private.crm_guest_stats(uuid,uuid) from public,anon,authenticated,service_role;
-- Любимые столы гостей в заведении: стол, за которым гость сидел в двух визитах и
-- больше (визит — бронь, не строка стола: пересадка туда-обратно не удваивает), до
-- трёх, чаще и позже — первыми. Одно правило для «Зала» и поиска гостя.
create function private.crm_guest_fav_tables(p_account uuid,p_venue uuid,p_guests uuid[]) returns table(guest_id uuid,ids jsonb) language sql stable set search_path=public,pg_catalog as $$
 select q.guest_id,jsonb_agg(q.table_id order by q.rn) from(
  select r.guest_id,x.table_id,row_number()over(partition by r.guest_id order by count(distinct r.id) desc,max(r.starts_at) desc,x.table_id) rn
  from public.reservations r join public.reservation_tables x on x.reservation_id=r.id join public.venue_tables t on t.id=x.table_id and t.archived_at is null
  where r.account_id=p_account and r.venue_id=p_venue and r.guest_id=any(p_guests) and r.state in('seated','finished') and not r.voided and x.active
  group by r.guest_id,x.table_id having count(distinct r.id)>=2)q where q.rn<=3 group by q.guest_id
$$;
revoke all on function private.crm_guest_fav_tables(uuid,uuid,uuid[]) from public,anon,authenticated,service_role;

-- Проверка входа команды.
create function private.crm_hall_int(p jsonb,k text,lo integer,hi integer,msg text) returns integer language plpgsql immutable set search_path=public,pg_catalog as $$
begin
 if jsonb_typeof(p->k) is distinct from 'number' or (p->>k)::numeric<>trunc((p->>k)::numeric) or (p->>k)::numeric not between lo and hi then raise exception '%',msg;end if;
 return (p->>k)::integer;
end $$;
revoke all on function private.crm_hall_int(jsonb,text,integer,integer,text) from public,anon,authenticated,service_role;
create function private.crm_hall_ts(x jsonb) returns timestamptz language plpgsql stable set search_path=public,pg_catalog as $$
declare t timestamptz;begin
 if jsonb_typeof(x) is distinct from 'string' or length(x#>>'{}')>40 then raise exception 'Проверьте время брони';end if;
 begin t:=(x#>>'{}')::timestamptz;exception when others then raise exception 'Проверьте время брони';end;
 if t not between now()-interval '1 day' and now()+interval '400 days' then raise exception 'Проверьте дату брони';end if;
 return t;
end $$;
revoke all on function private.crm_hall_ts(jsonb) from public,anon,authenticated,service_role;
create function private.crm_hall_table_ids(x jsonb) returns uuid[] language plpgsql immutable set search_path=public,pg_catalog as $$
declare ids uuid[];begin
 if jsonb_typeof(x) is distinct from 'array' or jsonb_array_length(x) not between 1 and 8
  or exists(select 1 from jsonb_array_elements(x)e where jsonb_typeof(e)<>'string' or e#>>'{}'!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'Выберите стол';end if;
 select array_agg(distinct (e#>>'{}')::uuid order by (e#>>'{}')::uuid) into ids from jsonb_array_elements(x)e;
 return ids;
end $$;
revoke all on function private.crm_hall_table_ids(jsonb) from public,anon,authenticated,service_role;
-- Столы заведения, живые и открытые в рабочую дату брони.
create function private.crm_hall_check_tables(v uuid,a uuid,ids uuid[],d date) returns void language plpgsql stable set search_path=public,pg_catalog as $$
declare c text;begin
 if (select count(*) from public.venue_tables where account_id=a and venue_id=v and id=any(ids) and archived_at is null)<>cardinality(ids) then raise exception 'Стол недоступен. Обновите зал';end if;
 select code into c from public.venue_tables where id=any(ids) and closed_on=d order by sort_order,code limit 1;
 if found then raise exception 'Стол % не используется в этот день',c;end if;
end $$;
revoke all on function private.crm_hall_check_tables(uuid,uuid,uuid[],date) from public,anon,authenticated,service_role;
-- Пожелания к столу: {console: ps4|ps5|null, vip: boolean}.
create function private.crm_hall_wants(x jsonb) returns jsonb language plpgsql immutable set search_path=public,pg_catalog as $$
begin
 if x is null or x='null'::jsonb then return '{}';end if;
 if jsonb_typeof(x)<>'object' or x-array['console','vip']<>'{}'
  or(x?'console' and x->'console'<>'null'::jsonb and coalesce(x->>'console','') not in('ps4','ps5'))
  or(x?'vip' and jsonb_typeof(x->'vip')<>'boolean') then raise exception 'Проверьте пожелания к столу';end if;
 return jsonb_strip_nulls(x);
end $$;
revoke all on function private.crm_hall_wants(jsonb) from public,anon,authenticated,service_role;
create function private.crm_hall_text(x jsonb,maxlen integer,msg text) returns text language plpgsql immutable set search_path=public,pg_catalog as $$
begin
 if x is null or x='null'::jsonb then return null;end if;
 if jsonb_typeof(x)<>'string' or length(x#>>'{}')>maxlen then raise exception '%',msg;end if;
 return nullif(trim(x#>>'{}'),'');
end $$;
revoke all on function private.crm_hall_text(jsonb,integer,text) from public,anon,authenticated,service_role;
-- Гость брони: {id} — гость аккаунта; {name, contactKind, contact} — найти по телефону
-- или завести минимальную карточку (crm_guest_find_or_create, право на брони достаточно).
create function private.crm_hall_guest(v uuid,a uuid,x jsonb,p_request uuid) returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare g uuid;begin
 if x is null or x='null'::jsonb then return null;end if;
 if jsonb_typeof(x)<>'object' then raise exception 'Укажите гостя';end if;
 if x?'id' then
  if x-'id'<>'{}' or jsonb_typeof(x->'id')<>'string' or x->>'id'!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'Укажите гостя';end if;
  select id into g from private.crm_guests where account_id=a and id=(x->>'id')::uuid and archived_at is null;
  if not found then raise exception 'Гость недоступен';end if;
  return g;
 end if;
 if x-array['name','contactKind','contact']<>'{}' or exists(select 1 from jsonb_each(x)e where jsonb_typeof(e.value) not in('string','null')) then raise exception 'Укажите гостя';end if;
 return (public.crm_guest_find_or_create(v,x->>'name',x->>'contactKind',x->>'contact',md5(p_request::text||':guest')::uuid)->>'id')::uuid;
end $$;
revoke all on function private.crm_hall_guest(uuid,uuid,jsonb,uuid) from public,anon,authenticated,service_role;

-- 5. Команда броней. Одна строка журнала на команду; повтор того же p_request
-- возвращает прежний результат.
create function public.crm_reservation_command(p_venue uuid,p_action text,p_id uuid,p_revision integer,p_request uuid,p_input jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare
 i jsonb:=coalesce(p_input,'{}');uid uuid:=auth.uid();a uuid;tz text;dsh integer;hash text;
 prior private.crm_reservation_requests;target private.crm_reservation_requests;
 r public.reservations;n public.reservations;bf public.reservations;
 old_tables uuid[];tables uuid[];tables_changed boolean:=false;act boolean;msg text;
 nxt timestamptz;verb text;extra jsonb:='{}';result jsonb;actor text;
 k text;gg private.crm_guests;g_before jsonb;new_cars text[];amount numeric;reason text;other_name text;
 bj jsonb;aj jsonb;changed text[];tid uuid;seated_move boolean:=false;moved boolean:=false;recalc boolean:=false;dep jsonb;cn text;cars_dropped integer:=0;today date;raw_late integer;
begin
 if p_request is null or p_action is null or p_action not in('create','walk_in','update','details','deposit','seat','move','extend','finish','cancel','no_show','revert')
  or jsonb_typeof(i)<>'object' or octet_length(i::text)>20000 then raise exception 'Проверьте действие с бронью';end if;
 -- «Отменить» проверяет право по отменяемому действию (отмена брони — право отмены).
 a:=private.crm_hall_access(p_venue,case when p_action in('cancel','no_show') then 'crm.cancel_reservation' when p_action='revert' then 'crm.view_reservations' else 'crm.manage_reservations' end);
 -- Сначала право, потом устройство (рабочая станция заведения).
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Брони меняются только с рабочей станции заведения';end if;
 hash:=md5(jsonb_build_object('action',p_action,'id',p_id,'revision',p_revision,'input',i)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-reservation-request:'||p_request,0));
 select * into prior from private.crm_reservation_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from uid or prior.input_hash<>hash then raise exception 'Запрос уже использован для другого изменения';end if;
  return prior.result;
 end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь') into actor from public.profiles where id=uid;
 actor:=coalesce(actor,'Пользователь');

 if p_action in('create','walk_in') then
  if p_id is not null or coalesce(p_revision,0)<>0 then raise exception 'Проверьте действие с бронью';end if;
  if i-array['guest','startsAt','businessDate','durationMin','partySize','tableIds','channel','wants','wishes']<>'{}' or(p_action='walk_in' and i-array['guest','partySize','tableIds']<>'{}') then raise exception 'Проверьте поля брони';end if;
  tables:=private.crm_hall_table_ids(i->'tableIds');tables_changed:=true;
  n.id:=gen_random_uuid();n.account_id:=a;n.venue_id:=p_venue;n.revision:=1;n.confirmed:=true;n.voided:=false;
  n.party_size:=private.crm_hall_int(i,'partySize',1,60,'Проверьте число гостей');
  n.cars:='{}';n.rules_ack:=false;n.created_by:=uid;
  if p_action='create' then
   if jsonb_typeof(i->'guest') is distinct from 'object' then raise exception 'Укажите гостя';end if;
   n.starts_at:=private.crm_hall_ts(i->'startsAt');
   n.duration_min:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность брони');
   if coalesce(i->>'channel','') not in('call','telegram','whatsapp','instagram') then raise exception 'Укажите, откуда бронь';end if;
   n.channel:=i->>'channel';n.state:='booked';
   n.wants:=private.crm_hall_wants(i->'wants');n.wishes:=private.crm_hall_text(i->'wishes',2000,'Пожелания слишком длинные');
  else
   -- Посадка без брони: начало — сейчас, до следующей брони на этих столах или 3 часа.
   select min(lower(x.period)) into nxt from public.reservation_tables x where x.table_id=any(tables) and x.active and lower(x.period)>now();
   n.starts_at:=now();n.arrived_at:=now();n.late_min:=0;n.state:='seated';n.channel:='walk_in';n.wants:='{}';
   n.duration_min:=greatest(30,least(180,coalesce(floor(extract(epoch from nxt-now())/60)::integer,180)));
  end if;
  n.business_date:=private.crm_business_date(n.starts_at,tz,dsh);
  -- Клиент шлёт рабочую дату, которую видел: время «0730» при начале дня в 9 — ночь, а не утро.
  if i?'businessDate' and(jsonb_typeof(i->'businessDate') is distinct from 'string' or n.business_date::text is distinct from i->>'businessDate') then raise exception 'Время не попадает в выбранный день';end if;
  -- Бронь на прошедший рабочий день не записываем: разместить гостей по ней уже нельзя.
  if n.business_date<today then raise exception 'Этот день уже прошёл — выберите сегодня или позже';end if;
  perform private.crm_hall_check_tables(p_venue,a,tables,n.business_date);
  n.guest_id:=private.crm_hall_guest(p_venue,a,i->'guest',p_request);
  recalc:=true;
 else
  select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
  if not found or(r.voided and p_action<>'revert') then raise exception 'Бронь недоступна. Обновите зал';end if;
  if p_revision is distinct from r.revision then raise exception 'Бронь уже изменилась. Обновите зал';end if;
  bf:=r;n:=r;
  select array_agg(table_id order by table_id) into old_tables from public.reservation_tables where reservation_id=r.id and released_at is null;
  tables:=old_tables;
  case p_action
  when 'update' then
   if i-array['startsAt','businessDate','durationMin','partySize','tableIds','guest','channel','wishes','confirmed','wants']<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state not in('booked','seated') then raise exception 'Бронь уже закрыта';end if;
   if r.state='seated' and(i?'startsAt' or i?'tableIds') then raise exception 'Гости уже за столом — пересадите или продлите бронь';end if;
   if i?'startsAt' then n.starts_at:=private.crm_hall_ts(i->'startsAt');end if;
   if i?'durationMin' then n.duration_min:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность брони');end if;
   if i?'partySize' then n.party_size:=private.crm_hall_int(i,'partySize',1,60,'Проверьте число гостей');end if;
   if i?'tableIds' then tables:=private.crm_hall_table_ids(i->'tableIds');end if;
   if i?'guest' then
    n.guest_id:=private.crm_hall_guest(p_venue,a,i->'guest',p_request);
    if n.guest_id is null and r.channel<>'walk_in' then raise exception 'Укажите гостя';end if;
   end if;
   if i?'channel' then
    if r.channel='walk_in' then if i->>'channel' is distinct from 'walk_in' then raise exception 'У посадки без брони нет канала';end if;
    elsif coalesce(i->>'channel','') not in('call','telegram','whatsapp','instagram') then raise exception 'Укажите, откуда бронь';
    else n.channel:=i->>'channel';end if;
   end if;
   if i?'wishes' then n.wishes:=private.crm_hall_text(i->'wishes',2000,'Пожелания слишком длинные');end if;
   if i?'confirmed' then if jsonb_typeof(i->'confirmed')<>'boolean' then raise exception 'Проверьте поля брони';end if;n.confirmed:=(i->>'confirmed')::boolean;end if;
   if i?'wants' then n.wants:=private.crm_hall_wants(i->'wants');end if;
   -- Только когда меняют время: гостя и пожелания засидевшимся записать можно.
   if r.state='seated' and(i?'startsAt' or i?'durationMin') and n.starts_at+make_interval(mins=>n.duration_min)<=now() then raise exception 'Новое время окончания уже прошло';end if;
   -- Рабочая дата — только когда меняют время: после смены начала рабочего дня правка
   -- гостя или пожеланий не переносит бронь в другой день.
   if i?'startsAt' then n.business_date:=private.crm_business_date(n.starts_at,tz,dsh);end if;
   -- Клиент шлёт рабочую дату, которую видел: время «0730» при начале дня в 9 — ночь, а не утро.
   if i?'businessDate' and(jsonb_typeof(i->'businessDate') is distinct from 'string' or n.business_date::text is distinct from i->>'businessDate') then raise exception 'Время не попадает в выбранный день';end if;
   -- Бронь (ещё не пришли) в прошедшем рабочем дне не правится: её можно только отменить
   -- или отметить неявку. Сидящих — можно (гость за столом с вечера до утра).
   if r.state='booked' and n.business_date<today then raise exception 'Этот день уже прошёл — выберите сегодня или позже';end if;
   tables_changed:=tables is distinct from old_tables;
   if tables_changed or n.business_date<>r.business_date then perform private.crm_hall_check_tables(p_venue,a,tables,n.business_date);end if;
   recalc:=true;
  when 'details' then
   if i-array['cars','hookah','rulesAck','wishes','channel','phone']<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state not in('booked','seated','finished') then raise exception 'Бронь уже закрыта';end if;
   if i?'cars' then
    if jsonb_typeof(i->'cars')<>'array' or jsonb_array_length(i->'cars')>20 or exists(select 1 from jsonb_array_elements(i->'cars')e where jsonb_typeof(e)<>'string' or length(trim(e#>>'{}')) not between 1 and 20) then raise exception 'Проверьте номера машин';end if;
    n.cars:=array(select c from(select upper(trim(e)) c,min(o) o from jsonb_array_elements_text(i->'cars')with ordinality t(e,o) group by 1)q order by o);
   end if;
   if i?'hookah' then
    if i->'hookah'='null'::jsonb then n.hookah:=null;
    elsif jsonb_typeof(i->'hookah')<>'object' or (i->'hookah')-array['prepare','mix']<>'{}' or jsonb_typeof(i->'hookah'->'prepare') is distinct from 'boolean'
     or(i->'hookah'?'mix' and jsonb_typeof(i->'hookah'->'mix') not in('string','null')) or length(i->'hookah'->>'mix')>200 then raise exception 'Проверьте кальян к приходу';
    else n.hookah:=jsonb_build_object('prepare',(i->'hookah'->>'prepare')::boolean,'mix',nullif(trim(i->'hookah'->>'mix'),''));end if;
   end if;
   if i?'rulesAck' then if jsonb_typeof(i->'rulesAck')<>'boolean' then raise exception 'Проверьте поля брони';end if;n.rules_ack:=(i->>'rulesAck')::boolean;end if;
   if i?'wishes' then n.wishes:=private.crm_hall_text(i->'wishes',2000,'Пожелания слишком длинные');end if;
   if i?'channel' then
    if r.channel='walk_in' then if i->>'channel' is distinct from 'walk_in' then raise exception 'У посадки без брони нет канала';end if;
    elsif coalesce(i->>'channel','') not in('call','telegram','whatsapp','instagram') then raise exception 'Укажите, откуда бронь';
    else n.channel:=i->>'channel';end if;
   end if;
   if i?'phone' and i->'phone'<>'null'::jsonb then
    if jsonb_typeof(i->'phone')<>'string' or length(i->>'phone')>40 then raise exception 'Проверьте номер телефона гостя';end if;
    k:=private.crm_phone_key(i->>'phone');
    if k is null then raise exception 'Проверьте номер телефона гостя';end if;
   end if;
   -- Гостю: правила (запоминаются), новые номера машин, телефон, если его не было.
   if r.guest_id is null then
    if k is not null then raise exception 'Сначала укажите гостя';end if;
   elsif k is not null or(n.rules_ack and not r.rules_ack) or cardinality(n.cars)>0 then
    -- Порядок блокировок — как у карточки гостя (crm_guest_command): аккаунт, строка
    -- гостя, потом номер. Иначе бронь и карточка с тем же номером ждут друг друга.
    perform private.crm_guest_phone_lock(a,null);
    select * into gg from private.crm_guests where id=r.guest_id for update;
    perform private.crm_guest_phone_lock(a,k);
    g_before:=private.crm_guest_data(gg,p_venue);
    if k is not null and gg.phone_key is distinct from k then
     if gg.phone_key is not null then raise exception 'У гостя уже записан другой телефон — измените его в карточке гостя';end if;
     select private.crm_guest_name(o,p_venue) into other_name from private.crm_guests o where o.account_id=a and o.phone_key=k and o.archived_at is null and o.id<>gg.id;
     if found then
      if public.has_permission('crm.view_guest_details') then raise exception 'Этот телефон уже записан у гостя «%»',other_name;end if;
      raise exception 'Этот телефон уже записан у другого гостя';
     end if;
    else k:=null;end if;
    -- Сравнение без учёта регистра (в карточке номера могли записать строчными). В карточке
    -- до 20 машин: не вошедшие номера остаются в брони, хостес получает об этом ответ.
    new_cars:=gg.cars||array(select c from unnest(n.cars)c where upper(c)<>all(array(select upper(x) from unnest(gg.cars)x)));
    if cardinality(new_cars)>20 then cars_dropped:=cardinality(new_cars)-20;new_cars:=new_cars[1:20];end if;
    if k is not null or new_cars is distinct from gg.cars or(n.rules_ack and gg.rules_ack_at is null) then
     update private.crm_guests set
      local_data=case when k is not null then local_data||jsonb_build_object('contacts','+7'||k||coalesce(', '||nullif(trim(local_data->>'contacts'),''),'')) else local_data end,
      phone_key=coalesce(k,phone_key),cars=new_cars,
      rules_ack_at=case when n.rules_ack then coalesce(rules_ack_at,now()) else rules_ack_at end,
      revision=revision+1,updated_at=now() where id=gg.id returning * into gg;
     insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason)
      values(gg.id,a,p_venue,'update',gg.revision,g_before,private.crm_guest_data(gg,p_venue),uid,actor,'Из брони');
    end if;
   end if;
  when 'deposit' then
   if i-array['final','reason']<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state not in('booked','seated') then raise exception 'Бронь уже закрыта';end if;
   if r.deposit is null then raise exception 'У брони нет VIP-стола — депозит не считается';end if;
   if jsonb_typeof(i->'final') is distinct from 'number' then raise exception 'Проверьте сумму депозита';end if;
   amount:=(i->>'final')::numeric;
   if amount<0 or amount>100000000 or amount<>round(amount,2) then raise exception 'Проверьте сумму депозита';end if;
   reason:=private.crm_hall_text(i->'reason',500,'Причина слишком длинная');
   if reason is null then raise exception 'Укажите причину';end if;
   n.deposit:=r.deposit||jsonb_build_object('final',trim_scale(amount),'reason',reason,'changedBy',actor,'changedById',uid,'changedAt',now());
  when 'seat' then
   -- late — выбор хостес, когда опоздание больше 15 минут: true — «Опоздали на N мин»,
   -- false — «Пришли вовремя, отмечаю позже». Без него опоздание не записывается.
   if i-'late'<>'{}' or(i?'late' and jsonb_typeof(i->'late')<>'boolean') then raise exception 'Проверьте поля брони';end if;
   if r.state<>'booked' then raise exception 'Бронь уже в другом состоянии. Обновите зал';end if;
   -- Сажаем только бронь текущего рабочего дня и не раньше чем за 3 часа до начала.
   if r.business_date>private.crm_business_date(now(),tz,dsh) or now()<r.starts_at-interval '3 hours' then raise exception 'Рано отмечать приход: бронь на %',to_char(r.starts_at at time zone tz,'DD.MM HH24:MI');end if;
   if r.business_date<private.crm_business_date(now(),tz,dsh) then raise exception 'Бронь была на % — отметьте неявку или разместите гостей без брони',to_char(r.starts_at at time zone tz,'DD.MM HH24:MI');end if;
   if now()>=r.starts_at+make_interval(mins=>r.duration_min) then raise exception 'Время брони уже закончилось — продлите бронь перед посадкой';end if;
   -- Стол брони могли за это время убрать в архив или закрыть на сегодня.
   perform private.crm_hall_check_tables(p_venue,a,old_tables,r.business_date);
   n.state:='seated';n.arrived_at:=now();
   -- src/lib/hall/status.ts lateness: минуты от начала, раньше времени — 0; записывается
   -- по правилу crm_recorded_late. Приход — «сейчас» при любом выборе.
   raw_late:=greatest(0,floor(extract(epoch from date_trunc('minute',now())-date_trunc('minute',r.starts_at))/60))::integer;
   n.late_min:=private.crm_recorded_late(raw_late,(i->>'late')::boolean);
   -- Хостес выбрала «Пришли вовремя» там, где опоздание считалось бы: журнал так и скажет.
   if i->'late'='false'::jsonb and private.crm_recorded_late(raw_late,true)>0 then extra:=jsonb_build_object('onTime',true,'lateBy',raw_late);end if;
  when 'move' then
   if i-'tableIds'<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state not in('booked','seated') then raise exception 'Бронь уже закрыта';end if;
   tables:=private.crm_hall_table_ids(i->'tableIds');tables_changed:=tables is distinct from old_tables;
   if not tables_changed then raise exception 'Выберите другой стол';end if;
   perform private.crm_hall_check_tables(p_venue,a,tables,r.business_date);
   recalc:=true;
  when 'extend' then
   if i-'durationMin'<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state not in('booked','seated') then raise exception 'Бронь уже закрыта';end if;
   n.duration_min:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность брони');
   if r.state='seated' and r.starts_at+make_interval(mins=>n.duration_min)<=now() then raise exception 'Новое время окончания уже прошло';end if;
   recalc:=true;
  when 'finish' then
   if i-'finishedAt'<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state<>'seated' then raise exception 'Бронь уже в другом состоянии. Обновите зал';end if;
   n.state:='finished';n.finished_at:=now();
   -- Стол прошлого дня без времени ухода записал бы уход «сейчас» — спустя дни.
   if not i?'finishedAt' and r.business_date<today then raise exception 'Укажите, во сколько ушли гости';end if;
   -- Стол прошлого рабочего дня, который забыли закрыть, закрывают задним числом: со
   -- временем ухода (не раньше прихода и пересадки, не позже «сейчас» и конца рабочего
   -- дня брони — время вводят часами того дня; те же границы у экрана, departureWindow).
   -- Сегодня время ухода — всегда «сейчас». Период стола от ухода — по общему правилу (ниже).
   if i?'finishedAt' then
    if r.business_date>=today then raise exception 'Время ухода указывают только для стола прошлого дня';end if;
    if jsonb_typeof(i->'finishedAt') is distinct from 'string' or length(i->>'finishedAt')>40 then raise exception 'Проверьте время ухода';end if;
    begin n.finished_at:=(i->>'finishedAt')::timestamptz;exception when others then raise exception 'Проверьте время ухода';end;
    -- Экран выбирает время с точностью до минуты: минута прихода (пересадки) — допустима.
    if n.finished_at<date_trunc('minute',r.arrived_at) then raise exception 'Гости не могли уйти раньше, чем пришли (%)',to_char(r.arrived_at at time zone tz,'HH24:MI');end if;
    if n.finished_at>now() then raise exception 'Время ухода ещё не наступило';end if;
    if n.finished_at>=private.crm_business_day_end(r.business_date,tz,dsh) then
     raise exception 'Время ухода — не позже конца рабочего дня брони (%)',to_char(private.crm_business_day_end(r.business_date,tz,dsh) at time zone tz,'DD.MM HH24:MI');end if;
    select max(x.since) into nxt from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null;
    if n.finished_at<date_trunc('minute',nxt) then raise exception 'Гостей пересадили за этот стол в % — уйти раньше они не могли',to_char(nxt at time zone tz,'HH24:MI');end if;
    n.finished_at:=greatest(n.finished_at,r.arrived_at,nxt);
    extra:=jsonb_build_object('backdated',true,'left',to_char(n.finished_at at time zone tz,'HH24:MI'));
   end if;
  when 'cancel','no_show' then
   if i-'reason'<>'{}' then raise exception 'Проверьте поля брони';end if;
   if r.state<>'booked' then raise exception 'Бронь уже в другом состоянии. Обновите зал';end if;
   -- Неявка — только когда время брони наступило: случайное нажатие днём не записывает
   -- гостю «не пришёл» на вечернюю бронь.
   if p_action='no_show' and now()<r.starts_at then raise exception 'Неявку можно отметить после начала брони';end if;
   reason:=private.crm_hall_text(i->'reason',500,'Причина слишком длинная');
   if reason is not null then extra:=jsonb_build_object('reason',reason);end if;
   n.state:=case p_action when 'cancel' then 'cancelled' else 'no_show' end;
  when 'revert' then
   if i<>'{}' then raise exception 'Проверьте поля брони';end if;
   -- «Отменить» — последнее изменение брони (подробности и депозит не в счёт), если это
   -- посадка, создание, закрытие стола, отмена брони или неявка, сделанные этим же
   -- человеком не раньше 5 минут назад.
   select * into target from private.crm_reservation_requests q where q.account_id=a and q.reservation_id=r.id and q.action not in('details','deposit') order by q.seq desc limit 1;
   if not found or target.action not in('create','walk_in','seat','finish','cancel','no_show') or target.reverted_at is not null or target.actor_id is distinct from uid or target.created_at<now()-interval '5 minutes'
    or(target.action in('create','walk_in') and r.voided) or(target.action='seat' and r.state<>'seated') or(target.action='finish' and r.state<>'finished')
    or(target.action='cancel' and r.state<>'cancelled') or(target.action='no_show' and r.state<>'no_show') then
    raise exception 'Отменить можно только своё последнее действие в течение 5 минут';
   end if;
   if not public.has_permission(case when target.action in('cancel','no_show') then 'crm.cancel_reservation' else 'crm.manage_reservations' end) then
    raise exception '%',case when target.action in('cancel','no_show') then 'Нет права отменять брони' else 'Нет права менять брони' end;
   end if;
   case target.action
   when 'seat' then n.state:='booked';n.arrived_at:=null;n.late_min:=null;
   when 'finish' then n.state:='seated';n.finished_at:=null;
   -- Бронь возвращается и снова держит столы — если их за это время не заняли.
   when 'cancel','no_show' then n.state:='booked';
   else n.voided:=true;
   end case;
   update private.crm_reservation_requests set reverted_at=now() where id=target.id;
   extra:=jsonb_build_object('reverted',target.action);
  end case;
 end if;

 -- Период столов и проверка пересечений (понятный текст вместо ошибки ограничения).
 act:=n.state in('booked','seated','finished') and not n.voided;
 -- Посадка, пересадка гостей и возврат за стол: за столом не должно быть других гостей.
 if act and n.state='seated' and(p_action in('walk_in','seat','move') or(p_action='revert' and target.action='finish')) then
  -- Две посадки за один стол с разных устройств: блокировка на каждый стол (по порядку
  -- id, без взаимных ожиданий) до проверок — «засидевшихся» ограничение не ловит.
  for tid in select t from unnest(tables)t order by t loop
   perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||tid::text,0));
  end loop;
  msg:=private.crm_hall_occupied(a,p_venue,n.id,tables);
  if msg is not null then raise exception 'Стол % ещё занят: закройте стол предыдущих гостей',msg;end if;
 end if;
 -- Пересадка сидящих: новые столы заняты с «сейчас», прежний стол освобождается.
 -- Новый стол при пересадке или правке брони занят не раньше «сейчас» (бронь, время
 -- которой уже идёт, за ним в прошлом не была).
 seated_move:=p_action='move' and n.state='seated';
 moved:=p_action in('move','update');
 if act then
  -- Каждый стол — со своим периодом: после пересадки стол занят с момента пересадки,
  -- и прошлые гости этого стола (ушли до пересадки) не мешают.
  msg:=private.crm_hall_tables_conflict(p_venue,n.id,tables,n.state,n.starts_at,n.duration_min,n.arrived_at,n.finished_at,moved,tz);
  if msg is not null then raise exception '%',msg;end if;
 end if;
 if p_action in('create','walk_in') then
  insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,confirmed,arrived_at,late_min,channel,wishes,wants,cars,rules_ack,deposit,voided,revision,created_by)
   values(n.id,a,p_venue,n.guest_id,n.business_date,n.starts_at,n.duration_min,n.party_size,n.state,n.confirmed,n.arrived_at,n.late_min,n.channel,n.wishes,n.wants,n.cars,n.rules_ack,n.deposit,false,1,uid) returning * into r;
 else
  update public.reservations set guest_id=n.guest_id,business_date=n.business_date,starts_at=n.starts_at,duration_min=n.duration_min,party_size=n.party_size,state=n.state,
   confirmed=n.confirmed,arrived_at=n.arrived_at,finished_at=n.finished_at,late_min=n.late_min,channel=n.channel,wishes=n.wishes,wants=n.wants,cars=n.cars,hookah=n.hookah,
   rules_ack=n.rules_ack,deposit=n.deposit,voided=n.voided,revision=revision+1,updated_at=now() where id=r.id returning * into r;
 end if;
 if tables_changed then
  if seated_move then
   -- Прежний стол: строка закрывается в момент пересадки и остаётся в истории.
   update public.reservation_tables set released_at=now(),period=period*tstzrange(null,now())
    where reservation_id=r.id and released_at is null and table_id<>all(tables);
   delete from public.reservation_tables where reservation_id=r.id and released_at is not null and isempty(period);
  else
   delete from public.reservation_tables where reservation_id=r.id and released_at is null and table_id<>all(tables);
  end if;
  insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
   select a,r.id,p.table_id,p.since,p.period,act from private.crm_hall_table_periods(r.id,tables,r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,moved)p
   where not exists(select 1 from public.reservation_tables o where o.reservation_id=r.id and o.table_id=p.table_id and o.released_at is null);
 end if;
 -- Открытые строки растут и укорачиваются вместе с бронью (от своего since); закрытые — только active.
 update public.reservation_tables x set period=p.period,active=act
  from(select y.id,tstzrange(b.lo,b.hi) period from public.reservation_tables y
   cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
   where y.reservation_id=r.id and y.released_at is null)p
  where x.id=p.id and(x.period,x.active) is distinct from(p.period,act);
 update public.reservation_tables set active=act where reservation_id=r.id and released_at is not null and active is distinct from act;
 -- Депозит — по записанным отрезкам столов (пересадка с VIP и на VIP).
 if recalc then
  dep:=private.crm_reservation_deposit(case when p_action in('create','walk_in') then null else bf.deposit end,r.id,r.starts_at,r.duration_min);
  if dep is distinct from r.deposit then update public.reservations set deposit=dep where id=r.id returning * into r;end if;
 end if;

 -- Журнал: что поменялось (поля брони до/после и номера столов). Гость, рабочая дата и
 -- часы брони по поясу заведения — для фразы журнала («продлил(а) до 23:30»): сам журнал
 -- пояса заведения не знает.
 bj:=case when bf.id is not null then to_jsonb(bf) else '{}' end-array['id','account_id','venue_id','revision','created_at','updated_at','created_by'];
 aj:=to_jsonb(r)-array['id','account_id','venue_id','revision','created_at','updated_at','created_by'];
 select coalesce(array_agg(key order by key),'{}') into changed from jsonb_object_keys(aj)key where bj->key is distinct from aj->key;
 -- Номера машин «Зал» показывает только с правом на подробности гостя, а журнал читают и без
 -- него: в значения — только число машин, само поле остаётся в fields («Записано: машины»).
 -- Остальные поля брони (пожелания, кальян, откуда) зал показывает всем с доступом к броням.
 if bj?'cars' then bj:=bj||jsonb_build_object('cars',jsonb_array_length(bj->'cars'));end if;
 if aj?'cars' then aj:=aj||jsonb_build_object('cars',jsonb_array_length(aj->'cars'));end if;
 verb:=case p_action when 'create' then 'created' when 'walk_in' then 'seated' when 'details' then 'updated' when 'deposit' then 'updated' when 'update' then 'updated'
  when 'seat' then 'seated' when 'move' then 'moved' when 'extend' then 'extended' when 'finish' then 'finished' when 'cancel' then 'cancelled' when 'no_show' then 'no_show' else 'reverted' end;
 if p_action='walk_in' then extra:=extra||'{"walkIn":true}';end if;
 if p_action='details' and k is not null then extra:=extra||'{"guestPhone":true}';end if;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,uid,'crm.reservation.'||verb,'reservation',r.id,jsonb_build_object('revision',r.revision,'action',p_action,
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.venue_tables t where t.id=any(tables)),
   'tablesBefore',case when tables_changed and old_tables is not null then(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.venue_tables t where t.id=any(old_tables)) end,
   'fields',to_jsonb(changed),
   'before',case when bf.id is not null then(select coalesce(jsonb_object_agg(c,bj->c),'{}') from unnest(changed)c) end,
   'after',(select coalesce(jsonb_object_agg(c,aj->c),'{}') from unnest(changed)c),
   'state',r.state,'date',r.business_date,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'was',case when bf.id is not null and(bf.starts_at,bf.duration_min) is distinct from(r.starts_at,r.duration_min) then jsonb_build_object('date',bf.business_date,
    'start',to_char(bf.starts_at at time zone tz,'HH24:MI'),'end',to_char((bf.starts_at+make_interval(mins=>bf.duration_min)) at time zone tz,'HH24:MI')) end,
   'guest',(select private.crm_guest_name(g,p_venue) from private.crm_guests g where g.id=r.guest_id))||extra);
 -- Посадка отдаёт записанное опоздание (уведомление хостес), «Детали» — сколько номеров
 -- машин не вошло в карточку гостя (там до 20).
 -- Число не вошедших номеров — только с правом на подробности гостя (иначе оно говорит,
 -- сколько машин у гостя); без права — только признак, что вошли не все.
 result:=jsonb_build_object('id',r.id,'revision',r.revision)||case when cars_dropped=0 then '{}'
   when public.has_permission('crm.view_guest_details') then jsonb_build_object('carsDropped',cars_dropped) else '{"carsCapped":true}' end
  ||case when p_action='seat' then jsonb_build_object('lateMin',r.late_min) else '{}' end;
 insert into private.crm_reservation_requests(id,account_id,venue_id,actor_id,action,reservation_id,input_hash,result,before_state)
  values(p_request,a,p_venue,uid,p_action,r.id,hash,result,case when bf.id is not null then to_jsonb(bf) end);
 return result;
exception when exclusion_violation then
 -- Соседнее устройство заняло стол между проверкой и записью.
 msg:=private.crm_hall_tables_conflict(p_venue,n.id,tables,n.state,n.starts_at,n.duration_min,n.arrived_at,n.finished_at,moved,tz);
 raise exception '%',coalesce(msg,'Стол уже занят в это время. Обновите зал');
when unique_violation then
 -- Телефон из «Деталей» успели записать другому гостю между проверкой и записью.
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Этот телефон уже записан у другого гостя';end if;
 raise;
end $$;
revoke all on function public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb) from public,anon,service_role;
grant execute on function public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb) to authenticated;

-- 6. День зала: столы, залы и брони рабочей даты (по business_date) одним ответом.
-- Телефон, заметка и предпочтения гостя — только с правом на подробности.
create function public.crm_hall_day(p_venue uuid,p_date date) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');tz text;dsh integer;d date;details boolean:=public.has_permission('crm.view_guest_details');
 device boolean:=private.crm_hall_device_allowed(p_venue);rows jsonb;carry jsonb;tbls jsonb;halls jsonb;today date;unclosed jsonb;
 can_manage boolean:=public.has_permission('crm.manage_reservations');can_cancel boolean:=public.has_permission('crm.cancel_reservation');begin
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 d:=coalesce(p_date,today);
 -- Незакрытое с прошлых дней — строка на сегодняшнем экране: брони «ждём» за 7 рабочих
 -- дней (закрыть — право отмены) и гости, которые ещё сидят с любого прошлого дня
 -- (crm_hall_open_seats; закрыть стол — право менять брони). Только тем, кто может их
 -- закрыть; переход — на самый ранний такой день.
 if d=today and device and(can_manage or can_cancel) then
  select case when count(*)>0 then jsonb_build_object('count',count(*),'firstDate',min(r.business_date)) end into unclosed
  from public.reservations r where r.account_id=a and r.venue_id=p_venue and r.business_date<d and not r.voided
   and((r.state='booked' and can_cancel and r.business_date>=d-7)
    or(can_manage and r.id in(select o.reservation_id from private.crm_hall_open_seats(a,p_venue)o)));
 end if;
 -- Брони дня (carry=false) и, на сегодняшнем экране, гости прошлых дней, которые ещё
 -- сидят (carry=true, crm_hall_open_seats, без ограничения давности): их стол занят и
 -- сегодня. Отдаются отдельным массивом carryOver — в брони дня они не входят.
 with rs as(
  select r.*,false carry from public.reservations r where r.account_id=a and r.venue_id=p_venue and r.business_date=d and not r.voided
  union all
  select r.*,true from public.reservations r where d=today and r.account_id=a and r.venue_id=p_venue and r.business_date<d
   and r.id in(select o.reservation_id from private.crm_hall_open_seats(a,p_venue)o)
 ),tabs as(
  -- Текущие столы брони: строки, закрытые пересадкой, — история, не стол гостей.
  -- stints — занятость столов, как её держит ограничение базы (сидят — с прихода,
  -- ушли — до ухода, прежний стол — до пересадки): клиент проверяет столы по ним.
  -- Текущий стол — по тому же правилу (crm_hall_table_bounds); сидящие держат его и
  -- после конца брони — до «сейчас» (как «ещё занят», crm_hall_occupied), такой отрезок
  -- помечен overstay: клиент не выводит его из своих часов. tableSince — с какого
  -- момента бронь держит каждый текущий стол (и с пустым периодом): «Изменить»
  -- считает оставшиеся столы от него, как база (crm_hall_table_periods).
  select x.reservation_id,
   coalesce(jsonb_agg(x.table_id order by t.sort_order,t.code)filter(where x.released_at is null),'[]') ids,
   coalesce(jsonb_object_agg(x.table_id,x.since)filter(where x.released_at is null),'{}') since,
   coalesce(jsonb_agg(jsonb_build_object('tableId',x.table_id,'from',s.lo,'to',s.hi,'current',x.released_at is null,'overstay',s.overstay) order by s.lo)
    filter(where x.active and(s.lo<s.hi or s.overstay)),'[]') stints
  from public.reservation_tables x join public.venue_tables t on t.id=x.table_id join rs on rs.id=x.reservation_id
  cross join lateral private.crm_hall_table_bounds(rs.state,rs.starts_at,rs.duration_min,rs.arrived_at,rs.finished_at,x.since)b
  cross join lateral(select x.released_at is null and rs.state='seated' and b.hi<=now() overstay)o
  cross join lateral(select case when x.released_at is null then b.lo else lower(x.period) end lo,
   case when x.released_at is not null then upper(x.period) when o.overstay then now() else b.hi end hi,o.overstay)s
  group by x.reservation_id
 ),gs as(
  select g.id,g.phone_key,g.face_id,g.cars,g.rules_ack_at,private.crm_guest_data(g,p_venue) data from private.crm_guests g
  where g.account_id=a and g.id in(select guest_id from rs)
 ),st as(
  select * from private.crm_guest_stats_many(a,array(select distinct guest_id from rs where guest_id is not null))
 ),fav as(
  select * from private.crm_guest_fav_tables(a,p_venue,array(select distinct guest_id from rs where guest_id is not null))
 )
 select coalesce(jsonb_agg(o.j order by o.s,o.id)filter(where not o.carry),'[]'),coalesce(jsonb_agg(o.j order by o.s,o.id)filter(where o.carry),'[]') into rows,carry
 from(select rs.carry,rs.starts_at s,rs.id,jsonb_build_object(
   'id',rs.id,'revision',rs.revision,'tableIds',coalesce(tabs.ids,'[]'),'stints',coalesce(tabs.stints,'[]'),'tableSince',coalesce(tabs.since,'{}'),'guestId',rs.guest_id,'startsAt',rs.starts_at,'durationMin',rs.duration_min,
   'partySize',rs.party_size,'state',rs.state,'confirmed',rs.confirmed,'arrivedAt',rs.arrived_at,'finishedAt',rs.finished_at,'channel',rs.channel,
   'wishes',rs.wishes,'wants',rs.wants,'cars',case when details then to_jsonb(rs.cars) else '[]' end,'hookah',rs.hookah,'rulesAck',rs.rules_ack,
   'deposit',rs.deposit-'changedById','createdAt',rs.created_at,
   'guest',case when gs.id is not null then jsonb_build_object(
    'id',gs.id,'name',coalesce(nullif(trim(gs.data->>'name'),''),'без имени'),
    'phone',case when details and gs.phone_key is not null then '+7'||gs.phone_key end,
    'flags',jsonb_build_object('regular',coalesce((gs.data->>'regular')::boolean,false),'faceId',gs.face_id,
     'birthdayToday',coalesce((gs.data->>'day')::integer=extract(day from d)::integer and(gs.data->>'month')::integer=extract(month from d)::integer,false),
     'rulesAck',gs.rules_ack_at is not null),
    'stats',coalesce(st.stats,'{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'),
    'note',case when details then nullif(trim(gs.data->>'note'),'') end,
    -- Анкета по группам (характер, увлечения, напитки, перемещения) — метки «Что важно знать».
    'prefs',case when details then(select coalesce(jsonb_agg(jsonb_build_object('kind',q.k,'values',q.vals) order by q.src),'[]') from(
      select p.src,p.k,jsonb_agg(trim(p.v) order by p.o) vals from(
       select 1 src,'personality' k,e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(gs.data->'personality')='array' then gs.data->'personality' else '[]' end)with ordinality e(v,o)
       union all select 2,'hobbies',e.o,e.v from jsonb_array_elements_text(case when jsonb_typeof(gs.data->'hobbies')='array' then gs.data->'hobbies' else '[]' end)with ordinality e(v,o)
       union all select 3,'alcohol',1,gs.data->>'alcohol' union all select 4,'mobility',1,gs.data->>'mobility')p
      where nullif(trim(p.v),'') is not null group by p.src,p.k)q) else '[]' end,
    'group',gs.data->>'groupTitle','discount',gs.data->'discountPercent',
    'favTables',coalesce(fav.ids,'[]'),
    'cars',case when details then to_jsonb(gs.cars) else '[]' end) end)
   -- Гость с прошлого дня: его рабочая дата — экран открывает бронь в том дне.
   ||case when rs.carry then jsonb_build_object('businessDate',rs.business_date) else '{}' end j
  from rs left join tabs on tabs.reservation_id=rs.id left join gs on gs.id=rs.guest_id left join st on st.guest_id=rs.guest_id left join fav on fav.guest_id=rs.guest_id)o;
 -- Столы: живые и архивные, на которых есть брони этого дня (и гости с прошлых дней).
 select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'hallId',t.hall_id,'code',t.code,'name',t.name,'minGuests',t.min_guests,'maxGuests',t.max_guests,
   'console',t.console,'isVip',t.is_vip,'vipHourPrice',trim_scale(t.vip_hour_price),'sortOrder',t.sort_order,'closedOn',t.closed_on,
   'closedToday',t.closed_on is not distinct from d,'archived',t.archived_at is not null) order by h.sort_order,h.created_at,t.sort_order,t.code),'[]') into tbls
 from public.venue_tables t join public.venue_halls h on h.id=t.hall_id
 where t.account_id=a and t.venue_id=p_venue and(t.archived_at is null or t.id in(
  select x.table_id from public.reservation_tables x join public.reservations r on r.id=x.reservation_id where r.account_id=a and r.venue_id=p_venue and r.business_date=d and not r.voided)
  or(d=today and t.id in(select o.table_id from private.crm_hall_open_seats(a,p_venue)o)));
 select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'sortOrder',h.sort_order) order by h.sort_order,h.created_at),'[]') into halls from public.venue_halls h where h.venue_id=p_venue;
 return jsonb_build_object('venueId',p_venue,'now',now(),'businessDate',d,'timezone',tz,'dayStartHour',dsh,'halls',halls,'tables',tbls,'reservations',rows,'carryOver',carry,
  'canManage',device and can_manage,'canCancel',device and can_cancel,'canSeeDetails',details,'unclosed',unclosed);
end $$;
revoke all on function public.crm_hall_day(uuid,date) from public,anon,service_role;
grant execute on function public.crm_hall_day(uuid,date) to authenticated;

-- Календарь новой брони: сколько броней (не посадок без брони) в каждый рабочий день
-- месяца p_month. Отменённые, неявки и удалённые не считаются.
create function public.crm_hall_month_load(p_venue uuid,p_month date) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid:=private.crm_hall_access(p_venue,'crm.view_reservations');m date;begin
 if p_month is null then raise exception 'Проверьте месяц';end if;
 m:=date_trunc('month',p_month)::date;
 return(select coalesce(jsonb_agg(jsonb_build_object('date',x.d,'count',x.n) order by x.d),'[]') from(
  select r.business_date d,count(*) n from public.reservations r
  where r.account_id=a and r.venue_id=p_venue and r.business_date>=m and r.business_date<(m+interval '1 month')::date
   and not r.voided and r.channel<>'walk_in' and r.state in('booked','seated','finished')
  group by r.business_date)x);
end $$;
revoke all on function public.crm_hall_month_load(uuid,date) from public,anon,service_role;
grant execute on function public.crm_hall_month_load(uuid,date) to authenticated;

-- 7. Поиск гостя для брони — тот же, что в 431, со статистикой по броням. Для новой
-- брони ещё: id гостя целиком (бронь из карточки гостя), любимые столы заведения
-- (от двух визитов за столом), есть ли телефон, когда гость ознакомлен с правилами
-- и номера машин (номера — только с правом на подробности).
create or replace function public.crm_guest_search(p_venue uuid,p_query text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_access(p_venue,array['crm.view_guests','crm.view_reservations','crm.manage_reservations']);q text:=lower(trim(coalesce(p_query,'')));d text;lq text;exact text;gid uuid;today date;details boolean:=public.has_permission('crm.view_guest_details');rows jsonb;pre uuid[];begin
 if length(q)>120 then raise exception 'Слишком длинный запрос';end if;
 if q='' then return '[]';end if;
 d:=regexp_replace(q,'[^0-9]','','g');lq:=ltrim(q,'@');exact:=private.crm_phone_key(q);
 if q~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then gid:=q::uuid;end if;
 -- «Сегодня» — рабочая дата заведения, как в crm_hall_day.
 today:=private.crm_venue_today(p_venue);
 -- Сначала дешёвый отбор по полям гостя и имени в любой ссылке Quick Resto — с запасом;
 -- данные гостя (представляющая ссылка + свои поля) собираются только для отобранных,
 -- а точное условие ниже проверяет уже их.
 if gid is not null then pre:=array[gid];
 else
  select coalesce(array_agg(g.id),'{}') into pre from private.crm_guests g where g.account_id=a and g.archived_at is null and(
   position(q in lower(coalesce(g.local_data->>'name','')))>0
   or g.id in(select l.guest_id from private.crm_guest_links l where l.account_id=a and position(q in lower(coalesce(l.source_data->>'name','')))>0)
   or(details and length(d)>=2 and g.phone_key is not null and(position(d in g.phone_key)>0 or(d~'^[78]' and length(d) between 4 and 11 and left(g.phone_key,length(d)-1)=substr(d,2))))
   or(not details and exact is not null and g.phone_key=exact)
   or(lq<>'' and exists(select 1 from jsonb_array_elements(g.logins)e where position(lq in lower(ltrim(e->>'value','@')))>0)));
 end if;
 with c as(
  select g.id,g.phone_key,g.face_id,g.logins,g.cars,g.rules_ack_at,private.crm_guest_source(g,p_venue)||g.local_data data from private.crm_guests g
  where g.account_id=a and g.archived_at is null and g.id=any(pre)
 ),m as(
  select *,case when id=gid or(exact is not null and phone_key=exact) then 0 when left(lower(coalesce(data->>'name','')),length(q))=q then 1 else 2 end rank from c
  where case when gid is not null then id=gid else position(q in lower(coalesce(data->>'name','')))>0
   -- Без права на подробности — только полный номер или логин целиком: по частям
   -- цифр и логина иначе можно перебрать телефоны гостей.
   or(details and length(d)>=2 and phone_key is not null and(position(d in phone_key)>0 or(d~'^[78]' and length(d) between 4 and 11 and left(phone_key,length(d)-1)=substr(d,2))))
   or(not details and exact is not null and phone_key=exact)
   or(details and length(lq)>=2 and exists(select 1 from jsonb_array_elements(c.logins)e where position(lq in lower(ltrim(e->>'value','@')))>0))
   or(not details and lq<>'' and exists(select 1 from jsonb_array_elements(c.logins)e where lower(ltrim(e->>'value','@'))=lq)) end
  order by rank,lower(data->>'name'),id limit 6
 ),st as(select * from private.crm_guest_stats_many(a,array(select id from m)))
 select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.data->>'name','phone',case when details and m.phone_key is not null then '+7'||m.phone_key end,'group',m.data->>'groupTitle','discount',m.data->'discountPercent',
  'flags',jsonb_build_object('regular',coalesce((m.data->>'regular')::boolean,false),'faceId',m.face_id,'birthdayToday',coalesce((m.data->>'day')::integer=extract(day from today)::integer and(m.data->>'month')::integer=extract(month from today)::integer,false)),
  'stats',coalesce(st.stats,'{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'::jsonb),
  'hasPhone',m.phone_key is not null,'rulesAckAt',m.rules_ack_at,'cars',case when details then to_jsonb(m.cars) else '[]'::jsonb end,
  'favTables',coalesce(fv.ids,'[]'::jsonb))
  order by m.rank,lower(m.data->>'name'),m.id),'[]') into rows from m left join st on st.guest_id=m.id
  left join private.crm_guest_fav_tables(a,p_venue,array(select id from m))fv on fv.guest_id=m.id;
 return rows;
end $$;

-- Рабочая дата заведения сейчас — для сервера (карточка заведения, «Зал»): то же
-- «сегодня», что у базы, без второй копии правила в коде. Только service_role.
create function public.crm_venue_business_date(p_venue uuid) returns date language sql stable security definer set search_path=public,pg_catalog as $$
 select private.crm_venue_today(p_venue)
$$;
revoke all on function public.crm_venue_business_date(uuid) from public,anon,authenticated;
grant execute on function public.crm_venue_business_date(uuid) to service_role;

-- Порядок столов зала одним оператором: p_ids — ровно все живые столы одного зала в новом порядке.
create function public.venue_tables_reorder(p_venue uuid,p_ids uuid[]) returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=public.get_active_account_id();h uuid;cnt integer;begin
 if auth.uid() is null or a is null then raise exception 'Нет доступа к столам';end if;
 -- Заведение аккаунта, не обязательно активное: карточку правят из списка заведений.
 if p_venue is null or not exists(select 1 from public.venues where id=p_venue and account_id=a and archived_at is null) then raise exception 'Заведение изменилось или недоступно';end if;
 if not public.has_venue_permission(p_venue,'org.manage_venues') then raise exception 'Недостаточно прав для изменения столов';end if;
 if p_ids is null or cardinality(p_ids)=0 or(select count(distinct x) from unnest(p_ids)x)<>cardinality(p_ids) then raise exception 'Проверьте порядок столов';end if;
 -- no key update: ссылки строк столов броней (KEY SHARE) команду броней не ждут.
 perform 1 from public.venue_tables where account_id=a and venue_id=p_venue and id=any(p_ids) order by id for no key update;
 select (array_agg(hall_id))[1],count(distinct hall_id),count(*) into h,cnt from public.venue_tables where account_id=a and venue_id=p_venue and id=any(p_ids) and archived_at is null;
 if cnt<>1 or (select count(*) from public.venue_tables where account_id=a and venue_id=p_venue and id=any(p_ids) and archived_at is null)<>cardinality(p_ids) then raise exception 'Столы должны быть из одного зала';end if;
 if exists(select 1 from public.venue_tables where account_id=a and venue_id=p_venue and hall_id=h and archived_at is null and id<>all(p_ids)) then raise exception 'Список столов устарел. Обновите страницу';end if;
 update public.venue_tables t set sort_order=o.pos from unnest(p_ids)with ordinality o(id,pos) where t.id=o.id and t.account_id=a and t.venue_id=p_venue;
end $$;
revoke all on function public.venue_tables_reorder(uuid,uuid[]) from public,anon,service_role;
grant execute on function public.venue_tables_reorder(uuid,uuid[]) to authenticated;

-- Живое обновление «Зала»: экран подписан на брони своего заведения (RLS режет чужие)
-- и по событию только перечитывает день — обратной записи из обработчика нет. Столы брони
-- (reservation_tables) в публикацию не входят: на них никто не подписан, а любая команда
-- со столами меняет и саму бронь (ревизию).
-- Повторный прогон не падает: таблица добавляется, только если её ещё нет в публикации.
do $$declare t text;begin
 foreach t in array array['reservations'] loop
  if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
   execute format('alter publication supabase_realtime add table public.%I',t);
  end if;
 end loop;
end $$;

-- 8. Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего.
do $$declare f text;t text;begin
 foreach f in array array['public.crm_hall_day(uuid,date)','public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)','public.crm_guest_search(uuid,text)','public.venue_tables_reorder(uuid,uuid[])','public.crm_hall_month_load(uuid,date)','public.has_venue_permission(uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'Права на функцию зала не применились: %',f;end if;
 end loop;
 foreach f in array array['private.crm_hall_device_allowed(uuid)','private.crm_hall_access(uuid,text)',
  'private.crm_hall_table_bounds(text,timestamp with time zone,integer,timestamp with time zone,timestamp with time zone,timestamp with time zone)','private.crm_recorded_late(integer,boolean)','private.crm_deposit_stint_hours(timestamp with time zone,integer,timestamp with time zone,timestamp with time zone)','private.crm_reservation_deposit(jsonb,uuid,timestamp with time zone,integer)',
  'private.crm_hall_conflict(uuid,uuid,uuid[],tstzrange,text)','private.crm_guest_stats_many(uuid,uuid[])','private.crm_guest_stats(uuid,uuid)','private.crm_hall_int(jsonb,text,integer,integer,text)',
  'private.crm_hall_ts(jsonb)','private.crm_hall_table_ids(jsonb)','private.crm_hall_check_tables(uuid,uuid,uuid[],date)','private.crm_hall_wants(jsonb)','private.crm_hall_text(jsonb,integer,text)',
  'private.crm_hall_guest(uuid,uuid,jsonb,uuid)','private.crm_hall_occupied(uuid,uuid,uuid,uuid[])','private.crm_hall_open_seats(uuid,uuid)','private.crm_business_day_end(date,text,integer)',
  'private.crm_hall_table_periods(uuid,uuid[],text,timestamp with time zone,integer,timestamp with time zone,timestamp with time zone,boolean)',
  'private.crm_hall_tables_conflict(uuid,uuid,uuid[],text,timestamp with time zone,integer,timestamp with time zone,timestamp with time zone,boolean,text)','private.crm_guest_fav_tables(uuid,uuid,uuid[])','public.venue_tables_touch()',
  'public.venues_purge_reservations()','public.venue_tables_guard_bookings()','public.crm_venue_business_date(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') then raise exception 'Внутренняя функция зала доступна снаружи: %',f;end if;
 end loop;
 foreach t in array array['public.reservations','public.reservation_tables'] loop
  if has_any_column_privilege('anon',t,'select') or has_table_privilege('authenticated',t,'insert') or has_table_privilege('authenticated',t,'update') or has_table_privilege('authenticated',t,'delete') or not has_any_column_privilege('authenticated',t,'select') then raise exception 'Права на таблицу броней не применились: %',t;end if;
 end loop;
 -- Номера машин брони — только через crm_hall_day с правом на подробности.
 if has_column_privilege('authenticated','public.reservations','cars','select') or has_table_privilege('authenticated','public.reservations','select')
  or not has_column_privilege('authenticated','public.reservations','state','select') then raise exception 'Номера машин брони читаются в обход права на подробности';end if;
 if has_table_privilege('anon','public.venue_tables','select') or has_column_privilege('authenticated','public.venue_tables','account_id','update') or has_column_privilege('authenticated','public.venue_tables','venue_id','update')
  or not has_column_privilege('authenticated','public.venue_tables','name','update') then raise exception 'Права на столы заведения не применились';end if;
 if not has_function_privilege('service_role','public.crm_venue_business_date(uuid)','execute') then raise exception 'Рабочая дата заведения недоступна серверу';end if;
 -- Политики, которые создаёт или меняет миграция, — только для authenticated (anon до них не доходит).
 if exists(select 1 from pg_policies where((schemaname='public' and tablename in('venue_tables','venue_halls','reservations','reservation_tables'))
   or(schemaname='public' and tablename='audit_logs' and policyname='crm_reservation_audit_read')) and roles<>'{authenticated}'::name[]) then
  raise exception 'Политики столов, залов и броней должны быть только для authenticated';end if;
 -- Политики столов и залов — по праву в заведении строки, не в активном.
 if exists(select 1 from pg_policies where schemaname='public' and tablename in('venue_tables','venue_halls')
   and coalesce(qual,'')||coalesce(with_check,'') not like '%has_venue_permission%') then raise exception 'Политики столов и залов не смотрят право в заведении';end if;
 if has_table_privilege('authenticated','private.crm_reservation_requests','select') or has_table_privilege('service_role','private.crm_reservation_requests','select') then raise exception 'Запросы команды броней доступны снаружи';end if;
 if (select count(*) from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='reservations')<>1 then raise exception 'Брони не попали в публикацию живых изменений';end if;
end $$;
commit;
