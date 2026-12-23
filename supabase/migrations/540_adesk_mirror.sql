-- Копия Adesk (docs/adesk-mirror.md): операции, счета и справочники как есть, сверка остатков.
-- Через Data API не доступна: читает и пишет только сервер.
-- Операции учёта (`transactions`) и остатки счетов здесь не меняются.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

create table public.adesk_mirrors (
 account_id uuid primary key references public.accounts(id) on delete cascade,
 enabled boolean not null default true,
 -- Полное чтение истории идёт окнами: первый день следующего окна. null — полного чтения сейчас нет.
 full_next date default '2000-01-01',
 full_read_at timestamptz,
 -- Последний проход, дошедший до конца, и последняя сверка, где сошлось всё.
 last_synced_at timestamptz,
 matched_at timestamptz,
 adesk_total integer,
 our_total integer,
 -- Сколько полных чтений подряд не сошлось. Одно ещё ничего не значит: старую операцию могли
 -- поправить, пока шло чтение. После двух — настоящее расхождение (problem_since).
 full_misses integer not null default 0,
 problem_since timestamptz,
 last_error text,
 error_kind text check(error_kind in ('access','temporary','data')),
 failing_since timestamptz,
 lease_token uuid,
 leased_until timestamptz,
 next_attempt_at timestamptz not null default now(),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
-- Ключ Adesk один на сервер: вторая организация получила бы чужие операции.
create unique index adesk_mirrors_single on public.adesk_mirrors((true)) where enabled;

create table public.adesk_accounts (
 account_id uuid not null references public.adesk_mirrors(account_id) on delete cascade,
 adesk_id bigint not null,
 name text not null,
 currency text not null,
 closed boolean not null,
 initial_amount numeric(15,2) not null,
 amount numeric(15,2) not null,
 -- Начальный остаток и проведённые операции на момент сверки. null — ещё не сверяли.
 our_amount numeric(15,2),
 data jsonb not null default '{}',
 removed_at timestamptz,
 updated_at timestamptz not null default now(),
 primary key(account_id,adesk_id)
);

create table public.adesk_refs (
 account_id uuid not null references public.adesk_mirrors(account_id) on delete cascade,
 kind text not null check(kind in ('category','contractor','legal_entity','project')),
 adesk_id bigint not null,
 name text not null,
 data jsonb not null default '{}',
 removed_at timestamptz,
 updated_at timestamptz not null default now(),
 primary key(account_id,kind,adesk_id)
);

create table public.adesk_operations (
 account_id uuid not null references public.adesk_mirrors(account_id) on delete cascade,
 adesk_id bigint not null,
 operation_date date not null,
 -- Дата начисления: на экране не нужна, но для будущих отчётов историю иначе читать заново.
 accrual_date date not null,
 direction text not null check(direction in ('income','expense')),
 amount numeric(15,2) not null check(amount>0),
 currency text not null,
 bank_account bigint not null,
 category bigint,
 contractor bigint,
 project bigint,
 description text not null default '',
 is_planned boolean not null,
 -- Перевод между счетами — две операции: общий номер и ссылка на вторую сторону.
 transfer_id bigint,
 paired_id bigint,
 -- Разбитая операция: части со своими статьями и контрагентами.
 parts jsonb,
 details jsonb not null default '{}',
 -- В Adesk операции больше нет: удалили или исправили (правка через API меняет номер).
 removed_at timestamptz,
 first_seen_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(account_id,adesk_id),
 check((transfer_id is null)=(paired_id is null))
);
create index adesk_operations_date on public.adesk_operations(account_id,operation_date) where removed_at is null;

alter table public.adesk_mirrors enable row level security;
alter table public.adesk_accounts enable row level security;
alter table public.adesk_refs enable row level security;
alter table public.adesk_operations enable row level security;
revoke all on public.adesk_mirrors,public.adesk_accounts,public.adesk_refs,public.adesk_operations from public,anon,authenticated;
grant all on public.adesk_mirrors,public.adesk_accounts,public.adesk_refs,public.adesk_operations to service_role;

-- Один проход за раз. p_force (кнопка) не обходит паузу, о которой попросил сам Adesk: тем же ключом
-- отправляются выплаты зарплаты.
create function public.adesk_mirror_claim(p_account uuid default null,p_force boolean default false)
returns setof public.adesk_mirrors language plpgsql set search_path=public,pg_catalog as $$
declare m public.adesk_mirrors;
begin
 select * into m from public.adesk_mirrors where enabled and (p_account is null or account_id=p_account)
 and (next_attempt_at<=now() or (p_force and error_kind is distinct from 'temporary')) and (leased_until is null or leased_until<now())
 order by next_attempt_at for update skip locked limit 1;
 if not found then return;end if;
 return query update public.adesk_mirrors set lease_token=gen_random_uuid(),leased_until=now()+interval '5 minutes'
 where account_id=m.account_id returning *;
end $$;

create function private.adesk_mirror_lock(p_account uuid,p_lease uuid)
returns public.adesk_mirrors language plpgsql set search_path=public,pg_catalog as $$
declare m public.adesk_mirrors;
begin
 select * into m from public.adesk_mirrors where account_id=p_account and enabled and lease_token=p_lease and leased_until>now() for update;
 if not found then raise exception 'Чтение Adesk уже идёт или остановлено';end if;
 return m;
end $$;

create function public.adesk_mirror_full(p_account uuid,p_lease uuid)
returns void language plpgsql set search_path=public,pg_catalog as $$
begin
 perform private.adesk_mirror_lock(p_account,p_lease);
 update public.adesk_mirrors set full_next='2000-01-01',updated_at=now() where account_id=p_account;
end $$;

-- Справочники прочитаны целиком: чего нет в списке, того нет и в Adesk. Пропало больше половины
-- вида — похоже на сбой ответа: новое записываем, пропавшее не помечаем.
create function public.adesk_mirror_refs(p_account uuid,p_lease uuid,p_refs jsonb)
returns void language plpgsql set search_path=public,pg_catalog as $$
begin
 perform private.adesk_mirror_lock(p_account,p_lease);
 if jsonb_typeof(p_refs) is distinct from 'array' or jsonb_array_length(p_refs)=0 then raise exception 'Справочники Adesk не прочитаны';end if;
 insert into public.adesk_refs as r(account_id,kind,adesk_id,name,data)
 select p_account,i.kind,i.adesk_id,i.name,i.data from jsonb_to_recordset(p_refs) i(kind text,adesk_id bigint,name text,data jsonb)
 on conflict(account_id,kind,adesk_id) do update set name=excluded.name,data=excluded.data,removed_at=null,updated_at=now()
 where (r.name,r.data) is distinct from (excluded.name,excluded.data) or r.removed_at is not null;
 update public.adesk_refs r set removed_at=now(),updated_at=now() where r.account_id=p_account and r.removed_at is null
 and not exists(select 1 from jsonb_to_recordset(p_refs) i(kind text,adesk_id bigint) where i.kind=r.kind and i.adesk_id=r.adesk_id)
 and 2*(select count(*) from jsonb_to_recordset(p_refs) i(kind text) where i.kind=r.kind)>=(select count(*) from public.adesk_refs x where x.account_id=p_account and x.kind=r.kind and x.removed_at is null);
end $$;

-- Окно дат записывается целиком или не записывается вовсе.
-- p_full_next — откуда продолжать полное чтение; null — очередь прежняя.
-- Ответ −1: пропало больше половины операций окна, ничего не записано. Приложение читает окно ещё раз
-- и, если ответ тот же, присылает его с p_confirmed.
create function public.adesk_mirror_window(p_account uuid,p_lease uuid,p_from date,p_to date,p_operations jsonb,p_full_next date,p_confirmed boolean)
returns integer language plpgsql set search_path=public,pg_catalog as $$
declare n integer;gone integer;live integer;
begin
 perform private.adesk_mirror_lock(p_account,p_lease);
 if jsonb_typeof(p_operations) is distinct from 'array' then raise exception 'Операции Adesk не прочитаны';end if;
 if exists(select 1 from jsonb_to_recordset(p_operations) i(operation_date date) where i.operation_date is null or i.operation_date not between p_from and p_to) then raise exception 'Операция Adesk не из запрошенных дат';end if;
 if not p_confirmed then
 select count(*) into live from public.adesk_operations where account_id=p_account and operation_date between p_from and p_to and removed_at is null;
 if live>=20 and 2*jsonb_array_length(p_operations)<live then return -1;end if;
 end if;
 insert into public.adesk_operations as o(account_id,adesk_id,operation_date,accrual_date,direction,amount,currency,bank_account,category,contractor,project,description,is_planned,transfer_id,paired_id,parts,details)
 select p_account,i.adesk_id,i.operation_date,i.accrual_date,i.direction,i.amount,i.currency,i.bank_account,i.category,i.contractor,i.project,i.description,i.is_planned,i.transfer_id,i.paired_id,nullif(i.parts,'null'::jsonb),i.details
 from jsonb_to_recordset(p_operations) i(adesk_id bigint,operation_date date,accrual_date date,direction text,amount numeric,currency text,bank_account bigint,category bigint,contractor bigint,project bigint,description text,is_planned boolean,transfer_id bigint,paired_id bigint,parts jsonb,details jsonb)
 on conflict(account_id,adesk_id) do update set operation_date=excluded.operation_date,accrual_date=excluded.accrual_date,direction=excluded.direction,
 amount=excluded.amount,currency=excluded.currency,bank_account=excluded.bank_account,category=excluded.category,contractor=excluded.contractor,
 project=excluded.project,description=excluded.description,is_planned=excluded.is_planned,transfer_id=excluded.transfer_id,paired_id=excluded.paired_id,
 parts=excluded.parts,details=excluded.details,removed_at=null,updated_at=now()
 where o.removed_at is not null or (o.operation_date,o.accrual_date,o.direction,o.amount,o.currency,o.bank_account,o.category,o.contractor,o.project,o.description,o.is_planned,o.transfer_id,o.paired_id,o.parts,o.details)
 is distinct from (excluded.operation_date,excluded.accrual_date,excluded.direction,excluded.amount,excluded.currency,excluded.bank_account,excluded.category,excluded.contractor,excluded.project,excluded.description,excluded.is_planned,excluded.transfer_id,excluded.paired_id,excluded.parts,excluded.details);
 get diagnostics n=row_count;
 update public.adesk_operations o set removed_at=now(),updated_at=now()
 where o.account_id=p_account and o.operation_date between p_from and p_to and o.removed_at is null
 and not exists(select 1 from jsonb_to_recordset(p_operations) i(adesk_id bigint) where i.adesk_id=o.adesk_id);
 get diagnostics gone=row_count;
 if p_full_next is not null then update public.adesk_mirrors set full_next=p_full_next,updated_at=now() where account_id=p_account;end if;
 return n+gone;
end $$;

-- Конец прохода: счета, сверка остатков и числа операций.
-- p_quiet=false — остатки в Adesk менялись, пока мы читали: сверять не с чем, повтор через две минуты.
-- Счета тогда не пишем: новый остаток рядом с прежним расчётом выглядел бы расхождением.
create function public.adesk_mirror_finish(p_account uuid,p_lease uuid,p_accounts jsonb,p_total integer,p_full boolean,p_quiet boolean)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare m public.adesk_mirrors;ours integer;matched boolean;misses integer;again boolean;
begin
 m:=private.adesk_mirror_lock(p_account,p_lease);
 if jsonb_typeof(p_accounts) is distinct from 'array' or jsonb_array_length(p_accounts)=0 or p_total is null then raise exception 'Счета Adesk не прочитаны';end if;
 if not p_quiet then
 update public.adesk_mirrors set full_next=case when p_full then null else full_next end,full_read_at=case when p_full then now() else full_read_at end,
 last_synced_at=now(),last_error=null,error_kind=null,failing_since=null,lease_token=null,leased_until=null,next_attempt_at=now()+interval '2 minutes',updated_at=now() where account_id=p_account;
 return null;
 end if;
 insert into public.adesk_accounts as a(account_id,adesk_id,name,currency,closed,initial_amount,amount,data)
 select p_account,i.adesk_id,i.name,i.currency,i.closed,i.initial_amount,i.amount,i.data
 from jsonb_to_recordset(p_accounts) i(adesk_id bigint,name text,currency text,closed boolean,initial_amount numeric,amount numeric,data jsonb)
 on conflict(account_id,adesk_id) do update set name=excluded.name,currency=excluded.currency,closed=excluded.closed,initial_amount=excluded.initial_amount,
 amount=excluded.amount,data=excluded.data,removed_at=null,updated_at=now();
 update public.adesk_accounts a set removed_at=now(),updated_at=now() where a.account_id=p_account and a.removed_at is null
 and not exists(select 1 from jsonb_to_recordset(p_accounts) i(adesk_id bigint) where i.adesk_id=a.adesk_id);
 update public.adesk_accounts a set our_amount=a.initial_amount+coalesce((select sum(case o.direction when 'income' then o.amount else -o.amount end)
 from public.adesk_operations o where o.account_id=p_account and o.bank_account=a.adesk_id and o.removed_at is null and not o.is_planned),0)
 where a.account_id=p_account and a.removed_at is null;
 select count(*) into ours from public.adesk_operations where account_id=p_account and removed_at is null;
 matched:=ours=p_total
 and not exists(select 1 from public.adesk_accounts where account_id=p_account and removed_at is null and our_amount<>amount)
 -- Операция счёта, которого нет в списке, не попала бы ни в один остаток.
 and not exists(select 1 from public.adesk_operations o where o.account_id=p_account and o.removed_at is null
 and not exists(select 1 from public.adesk_accounts a where a.account_id=p_account and a.adesk_id=o.bank_account and a.removed_at is null));
 -- Свежие месяцы перечитываются каждый проход. Не сошлось — правили старое: читаем всё заново.
 -- Два полных чтения подряд не помогли — расхождение настоящее, дальше перечитываем раз в час.
 misses:=case when matched then 0 else m.full_misses+(case when p_full then 1 else 0 end) end;
 again:=not matched and (misses<2 or (not p_full and coalesce(m.full_read_at<now()-interval '1 hour',true)));
 update public.adesk_mirrors set our_total=ours,adesk_total=p_total,last_synced_at=now(),full_misses=misses,
 matched_at=case when matched then now() else matched_at end,
 problem_since=case when matched then null when misses>=2 then coalesce(problem_since,now()) else problem_since end,
 full_read_at=case when p_full then now() else full_read_at end,
 full_next=case when again then '2000-01-01' when p_full then null else full_next end,
 last_error=null,error_kind=null,failing_since=null,lease_token=null,leased_until=null,
 next_attempt_at=case when again then now() else now()+interval '15 minutes' end,updated_at=now()
 where account_id=p_account;
 return matched;
end $$;

-- Время тика вышло посреди полного чтения: продолжит следующий.
create function public.adesk_mirror_release(p_account uuid,p_lease uuid)
returns void language sql set search_path=public,pg_catalog as $$
 update public.adesk_mirrors set lease_token=null,leased_until=null,last_error=null,error_kind=null,failing_since=null,next_attempt_at=now(),updated_at=now()
 where account_id=p_account and lease_token=p_lease;
$$;

create function public.adesk_mirror_fail(p_account uuid,p_lease uuid,p_error text,p_kind text,p_retry_minutes integer)
returns void language sql set search_path=public,pg_catalog as $$
 update public.adesk_mirrors set last_error=p_error,error_kind=p_kind,failing_since=coalesce(failing_since,now()),
 lease_token=null,leased_until=null,next_attempt_at=now()+make_interval(mins=>greatest(1,p_retry_minutes)),updated_at=now()
 where account_id=p_account and lease_token=p_lease;
$$;

-- Обороты по месяцам для экрана: рублёвые проведённые операции, переводы отдельно (сумма ушедшего).
create function public.adesk_mirror_months(p_account uuid)
returns table(month date,income numeric,expense numeric,transfers numeric,operations integer)
language sql stable set search_path=public,pg_catalog as $$
 select date_trunc('month',operation_date)::date,
 coalesce(sum(amount) filter(where direction='income' and transfer_id is null),0),
 coalesce(sum(amount) filter(where direction='expense' and transfer_id is null),0),
 coalesce(sum(amount) filter(where direction='expense' and transfer_id is not null),0),
 count(*)::integer
 from public.adesk_operations where account_id=p_account and removed_at is null and not is_planned and currency in ('RUR','RUB')
 group by 1 order by 1 desc;
$$;

do $$
declare f text;r text;t text;
begin
 foreach f in array array['public.adesk_mirror_claim(uuid,boolean)','private.adesk_mirror_lock(uuid,uuid)','public.adesk_mirror_full(uuid,uuid)',
 'public.adesk_mirror_refs(uuid,uuid,jsonb)','public.adesk_mirror_window(uuid,uuid,date,date,jsonb,date,boolean)',
 'public.adesk_mirror_finish(uuid,uuid,jsonb,integer,boolean,boolean)','public.adesk_mirror_release(uuid,uuid)',
 'public.adesk_mirror_fail(uuid,uuid,text,text,integer)','public.adesk_mirror_months(uuid)'] loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 foreach r in array array['anon','authenticated'] loop
 if has_function_privilege(r,f,'execute') then raise exception 'Функция % открыта для %',f,r;end if;
 end loop;
 if not has_function_privilege('service_role',f,'execute') then raise exception 'Функция % закрыта для сервера',f;end if;
 end loop;
 if not has_schema_privilege('service_role','private','usage') then raise exception 'Схема private закрыта для сервера';end if;
 foreach t in array array['public.adesk_mirrors','public.adesk_accounts','public.adesk_refs','public.adesk_operations'] loop
 foreach r in array array['anon','authenticated'] loop
 if has_table_privilege(r,t,'select,insert,update,delete') then raise exception 'Таблица % открыта для %',t,r;end if;
 end loop;
 end loop;
end $$;
comment on table public.adesk_operations is 'Копия операций Adesk для сверки и переноса. Не создаёт операции учёта и не меняет остатки счетов.';
notify pgrst,'reload schema';
