-- Соответствие справочников Adesk (543). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/adesk_links.sql
begin;
create function pg_temp.fails(p_sql text,p_like text) returns void language plpgsql as $$
begin
 begin execute p_sql;exception when raise_exception then
 if sqlerrm not like p_like then raise exception 'Другая причина: % (ждали %)',sqlerrm,p_like;end if;return;end;
 raise exception 'Прошло то, что должно быть отклонено: %',p_sql;
end $$;
do $$
declare acc uuid;usr uuid;l uuid;v integer;r jsonb;cat uuid;cp uuid;free uuid;bank public.bank_accounts;tx integer;bal numeric;n integer;
 save text:='select public.adesk_links_save(%L,%L,%s,%L,%L)';
begin
 select id,owner_id into strict acc,usr from public.accounts order by created_at limit 1;
 delete from public.adesk_mirrors;
 update public.bank_accounts set adesk_id=null where account_id=acc and adesk_id is not null;
 select count(*) into tx from public.transactions;select coalesce(sum(balance),0) into bal from public.bank_accounts where account_id=acc;
 insert into public.adesk_mirrors(account_id) values(acc);
 insert into public.adesk_accounts(account_id,adesk_id,name,currency,closed,initial_amount,amount,data) values
 (acc,1,'Т543 Касса','RUR',false,12.34,0,'{"type":1,"excluded":true}'),(acc,2,'Т543 Доллары','USD',true,0,0,'{}'),(acc,3,'Т543 Третий','RUR',false,0,0,'{}');
 insert into public.adesk_refs(account_id,kind,adesk_id,name,data) values
 (acc,'category',10,'Т543 Выручка','{"type":1}'),(acc,'category',11,'Т543 Выручка - Банк','{"type":1}'),(acc,'category',12,'Т543 Аренда','{"type":2}'),(acc,'category',13,'Т543 Прочее','{"type":2}'),
 (acc,'contractor',10,'ООО "Т543"','{}'),(acc,'contractor',11,'Т543 / Лёд','{}'),(acc,'contractor',12,'Т543 Без операций','{}');
 insert into public.adesk_operations(account_id,adesk_id,operation_date,accrual_date,direction,amount,currency,bank_account,category,contractor,is_planned,parts,removed_at) values
 (acc,1,'2026-11-01','2026-11-01','income',1,'RUR',1,10,10,false,null,null),(acc,2,'2026-11-05','2026-11-05','income',1,'RUR',1,10,null,false,null,null),
 (acc,3,'2026-11-09','2026-11-09','income',1,'RUR',1,10,null,false,null,now()),
 (acc,5,'2030-01-01','2030-01-01','income',1,'RUR',1,10,null,true,null,null),
 -- Две части с одной статьёй — одна операция.
 (acc,4,'2026-11-07','2026-11-07','expense',2,'RUR',1,null,null,false,'[{"amount":"1.00","category":12,"contractor":11},{"amount":"1.00","category":12,"contractor":null}]',null);
 if (select jsonb_object_agg(u.kind||u.adesk_id,jsonb_build_array(u.operations,u.last_date)) from public.adesk_ref_usage(acc) u)
 <>'{"category10":[3,"2026-11-05"],"category12":[1,"2026-11-07"],"contractor10":[1,"2026-11-01"],"contractor11":[1,"2026-11-07"]}' then raise exception 'Операции посчитаны неверно';end if;

 -- Реквизиты: свой захват, следующий проход справочника их не стирает.
 select lease_token into strict l from public.adesk_mirror_claim();
 perform public.adesk_mirror_requisites(acc,l,'[{"adesk_id":10,"inn":"7700054301","kpp":"770001001","legal_name":"ООО Т543"},{"adesk_id":11,"inn":null,"kpp":null,"legal_name":null}]');
 perform public.adesk_mirror_refs(acc,l,'[{"kind":"contractor","adesk_id":10,"name":"ООО «Т543»","data":{}},{"kind":"contractor","adesk_id":11,"name":"Т543 / Лёд","data":{}},{"kind":"contractor","adesk_id":12,"name":"Т543 Без операций","data":{}},{"kind":"category","adesk_id":10,"name":"Т543 Выручка","data":{"type":1}},{"kind":"category","adesk_id":11,"name":"Т543 Выручка - Банк","data":{"type":1}},{"kind":"category","adesk_id":12,"name":"Т543 Аренда","data":{"type":2}},{"kind":"category","adesk_id":13,"name":"Т543 Прочее","data":{"type":2}}]');
 if (select (inn,name) from public.adesk_refs where account_id=acc and kind='contractor' and adesk_id=10) is distinct from ('7700054301'::text,'ООО «Т543»'::text) then raise exception 'Реквизиты потеряны';end if;
 if (select count(*) from public.adesk_refs where account_id=acc and kind='contractor' and requisites_at is null)<>1 then raise exception 'Прочитанное без ИНН не отмечено';end if;
 -- Не прочиталось: прежний ИНН цел, непрочитанный ждём ещё; после трёх раз — уже нет.
 perform public.adesk_mirror_requisites(acc,l,'[{"adesk_id":10,"failed":true},{"adesk_id":12,"failed":true}]');
 if (select (inn,requisites_tries) from public.adesk_refs where account_id=acc and kind='contractor' and adesk_id=10) is distinct from ('7700054301'::text,1::smallint) or (public.adesk_links_read(acc)->>'waiting')::int<>1 then raise exception 'Неудачное чтение учтено неверно';end if;
 update public.adesk_refs set requisites_tries=3 where account_id=acc and kind='contractor' and adesk_id=12;
 if (public.adesk_links_read(acc)->>'waiting')::int<>0 then raise exception 'Ждём бесконечно';end if;
 update public.adesk_refs set requisites_tries=0 where account_id=acc and kind='contractor';
 perform pg_temp.fails(format('select public.adesk_mirror_requisites(%L,%L,%L)',acc,gen_random_uuid(),'[]'),'Чтение Adesk%');

 -- Снимок для экрана: счёт — весь, справочники — только с операциями.
 r:=public.adesk_links_read(acc);
 if (r->>'version')::int<>0 or (r->>'waiting')::int<>1 or (r->>'unused')::int<>3
 or (select count(*) from jsonb_array_elements(r->'rows') x where x->>'kind'='account' and not (x->>'linked')::boolean)<>3
 or (select count(*) from jsonb_array_elements(r->'rows') x where x->>'kind'<>'account')<>4
 or not (r->'rows' @> '[{"kind":"contractor","adesk_id":10,"inn":"7700054301","operations":1,"linked":false},{"kind":"category","adesk_id":12,"group":"expense"},{"kind":"account","adesk_id":1,"group":"RUB","operations":4,"last_date":"2026-11-07"}]') then raise exception 'Снимок: %',r;end if;

 -- Статьи: новая одна на группу, вид из Adesk; доход с расходом не смешивается.
 r:=public.adesk_links_save(acc,usr,0,'category','[{"adesk_ids":[10,11],"create":{"name":" Т543 Выручка "}},{"adesk_ids":[13],"none":true}]');
 if r<>'{"linked":3,"created":1}' then raise exception 'Статьи: %',r;end if;
 select id into strict cat from public.finance_categories where account_id=acc and name='Т543 Выручка' and type='income' and created_by=usr;
 if (select count(*) from public.adesk_links where account_id=acc and category_id=cat)<>2 or not exists(select 1 from public.adesk_links where account_id=acc and adesk_id=13 and kind='category' and category_id is null) then raise exception 'Статьи связаны неверно';end if;
 perform pg_temp.fails(format(save,acc,usr,0,'category','[{"adesk_ids":[12],"none":true}]'),'Соответствие уже%');
 perform pg_temp.fails(format(save,acc,usr,1,'category',jsonb_build_array(jsonb_build_object('adesk_ids',array[12],'target',cat))),'Выбранная статья%');
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[10,12],"create":{"name":"Т543 Смесь"}}]'),'Доходные%');
 perform public.adesk_links_save(acc,usr,1,'category','[{"adesk_ids":[12,11],"none":true}]');
 perform public.adesk_links_save(acc,usr,2,'category',jsonb_build_array(jsonb_build_object('adesk_ids',array[11],'target',cat)));
 delete from public.adesk_links where account_id=acc and kind='category' and adesk_id=12;
 update public.adesk_mirrors set links_version=1 where account_id=acc;
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[11],"create":{"name":"т543 выручка"}}]'),'Статья «%');
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[12],"none":true},{"adesk_ids":[12],"none":true}]'),'Одна запись%');
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[999],"none":true}]'),'Записи больше нет%');
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[12]}]'),'Выберите%');
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[12],"none":true,"create":{"name":"Т543"}}]'),'Выберите%');
 perform pg_temp.fails(format(save,acc,usr,1,'category','[]'),'Нечего%');
 -- Сбой посреди списка не оставляет половину.
 perform pg_temp.fails(format(save,acc,usr,1,'category','[{"adesk_ids":[12],"create":{"name":"Т543 Аренда"}},{"adesk_ids":[999],"none":true}]'),'Записи больше нет%');
 if exists(select 1 from public.finance_categories where account_id=acc and name='Т543 Аренда') then raise exception 'Осталась половина';end if;

 -- Пока ИНН прочитаны не у всех, контрагентов не сохраняем.
 perform pg_temp.fails(format(save,acc,usr,1,'contractor','[{"adesk_ids":[11],"none":true}]'),'ИНН контрагентов%');
 perform public.adesk_mirror_requisites(acc,l,'[{"adesk_id":12,"inn":"7700054302","kpp":null,"legal_name":null}]');
 -- Контрагенты: одна запись на группу, второй с тем же ИНН или названием не создаётся.
 r:=public.adesk_links_save(acc,usr,1,'contractor','[{"adesk_ids":[10,11],"create":{"name":"ООО «Т543»","legal_form":"OOO","inn":"7700054301","kpp":"770001001"}}]');
 select id into strict cp from public.counterparties where account_id=acc and inn='7700054301' and legal_form='OOO' and kpp='770001001';
 if r<>'{"linked":2,"created":1}' or (select count(*) from public.adesk_links where account_id=acc and counterparty_id=cp)<>2 then raise exception 'Контрагенты: %',r;end if;
 -- Разные ИНН не сводятся ни в новую запись, ни в имеющуюся.
 perform pg_temp.fails(format(save,acc,usr,2,'contractor','[{"adesk_ids":[10,12],"create":{"name":"Т543 Два"}}]'),'У записей%разные ИНН%');
 -- Без контрагента — сразу нескольким, хоть и с разными ИНН.
 perform public.adesk_links_save(acc,usr,2,'contractor','[{"adesk_ids":[10,12],"none":true}]');
 update public.adesk_mirrors set links_version=2 where account_id=acc;
 -- К нашему без ИНН вторая организация не попадает ни следующим сохранением, ни соседней строкой того же.
 insert into public.counterparties(account_id,name,legal_form) values(acc,'Т543 Пион','OTHER') returning id into free;
 perform pg_temp.fails(format(save,acc,usr,2,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[10],'target',free),jsonb_build_object('adesk_ids',array[12],'target',free))),'У записей%разные ИНН%');
 perform public.adesk_links_save(acc,usr,2,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[12],'target',free)));
 perform pg_temp.fails(format(save,acc,usr,3,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[10],'target',free))),'У записей%разные ИНН%');
 -- А поменять одну на другую можно.
 perform public.adesk_links_save(acc,usr,3,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[10],'target',free),jsonb_build_object('adesk_ids',array[12],'none',true)));
 perform public.adesk_links_save(acc,usr,4,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[10],'target',cp)));
 update public.adesk_mirrors set links_version=2 where account_id=acc;
 perform pg_temp.fails(format(save,acc,usr,2,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[12],'target',cp))),'У записей%разные ИНН%');
 -- Две организации с одним названием: одна связана с нашей без ИНН, вторая создаётся — тем же сохранением и следующим.
 perform public.adesk_links_save(acc,usr,2,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[12],'create',jsonb_build_object('name','Т543 Пион','inn','7700054302')),jsonb_build_object('adesk_ids',array[10],'target',free)));
 delete from public.counterparties where account_id=acc and inn='7700054302';
 perform public.adesk_links_save(acc,usr,3,'contractor','[{"adesk_ids":[12],"create":{"name":"Т543 Пион","inn":"7700054302"}}]');
 delete from public.counterparties where account_id=acc and inn='7700054302';
 update public.adesk_mirrors set links_version=2 where account_id=acc;
 -- ИНН узнали после решения, и он другой: связь снова ждёт решения и соседним не мешает.
 perform public.adesk_links_save(acc,usr,2,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[11],'target',cp)));
 perform public.adesk_mirror_requisites(acc,l,'[{"adesk_id":11,"inn":"7700054303"}]');
 if not (public.adesk_links_read(acc)->'rows' @> '[{"kind":"contractor","adesk_id":11,"linked":false,"target":null,"data":{"stale":true}},{"kind":"contractor","adesk_id":10,"linked":true}]') then raise exception 'Неверная связь не видна: %',public.adesk_links_read(acc)->'rows';end if;
 perform public.adesk_links_save(acc,usr,3,'contractor',jsonb_build_array(jsonb_build_object('adesk_ids',array[10],'target',cp)));
 if exists(select 1 from public.adesk_link_conflicts(acc)) or exists(select 1 from public.adesk_links where account_id=acc and kind='contractor' and adesk_id=11) then raise exception 'Неверная связь осталась';end if;
 -- Наш без ИНН с двумя разными: неизвестно, который его, — на разбор оба.
 insert into public.adesk_links(account_id,kind,adesk_id,counterparty_id) values(acc,'contractor',11,free),(acc,'contractor',12,free);
 if (select count(*) from public.adesk_link_conflicts(acc))<>2 then raise exception 'Два ИНН у одного не замечены';end if;
 delete from public.adesk_links where account_id=acc and kind='contractor' and adesk_id in (11,12);
 -- Сменился вид статьи.
 update public.adesk_refs set data='{"type":2}' where account_id=acc and kind='category' and adesk_id=10;
 if not exists(select 1 from public.adesk_link_conflicts(acc) x where x.kind='category' and x.adesk_id=10) then raise exception 'Смена вида статьи не замечена';end if;
 update public.adesk_refs set data='{"type":1}' where account_id=acc and kind='category' and adesk_id=10;
 update public.adesk_refs set inn=null where account_id=acc and kind='contractor' and adesk_id=11;
 update public.adesk_mirrors set links_version=2 where account_id=acc;
 insert into public.counterparties(account_id,name,legal_form,inn) values(acc,'Т543 Наш','OOO','7700054302');
 perform pg_temp.fails(format(save,acc,usr,2,'contractor','[{"adesk_ids":[12],"create":{"name":"Другой","inn":"7700054302"}}]'),'Контрагент «%');
 perform pg_temp.fails(format(save,acc,usr,2,'contractor','[{"adesk_ids":[11],"create":{"name":"т543 наш"}}]'),'Контрагент «%');
 perform public.adesk_links_save(acc,usr,2,'contractor','[{"adesk_ids":[11],"none":true}]');
 if (select count(*) from public.adesk_links where account_id=acc and counterparty_id=cp)<>1 then raise exception 'Решение не изменилось';end if;
 -- Контрагента удалили насовсем — решения снова нет, а не «без контрагента».
 delete from public.counterparties where id=cp;
 if exists(select 1 from public.adesk_links where account_id=acc and kind='contractor' and adesk_id=10) then raise exception 'Осталась связь с удалённым';end if;

 -- Счета. Без юрлица счёт завести негде.
 if not exists(select 1 from public.legal_entities where account_id=acc) then insert into public.legal_entities(account_id,name,legal_form) values(acc,'Т543 Юрлицо','OOO');end if;
 -- Из двух юрлиц не угадываем; юрлицо Adesk и единственное живое — понятно.
 insert into public.legal_entities(account_id,name,legal_form) values(acc,'Т543 Второе','OOO') returning id into free;
 perform pg_temp.fails(format(save,acc,usr,3,'account','[{"adesk_ids":[1],"create":{"type":"cash"}}]'),'Непонятно, к какому юрлицу%');
 update public.legal_entities set archived_at=now() where id=free;
 r:=public.adesk_links_save(acc,usr,3,'account','[{"adesk_ids":[1],"create":{"type":"cash"}},{"adesk_ids":[2],"create":{"type":"fund"}}]');
 if exists(select 1 from public.bank_accounts where account_id=acc and legal_entity_id=free) then raise exception 'Счёт на архивном юрлице';end if;
 select * into strict bank from public.bank_accounts where account_id=acc and adesk_id=1;
 if (bank.name,bank.type::text,bank.currency,bank.balance,bank.excluded_from_balance,bank.is_active) is distinct from ('Т543 Касса'::text,'cash'::text,'RUB'::text,12.34::numeric,true,true) or bank.balance_anchor_at is not null then raise exception 'Счёт создан неверно: %',bank;end if;
 if not exists(select 1 from public.bank_accounts where account_id=acc and adesk_id=2 and currency='USD' and not is_active and deleted_at is not null) then raise exception 'Закрытый счёт создан неверно';end if;
 perform pg_temp.fails(format(save,acc,usr,4,'account','[{"adesk_ids":[1],"create":{"type":"cash"}}]'),'%уже связан');
 perform pg_temp.fails(format(save,acc,usr,4,'account','[{"adesk_ids":[3],"none":true}]'),'Счёт нельзя пропустить%');
 perform pg_temp.fails(format(save,acc,usr,4,'account',jsonb_build_array(jsonb_build_object('adesk_ids',array[3],'target',bank.id))),'%нельзя связать%');
 insert into public.bank_accounts(account_id,legal_entity_id,name,type) values(acc,bank.legal_entity_id,'Т543 Свободный','fund') returning id into free;
 perform public.adesk_links_save(acc,usr,4,'account',jsonb_build_array(jsonb_build_object('adesk_ids',array[3],'target',free)));
 if (select adesk_id from public.bank_accounts where id=free) is distinct from 3 then raise exception 'Счёт не связан';end if;

 select count(*) into n from public.transactions;
 if n<>tx or (select coalesce(sum(balance),0) from public.bank_accounts where account_id=acc)<>bal+12.34 then raise exception 'Изменились операции или чужие остатки';end if;
 if (select links_version from public.adesk_mirrors where account_id=acc)<>5 then raise exception 'Версия';end if;
 raise notice 'Соответствие Adesk: всё сходится';
end $$;
rollback;
