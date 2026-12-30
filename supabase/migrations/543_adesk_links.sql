-- Соответствие справочников Adesk и Sheerly (docs/adesk-mirror.md): счета, статьи, контрагенты.
-- Операции учёта и остатки счетов здесь не меняются. Пишет только сервер.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

-- Реквизиты Adesk отдаёт по одному контрагенту. Отдельные колонки, а не data: её переписывает каждый проход.
alter table public.adesk_refs
 add column inn text check(inn ~ '^(\d{10}|\d{12})$'),
 add column kpp text,
 add column legal_name text,
 add column requisites_at timestamptz,
 -- Неудачные чтения подряд. После трёх ИНН не ждём: запись помечена на экране, чтение продолжается последним.
 add column requisites_tries smallint not null default 0;

-- Растёт с каждым сохранением: повторная отправка и правка поверх чужой не проходят.
alter table public.adesk_mirrors add column links_version integer not null default 0;

-- Счета сюда не входят: их связь — bank_accounts.adesk_id. finance_categories.adesk_id — обратная сторона
-- (куда в Adesk уходит выплата): на одну статью Adesk там приходится несколько наших.
create table public.adesk_links (
 account_id uuid not null,
 kind text not null check(kind in ('category','contractor')),
 adesk_id bigint not null,
 -- Обе пусты — владелец решил: без статьи (без контрагента).
 category_id uuid,
 counterparty_id uuid,
 updated_by uuid references public.profiles(id) on delete set null,
 updated_at timestamptz not null default now(),
 primary key(account_id,kind,adesk_id),
 foreign key(account_id,kind,adesk_id) references public.adesk_refs(account_id,kind,adesk_id) on delete cascade,
 -- Статью удалили насовсем — решения больше нет. set null выдал бы это за «без статьи».
 foreign key(account_id,category_id) references public.finance_categories(account_id,id) on delete cascade,
 foreign key(account_id,counterparty_id) references public.counterparties(account_id,id) on delete cascade,
 check(category_id is null or kind='category'),
 check(counterparty_id is null or kind='contractor')
);
create index adesk_links_category on public.adesk_links(account_id,category_id) where category_id is not null;
create index adesk_links_counterparty on public.adesk_links(account_id,counterparty_id) where counterparty_id is not null;
create index adesk_links_updated_by on public.adesk_links(updated_by) where updated_by is not null;
alter table public.adesk_links enable row level security;
revoke all on public.adesk_links from public,anon,authenticated;
grant all on public.adesk_links to service_role;

create function public.adesk_mirror_requisites(p_account uuid,p_lease uuid,p_rows jsonb)
returns void language plpgsql set search_path=public,pg_catalog as $$
begin
 perform private.adesk_mirror_lock(p_account,p_lease);
 update public.adesk_refs r set inn=i.inn,kpp=i.kpp,legal_name=i.legal_name,requisites_at=now(),requisites_tries=0
 from jsonb_to_recordset(p_rows) i(adesk_id bigint,inn text,kpp text,legal_name text,failed boolean)
 where r.account_id=p_account and r.kind='contractor' and r.adesk_id=i.adesk_id and not coalesce(i.failed,false);
 -- Не прочиталось — это не «ИНН нет»: прежнее не стираем.
 update public.adesk_refs r set requisites_tries=least(r.requisites_tries+1,1000)
 from jsonb_to_recordset(p_rows) i(adesk_id bigint,failed boolean)
 where r.account_id=p_account and r.kind='contractor' and r.adesk_id=i.adesk_id and i.failed;
end $$;

-- Сколько живых операций у статьи или контрагента, с частями разбитых. Без операций переносить нечего.
-- Плановые считаются (им тоже нужна пара), но последней датой не становятся: они бывают на годы вперёд.
create function public.adesk_ref_usage(p_account uuid)
returns table(kind text,adesk_id bigint,operations integer,last_date date)
language sql stable set search_path=public,pg_catalog as $$
 with used as (
 select o.adesk_id op,case when not o.is_planned then o.operation_date end operation_date,v.kind,v.ref from public.adesk_operations o
 cross join lateral (values('category',o.category),('contractor',o.contractor)) v(kind,ref)
 where o.account_id=p_account and o.removed_at is null and v.ref is not null
 union
 select o.adesk_id,case when not o.is_planned then o.operation_date end,v.kind,v.ref from public.adesk_operations o
 cross join lateral jsonb_array_elements(o.parts) p
 cross join lateral (values('category',(p->>'category')::bigint),('contractor',(p->>'contractor')::bigint)) v(kind,ref)
 where o.account_id=p_account and o.removed_at is null and o.parts is not null and v.ref is not null)
 select u.kind,u.ref,count(*)::integer,max(u.operation_date) from used u group by 1,2;
$$;

-- Связи, которые перестали быть верными: ИНН прочитали (или поправили у нас) уже после решения, и он другой, либо
-- у статьи сменился вид. Экран снова просит решения, сохранение такие связи снимает, перенос по ним не идёт.
create function public.adesk_link_conflicts(p_account uuid) returns table(kind text,adesk_id bigint)
language sql stable set search_path=public,pg_catalog as $$
 select l.kind,l.adesk_id from public.adesk_links l join public.adesk_refs r using(account_id,kind,adesk_id)
 join public.counterparties c on c.account_id=l.account_id and c.id=l.counterparty_id
 where l.account_id=p_account and r.inn is not null and (r.inn<>nullif(c.inn,'') or (nullif(c.inn,'') is null and exists(
 select 1 from public.adesk_links l2 join public.adesk_refs r2 using(account_id,kind,adesk_id)
 where l2.account_id=p_account and l2.counterparty_id=l.counterparty_id and r2.inn<>r.inn)))
 union all
 select l.kind,l.adesk_id from public.adesk_links l join public.adesk_refs r using(account_id,kind,adesk_id)
 join public.finance_categories c on c.account_id=l.account_id and c.id=l.category_id
 where l.account_id=p_account and c.type::text is distinct from case r.data->>'type' when '1' then 'income' when '2' then 'expense' end;
$$;

-- Всё для экрана одним снимком: версия, записи Adesk с операциями, их связи и наши справочники.
create function public.adesk_links_read(p_account uuid) returns jsonb
language sql stable set search_path=public,pg_catalog as $$
 with used as materialized (select * from public.adesk_ref_usage(p_account)),
 stale as materialized (select * from public.adesk_link_conflicts(p_account)),
 banks as (
 select o.bank_account ref,count(*) operations,max(o.operation_date) filter(where not o.is_planned) last_date from public.adesk_operations o
 where o.account_id=p_account and o.removed_at is null group by 1),
 refs as (
 select r.kind,r.adesk_id,r.name,case r.data->>'type' when '1' then 'income' when '2' then 'expense' else '' end grp,r.inn,r.kpp,r.legal_name,jsonb_build_object('unread',r.kind='contractor' and r.requisites_at is null and r.requisites_tries>=3,'stale',s.adesk_id is not null) data,
 u.operations,u.last_date,l.adesk_id is not null linked,coalesce(l.category_id,l.counterparty_id) target
 from public.adesk_refs r join used u on u.kind=r.kind and u.adesk_id=r.adesk_id
 left join stale s on s.kind=r.kind and s.adesk_id=r.adesk_id
 left join public.adesk_links l on l.account_id=r.account_id and l.kind=r.kind and l.adesk_id=r.adesk_id and s.adesk_id is null
 where r.account_id=p_account
 union all
 select 'account',a.adesk_id,a.name,replace(a.currency,'RUR','RUB'),null,null,null,a.data||jsonb_build_object('closed',a.closed),coalesce(b.operations,0),b.last_date,o.id is not null,o.id
 from public.adesk_accounts a left join banks b on b.ref=a.adesk_id
 left join public.bank_accounts o on o.account_id=p_account and o.adesk_id=a.adesk_id
 where a.account_id=p_account and a.removed_at is null),
 ours as (
 select 'account' kind,b.id,b.name,b.currency::text grp,null::text inn,b.adesk_id,b.deleted_at is null live from public.bank_accounts b where b.account_id=p_account
 union all select 'category',c.id,c.name,c.type::text,null,c.adesk_id,c.archived_at is null from public.finance_categories c where c.account_id=p_account
 union all select 'contractor',c.id,c.name,'',c.inn,null,c.deleted_at is null from public.counterparties c where c.account_id=p_account)
 select jsonb_build_object('version',m.links_version,
 'waiting',(select count(*) from public.adesk_refs r where r.account_id=p_account and r.kind='contractor' and r.requisites_at is null and r.requisites_tries<3 and r.removed_at is null),
 'unused',(select count(*) from public.adesk_refs r where r.account_id=p_account and r.kind in ('category','contractor') and r.removed_at is null and not exists(select 1 from used u where u.kind=r.kind and u.adesk_id=r.adesk_id)),
 'rows',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'adesk_id',adesk_id,'name',name,'group',grp,'inn',inn,'kpp',kpp,'legal_name',legal_name,'data',data,'operations',operations,'last_date',last_date,'linked',linked,'target',target) order by operations desc,adesk_id) from refs),'[]'),
 'ours',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'id',id,'name',name,'group',grp,'inn',inn,'adesk_id',adesk_id,'live',live) order by lower(name),id) from ours),'[]'))
 from public.adesk_mirrors m where m.account_id=p_account;
$$;

-- p_items: [{adesk_ids,target}] — связать, [{adesk_ids,create:{…}}] — создать одну запись на всю группу,
-- [{adesk_ids,none:true}] — без статьи или контрагента. Всё сразу или ничего.
create function public.adesk_links_save(p_account uuid,p_user uuid,p_version integer,p_kind text,p_items jsonb)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare m public.adesk_mirrors;i record;a public.adesk_accounts;target uuid;v_name text;v_inn text;v_type text;
 entity uuid;venue uuid;n integer;linked integer:=0;created integer:=0;
begin
 select * into m from public.adesk_mirrors where account_id=p_account for update;
 if not found then raise exception 'Копия Adesk не включена';end if;
 if m.links_version is distinct from p_version then raise exception 'Соответствие уже изменили. Проверьте обновлённый список и сохраните ещё раз';end if;
 if p_kind is null or p_kind not in ('account','category','contractor') or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0 then raise exception 'Нечего сохранять';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(adesk_ids bigint[]),unnest(x.adesk_ids) u group by u having count(*)>1) then raise exception 'Одна запись Adesk указана дважды';end if;

 if p_kind='contractor' and exists(select 1 from public.adesk_refs r where r.account_id=p_account and r.kind='contractor' and r.requisites_at is null and r.requisites_tries<3 and r.removed_at is null) then
 raise exception 'ИНН контрагентов ещё читаются из Adesk. Сохраните, когда загрузятся все';end if;

 delete from public.adesk_links l using public.adesk_link_conflicts(p_account) x where l.account_id=p_account and l.kind=p_kind and x.kind=l.kind and x.adesk_id=l.adesk_id;
 -- Сначала связи с имеющимися: по ним видно, что наша запись с таким же названием — другая организация.
 for i in select x.adesk_ids,x.target,x."create" spec,coalesce(x."none",false) empty
 from jsonb_to_recordset(p_items) x(adesk_ids bigint[],target uuid,"create" jsonb,"none" boolean) order by x."create" is not null loop
 if coalesce(cardinality(i.adesk_ids),0)=0 or (i.target is not null)::int+(i.spec is not null)::int+i.empty::int<>1 then raise exception 'Выберите, с чем связать';end if;
 target:=i.target;

 if p_kind='account' then
 if i.empty then raise exception 'Счёт нельзя пропустить: без него не сойдутся остатки';end if;
 if cardinality(i.adesk_ids)<>1 then raise exception 'Счета связываются один к одному';end if;
 select * into a from public.adesk_accounts where account_id=p_account and adesk_id=i.adesk_ids[1] and removed_at is null;
 if not found then raise exception 'Счёта больше нет в Adesk';end if;
 if exists(select 1 from public.bank_accounts b where b.account_id=p_account and b.adesk_id=a.adesk_id) then raise exception 'Счёт «%» уже связан',a.name;end if;
 if target is not null then
 update public.bank_accounts b set adesk_id=a.adesk_id,updated_at=now(),updated_by=p_user
 where b.account_id=p_account and b.id=target and b.adesk_id is null and b.deleted_at is null and b.currency=replace(a.currency,'RUR','RUB');
 if not found then raise exception 'Счёт «%» нельзя связать с выбранным: он занят, закрыт или в другой валюте',a.name;end if;
 else
 v_type:=i.spec->>'type';
 if v_type is null or v_type not in ('cash','checking','fund') then raise exception 'Не указан вид счёта «%»',a.name;end if;
 if exists(select 1 from public.bank_accounts b where b.account_id=p_account and b.deleted_at is null and b.adesk_id is null and b.currency=replace(a.currency,'RUR','RUB') and lower(btrim(b.name))=lower(btrim(a.name))) then
 raise exception 'Счёт «%» уже есть в Sheerly. Выберите его вместо создания',a.name;end if;
 -- Юрлицо — то же, что в Adesk, или единственное наше. Из нескольких не угадываем: счёт с ним останется навсегда.
 select l.id into entity from public.legal_entities l where l.account_id=p_account and l.archived_at is null and l.adesk_id::text=a.data->>'legal_entity';
 if entity is null then
 select count(*),min(l.id::text)::uuid into n,entity from public.legal_entities l where l.account_id=p_account and l.archived_at is null;
 if n=0 then raise exception 'Сначала добавьте юрлицо';end if;
 if n>1 then raise exception 'Непонятно, к какому юрлицу относится счёт «%». Создайте его в «Счетах и кассах» и выберите здесь',a.name;end if;
 end if;
 select b.venue_id into venue from public.bank_accounts b where b.account_id=p_account and b.legal_entity_id=entity and b.adesk_id is not null
 group by b.venue_id order by count(*) desc limit 1;
 -- Остаток — начальный из Adesk и без контрольной даты: вся история счёта придёт операциями.
 insert into public.bank_accounts(account_id,legal_entity_id,venue_id,name,type,currency,balance,account_number,excluded_from_balance,adesk_id,is_active,deleted_at,created_by)
 values(p_account,entity,venue,a.name,v_type::public.bank_account_type_enum,replace(a.currency,'RUR','RUB'),a.initial_amount,
 case when v_type='checking' then i.spec->>'number' end,coalesce((a.data->>'excluded')::boolean,false),a.adesk_id,not a.closed,case when a.closed then now() end,p_user);
 created:=created+1;
 end if;
 linked:=linked+1;
 continue;
 end if;

 select count(*) into n from public.adesk_refs r where r.account_id=p_account and r.kind=p_kind and r.adesk_id=any(i.adesk_ids);
 if n<>cardinality(i.adesk_ids) then raise exception 'Записи больше нет в копии Adesk';end if;
 v_name:=btrim(coalesce(i.spec->>'name',''));
 if i.spec is not null and v_name='' then raise exception 'Не указано название';end if;

 if i.empty then null;-- «Без статьи» и «без контрагента» — для каждой записи отдельно, объединять нечего.
 elsif p_kind='category' then
 -- Приход и расход не смешиваются: у операции и её статьи вид один.
 select min(case r.data->>'type' when '1' then 'income' when '2' then 'expense' end),count(distinct r.data->>'type') into v_type,n
 from public.adesk_refs r where r.account_id=p_account and r.kind='category' and r.adesk_id=any(i.adesk_ids);
 if n<>1 or v_type is null then raise exception 'Доходные и расходные статьи нельзя объединить';end if;
 if i.spec is not null then
 if exists(select 1 from public.finance_categories c where c.account_id=p_account and c.archived_at is null and c.type::text=v_type and lower(btrim(c.name))=lower(v_name)) then
 raise exception 'Статья «%» уже есть. Выберите её вместо создания',v_name;end if;
 insert into public.finance_categories(account_id,name,type,created_by) values(p_account,v_name,v_type::public.finance_category_type_enum,p_user) returning id into target;
 created:=created+1;
 elsif target is not null and not exists(select 1 from public.finance_categories c where c.account_id=p_account and c.id=target and c.archived_at is null and c.type::text=v_type) then
 raise exception 'Выбранная статья в архиве или другого вида. Выберите другую';
 end if;
 else
 if i.spec is not null then
 v_inn:=nullif(i.spec->>'inn','');
 select c.name into v_type from public.counterparties c where c.account_id=p_account and c.deleted_at is null
 and (c.inn=v_inn or (lower(btrim(c.name))=lower(v_name) and (v_inn is null or (nullif(c.inn,'') is null and not exists(
 select 1 from public.adesk_links l join public.adesk_refs r using(account_id,kind,adesk_id) where l.account_id=p_account and l.counterparty_id=c.id and r.inn<>v_inn))))) limit 1;
 if found then
 v_name:=v_type;raise exception 'Контрагент «%» уже есть. Выберите его вместо создания',v_name;end if;
 insert into public.counterparties(account_id,name,legal_form,inn,kpp,created_by)
 values(p_account,v_name,coalesce(i.spec->>'legal_form','OTHER')::public.legal_form_enum,v_inn,nullif(i.spec->>'kpp',''),p_user) returning id into target;
 created:=created+1;
 elsif target is not null and not exists(select 1 from public.counterparties c where c.account_id=p_account and c.id=target and c.deleted_at is null) then
 raise exception 'Выбранный контрагент в архиве. Выберите другого';
 end if;
 end if;

 insert into public.adesk_links(account_id,kind,adesk_id,category_id,counterparty_id,updated_by)
 select p_account,p_kind,u,case when p_kind='category' then target end,case when p_kind='contractor' then target end,p_user from unnest(i.adesk_ids) u
 on conflict(account_id,kind,adesk_id) do update set category_id=excluded.category_id,counterparty_id=excluded.counterparty_id,updated_by=excluded.updated_by,updated_at=now();
 linked:=linked+cardinality(i.adesk_ids);
 end loop;
 -- Два ИНН — две организации. Смотрим на всё, что в итоге связано с контрагентом, а не только на эту группу.
 if p_kind='contractor' then
 select c.name into v_name from public.adesk_link_conflicts(p_account) x join public.adesk_links l on l.account_id=p_account and l.kind=x.kind and l.adesk_id=x.adesk_id
 join public.counterparties c on c.account_id=p_account and c.id=l.counterparty_id where x.kind='contractor' limit 1;
 if found then raise exception 'У записей, связанных с «%», разные ИНН: это разные организации. Свяжите их с разными контрагентами',v_name;end if;
 end if;
 update public.adesk_mirrors set links_version=links_version+1,updated_at=now() where account_id=p_account;
 return jsonb_build_object('linked',linked,'created',created);
end $$;

do $$
declare f text;r text;
begin
 foreach f in array array['public.adesk_mirror_requisites(uuid,uuid,jsonb)','public.adesk_ref_usage(uuid)','public.adesk_link_conflicts(uuid)','public.adesk_links_read(uuid)','public.adesk_links_save(uuid,uuid,integer,text,jsonb)'] loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 foreach r in array array['anon','authenticated'] loop
 if has_function_privilege(r,f,'execute') then raise exception 'Функция % открыта для %',f,r;end if;
 end loop;
 if not has_function_privilege('service_role',f,'execute') then raise exception 'Функция % закрыта для сервера',f;end if;
 end loop;
 foreach r in array array['anon','authenticated'] loop
 if has_table_privilege(r,'public.adesk_links','select,insert,update,delete') then raise exception 'Таблица adesk_links открыта для %',r;end if;
 end loop;
end $$;
comment on table public.adesk_links is 'Соответствие статей и контрагентов Adesk нашим: по нему операции Adesk попадут в учёт.';
notify pgrst,'reload schema';
