-- Выписки банков (docs/bank-statements-integration.md):
-- подключения (ключи зашифрованы), операции банка и сверка каждого дня с цифрами банка.
-- Ни ключи, ни выписка не доступны через Data API: читает и пишет только сервер.
-- Операции учёта (`transactions`) и остатки счетов здесь не меняются.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

create table public.bank_statement_connections (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null references public.accounts(id) on delete cascade,
 bank_account_id uuid not null,
 -- Номер, для которого вводили ключи. Номер счёта в «Счетах и кассах» сменили — загрузка
 -- останавливается: иначе в одной выписке смешались бы два счёта.
 account_number text not null check(account_number ~ '^\d{20}$'),
 provider text not null check(provider in ('tbank','sber')),
 status text not null default 'unverified' check(status in ('unverified','active','paused','error')),
 sync_from date not null,
 next_day date not null,
 credentials_encrypted text not null,
 credentials_iv text not null,
 credentials_tag text not null,
 -- Сроки, о которых предупреждаем заранее: ключ Сбера (40 дней) и сертификат.
 secret_expires_on date,
 certificate_expires_on date,
 verified_at timestamptz,
 last_synced_at timestamptz,
 -- Последний проход, дошедший до сегодняшнего дня. null — ещё загружается история.
 completed_at timestamptz,
 -- День последнего глубокого перечитывания (банк проводит операции задним числом).
 deep_read_on date,
 bank_balance numeric(15,2),
 balance_at timestamptz,
 last_error text,
 error_kind text check(error_kind in ('access','temporary','data')),
 failing_since timestamptz,
 lease_token uuid,
 leased_until timestamptz,
 next_attempt_at timestamptz not null default now(),
 created_by uuid references public.profiles(id) on delete set null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(account_id,id),
 unique(account_id,bank_account_id),
 foreign key(account_id,bank_account_id) references public.bank_accounts(account_id,id) on delete cascade,
 check(next_day>=sync_from)
);
create index bank_statement_connections_due on public.bank_statement_connections(next_attempt_at) where status in ('active','error');
create index bank_statement_connections_created_by on public.bank_statement_connections(created_by);

create table public.bank_statement_operations (
 id uuid primary key default gen_random_uuid(),
 account_id uuid not null references public.accounts(id) on delete cascade,
 connection_id uuid not null,
 external_id text not null,
 -- День выписки, в котором банк отдал операцию (по Москве). Сверка идёт по нему.
 statement_day date not null,
 occurred_at timestamptz not null,
 direction text not null check(direction in ('income','expense')),
 amount numeric(15,2) not null check(amount>0),
 currency text not null check(currency='RUB'),
 description text not null default '',
 counterparty_name text,
 counterparty_inn text,
 counterparty_account text,
 document_number text,
 payload jsonb not null,
 -- Банк больше не отдаёт операцию в выписке этого дня. Строка остаётся, в суммы не входит.
 removed_at timestamptz,
 first_seen_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(account_id,id),
 unique(account_id,connection_id,external_id),
 foreign key(account_id,connection_id) references public.bank_statement_connections(account_id,id) on delete cascade
);
create index bank_statement_operations_day on public.bank_statement_operations(account_id,connection_id,statement_day,occurred_at,id);

-- Сверка дня: что загрузили мы и что назвал банк.
create table public.bank_statement_days (
 account_id uuid not null references public.accounts(id) on delete cascade,
 connection_id uuid not null,
 day date not null,
 income numeric(15,2) not null default 0,
 expense numeric(15,2) not null default 0,
 income_count integer not null default 0,
 expense_count integer not null default 0,
 -- Цифры банка. null — банк их не назвал, тогда сверять не с чем.
 bank_opening numeric(15,2),
 bank_closing numeric(15,2),
 bank_income numeric(15,2),
 bank_expense numeric(15,2),
 bank_income_count integer,
 bank_expense_count integer,
 -- День прочитан уже после своего окончания: только такой день можно сверять.
 final boolean not null default false,
 -- turnover: обороты; balance: начало + приход − расход ≠ конец; opening: начало ≠ конец вчера.
 problem text check(problem in ('turnover','balance','opening')),
 read_at timestamptz not null default now(),
 primary key(account_id,connection_id,day),
 foreign key(account_id,connection_id) references public.bank_statement_connections(account_id,id) on delete cascade
);
alter table public.bank_statement_connections enable row level security;
alter table public.bank_statement_operations enable row level security;
alter table public.bank_statement_days enable row level security;
revoke all on public.bank_statement_connections,public.bank_statement_operations,public.bank_statement_days from public,anon,authenticated;
grant all on public.bank_statement_connections,public.bank_statement_operations,public.bank_statement_days to service_role;

-- Новое подключение или замена ключей. Замена берёт ту же блокировку строки, что и загрузка:
-- условие проверяется после конкурирующей записи, а не в коде приложения. Дату начала и паузу
-- замена ключей не трогает. expected_tag — ключи, поверх которых собрана частичная замена: если
-- загрузка успела их обновить, старый refresh token записывать нельзя.
create function public.bank_statement_save(p_input jsonb)
returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare saved uuid;
begin
 insert into public.bank_statement_connections(account_id,bank_account_id,account_number,provider,sync_from,next_day,
 credentials_encrypted,credentials_iv,credentials_tag,secret_expires_on,certificate_expires_on,created_by)
 values((p_input->>'account_id')::uuid,(p_input->>'bank_account_id')::uuid,p_input->>'account_number',
 p_input->>'provider',(p_input->>'sync_from')::date,(p_input->>'sync_from')::date,
 p_input->>'credentials_encrypted',p_input->>'credentials_iv',p_input->>'credentials_tag',
 (p_input->>'secret_expires_on')::date,(p_input->>'certificate_expires_on')::date,(p_input->>'created_by')::uuid)
 on conflict(account_id,bank_account_id) do update set
 credentials_encrypted=excluded.credentials_encrypted,credentials_iv=excluded.credentials_iv,credentials_tag=excluded.credentials_tag,
 secret_expires_on=excluded.secret_expires_on,certificate_expires_on=excluded.certificate_expires_on,
 status=case when bank_statement_connections.status='paused' then 'paused' else 'unverified' end,
 verified_at=null,last_error=null,error_kind=null,failing_since=null,
 lease_token=null,leased_until=null,next_attempt_at=now(),updated_at=now()
 where bank_statement_connections.provider=excluded.provider
 and bank_statement_connections.account_number=excluded.account_number
 and (p_input->>'expected_tag' is null or bank_statement_connections.credentials_tag=p_input->>'expected_tag')
 and (bank_statement_connections.leased_until is null or bank_statement_connections.leased_until<now())
 returning id into saved;
 if saved is null then raise exception 'Выписка сейчас загружается или счёт связан с другим банком. Повторите через минуту';end if;
 return saved;
end $$;

-- Захват держится весь запрос к банку: ручная проверка и фоновая загрузка не
-- перезапишут друг другу обновлённые ключи Сбера.
create function public.bank_statement_claim(p_id uuid default null,p_force boolean default false)
returns setof public.bank_statement_connections language plpgsql set search_path=public,pg_catalog as $$
declare c public.bank_statement_connections;
begin
 select * into c from public.bank_statement_connections
 where (p_id is null or id=p_id) and status<>'paused'
 and (p_force or (status in ('active','error') and next_attempt_at<=now()))
 and (leased_until is null or leased_until<now())
 order by next_attempt_at for update skip locked limit 1;
 if not found then return;end if;
 return query update public.bank_statement_connections set lease_token=gen_random_uuid(),leased_until=now()+interval '5 minutes'
 where id=c.id returning *;
end $$;

-- Пересчёт одного дня: наши суммы по живым операциям и сверка с цифрами банка.
-- Сравнение с неназванной цифрой даёт null и расхождением не считается.
create function public.bank_statement_recount(p_account uuid,p_connection uuid,p_day date)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare t record; d public.bank_statement_days; prev numeric; what text;
begin
 select coalesce(sum(amount) filter(where direction='income'),0) income,coalesce(sum(amount) filter(where direction='expense'),0) expense,
 count(*) filter(where direction='income') income_count,count(*) filter(where direction='expense') expense_count
 into t from public.bank_statement_operations
 where account_id=p_account and connection_id=p_connection and statement_day=p_day and removed_at is null;
 update public.bank_statement_days set income=t.income,expense=t.expense,income_count=t.income_count,expense_count=t.expense_count
 where account_id=p_account and connection_id=p_connection and day=p_day returning * into d;
 if not found then return;end if;
 if d.final then
 -- Дни раньше даты начала больше не перечитываются: с ними не сравниваем.
 select bank_closing into prev from public.bank_statement_days
 where account_id=p_account and connection_id=p_connection and day=p_day-1 and final
 and day>=(select sync_from from public.bank_statement_connections where account_id=p_account and id=p_connection);
 what:=case
 when d.bank_income<>d.income or d.bank_expense<>d.expense
 or d.bank_income_count<>d.income_count or d.bank_expense_count<>d.expense_count then 'turnover'
 when d.bank_opening+d.income-d.expense<>d.bank_closing then 'balance'
 when prev<>d.bank_opening then 'opening' end;
 end if;
 update public.bank_statement_days set problem=what where account_id=p_account and connection_id=p_connection and day=p_day;
end $$;

-- Подключение отработало: что читать дальше и когда. Остаток не откатывается: Сбер называет его
-- на конец дня выписки, а последние дни перечитываются по кругу.
create function public.bank_statement_advance(p_id uuid,p_lease uuid,p_next_day date,p_balance numeric,p_balance_at timestamptz,p_complete boolean,p_deep boolean)
returns void language plpgsql set search_path=public,pg_catalog as $$
begin
 update public.bank_statement_connections set status='active',verified_at=coalesce(verified_at,now()),last_synced_at=now(),
 completed_at=case when p_complete then now() else completed_at end,
 deep_read_on=case when p_deep then (now() at time zone 'Europe/Moscow')::date else deep_read_on end,
 next_day=p_next_day,
 bank_balance=case when p_balance_at>=coalesce(balance_at,'-infinity') then p_balance else bank_balance end,
 balance_at=greatest(balance_at,p_balance_at),
 last_error=null,error_kind=null,failing_since=null,
 next_attempt_at=case when p_complete then now()+interval '15 minutes' else now() end,
 lease_token=null,leased_until=null,updated_at=now()
 where id=p_id and lease_token=p_lease and leased_until>now() and status<>'paused' and p_next_day>=sync_from;
 if not found then raise exception 'Подключение изменено. Повторите загрузку.';end if;
end $$;

-- День записывается целиком или не записывается вовсе: при сбое дата продолжения не
-- сдвигается, и следующая попытка читает тот же день.
-- p_next_day=null — перечитали один день отдельно: очередь и состояние подключения прежние.
create function public.bank_statement_commit(p_id uuid,p_lease uuid,p_day date,p_operations jsonb,p_totals jsonb,
 p_next_day date,p_balance numeric,p_balance_at timestamptz,p_final boolean,p_complete boolean,p_deep boolean)
returns integer language plpgsql set search_path=public,pg_catalog as $$
declare c public.bank_statement_connections; n integer; moved date[]; x date; back date;
begin
 select * into c from public.bank_statement_connections where id=p_id and lease_token=p_lease and leased_until>now() for update;
 if not found or c.status='paused' then raise exception 'Подключение изменено. Повторите загрузку.';end if;
 if coalesce(p_next_day,p_day)<c.sync_from or p_day<c.sync_from then raise exception 'Некорректная дата продолжения';end if;
 if jsonb_typeof(p_operations) is distinct from 'array' then raise exception 'Выписка не прочитана';end if;
 if jsonb_array_length(p_operations)>100000 then raise exception 'Слишком много операций';end if;
 -- Операция могла прийти раньше с другим днём: его суммы тоже пересчитываем.
 select array_agg(distinct o.statement_day) into moved from public.bank_statement_operations o
 join jsonb_to_recordset(p_operations) i(external_id text) on i.external_id=o.external_id
 where o.account_id=c.account_id and o.connection_id=c.id and o.statement_day<>p_day;
 insert into public.bank_statement_operations(account_id,connection_id,external_id,statement_day,occurred_at,direction,amount,currency,description,counterparty_name,counterparty_inn,counterparty_account,document_number,payload)
 select c.account_id,c.id,i.external_id,p_day,i.occurred_at,i.direction,i.amount,i.currency,coalesce(i.description,''),i.counterparty_name,i.counterparty_inn,i.counterparty_account,i.document_number,i.payload
 from jsonb_to_recordset(p_operations) i(external_id text,occurred_at timestamptz,direction text,amount numeric,currency text,description text,counterparty_name text,counterparty_inn text,counterparty_account text,document_number text,payload jsonb)
 on conflict(account_id,connection_id,external_id) do update set
 statement_day=excluded.statement_day,removed_at=null,
 occurred_at=excluded.occurred_at,direction=excluded.direction,amount=excluded.amount,currency=excluded.currency,
 description=excluded.description,counterparty_name=excluded.counterparty_name,counterparty_inn=excluded.counterparty_inn,
 counterparty_account=excluded.counterparty_account,document_number=excluded.document_number,payload=excluded.payload,updated_at=now();
 get diagnostics n=row_count;
 -- Выписка дня прочитана до конца: чего в ней нет, того у банка больше нет.
 update public.bank_statement_operations o set removed_at=now(),updated_at=now()
 where o.account_id=c.account_id and o.connection_id=c.id and o.statement_day=p_day and o.removed_at is null
 and not exists(select 1 from jsonb_to_recordset(p_operations) i(external_id text) where i.external_id=o.external_id);
 insert into public.bank_statement_days(account_id,connection_id,day,bank_opening,bank_closing,bank_income,bank_expense,bank_income_count,bank_expense_count,final,read_at)
 values(c.account_id,c.id,p_day,(p_totals->>'opening')::numeric,(p_totals->>'closing')::numeric,(p_totals->>'income')::numeric,
 (p_totals->>'expense')::numeric,(p_totals->>'income_count')::integer,(p_totals->>'expense_count')::integer,p_final,now())
 on conflict(account_id,connection_id,day) do update set bank_opening=excluded.bank_opening,bank_closing=excluded.bank_closing,
 bank_income=excluded.bank_income,bank_expense=excluded.bank_expense,bank_income_count=excluded.bank_income_count,
 bank_expense_count=excluded.bank_expense_count,final=excluded.final,read_at=now();
 perform public.bank_statement_recount(c.account_id,c.id,p_day);
 -- Конец этого дня — начало следующего: сверку соседа обновляем сразу.
 perform public.bank_statement_recount(c.account_id,c.id,p_day+1);
 foreach x in array coalesce(moved,'{}') loop perform public.bank_statement_recount(c.account_id,c.id,x);end loop;
 if p_next_day is null then
 update public.bank_statement_connections set lease_token=null,leased_until=null where id=c.id;
 return n;
 end if;
 -- День начался не с того остатка, которым кончился прошлый, а прошлый читали давно: банк провёл
 -- что-то задним числом. Отступаем на день, и так до того дня, где остатки сходятся.
 select p.day into back from public.bank_statement_days d
 join public.bank_statement_days p on p.account_id=d.account_id and p.connection_id=d.connection_id and p.day=d.day-1
 where d.account_id=c.account_id and d.connection_id=c.id and d.day=p_day and d.final and p.final
 and p.day>=c.sync_from and p.bank_closing<>d.bank_opening and p.read_at<now()-interval '10 minutes';
 perform public.bank_statement_advance(c.id,p_lease,coalesce(back,p_next_day),p_balance,p_balance_at,p_complete and back is null,p_deep and back is null);
 return n;
end $$;

-- Сбой загрузки. Непроверенное подключение остаётся непроверенным (фон его не берёт).
-- На паузе и при перечитывании одного дня (p_kind=null) только снимаем захват.
create function public.bank_statement_fail(p_id uuid,p_lease uuid,p_error text,p_kind text,p_retry_minutes integer)
returns void language plpgsql set search_path=public,pg_catalog as $$
begin
 update public.bank_statement_connections set lease_token=null,leased_until=null,updated_at=now()
 where id=p_id and lease_token=p_lease and (status='paused' or p_kind is null);
 if found then return;end if;
 update public.bank_statement_connections set
 status=case when status='unverified' then status else 'error' end,
 last_error=p_error,error_kind=p_kind,failing_since=coalesce(failing_since,now()),
 lease_token=null,leased_until=null,next_attempt_at=now()+make_interval(mins=>greatest(1,p_retry_minutes)),updated_at=now()
 where id=p_id and lease_token=p_lease;
end $$;

-- Пауза не снимает захват: идущий запрос должен успеть сохранить новые ключи Сбера,
-- иначе старые уже погашены банком и доступ теряется.
create function public.bank_statement_pause(p_id uuid,p_account uuid,p_paused boolean)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
begin
 update public.bank_statement_connections set
 status=case when p_paused then 'paused' when verified_at is null then 'unverified' else 'active' end,
 last_error=null,error_kind=null,failing_since=null,next_attempt_at=now(),updated_at=now()
 where id=p_id and account_id=p_account and (status='paused')<>p_paused;
 return found;
end $$;

-- Дата начала. Раньше прежней — история читается заново с неё; позже — уже прочитанное не
-- перечитывается. Ключи и пауза прежние.
create function public.bank_statement_start(p_id uuid,p_account uuid,p_from date)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare c public.bank_statement_connections;
begin
 select * into c from public.bank_statement_connections where id=p_id and account_id=p_account for update;
 if not found or c.sync_from=p_from then return false;end if;
 if c.leased_until>now() then raise exception 'Выписка сейчас загружается. Повторите через минуту';end if;
 update public.bank_statement_connections set sync_from=p_from,
 next_day=case when p_from<c.sync_from then p_from else greatest(p_from,c.next_day) end,
 completed_at=case when p_from<c.sync_from then null else completed_at end,
 status=case when status='error' then 'active' else status end,
 last_error=null,error_kind=null,failing_since=null,next_attempt_at=now(),updated_at=now()
 where id=c.id;
 perform public.bank_statement_recount(p_account,p_id,p_from);
 return true;
end $$;

do $$
declare f text; r text; t text;
begin
 foreach f in array array['public.bank_statement_save(jsonb)','public.bank_statement_claim(uuid,boolean)','public.bank_statement_recount(uuid,uuid,date)',
 'public.bank_statement_advance(uuid,uuid,date,numeric,timestamptz,boolean,boolean)','public.bank_statement_start(uuid,uuid,date)',
 'public.bank_statement_commit(uuid,uuid,date,jsonb,jsonb,date,numeric,timestamptz,boolean,boolean,boolean)',
 'public.bank_statement_fail(uuid,uuid,text,text,integer)','public.bank_statement_pause(uuid,uuid,boolean)'] loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 foreach r in array array['anon','authenticated'] loop
 if has_function_privilege(r,f,'execute') then raise exception 'Функция % открыта для %',f,r;end if;
 end loop;
 if not has_function_privilege('service_role',f,'execute') then raise exception 'Функция % закрыта для сервера',f;end if;
 end loop;
 foreach t in array array['public.bank_statement_connections','public.bank_statement_operations','public.bank_statement_days'] loop
 foreach r in array array['anon','authenticated'] loop
 if has_table_privilege(r,t,'select,insert,update,delete') then raise exception 'Таблица % открыта для %',t,r;end if;
 end loop;
 end loop;
end $$;
comment on table public.bank_statement_operations is 'Выписка банка для сверки. Не создаёт операции учёта и не меняет остатки счетов.';
notify pgrst,'reload schema';
