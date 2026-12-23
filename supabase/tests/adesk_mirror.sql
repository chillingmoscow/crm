-- Копия Adesk (540). Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/adesk_mirror.sql
begin;
do $$
declare acc uuid;l uuid;m public.adesk_mirrors;o public.adesk_operations;tx integer;bal numeric;stamp timestamptz;n integer;r record;
 refs jsonb:='[{"kind":"category","adesk_id":3,"name":"Аренда","data":{"type":2}},{"kind":"contractor","adesk_id":3,"name":"Дом","data":{}}]';
 accounts jsonb:='[{"adesk_id":5,"name":"Касса","currency":"RUR","closed":false,"initial_amount":"100.00","amount":"84.99","data":{}},{"adesk_id":6,"name":"Сейф","currency":"RUR","closed":true,"initial_amount":"0.00","amount":"5.00","data":{}}]';
 base jsonb:='{"accrual_date":"2026-10-31","currency":"RUR","bank_account":5,"category":3,"contractor":null,"project":null,"description":"","is_planned":false,"transfer_id":null,"paired_id":null,"parts":null,"details":{}}';
 a jsonb;b jsonb;t1 jsonb;t2 jsonb;plan jsonb;
begin
 select id into strict acc from public.accounts limit 1;
 delete from public.adesk_mirrors;
 select count(*) into tx from public.transactions;select sum(balance) into bal from public.bank_accounts;
 a:=base||'{"adesk_id":1,"operation_date":"2026-11-02","direction":"expense","amount":"10.01"}';
 b:=base||'{"adesk_id":2,"operation_date":"2026-11-03","direction":"expense","amount":"20.00"}';
 t1:=base||'{"adesk_id":3,"operation_date":"2026-11-04","direction":"expense","amount":"5.00","transfer_id":9,"paired_id":4}';
 t2:=base||'{"adesk_id":4,"operation_date":"2026-11-04","direction":"income","amount":"5.00","bank_account":6,"transfer_id":9,"paired_id":3}';
 plan:=base||'{"adesk_id":5,"operation_date":"2027-02-01","direction":"income","amount":"1000.00","is_planned":true}';

 -- Копия одна на сервер, захват один.
 insert into public.adesk_mirrors(account_id) values(acc);
 select * into strict m from public.adesk_mirror_claim();l:=m.lease_token;
 if m.full_next<>'2000-01-01' then raise exception 'Первое чтение не полное';end if;
 if exists(select 1 from public.adesk_mirror_claim(acc,true)) then raise exception 'Два прохода одновременно';end if;
 begin
 perform public.adesk_mirror_window(acc,gen_random_uuid(),'2026-11-01','2026-11-30',jsonb_build_array(a),null,false);
 raise exception 'FAIL: принят чужой захват';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 begin
 perform public.adesk_mirror_window(acc,l,'2026-10-01','2026-10-31',jsonb_build_array(a),null,false);
 raise exception 'FAIL: принята операция не из окна';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;

 -- Полное чтение, потом сверка.
 perform public.adesk_mirror_refs(acc,l,refs);
 n:=public.adesk_mirror_window(acc,l,'2026-11-01','2026-11-30',jsonb_build_array(a,b,t1,t2),'2026-12-01',false);
 if n<>4 or (select full_next from public.adesk_mirrors where account_id=acc)<>'2026-12-01' then raise exception 'Окно записано неверно: %',n;end if;
 perform public.adesk_mirror_window(acc,l,'2027-01-01','2099-12-31',jsonb_build_array(plan),null,false);
 -- 100 − 10,01 − 20 − 5 = 64,99, а Adesk называет 84,99. Первый раз — читаем всё ещё раз, второй раз подряд — расхождение.
 if public.adesk_mirror_finish(acc,l,accounts,5,true,true) then raise exception 'Расхождение не замечено';end if;
 select * into m from public.adesk_mirrors where account_id=acc;
 if m.problem_since is not null or m.full_next is distinct from '2000-01-01' or m.next_attempt_at>now() then raise exception 'Второе чтение не назначено: %',m;end if;
 select lease_token into strict l from public.adesk_mirror_claim();
 if public.adesk_mirror_finish(acc,l,accounts,5,true,true) then raise exception 'Расхождение не замечено';end if;
 select * into m from public.adesk_mirrors where account_id=acc;
 if m.problem_since is null or m.full_next is not null or m.full_read_at is null or m.lease_token is not null then raise exception 'Расхождение записано неверно: %',m;end if;
 if (select our_amount from public.adesk_accounts where account_id=acc and adesk_id=5)<>64.99 or (select our_amount from public.adesk_accounts where account_id=acc and adesk_id=6)<>5 then raise exception 'Остаток посчитан неверно';end if;

 -- Повтор того же ничего не меняет; операция b удалена в Adesk — выходит из остатка и числа.
 select updated_at into stamp from public.adesk_operations where account_id=acc and adesk_id=1;
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 n:=public.adesk_mirror_window(acc,l,'2026-11-01','2026-11-30',jsonb_build_array(a,t1,t2),null,false);
 if n<>1 then raise exception 'Лишние изменения: %',n;end if;
 select * into o from public.adesk_operations where account_id=acc and adesk_id=2;
 if o.removed_at is null then raise exception 'Удаление не замечено';end if;
 if exists(select 1 from public.adesk_operations where account_id=acc and operation_date>'2026-12-31' and removed_at is not null) then raise exception 'Задето чужое окно';end if;
 if not public.adesk_mirror_finish(acc,l,accounts,4,false,true) then raise exception 'Сошедшееся названо расхождением';end if;
 select * into m from public.adesk_mirrors where account_id=acc;
 if m.problem_since is not null or m.matched_at is null or m.our_total<>4 then raise exception 'Сверка записана неверно: %',m;end if;

 -- Операцию перенесли на другой месяц: старое окно её не «удаляет», в каком порядке ни читай.
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 perform public.adesk_mirror_window(acc,l,'2026-10-01','2026-10-31',jsonb_build_array(a||'{"operation_date":"2026-10-20"}'),null,false);
 perform public.adesk_mirror_window(acc,l,'2026-11-01','2026-11-30',jsonb_build_array(t1,t2),null,false);
 if (select removed_at from public.adesk_operations where account_id=acc and adesk_id=1) is not null then raise exception 'Перенесённая операция пропала';end if;
 perform public.adesk_mirror_window(acc,l,'2026-10-01','2026-10-31','[]',null,false);
 perform public.adesk_mirror_window(acc,l,'2026-11-01','2026-11-30',jsonb_build_array(a,t1,t2),null,false);
 if (select removed_at from public.adesk_operations where account_id=acc and adesk_id=1) is not null then raise exception 'Вернувшаяся операция осталась удалённой';end if;

 -- Остатки менялись во время чтения — не судим; число операций отличается — не сошлось.
 if public.adesk_mirror_finish(acc,l,accounts,99,false,false) is not null then raise exception 'Сверили то, что менялось';end if;
 if (select problem_since from public.adesk_mirrors where account_id=acc) is not null then raise exception 'Ложное расхождение';end if;
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 -- Полное чтение только что сошлось, потом правили старое: сначала перечитать всё, а не объявлять расхождение.
 if public.adesk_mirror_finish(acc,l,accounts,99,false,true) then raise exception 'Число операций не сверяется';end if;
 select * into m from public.adesk_mirrors where account_id=acc;
 if m.full_next is distinct from '2000-01-01' or m.problem_since is not null or m.next_attempt_at>now() then raise exception 'Полное чтение не назначено: %',m;end if;

 -- Счёт, которого нет в списке, — тоже расхождение: его операций нет ни в одном остатке.
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 -- Проход, где остатки менялись, строку счёта не трогает: иначе она выглядела бы расхождением.
 if public.adesk_mirror_finish(acc,l,jsonb_build_array(accounts->0||'{"amount":"1.00"}'),4,true,false) is not null or (select amount from public.adesk_accounts where account_id=acc and adesk_id=5)<>84.99 then raise exception 'Счета записаны без сверки';end if;
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 if public.adesk_mirror_finish(acc,l,jsonb_build_array(accounts->0),4,true,true) then raise exception 'Операции пропавшего счёта не замечены';end if;

 -- Сбой: начало сбоя не сдвигается, успех его снимает.
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 perform public.adesk_mirror_fail(acc,l,'Сбой','temporary',5);
 update public.adesk_mirrors set failing_since='2026-12-01' where account_id=acc;
 -- Кнопка не обходит паузу, о которой попросил Adesk; после другого сбоя — обходит.
 if exists(select 1 from public.adesk_mirror_claim(acc,true)) then raise exception 'Кнопка обошла паузу';end if;
 update public.adesk_mirrors set error_kind='access' where account_id=acc;
 select lease_token into strict l from public.adesk_mirror_claim(acc,true);
 perform public.adesk_mirror_fail(acc,l,'Сбой','temporary',5);
 select * into m from public.adesk_mirrors where account_id=acc;
 if m.failing_since<>'2026-12-01' or m.next_attempt_at<=now() or m.lease_token is not null then raise exception 'Сбой записан неверно';end if;
 if exists(select 1 from public.adesk_mirror_claim()) then raise exception 'Повтор раньше срока';end if;
 update public.adesk_mirrors set next_attempt_at=now() where account_id=acc;
 select lease_token into strict l from public.adesk_mirror_claim();
 -- Пропало больше половины: окно не пишется, пока ответ не повторится. Справочник не помечается вовсе.
 perform public.adesk_mirror_window(acc,l,'2024-01-01','2024-01-31',(select jsonb_agg(a||jsonb_build_object('adesk_id',1000+g,'operation_date','2024-01-10')) from generate_series(1,30) g),null,false);
 if public.adesk_mirror_window(acc,l,'2024-01-01','2024-01-31','[]',null,false)<>-1 or (select count(*) from public.adesk_operations where account_id=acc and adesk_id>1000 and removed_at is null)<>30 then raise exception 'Пустой ответ принят за удаление';end if;
 if public.adesk_mirror_window(acc,l,'2024-01-01','2024-01-31','[]',null,true)<>30 then raise exception 'Подтверждённое удаление не записано';end if;
 perform public.adesk_mirror_refs(acc,l,jsonb_build_array(refs->0));
 if exists(select 1 from public.adesk_refs where account_id=acc and removed_at is not null) then raise exception 'Пустой список контрагентов принят за удаление';end if;
 perform public.adesk_mirror_release(acc,l);
 if (select failing_since from public.adesk_mirrors where account_id=acc) is not null then raise exception 'Сбой не снят';end if;

 -- Обороты: перевод отдельно, плановое и удалённое не входят.
 select * into strict r from public.adesk_mirror_months(acc) where month='2026-11-01';
 if (r.income,r.expense,r.transfers,r.operations)<>(0,10.01,5,3) then raise exception 'Обороты месяца неверны: %',r;end if;
 if exists(select 1 from public.adesk_mirror_months(acc) where month>'2026-12-01') then raise exception 'План попал в обороты';end if;

 -- Выключенную копию не читаем; вторая включённая невозможна.
 update public.adesk_mirrors set enabled=false where account_id=acc;
 if exists(select 1 from public.adesk_mirror_claim(acc,true)) then raise exception 'Выключенная копия читается';end if;
 update public.adesk_mirrors set enabled=true where account_id=acc;
 begin
 insert into public.adesk_mirrors(account_id) select id from public.accounts where id<>acc limit 1;
 if found then raise exception 'FAIL: включены две копии';end if;
 exception when unique_violation then null;end;
 if (select count(*) from public.transactions)<>tx or (select sum(balance) from public.bank_accounts) is distinct from bal then raise exception 'Копия изменила учёт';end if;
 raise notice 'Копия Adesk: все проверки прошли';
end $$;
rollback;
