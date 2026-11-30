begin;
-- Гости: статистика клиентов Quick Resto — дата регистрации, чеки, без пустых гостей.
-- Накат на прод: от supabase_admin (владелец пересоздаваемых функций гостей), подачей
-- через stdin без psql -1 — у миграции свои begin/commit; перед этим пробный прогон с
-- rollback. Порядок с 468 и приложением — в шапке 468.
-- Решения владельца (30.11.2026):
-- * «С нами с» — самая ранняя из дат: карточка у нас, источники гостя (Notion, Glide, бот),
--   регистрация клиента в Quick Resto и его первый чек.
-- * Клиентов Quick Resto без чеков не переносим. Уже перенесённых удаляет отдельная
--   команда (crm_guest_qr_cleanup) после того, как владелец увидел число (…_preview).
-- * В сводке гостя (crm_guest_detail, qrStats) — регистрация в Quick Resto, число чеков,
--   первый и последний чек; оборот хранится, но не показывается.
--
-- Откуда что берётся (только чтение Quick Resto, обработчик — в приложении):
-- * дата регистрации — карточка клиента (createTime), по одному запросу на клиента;
-- * чеки — накопления бонусов (crm.customer.accrual): строка — операция по чеку клиента
--   (id клиента, id чека, regTime, сумма чека, APPROVED/CANCELLED). Отчёт гостей и чек
--   (front.orders) ссылку «клиент — чек» не дают. Накопления читаются общим списком по
--   убыванию regTime: сначала полный проход (backfill), затем дочитывание новых строк
--   до курсора (incremental).
-- Операции накоплений хранятся строкой на операцию (private.crm_guest_qr_checks, ключ —
-- id операции в Quick Resto): повтор той же строки не удваивает счёт, а строки — основа
-- будущих визитов по чекам. Агрегаты клиента (private.crm_guest_qr_stats)
-- пересчитываются из операций и не зависят от порядка, в котором пришли страницы.

-- 1. Таблицы. id клиента Quick Resto свой у каждого заведения — ключ (заведение, клиент).
create table private.crm_guest_qr_stats(
 account_id uuid not null,
 venue_id uuid not null,
 qr_id bigint not null check(qr_id>0),
 -- Дата регистрации клиента в Quick Resto и когда её прочитали (null — ещё не читали).
 created_at_qr timestamptz,
 created_read_at timestamptz,
 -- Учтённые чеки (разные id чеков, у которых есть операция APPROVED), первый и последний
 -- чек, оборот — сумма этих чеков.
 checks integer not null default 0 check(checks>=0),
 first_check_at timestamptz,
 last_check_at timestamptz,
 turnover numeric not null default 0,
 stats_at timestamptz,
 -- У клиента хоть раз была сохранена операция APPROVED (даже если потом её отменили):
 -- такой гость никогда не удаляется как «без чеков». Однажды поднятый, не опускается.
 ever_checked boolean not null default false,
 primary key(venue_id,qr_id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
create index crm_guest_qr_stats_scope on private.crm_guest_qr_stats(account_id,venue_id);
alter table private.crm_guest_qr_stats enable row level security;
revoke all on private.crm_guest_qr_stats from public,anon,authenticated,service_role;

-- Операция накоплений по чеку клиента: одна строка на операцию (tran_id — id строки
-- накоплений в Quick Resto). У одного чека бывает несколько операций (начисление,
-- списание бонусов, отмена). Повторное чтение той же операции обновляет только её
-- статус, сумму, время и клиента — так ловится поздняя отмена именно этой операции;
-- чужие операции чека не трогаются. Чек учтён, если хоть одна его операция APPROVED
-- (bool_or), — от порядка страниц это не зависит.
-- total — сумма чека (totalSum накопления), а не сумма бонусов; может быть
-- отрицательной (возврат). Персональных данных нет.
create table private.crm_guest_qr_checks(
 account_id uuid not null,
 venue_id uuid not null,
 tran_id text not null check(length(tran_id) between 1 and 100),
 order_id bigint not null check(order_id>0),
 qr_id bigint not null check(qr_id>0),
 reg_time timestamptz not null,
 total numeric not null,
 approved boolean not null,
 primary key(venue_id,tran_id),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
create index crm_guest_qr_checks_client on private.crm_guest_qr_checks(venue_id,qr_id);
create index crm_guest_qr_checks_order on private.crm_guest_qr_checks(venue_id,order_id);
create index crm_guest_qr_checks_scope on private.crm_guest_qr_checks(account_id,venue_id);
alter table private.crm_guest_qr_checks enable row level security;
revoke all on private.crm_guest_qr_checks from public,anon,authenticated,service_role;

-- Чтение накоплений заведения.
-- phase: backfill — первый полный проход ещё идёт; incremental — дочитывание новых строк.
-- read_offset — start следующей страницы текущего прохода (0 — проход начинается заново);
-- он же — сколько строк прочитано в проходе до этой страницы.
-- run_top — самая поздняя строка текущего прохода; в конце прохода она становится курсором.
-- cursor_reg_time — regTime последней учтённой строки, не позже момента закрытия прохода
-- (касса со спешащими часами не уводит его вперёд).
-- run_top_tran / cursor_tran — то же для id операции. Список Quick Resto идёт по id по
-- убыванию, а regTime у строк с офлайн-касс отстаёт: дочитывание останавливается по id.
-- full_read_at — когда первый полный проход закончился: только после него «нет чеков»
-- значит «нет чеков». Полный проход закрывается только непустым и только пустой
-- страницей после последней (конец списка подтверждён): оборванное или пустое чтение
-- сделало бы «без чеков» всех клиентов.
-- full_pass_rows — строк в том полном проходе; last_pass_rows и last_run_at — последний
-- законченный проход. Полный проход, после которого у заведения нет ни одной операции,
-- тоже не закрывается.
create table private.crm_guest_qr_accrual_reads(
 venue_id uuid primary key,
 account_id uuid not null,
 phase text not null default 'backfill' check(phase in('backfill','incremental')),
 read_offset integer not null default 0 check(read_offset>=0),
 run_top timestamptz,
 cursor_reg_time timestamptz,
 run_top_tran bigint check(run_top_tran>0),
 cursor_tran bigint check(cursor_tran>0),
 full_read_at timestamptz,
 full_pass_rows integer check(full_pass_rows>0),
 last_pass_rows integer check(last_pass_rows>=0),
 -- Строки с датой вне 2000…завтра, пропущенные в текущем проходе, в полном проходе и в
 -- последнем законченном.
 pass_skipped integer not null default 0 check(pass_skipped>=0),
 full_pass_skipped integer check(full_pass_skipped>=0),
 last_pass_skipped integer check(last_pass_skipped>=0),
 last_run_at timestamptz,
 updated_at timestamptz not null default now(),
 check((full_read_at is null)=(full_pass_rows is null)),
 foreign key(account_id,venue_id) references public.venues(account_id,id) on delete cascade
);
create index crm_guest_qr_accrual_reads_scope on private.crm_guest_qr_accrual_reads(account_id,venue_id);
alter table private.crm_guest_qr_accrual_reads enable row level security;
revoke all on private.crm_guest_qr_accrual_reads from public,anon,authenticated,service_role;

-- 2. Помощники.
-- Аккаунт живого заведения (сервисные функции получают только заведение).
create function private.crm_guest_qr_venue(v uuid) returns uuid language plpgsql set search_path='' as $$
declare a uuid;begin
 select account_id into a from public.venues where id=v and archived_at is null for share;
 if a is null then raise exception 'Заведение недоступно';end if;
 return a;
end $$;
revoke all on function private.crm_guest_qr_venue(uuid) from public,anon,authenticated,service_role;
-- Строка ISO 8601 с поясом (как Date.toISOString).
create function private.crm_guest_qr_iso_ok(x jsonb) returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(x)='string' and (x#>>'{}')~'^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$',false)
$$;
revoke all on function private.crm_guest_qr_iso_ok(jsonb) from public,anon,authenticated,service_role;
-- Дата из JSON: строка ISO 8601 с поясом, не раньше 2000 года и не позже завтрашнего дня;
-- иначе null (вызывающий решает: отказ, «дата неизвестна» или пропуск строки).
-- plpgsql, а не sql: встроенная sql-функция с константой могла бы привести строку к дате
-- ещё при планировании, до проверки формата.
create function private.crm_guest_qr_iso(x jsonb) returns timestamptz language plpgsql stable set search_path='' as $$
declare t timestamptz;begin
 if not private.crm_guest_qr_iso_ok(x) then return null;end if;
 t:=(x#>>'{}')::timestamptz;
 if t<'2000-01-01T00:00:00Z'::timestamptz or t>now()+interval '1 day' then return null;end if;
 return t;
end $$;
revoke all on function private.crm_guest_qr_iso(jsonb) from public,anon,authenticated,service_role;
-- Базовая группа гостей заведения — «Welcome», куда Quick Resto кладёт всех: среди групп
-- с автоматическим переходом (promotable; удалённых в справочнике чтения уже нет) та
-- единственная, у которой и наименьший порог (minTotalAmount, в справочнике — threshold),
-- и наименьшая скидка. Такой группы нет (две группы делят и порог, и скидку; у группы с
-- наименьшим порогом скидка не наименьшая; справочника нет) — базовой группы нет, и
-- клиенты с любой группой не пропускаются и не удаляются. Ручные группы (не promotable,
-- например Staff) базовой не бывают.
create function private.crm_guest_qr_base_group(groups jsonb) returns bigint language sql immutable set search_path='' as $$
 with g as(select(x->>'id')::bigint id,(x->>'threshold')::numeric thr,(x->>'discountPercent')::numeric disc
   from jsonb_array_elements(case when jsonb_typeof(groups)='array' then groups else '[]'::jsonb end) x where x->'promotable'='true'::jsonb),
  m as(select min(thr) thr,min(disc) disc from g)
 select case when count(*)=1 then min(g.id) end from g cross join m where g.thr=m.thr and g.disc=m.disc
$$;
revoke all on function private.crm_guest_qr_base_group(jsonb) from public,anon,authenticated,service_role;
-- У клиента заведения v точно нет чеков: первый полный проход накоплений закончился, а
-- учтённого чека у клиента нет (нет строки статистики — тоже нет чеков: накопления
-- читаются по всем клиентам сразу). Пока проход не закончился — неизвестно (false).
-- Свежесть прохода здесь не проверяется: сохранение чтения гостей пропускает по
-- последнему полному проходу и при стоящей полосе (иначе после удаления гостей без чеков
-- все они завелись бы заново). Устаревшие накопления запрещают только удаление
-- (crm_guest_qr_cleanup_ids).
create function private.crm_guest_qr_no_checks(v uuid,q bigint) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from private.crm_guest_qr_accrual_reads r where r.venue_id=v and r.full_read_at is not null)
  and not exists(select 1 from private.crm_guest_qr_stats s where s.venue_id=v and s.qr_id=q and s.checks>0)
$$;
revoke all on function private.crm_guest_qr_no_checks(uuid,bigint) from public,anon,authenticated,service_role;
-- Клиента можно не переносить (и удалить перенесённого): чеков точно нет и группа —
-- базовая или никакой. Группу со скидкой выше базовой ставит сотрудник руками — такой
-- клиент наш гость и без чеков (решение владельца 30.11.2026).
-- Никогда не null: клиент с группой при пустом справочнике (базовой группы нет) — не
-- пропускается и не удаляется.
create function private.crm_guest_qr_skippable(v uuid,q bigint,group_id bigint,base_group bigint) returns boolean language sql stable set search_path='' as $$
 select coalesce((group_id is null or group_id=base_group) and private.crm_guest_qr_no_checks(v,q),false)
$$;
revoke all on function private.crm_guest_qr_skippable(uuid,bigint,bigint,bigint) from public,anon,authenticated,service_role;
-- В чтении facts заведения v (справочник групп groups) есть клиент, которого сохранение
-- перенесло бы сейчас: связи нет, и пропустить его нельзя. Так клиент, пропущенный без
-- чеков, появляется у нас, когда у него появился чек, даже если сами данные клиентов в
-- Quick Resto не менялись.
create function private.crm_guest_qr_unpublished(v uuid,facts jsonb,groups jsonb) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from jsonb_array_elements(facts) f cross join(select private.crm_guest_qr_base_group(groups) base) b
  where not exists(select 1 from private.crm_guest_links l where l.venue_id=v and l.qr_id=(f->>'id')::bigint)
   and not private.crm_guest_qr_skippable(v,(f->>'id')::bigint,(f->>'groupId')::bigint,b.base))
$$;
revoke all on function private.crm_guest_qr_unpublished(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

-- 3. Сервисные функции обработчика (только service_role).
-- Даты регистрации пачкой: [{"qrId":123,"createdAt":"2024-05-01T10:00:00.000Z"|null}], не
-- больше 5 000 строк и 1 МБ. null или дата вне 2000-01-01…завтра — даты нет: клиент
-- считается прочитанным (плохая карточка не держит обработчик) и снова попадает в очередь
-- crm_guest_qr_created_missing через неделю; прежняя дата не стирается. Строка не в
-- формате ISO — отказ (ошибка обработчика). {"saved":n,"unknown":<сколько без даты>}.
create function public.crm_guest_qr_created_save(p_venue uuid,p_rows jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);n integer;unknown integer;begin
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>5000 or octet_length(p_rows::text)>1000000 then raise exception 'Проверьте пачку дат регистрации клиентов Quick Resto';end if;
 if exists(select 1 from jsonb_array_elements(p_rows) r where case when jsonb_typeof(r)<>'object' then true else
   not r?&array['qrId','createdAt'] or r-array['qrId','createdAt']<>'{}' or jsonb_typeof(r->'qrId')<>'number' or (r->>'qrId')!~'^[1-9][0-9]{0,15}$'
   or (r->'createdAt'<>'null'::jsonb and not private.crm_guest_qr_iso_ok(r->'createdAt')) end) then
  raise exception 'Проверьте дату регистрации клиента Quick Resto';
 end if;
 if (select count(*)<>count(distinct r->>'qrId') from jsonb_array_elements(p_rows) r) then raise exception 'Клиент Quick Resto повторяется в пачке дат регистрации';end if;
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,created_at_qr,created_read_at)
  select a,p_venue,(r->>'qrId')::bigint,private.crm_guest_qr_iso(r->'createdAt'),now() from jsonb_array_elements(p_rows) r
  on conflict(venue_id,qr_id) do update set created_at_qr=coalesce(excluded.created_at_qr,private.crm_guest_qr_stats.created_at_qr),created_read_at=excluded.created_read_at;
 get diagnostics n=row_count;
 select count(*) into unknown from jsonb_array_elements(p_rows) r where private.crm_guest_qr_iso(r->'createdAt') is null;
 return jsonb_build_object('saved',n,'unknown',unknown);
end $$;
revoke all on function public.crm_guest_qr_created_save(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_created_save(uuid,jsonb) to service_role;

-- Клиенты заведения, чью дату регистрации ещё не читали: из последнего сохранённого
-- чтения гостей и связей. Сначала клиенты, у которых есть карточка гостя, затем новые
-- (по убыванию id). В конце очереди — прочитанные без даты, если читали больше недели
-- назад: разовый сбой карточки не оставляет клиента без даты навсегда.
-- {"ids":[…],"remaining":<всего в очереди>}; p_limit — от 1 до 5 000.
create function public.crm_guest_qr_created_missing(p_venue uuid,p_limit integer default 500) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);ids jsonb;n bigint;begin
 if p_limit is null or p_limit not between 1 and 5000 then raise exception 'Проверьте размер пачки клиентов Quick Resto';end if;
 with clients as(
  select(f->>'id')::bigint qr_id from private.crm_guest_sources s cross join jsonb_array_elements(s.facts) f where s.venue_id=p_venue and s.account_id=a
  union select l.qr_id from private.crm_guest_links l where l.account_id=a and l.venue_id=p_venue
 ),missing as(
  select c.qr_id,exists(select 1 from private.crm_guest_links l where l.venue_id=p_venue and l.qr_id=c.qr_id) linked,st.created_read_at retry_after
  from clients c left join private.crm_guest_qr_stats st on st.venue_id=p_venue and st.qr_id=c.qr_id
  where st.created_read_at is null or(st.created_at_qr is null and st.created_read_at<now()-interval '7 days')
 )select(select count(*) from missing),(select coalesce(jsonb_agg(m.qr_id order by m.retry_after nulls first,m.linked desc,m.qr_id desc),'[]') from(select * from missing order by retry_after nulls first,linked desc,qr_id desc limit p_limit)m) into n,ids;
 return jsonb_build_object('ids',ids,'remaining',n);
end $$;
revoke all on function public.crm_guest_qr_created_missing(uuid,integer) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_created_missing(uuid,integer) to service_role;

-- Состояние чтения накоплений: {"phase":"backfill"|"incremental","offset":N,"cursor":ISO|null,
-- "cursorTranId":N|null (наибольший id операции прочитанных проходов),
-- "fullReadAt":ISO|null,"fullPassRows":N|null,"fullPassSkipped":N|null,"lastPassRows":N|null,
-- "lastPassSkipped":N|null,"lastRunAt":ISO|null}.
-- Заведение, где чтения ещё не было, — backfill с 0.
create function public.crm_guest_qr_accrual_state(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);s private.crm_guest_qr_accrual_reads;begin
 select * into s from private.crm_guest_qr_accrual_reads where venue_id=p_venue and account_id=a;
 return jsonb_build_object('phase',coalesce(s.phase,'backfill'),'offset',coalesce(s.read_offset,0),'cursor',s.cursor_reg_time,'cursorTranId',s.cursor_tran,'fullReadAt',s.full_read_at,
  'fullPassRows',s.full_pass_rows,'fullPassSkipped',s.full_pass_skipped,'lastPassRows',s.last_pass_rows,'lastPassSkipped',s.last_pass_skipped,'lastRunAt',s.last_run_at);
end $$;
revoke all on function public.crm_guest_qr_accrual_state(uuid) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_accrual_state(uuid) to service_role;

-- Страница накоплений.
-- p_offset — start, с которого прочитана страница (0 — проход заново, иначе ровно offset
-- из состояния: две копии обработчика не перемежают страницы); p_fetched — сколько строк
-- отдал Quick Resto (offset следующей страницы — p_offset+p_fetched; строки без клиента
-- или чека обработчик может не передавать).
-- p_last — проход закончен; тогда p_pass_rows — сколько строк обработчик прочитал за
-- весь проход (должно быть p_offset+p_fetched). Полный проход (фаза backfill)
-- закрывается только пустой страницей после последней (p_fetched=0 — конец списка
-- подтверждён) и только непустым (p_pass_rows>0); иначе отказ, состояние не меняется.
-- Дочитывание (incremental) закрывается на курсоре любой страницей.
-- p_rows — не больше 5 000 строк и 2 МБ:
-- [{"tranId":"77","qrId":1,"orderId":2,"regTime":"2026-11-30T12:00:00.000Z","total":1500.5,"approved":true}];
-- tranId — id строки накоплений в Quick Resto (строкой, 1–100 символов).
-- regTime не в формате ISO — отказ (ошибка обработчика). Дата в формате, но раньше 2000
-- года или позже завтра — строка пропускается и считается в skippedRows (и в пропущенных
-- за проход), страница проходит. total может быть
-- отрицательным (возврат) — сумма чека берётся как есть.
-- Строки идемпотентны: повтор той же строки не меняет счёт. Агрегаты клиентов страницы
-- пересчитываются из всех сохранённых операций их чеков.
create function public.crm_guest_qr_accruals_save(p_venue uuid,p_offset integer,p_fetched integer,p_rows jsonb,p_last boolean,p_pass_rows integer default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);s private.crm_guest_qr_accrual_reads;good jsonb;skipped integer;touched bigint[];page_top timestamptz;top timestamptz;page_tran bigint;top_tran bigint;n integer;begin
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>5000 or octet_length(p_rows::text)>2000000
  or p_offset is null or p_offset<0 or p_fetched is null or p_fetched<jsonb_array_length(p_rows) or p_fetched>5000 or p_last is null then
  raise exception 'Проверьте страницу накоплений Quick Resto';
 end if;
 if exists(select 1 from jsonb_array_elements(p_rows) r where case when jsonb_typeof(r)<>'object' then true else
   not r?&array['tranId','qrId','orderId','regTime','total','approved'] or r-array['tranId','qrId','orderId','regTime','total','approved']<>'{}'
   or jsonb_typeof(r->'tranId')<>'string' or length(r->>'tranId') not between 1 and 100
   or jsonb_typeof(r->'qrId')<>'number' or (r->>'qrId')!~'^[1-9][0-9]{0,15}$' or jsonb_typeof(r->'orderId')<>'number' or (r->>'orderId')!~'^[1-9][0-9]{0,15}$'
   or jsonb_typeof(r->'approved')<>'boolean' or not private.crm_guest_qr_iso_ok(r->'regTime')
   or case when jsonb_typeof(r->'total')='number' then abs((r->>'total')::numeric)>=1e12 else true end end) then
  raise exception 'Проверьте строку накоплений Quick Resto';
 end if;
 select coalesce(jsonb_agg(r),'[]') into good from jsonb_array_elements(p_rows) r where private.crm_guest_qr_iso(r->'regTime') is not null;
 skipped:=jsonb_array_length(p_rows)-jsonb_array_length(good);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-qr-accruals:'||p_venue,0));
 insert into private.crm_guest_qr_accrual_reads(venue_id,account_id) values(p_venue,a) on conflict(venue_id) do nothing;
 select * into s from private.crm_guest_qr_accrual_reads where venue_id=p_venue for update;
 if s.account_id<>a then raise exception 'Заведение недоступно';end if;
 if p_offset<>0 and p_offset<>s.read_offset then raise exception 'Чтение накоплений Quick Resto ушло дальше: следующая страница — с %',s.read_offset;end if;
 if p_last then
  if p_pass_rows is distinct from p_offset+p_fetched then raise exception 'Число строк прохода накоплений Quick Resto не совпало: прочитано %, передано %',p_offset+p_fetched,p_pass_rows;end if;
  if s.phase='backfill' and p_fetched<>0 then raise exception 'Полный проход накоплений Quick Resto не подтверждён: после последней страницы нужна пустая';end if;
  if s.phase='backfill' and p_pass_rows=0 then raise exception 'Полный проход накоплений Quick Resto пустой — чеки не подтверждены';end if;
 end if;
 s.pass_skipped:=case when p_offset=0 then 0 else s.pass_skipped end+skipped;
 -- Клиенты, чьи агрегаты меняются: из страницы и прежние владельцы этих операций.
 touched:=array(select(r->>'qrId')::bigint from jsonb_array_elements(good) r
  union select c.qr_id from private.crm_guest_qr_checks c where c.venue_id=p_venue and c.tran_id in(select r->>'tranId' from jsonb_array_elements(good) r));
 -- Операция — своя строка; повтор той же операции на странице — одна строка (сначала
 -- APPROVED). Повторное чтение операции обновляет только её; без изменений строка не
 -- переписывается.
 insert into private.crm_guest_qr_checks(account_id,venue_id,tran_id,order_id,qr_id,reg_time,total,approved)
  select distinct on(x.tran) a,p_venue,x.tran,x.o,x.q,x.t,x.total,x.ok from(
   select r->>'tranId' tran,(r->>'orderId')::bigint o,(r->>'qrId')::bigint q,private.crm_guest_qr_iso(r->'regTime') t,(r->>'total')::numeric total,(r->>'approved')::boolean ok from jsonb_array_elements(good) r
  )x order by x.tran,x.ok desc,x.t
  on conflict(venue_id,tran_id) do update set order_id=excluded.order_id,qr_id=excluded.qr_id,reg_time=excluded.reg_time,total=excluded.total,approved=excluded.approved
   where(private.crm_guest_qr_checks.order_id,private.crm_guest_qr_checks.qr_id,private.crm_guest_qr_checks.reg_time,private.crm_guest_qr_checks.total,private.crm_guest_qr_checks.approved)
    is distinct from(excluded.order_id,excluded.qr_id,excluded.reg_time,excluded.total,excluded.approved);
 get diagnostics n=row_count;
 -- Чек клиента учтён, если хоть одна его операция APPROVED; время чека — самая ранняя
 -- APPROVED-операция, сумма — её сумма (у операций одного чека totalSum один).
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,first_check_at,last_check_at,turnover,stats_at,ever_checked)
  select a,p_venue,t.q,c.n,c.f,c.l,coalesce(c.total,0),now(),c.n>0 from unnest(touched) t(q)
  cross join lateral(select count(*)::integer n,min(o.at) f,max(o.at) l,sum(o.total) total from(
    select min(k.reg_time) filter(where k.approved) at,(array_agg(k.total order by k.reg_time,k.tran_id) filter(where k.approved))[1] total
    from private.crm_guest_qr_checks k where k.venue_id=p_venue and k.qr_id=t.q group by k.order_id having bool_or(k.approved)) o) c
  on conflict(venue_id,qr_id) do update set checks=excluded.checks,first_check_at=excluded.first_check_at,last_check_at=excluded.last_check_at,turnover=excluded.turnover,stats_at=excluded.stats_at,
   ever_checked=private.crm_guest_qr_stats.ever_checked or excluded.ever_checked;
 select max(private.crm_guest_qr_iso(r->'regTime')) into page_top from jsonb_array_elements(good) r;
 top:=greatest(case when p_offset=0 then null else s.run_top end,page_top);
 -- Наибольший id операции прохода (id Quick Resto — число; строки с невозможной датой тоже
 -- в счёт: порядок списка от даты не зависит).
 select max((r->>'tranId')::bigint) into page_tran from jsonb_array_elements(p_rows) r where r->>'tranId'~'^[1-9][0-9]{0,17}$';
 top_tran:=greatest(case when p_offset=0 then null else s.run_top_tran end,page_tran);
 if p_last and s.phase='backfill' and not exists(select 1 from private.crm_guest_qr_checks where venue_id=p_venue) then
  raise exception 'Полный проход накоплений Quick Resto не дал ни одной операции — чеки не подтверждены';
 end if;
 if p_last then
  -- В SET справа — прежние значения строки: phase ещё прежняя фаза.
  update private.crm_guest_qr_accrual_reads set phase='incremental',read_offset=0,run_top=null,cursor_reg_time=least(greatest(cursor_reg_time,top),now()),run_top_tran=null,cursor_tran=greatest(cursor_tran,top_tran),
   full_read_at=case when phase='backfill' then now() else full_read_at end,full_pass_rows=case when phase='backfill' then p_pass_rows else full_pass_rows end,
   full_pass_skipped=case when phase='backfill' then s.pass_skipped else full_pass_skipped end,
   last_pass_rows=p_pass_rows,last_pass_skipped=s.pass_skipped,pass_skipped=0,last_run_at=now(),updated_at=now() where venue_id=p_venue returning * into s;
 else
  update private.crm_guest_qr_accrual_reads set read_offset=p_offset+p_fetched,run_top=top,run_top_tran=top_tran,pass_skipped=s.pass_skipped,updated_at=now() where venue_id=p_venue returning * into s;
 end if;
 return jsonb_build_object('saved',n,'skippedRows',skipped,'clients',coalesce(array_length(touched,1),0),'phase',s.phase,'offset',s.read_offset,'cursor',s.cursor_reg_time,
  'fullReadAt',s.full_read_at,'passRows',case when p_last then p_pass_rows else s.read_offset end);
end $$;
revoke all on function public.crm_guest_qr_accruals_save(uuid,integer,integer,jsonb,boolean,integer) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_accruals_save(uuid,integer,integer,jsonb,boolean,integer) to service_role;

-- 4. Сохранение чтения гостей (тела — из 431).
-- crm_guest_publish: неизменённый источник больше не закрывает задание сразу, если в нём
-- есть клиент без карточки, которого сейчас перенесли бы (у него появился чек).
create or replace function public.crm_guest_publish(p_job uuid,p_lease uuid,p_facts jsonb,p_provider text,p_groups jsonb,p_verified_groups jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.crm_guest_jobs;s private.crm_guest_sources;first_sorted jsonb;second_sorted jsonb;hash text;dups jsonb;begin
 select * into j from private.crm_guest_jobs where id=p_job and state='running' and phase='verify' and lease=p_lease and claimed_at>now()-interval '2 minutes' for update;
 if not found then raise exception 'Чтение передано другому обработчику';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||j.venue_id,0));
 perform 1 from public.venues where id=j.venue_id and account_id=j.account_id and archived_at is null for share;if not found then raise exception 'Заведение недоступно';end if;
 if p_provider is distinct from j.payload->>'provider' or p_provider is distinct from private.finance_execution_provider(j.account_id,j.venue_id) then raise exception 'Подключение изменилось до сохранения гостей';end if;
 if not exists(select 1 from public.sales_settings where account_id=j.account_id and venue_id=j.venue_id and timezone=j.request->>'timezone' and day_start_hour=(j.request->>'dayStartHour')::integer) then raise exception 'Настройки источника изменились';end if;
 perform private.crm_guest_facts_valid(p_facts);
 if exists(select 1 from jsonb_array_elements(p_facts)f where (f->>'groupId' is null and(f->>'groupTitle' is not null or f->>'discountPercent' is not null))or(f->>'groupId'is not null and not exists(select 1 from jsonb_array_elements(p_groups)grp where grp->>'id'=f->>'groupId'and grp->'title'=f->'groupTitle'and grp->'discountPercent'=f->'discountPercent')))then raise exception 'Группа и скидка гостя не совпали со справочником';end if;
 perform private.crm_guest_groups_valid(p_groups);
 if p_groups is distinct from p_verified_groups or p_groups is distinct from j.payload->'groups' or (j.cursor>0 and p_verified_groups is distinct from j.payload->'verifiedGroups') then raise exception 'Два прохода групп гостей не совпали';end if;
 select coalesce(jsonb_agg(x order by(x->>'id')::bigint),'[]') into first_sorted from jsonb_array_elements(j.payload->'first')x;
 select coalesce(jsonb_agg(x order by(x->>'id')::bigint),'[]') into second_sorted from jsonb_array_elements(j.payload->'second')x;
 if first_sorted is distinct from second_sorted or first_sorted is distinct from p_facts or j.cursor<>jsonb_array_length(p_facts) then raise exception 'Два прохода гостей не совпали';end if;
 select * into s from private.crm_guest_sources where venue_id=j.venue_id for update;
 if found and s.provider<>p_provider then raise exception 'Источник гостей изменился. Нужна сверка прежних связей';end if;
 if s.version is not null and jsonb_array_length(s.facts)>0 and jsonb_array_length(p_facts)=0 then raise exception 'Пустой источник требует проверки перед заменой базы';end if;
 hash:=md5(jsonb_build_object('provider',p_provider,'facts',p_facts,'groups',p_groups)::text);
 if s.source_hash is not distinct from hash and not private.crm_guest_qr_unpublished(j.venue_id,p_facts,p_groups) then
  -- Источник не изменился и переносить некого: одна короткая транзакция, как раньше.
  update private.crm_guest_sources set checked_at=now() where venue_id=j.venue_id;
  perform private.crm_guest_notify_due(j.account_id,j.venue_id);
  update private.crm_guest_jobs set state='done',lease=null,claimed_at=null,last_error=null,payload='{}',progress='{}',updated_at=now() where id=j.id;
  return jsonb_build_object('done',true,'created',0,'changed',0,'version',s.version,'rows',jsonb_array_length(p_facts));
 end if;
 -- Номера, общие для нескольких клиентов чтения, считаются один раз на всё чтение.
 select coalesce(jsonb_agg(d.k),'[]') into dups from(select x.k from(select private.crm_first_phone_key(f->>'contacts')k from jsonb_array_elements(p_facts)f)x where x.k is not null group by x.k having count(*)>1)d;
 update private.crm_guest_jobs set phase='publish',cursor=0,payload=jsonb_build_object('provider',p_provider,'groups',p_groups,'facts',p_facts),
  progress=jsonb_build_object('hash',hash,'version',coalesce(s.version,0)+1,'created',0,'changed',0,'dupKeys',dups),claimed_at=now(),updated_at=now() where id=j.id;
 return jsonb_build_object('done',false,'cursor',0,'rows',jsonb_array_length(p_facts));
end $$;

-- crm_guest_publish_next: новый гость из клиента Quick Resto не заводится, если у клиента
-- точно нет чеков и группа базовая или никакой (crm_guest_qr_skippable). Привязка к уже известному гостю по телефону и
-- обновление существующих связей — как раньше. Пропущенный клиент не получает ни гостя,
-- ни связи, ни истории и переносится следующим сохранением, когда у него появится чек.
create or replace function public.crm_guest_publish_next(p_job uuid,p_lease uuid,p_release boolean default false) returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.crm_guest_jobs;g private.crm_guests;l private.crm_guest_links;r jsonb;data jsonb;before_data jsonb;k text;dup_keys text[];matched boolean;conflict text;other uuid;total integer;next_cursor integer;marked integer:=0;created_n integer:=0;changed_n integer:=0;skipped_n integer:=0;base_group bigint;
 shared_phone constant text:='Этот телефон указан у нескольких клиентов Quick Resto заведения. Карточки не объединены — проверьте контакты';begin
 select * into j from private.crm_guest_jobs where id=p_job and state='running' and phase='publish' and lease=p_lease and claimed_at>now()-interval '2 minutes' for update;
 if not found then raise exception 'Чтение передано другому обработчику';end if;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||j.venue_id,0));
 -- Исключительная блокировка телефонов аккаунта — на одну часть (см. crm_guest_phone_lock).
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||j.account_id,0));
 perform 1 from public.venues where id=j.venue_id and account_id=j.account_id and archived_at is null for share;if not found then raise exception 'Заведение недоступно';end if;
 if j.payload->>'provider' is distinct from private.finance_execution_provider(j.account_id,j.venue_id) then raise exception 'Подключение изменилось до сохранения гостей';end if;
 total:=jsonb_array_length(j.payload->'facts');next_cursor:=least(j.cursor+500,total);
 dup_keys:=array(select jsonb_array_elements_text(j.progress->'dupKeys'));
 base_group:=private.crm_guest_qr_base_group(j.payload->'groups');
 for r,k in select f.value,private.crm_first_phone_key(f.value->>'contacts') from jsonb_array_elements(j.payload->'facts')with ordinality f(value,n) where f.n>j.cursor and f.n<=next_cursor order by f.n loop
  data:=r-'id';
  select * into l from private.crm_guest_links where venue_id=j.venue_id and qr_id=(r->>'id')::bigint for update;
  if not found then
   matched:=false;conflict:=null;other:=null;
   -- Один телефон у нескольких клиентов этого чтения (общий, «служебный» номер или
   -- дубль в Quick Resto) не склеивает их: отдельные гости без ключа и phone_conflict.
   if k is not null and k=any(dup_keys) then conflict:=shared_phone;
   elsif k is not null then
    select * into g from private.crm_guests where account_id=j.account_id and phone_key=k and archived_at is null for update;matched:=found;
    -- У гостя уже есть клиент в этом заведении: второй клиент с тем же номером — другой человек или общий номер.
    if matched and exists(select 1 from private.crm_guest_links x where x.account_id=j.account_id and x.guest_id=g.id and x.venue_id=j.venue_id) then matched:=false;other:=g.id;end if;
   end if;
   if matched then
    before_data:=private.crm_guest_data(g,j.venue_id);
    insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data) values(j.account_id,j.venue_id,g.id,(r->>'id')::bigint,data);
    update private.crm_guests set revision=revision+1,updated_at=now() where id=g.id returning * into g;
    insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_linked',g.revision,before_data,private.crm_guest_data(g,j.venue_id),'Quick Resto','Клиент Quick Resto с тем же телефоном');changed_n:=changed_n+1;
   -- Клиент без чеков в базовой группе (467) новым гостем не становится: ни карточки, ни
   -- связи, ни истории.
   elsif private.crm_guest_qr_skippable(j.venue_id,(r->>'id')::bigint,(r->>'groupId')::bigint,base_group) then
    skipped_n:=skipped_n+1;
   else
    insert into private.crm_guests(account_id,venue_id,phone_key) values(j.account_id,j.venue_id,case when conflict is null and other is null then k end) returning * into g;
    insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data) values(j.account_id,j.venue_id,g.id,(r->>'id')::bigint,data);
    insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_created',g.revision,private.crm_guest_data(g,j.venue_id),'Quick Resto','Первое подтверждённое чтение');created_n:=created_n+1;
    if conflict is not null or other is not null then perform private.crm_guest_note_conflict(g.id,j.venue_id,other,conflict);end if;
   end if;
  elsif l.source_data is distinct from data or l.missing then
   select * into g from private.crm_guests where id=l.guest_id for update;
   before_data:=private.crm_guest_data(g,j.venue_id);
   update private.crm_guest_links set source_data=data,missing=false,updated_at=now() where venue_id=l.venue_id and qr_id=l.qr_id;
   update private.crm_guests set revision=revision+1,updated_at=now() where id=g.id returning * into g;
   -- Ключ пересчитывается только при смене контактов в источнике.
   if l.source_data->'contacts' is distinct from data->'contacts' then
    if k is not null and k=any(dup_keys) and private.crm_first_phone_key(g.local_data->>'contacts') is null then
     update private.crm_guests set phone_key=null where id=g.id and phone_key is not null;
     perform private.crm_guest_note_conflict(g.id,j.venue_id,null,shared_phone);
    else perform private.crm_guest_set_key(g.id,j.venue_id,false,true);end if;
   end if;
   insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_updated',g.revision,before_data,private.crm_guest_data(g,j.venue_id),'Quick Resto','Обновление подтверждённого источника');changed_n:=changed_n+1;
  end if;
 end loop;
 created_n:=created_n+coalesce((j.progress->>'created')::integer,0);
 skipped_n:=skipped_n+coalesce((j.progress->>'skipped')::integer,0);
 if next_cursor<total then
  update private.crm_guest_jobs set cursor=next_cursor,progress=progress||jsonb_build_object('created',created_n,'changed',changed_n+coalesce((j.progress->>'changed')::integer,0),'skipped',skipped_n,'failures',0),
   state=case when p_release then 'pending' else 'running' end,lease=case when p_release then null else lease end,claimed_at=case when p_release then null else now() end,next_retry_at=now(),updated_at=now() where id=j.id;
  return jsonb_build_object('done',false,'cursor',next_cursor,'rows',total);
 end if;
 -- Absence from a verified full source is visible, while manual archiving and
 -- local preferences remain intact. A later return clears only this marker.
 -- Тоже частями по 500: пропасть может большая часть прежней базы.
 for l in with ids as(select(f->>'id')::bigint id from jsonb_array_elements(j.payload->'facts')f)
  select x.* from private.crm_guest_links x where x.account_id=j.account_id and x.venue_id=j.venue_id and not x.missing and not exists(select 1 from ids where ids.id=x.qr_id) order by x.qr_id limit 500 for update of x loop
  select * into g from private.crm_guests where id=l.guest_id for update;
  before_data:=private.crm_guest_data(g,j.venue_id);
  update private.crm_guest_links set missing=true,updated_at=now() where venue_id=l.venue_id and qr_id=l.qr_id;
  update private.crm_guests set revision=revision+1,updated_at=now() where id=g.id returning * into g;
  insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_name,reason) values(g.id,j.account_id,j.venue_id,'source_missing',g.revision,before_data,private.crm_guest_data(g,j.venue_id),'Quick Resto','Гостя нет в подтверждённом полном источнике');changed_n:=changed_n+1;marked:=marked+1;
 end loop;
 changed_n:=changed_n+coalesce((j.progress->>'changed')::integer,0);
 if marked=500 then
  update private.crm_guest_jobs set cursor=total,progress=progress||jsonb_build_object('created',created_n,'changed',changed_n,'skipped',skipped_n,'failures',0),
   state=case when p_release then 'pending' else 'running' end,lease=case when p_release then null else lease end,claimed_at=case when p_release then null else now() end,next_retry_at=now(),updated_at=now() where id=j.id;
  return jsonb_build_object('done',false,'cursor',total,'rows',total);
 end if;
 insert into private.crm_guest_sources(account_id,venue_id,provider,version,source_hash,facts,groups) values(j.account_id,j.venue_id,j.payload->>'provider',(j.progress->>'version')::integer,j.progress->>'hash',j.payload->'facts',j.payload->'groups')
  on conflict(venue_id) do update set version=excluded.version,source_hash=excluded.source_hash,facts=excluded.facts,groups=excluded.groups,checked_at=now();
 insert into public.audit_logs(account_id,venue_id,action_code,entity_type,entity_id,details) values(j.account_id,j.venue_id,'crm.guest.source_updated','venue',j.venue_id,jsonb_build_object('version',(j.progress->>'version')::integer,'created',created_n,'changed',changed_n,'skipped',skipped_n,'rows',total));
 perform private.crm_guest_notify_due(j.account_id,j.venue_id);
 update private.crm_guest_jobs set state='done',lease=null,claimed_at=null,last_error=null,cursor=0,payload='{}',progress='{}',updated_at=now() where id=j.id;
 return jsonb_build_object('done',true,'created',created_n,'changed',changed_n,'skipped',skipped_n,'version',(j.progress->>'version')::integer,'rows',total);
end $$;

-- 5. «С нами с» (тело — из 459): самое раннее из создания карточки, дат источников гостя,
-- регистрации в Quick Resto и первого чека по всем связям гостя с Quick Resto.
create or replace function private.crm_guest_since(g private.crm_guests) returns timestamptz language sql stable set search_path='' as $$
 select least(g.created_at,
  (select min(o.source_created_at) from private.crm_guest_origins o where o.account_id=g.account_id and o.guest_id=g.id),
  (select least(min(s.created_at_qr),min(s.first_check_at)) from private.crm_guest_links l
    join private.crm_guest_qr_stats s on s.venue_id=l.venue_id and s.qr_id=l.qr_id and s.account_id=l.account_id
    where l.account_id=g.account_id and l.guest_id=g.id))
$$;

-- 6. Карточка гостя (тело — из 461), с правом на подробности добавлен qrStats: клиент
-- Quick Resto связи гостя в этом заведении (та же связь, что qrId карточки) —
-- {"createdAt","checks","firstCheckAt","lastCheckAt"}, даты — календарные даты заведения.
-- null — связи нет или нет ни статистики, ни полного прохода. Число чеков и первый чек известны только после первого
-- полного прохода накоплений (до него проход ещё не дошёл до старых чеков), последний —
-- сразу: накопления читаются от новых к старым. Оборот не отдаётся.
create or replace function public.crm_guest_detail(p_venue uuid,p_id uuid,p_before bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue);g private.crm_guests;rows jsonb;origins jsonb;qr jsonb;tz text;detailed boolean:=public.has_permission('crm.view_guest_details');begin
 select * into g from private.crm_guests where account_id=a and id=p_id;
 if not found then raise exception 'Гость недоступен';end if;
 if p_before is not null and p_before<=0 then raise exception 'Некорректная страница истории';end if;
 -- История гостя — по всем заведениям аккаунта.
 select coalesce(jsonb_agg(case when detailed then to_jsonb(h) else to_jsonb(h)-array['before_data','after_data','reason'] end order by h.id desc),'[]') into rows from(select id,action,revision,before_data,after_data,actor_name,reason,created_at from private.crm_guest_history where guest_id=g.id and account_id=a and(p_before is null or id<p_before) order by id desc limit 21)h;
 -- Источники гостя (Notion, Glide, бот) с датами в источнике и статистика клиента Quick Resto — только с правом на подробности.
 if detailed then
  select c.tz into tz from private.crm_hall_clock(p_venue) c;
  select coalesce(jsonb_agg(jsonb_build_object('source',o.source,'createdAt',(o.source_created_at at time zone tz)::date,'updatedAt',(o.source_updated_at at time zone tz)::date) order by o.source_created_at nulls last,o.source,o.external_id),'[]') into origins
   from private.crm_guest_origins o where o.account_id=a and o.guest_id=g.id;
  -- Строки статистики нет, а полный проход закончен — чеков 0 (как в
  -- crm_guest_qr_no_checks: накопления читаются по всем клиентам сразу).
  select case when s.qr_id is not null or r.full_read_at is not null then jsonb_build_object('createdAt',(s.created_at_qr at time zone tz)::date,
    'checks',case when r.full_read_at is not null then coalesce(s.checks,0) end,
    'firstCheckAt',case when r.full_read_at is not null then (s.first_check_at at time zone tz)::date end,
    'lastCheckAt',(s.last_check_at at time zone tz)::date) end into qr
   from(select l.qr_id from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=p_venue order by l.missing,l.updated_at desc,l.qr_id limit 1)l
   left join private.crm_guest_qr_stats s on s.account_id=a and s.venue_id=p_venue and s.qr_id=l.qr_id
   left join private.crm_guest_qr_accrual_reads r on r.venue_id=p_venue and r.account_id=a;
 end if;
 return private.crm_guest_projection(g,p_venue,detailed)||jsonb_build_object('history',rows,'canManage',public.has_permission('crm.manage_guests') and detailed,'canDetails',detailed)
  ||case when detailed then jsonb_build_object('origins',origins,'notionPrefs',private.crm_guest_notion_prefs(a,g.id),'qrStats',qr) else '{}'::jsonb end;
end $$;

-- 7. Гости без чеков, перенесённые до 467. Кандидат — живой гость аккаунта a со связью в
-- заведении v, у которого по всем связям (во всех заведениях) чеков точно нет и которого
-- у нас никто не трогал, а группа во всех связях — базовая или никакой (скидку выше
-- базовой ставят руками): нет источников (Glide, Notion, бот), резервов, заметок,
-- знакомств, решений «разные люди», объединённых в него карточек, своих полей анкеты,
-- логинов, машин, Face ID, согласия с правилами, автора карточки, записей истории,
-- кроме записей синхронизации Quick Resto, и ни у одного его клиента Quick Resto не было
-- сохранённой операции APPROVED (ever_checked — даже если её потом отменили).
-- Накопления каждого заведения, где у гостя есть связь, должны быть свежими: последний
-- законченный проход — не старше двух суток (дочитывание идёт раз в полчаса; полоса стоит —
-- Quick Resto не отвечает или обновление выключено — удалять по устаревшим нельзя).
create function private.crm_guest_qr_cleanup_ids(a uuid,v uuid) returns setof uuid language sql stable set search_path='' as $$
 select g.id from private.crm_guests g
 where g.account_id=a and g.archived_at is null and g.merged_into is null and g.legacy_id is null and g.created_by is null
  and g.local_data='{}'::jsonb and g.logins='[]'::jsonb and g.cars='{}'::text[] and not g.face_id and g.rules_ack_at is null
  and exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id and l.venue_id=v)
  and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id
   and not private.crm_guest_qr_skippable(l.venue_id,l.qr_id,(l.source_data->>'groupId')::bigint,private.crm_guest_qr_base_group((select s.groups from private.crm_guest_sources s where s.venue_id=l.venue_id))))
  and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g.id
   and not exists(select 1 from private.crm_guest_qr_accrual_reads r where r.venue_id=l.venue_id and r.last_run_at>now()-interval '2 days'))
  -- Хоть раз сохранённая операция APPROVED (даже отменённая потом) — гость не удаляется.
  and not exists(select 1 from private.crm_guest_links l join private.crm_guest_qr_stats s on s.venue_id=l.venue_id and s.qr_id=l.qr_id
   where l.account_id=a and l.guest_id=g.id and s.ever_checked)
  and not exists(select 1 from private.crm_guest_origins o where o.account_id=a and o.guest_id=g.id)
  and not exists(select 1 from public.reservations r where r.account_id=a and r.guest_id=g.id)
  and not exists(select 1 from private.crm_guest_notes n where n.account_id=a and n.guest_id=g.id)
  and not exists(select 1 from private.crm_guest_friends f where f.account_id=a and(f.guest_a=g.id or f.guest_b=g.id))
  and not exists(select 1 from private.crm_guest_not_duplicates d where d.account_id=a and(d.guest_a=g.id or d.guest_b=g.id))
  and not exists(select 1 from private.crm_guests m where m.account_id=a and m.merged_into=g.id)
  and not exists(select 1 from private.crm_guest_history h where h.guest_id=g.id and h.action not in('source_created','source_updated','source_missing','source_linked','phone_conflict'))
$$;
revoke all on function private.crm_guest_qr_cleanup_ids(uuid,uuid) from public,anon,authenticated,service_role;

-- Сколько гостей удалит crm_guest_qr_cleanup — число показывают владельцу до удаления,
-- вместе с тем, на чём оно держится: {"candidates":N,"clientsWithChecks":N,
-- "checksCounted":N,"oldestCheckAt":ISO|null,"phase":"backfill"|"incremental",
-- "fullReadAt":ISO|null,"lastRunAt":ISO|null,"passRows":N|null,"skippedRows":N|null,
-- "baseGroup":{"id","title","discountPercent"}|null}.
-- oldestCheckAt — самая ранняя сохранённая операция накоплений заведения (оборванный
-- проход не дойдёт до года, с которого ведутся накопления); lastRunAt — конец последнего прохода
-- (старше двух суток — кандидатов 0, см. crm_guest_qr_cleanup_ids); passRows и
-- skippedRows — строк полного прохода и пропущенных в нём по дате; baseGroup — группа,
-- клиенты которой без чеков удаляются (null — базовой нет: удаляются только клиенты без
-- группы). Клиентов с чеками должно быть порядка известного (≈928 за 2025–2026), строк
-- полного прохода — больше 20 000; если нет — накопления прочитаны не целиком, удалять
-- нельзя. Порядок проверки — docs/sales-shifts.md.
create function public.crm_guest_qr_cleanup_preview(p_venue uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);r private.crm_guest_qr_accrual_reads;groups jsonb;base bigint;begin
 select * into r from private.crm_guest_qr_accrual_reads where venue_id=p_venue and account_id=a;
 select s.groups into groups from private.crm_guest_sources s where s.venue_id=p_venue and s.account_id=a;
 base:=private.crm_guest_qr_base_group(groups);
 return jsonb_build_object('candidates',(select count(*) from private.crm_guest_qr_cleanup_ids(a,p_venue)),
  'clientsWithChecks',(select count(*) from private.crm_guest_qr_stats where venue_id=p_venue and checks>0),
  'checksCounted',(select coalesce(sum(checks),0) from private.crm_guest_qr_stats where venue_id=p_venue),
  'oldestCheckAt',(select min(reg_time) from private.crm_guest_qr_checks where venue_id=p_venue),
  'phase',coalesce(r.phase,'backfill'),'fullReadAt',r.full_read_at,'lastRunAt',r.last_run_at,'passRows',r.full_pass_rows,'skippedRows',r.full_pass_skipped,
  'baseGroup',(select jsonb_build_object('id',(g->>'id')::bigint,'title',g->'title','discountPercent',g->'discountPercent')
   from jsonb_array_elements(case when jsonb_typeof(groups)='array' then groups else '[]'::jsonb end) g where (g->>'id')::bigint=base));
end $$;
revoke all on function public.crm_guest_qr_cleanup_preview(uuid) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_cleanup_preview(uuid) to service_role;

-- Удаление гостей без чеков. Удаляет, только если гостей ровно p_expected (число из
-- preview, которое видел владелец); иначе отказ без изменений. Связи, история и события
-- гостя уходят вместе с карточкой; статистика клиентов Quick Resto остаётся (она по
-- клиенту, не по гостю). Номер удалённого гостя переходит к живому гостю без ключа с тем
-- же номером. Одна строка журнала на команду, без персональных данных.
create function public.crm_guest_qr_cleanup(p_venue uuid,p_expected integer) returns integer language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_qr_venue(p_venue);x uuid;ids uuid[];freed text[];n integer;begin
 if p_expected is null or p_expected<0 then raise exception 'Укажите число гостей из предварительного подсчёта';end if;
 -- Сохранение чтения гостей любого заведения аккаунта ждёт (порядок блокировок — как у
 -- crm_guest_publish_next: заведение, затем телефоны аккаунта).
 for x in select id from public.venues where account_id=a order by id loop perform pg_advisory_xact_lock(hashtextextended('crm-guest-publish:'||x,0));end loop;
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||a,0));
 ids:=array(select private.crm_guest_qr_cleanup_ids(a,p_venue));
 perform 1 from private.crm_guests where id=any(ids) order by id for update;
 -- После блокировки — заново: заметку, резерв или правку могли добавить, пока шёл подсчёт.
 ids:=array(select c from private.crm_guest_qr_cleanup_ids(a,p_venue) c where c=any(ids));
 n:=coalesce(array_length(ids,1),0);
 if n<>p_expected then raise exception 'Гостей без чеков сейчас %, а не %. Пересчитайте и подтвердите заново',n,p_expected;end if;
 if n=0 then return 0;end if;
 freed:=array(select distinct phone_key from private.crm_guests where id=any(ids) and phone_key is not null);
 delete from private.crm_guests where id=any(ids);
 for x in select g.id from private.crm_guests g where g.account_id=a and g.archived_at is null and g.phone_key is null and private.crm_guest_phone_of(g.id)=any(freed) order by g.created_at,g.id loop
  perform private.crm_guest_set_key(x,p_venue,false,true);
 end loop;
 insert into public.audit_logs(account_id,venue_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,'crm.guest.deleted','venue',p_venue,jsonb_build_object('count',n,'reason','Клиенты Quick Resto без чеков'));
 return n;
end $$;
revoke all on function public.crm_guest_qr_cleanup(uuid,integer) from public,anon,authenticated;
grant execute on function public.crm_guest_qr_cleanup(uuid,integer) to service_role;

-- 8. Проверка прав: REVOKE/GRANT от не-владельца молча не меняют ничего; create or replace
-- сохраняет прежние права — проверяем, что они те же, что в 431, 459 и 461.
do $$declare f text;t text;begin
 foreach f in array array['public.crm_guest_qr_created_save(uuid,jsonb)','public.crm_guest_qr_created_missing(uuid,integer)','public.crm_guest_qr_accrual_state(uuid)',
  'public.crm_guest_qr_accruals_save(uuid,integer,integer,jsonb,boolean,integer)','public.crm_guest_qr_cleanup_preview(uuid)','public.crm_guest_qr_cleanup(uuid,integer)',
  'public.crm_guest_publish(uuid,uuid,jsonb,text,jsonb,jsonb)','public.crm_guest_publish_next(uuid,uuid,boolean)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'Права на функцию гостей не применились: %',f;end if;
 end loop;
 if has_function_privilege('anon','public.crm_guest_detail(uuid,uuid,bigint)','execute') or not has_function_privilege('authenticated','public.crm_guest_detail(uuid,uuid,bigint)','execute') then
  raise exception 'Права на функцию гостей не применились: public.crm_guest_detail(uuid,uuid,bigint)';
 end if;
 foreach f in array array['private.crm_guest_qr_venue(uuid)','private.crm_guest_qr_iso(jsonb)','private.crm_guest_qr_no_checks(uuid,bigint)','private.crm_guest_qr_unpublished(uuid,jsonb,jsonb)','private.crm_guest_qr_iso_ok(jsonb)','private.crm_guest_qr_base_group(jsonb)',
  'private.crm_guest_qr_skippable(uuid,bigint,bigint,bigint)',
  'private.crm_guest_qr_cleanup_ids(uuid,uuid)','private.crm_guest_since(private.crm_guests)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception 'Внутренняя функция гостей доступна снаружи: %',f;end if;
 end loop;
 foreach t in array array['private.crm_guest_qr_stats','private.crm_guest_qr_checks','private.crm_guest_qr_accrual_reads'] loop
  if has_table_privilege('anon',t,'select') or has_table_privilege('authenticated',t,'select') or has_table_privilege('service_role',t,'select') then raise exception 'Статистика клиентов Quick Resto доступна снаружи: %',t;end if;
 end loop;
end $$;
commit;
