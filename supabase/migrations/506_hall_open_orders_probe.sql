-- 506. Временная проба открытых заказов Quick Resto: что отдаёт касса и что переживает перенос
-- заказа на другой стол. Пишет только сервер; в приложении не читается. Записи живут 3 дня,
-- после 15.12.2026 запись прекращается сама. Убрать отдельной миграцией после разбора.

create table private.crm_open_orders_probe (
 account_id uuid not null references public.accounts(id) on delete cascade,
 hash text not null,
 payload jsonb not null,
 first_seen timestamptz not null default now(),
 last_seen timestamptz not null default now(),
 primary key(account_id,hash)
);
alter table private.crm_open_orders_probe enable row level security;
revoke all on table private.crm_open_orders_probe from public,anon,authenticated;

create function public.crm_open_orders_probe(p_account uuid, p_rows jsonb) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 delete from private.crm_open_orders_probe where last_seen<now()-interval '3 days';
 if now()>=timestamptz '2026-12-15 00:00+03' or jsonb_typeof(p_rows) is distinct from 'array' then return;end if;
 insert into private.crm_open_orders_probe(account_id,hash,payload)
 select distinct p_account,md5(e::text),e from jsonb_array_elements(p_rows) e
 on conflict(account_id,hash) do update set last_seen=now();
end $$;
revoke all on function public.crm_open_orders_probe(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.crm_open_orders_probe(uuid,jsonb) to service_role;

do $$begin
 if has_function_privilege('anon','public.crm_open_orders_probe(uuid,jsonb)','execute')
  or has_function_privilege('authenticated','public.crm_open_orders_probe(uuid,jsonb)','execute')
  or not has_function_privilege('service_role','public.crm_open_orders_probe(uuid,jsonb)','execute') then
  raise exception 'Права на crm_open_orders_probe не выставлены';
 end if;
end$$;
