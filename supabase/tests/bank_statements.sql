-- Выписки банков (538). Свои аккаунт, юрлицо и счёт, всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/bank_statements.sql
begin;
do $$
declare acc uuid;le uuid:=gen_random_uuid();b uuid:=gen_random_uuid();b2 uuid:=gen_random_uuid();c uuid;c2 uuid;got uuid;l uuid;d public.bank_statement_days;conn public.bank_statement_connections;n integer;tx integer;bal numeric;
 op1 jsonb:='{"external_id":"op1","occurred_at":"2026-10-29T10:00:00Z","direction":"income","amount":"100.01","currency":"RUB","description":"Приход","payload":{}}';
 op2 jsonb:='{"external_id":"op2","occurred_at":"2026-10-29T11:00:00Z","direction":"expense","amount":"40.01","currency":"RUB","description":"Расход","payload":{}}';
 good jsonb:='{"opening":"10.00","closing":"70.00","income":"100.01","expense":"40.01","income_count":1,"expense_count":1}';
begin
 select id into strict acc from public.accounts limit 1;
 insert into public.legal_entities(id,account_id,name,legal_form) values(le,acc,'Тест выписки','OOO');
 insert into public.bank_accounts(id,account_id,legal_entity_id,name,type) values(b,acc,le,'Тест выписки','checking');
 select count(*) into tx from public.transactions;
 select balance into bal from public.bank_accounts where id=b;

 c:=public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','sber','sync_from','2026-10-29',
 'credentials_encrypted','k1','credentials_iv','i','credentials_tag','t','secret_expires_on','2026-12-01'));

 -- Непроверенное подключение фон не берёт, ручная проверка берёт.
 if exists(select 1 from public.bank_statement_claim(c,false)) then raise exception 'Фон взял непроверенное подключение';end if;
 select lease_token into strict l from public.bank_statement_claim(c,true);
 if exists(select 1 from public.bank_statement_claim(c,true)) then raise exception 'Две загрузки одновременно';end if;
 begin
 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','sber','sync_from','2026-10-29','credentials_encrypted','k2','credentials_iv','i','credentials_tag','t'));
 raise exception 'FAIL: ключи заменены во время загрузки';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 perform public.bank_statement_fail(c,l,'Ошибка','access',60);
 -- Частичная замена поверх ключей, которые загрузка уже обновила, не проходит; поверх действующих — проходит.
 begin
 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','sber','sync_from','2026-10-29','credentials_encrypted','k2','credentials_iv','i','credentials_tag','t2','expected_tag','старый'));
 raise exception 'FAIL: записаны устаревшие ключи';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 if (select credentials_encrypted from public.bank_statement_connections where id=c)<>'k1' then raise exception 'Ключи изменились';end if;
 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','sber','sync_from','2026-10-29','credentials_encrypted','k1','credentials_iv','i','credentials_tag','t','expected_tag','t'));
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_fail(c,l,'Ошибка','access',60);
 select * into conn from public.bank_statement_connections where id=c;
 if conn.status<>'unverified' or conn.error_kind<>'access' or conn.lease_token is not null then raise exception 'Сбой первой проверки записан неверно';end if;

 -- Чужой захват не пишет; пауза не отнимает захват и не даёт записать день.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 begin
 perform public.bank_statement_commit(c,gen_random_uuid(),'2026-10-29',jsonb_build_array(op1,op2),good,'2026-10-30',70,now(),true,false,false);
 raise exception 'FAIL: принят чужой захват';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 if not public.bank_statement_pause(c,acc,true) then raise exception 'Пауза не включилась';end if;
 if public.bank_statement_pause(c,gen_random_uuid(),false) then raise exception 'Пауза снята из чужого аккаунта';end if;
 if (select lease_token from public.bank_statement_connections where id=c)<>l then raise exception 'Пауза отняла захват';end if;
 begin
 perform public.bank_statement_commit(c,l,'2026-10-29',jsonb_build_array(op1,op2),good,'2026-10-30',70,now(),true,false,false);
 raise exception 'FAIL: день записан на паузе';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 perform public.bank_statement_fail(c,l,'Пауза','temporary',1);
 select * into conn from public.bank_statement_connections where id=c;
 if conn.status<>'paused' or conn.last_error is not null or conn.error_kind is not null or conn.lease_token is not null then raise exception 'Сбой на паузе записан неверно';end if;
 if exists(select 1 from public.bank_statement_claim(c,true)) then raise exception 'Загрузка на паузе';end if;
 perform public.bank_statement_pause(c,acc,false);

 -- День сошёлся.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-29',jsonb_build_array(op1,op2),good,'2026-10-30',70,now(),true,false,false);
 select * into strict d from public.bank_statement_days where connection_id=c and day='2026-10-29';
 if d.problem is not null or d.income<>100.01 or d.expense<>40.01 or d.income_count<>1 then raise exception 'День не сошёлся: %',d;end if;
 select * into conn from public.bank_statement_connections where id=c;
 if conn.status<>'active' or conn.next_day<>'2026-10-30' or conn.completed_at is not null or conn.next_attempt_at>now() then raise exception 'Продолжение истории неверно';end if;

 -- Повтор без дублей.
 select lease_token into strict l from public.bank_statement_claim(c,false);
 perform public.bank_statement_commit(c,l,'2026-10-29',jsonb_build_array(op1,op2),good,'2026-10-30',70,now(),true,true,true);
 select count(*) into n from public.bank_statement_operations where connection_id=c;
 if n<>2 then raise exception 'Повтор задвоил операции: %',n;end if;
 select * into conn from public.bank_statement_connections where id=c;
 if conn.completed_at is null or conn.deep_read_on is null or conn.next_attempt_at<now()+interval '14 minutes' then raise exception 'Завершённый проход записан неверно';end if;

 -- Банк убрал операцию: строка остаётся, из сумм уходит, расхождение видно.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-29',jsonb_build_array(op1),good,'2026-10-30',70,now(),true,true,false);
 if (select removed_at from public.bank_statement_operations where connection_id=c and external_id='op2') is null then raise exception 'Пропавшая операция не отмечена';end if;
 select * into strict d from public.bank_statement_days where connection_id=c and day='2026-10-29';
 if d.problem is distinct from 'turnover' or d.expense<>0 then raise exception 'Расхождение оборотов не видно: %',d;end if;
 -- Вернулась: снова в суммах.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-29',jsonb_build_array(op1,op2),good,'2026-10-30',70,now(),true,true,false);
 if (select removed_at from public.bank_statement_operations where connection_id=c and external_id='op2') is not null or (select problem from public.bank_statement_days where connection_id=c and day='2026-10-29') is not null then raise exception 'Вернувшаяся операция не учтена';end if;

 -- Остаток: начало дня не равно концу вчерашнего.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-30','[]','{"opening":"75.00","closing":"75.00"}','2026-10-31',75,now(),true,true,false);
 if (select problem from public.bank_statement_days where connection_id=c and day='2026-10-30') is distinct from 'opening' then raise exception 'Разрыв остатка между днями не виден';end if;
 -- Задним числом банк провёл операцию за 29-е: сверка соседнего дня обновилась сама.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-29',jsonb_build_array(op1,op2,jsonb_build_object('external_id','op3','occurred_at','2026-10-29T12:00:00Z','direction','income','amount',5,'currency','RUB','payload','{}'::jsonb)),
 '{"opening":"10.00","closing":"75.00","income":"105.01","expense":"40.01"}','2026-10-31',75,now(),true,true,false);
 if exists(select 1 from public.bank_statement_days where connection_id=c and problem is not null) then raise exception 'Сверка соседнего дня не обновилась';end if;
 -- Начало + приход − расход ≠ конец.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-30','[]','{"opening":"75.00","closing":"80.00"}','2026-10-31',80,now(),true,true,false);
 if (select problem from public.bank_statement_days where connection_id=c and day='2026-10-30') is distinct from 'balance' then raise exception 'Арифметика дня не проверена';end if;
 -- Незаконченный день не судим.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-30','[]','{"opening":"75.00","closing":"80.00"}','2026-10-31',80,now(),false,true,false);
 if (select problem from public.bank_statement_days where connection_id=c and day='2026-10-30') is not null then raise exception 'Идущий день назван расхождением';end if;
 -- Операция переехала в другой день: пересчитаны оба.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-30',jsonb_build_array(op2),'{}','2026-10-31',80,now(),true,true,false);
 if (select expense from public.bank_statement_days where connection_id=c and day='2026-10-29')<>0 or (select expense from public.bank_statement_days where connection_id=c and day='2026-10-30')<>40.01 then raise exception 'Перенос операции между днями посчитан неверно';end if;

 -- Плохая строка откатывает весь день.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 begin
 perform public.bank_statement_commit(c,l,'2026-10-31',jsonb_build_array(op1,op1||'{"external_id":"bad","amount":-1}'),'{}','2026-11-01',0,now(),true,true,false);
 raise exception 'FAIL: принята отрицательная сумма';
 exception when check_violation then null;when raise_exception then raise;end;
 if (select next_day from public.bank_statement_connections where id=c)<>'2026-10-31' or exists(select 1 from public.bank_statement_days where connection_id=c and day='2026-10-31') then raise exception 'Сбойный день сдвинул дату';end if;
 begin
 perform public.bank_statement_commit(c,l,'2026-10-31','null','{}','2026-11-01',0,now(),true,true,false);
 raise exception 'FAIL: принята непрочитанная выписка';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;

 -- Сбой.
 perform public.bank_statement_fail(c,l,'x','temporary',1);
 if (select status from public.bank_statement_connections where id=c)<>'error' then raise exception 'Сбой не виден';end if;

 -- Остаток на прошлую дату новее записанного не бывает.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_advance(c,l,'2026-10-31',500,'2029-12-01',true,false);
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_advance(c,l,'2026-10-31',400,'2029-11-01',true,false);
 select * into conn from public.bank_statement_connections where id=c;
 if conn.bank_balance<>500 or conn.balance_at<>'2029-12-01'::timestamptz then raise exception 'Остаток откатился: %',conn.bank_balance;end if;
 -- Банк ещё не сформировал сводку: остаток прежний, проход засчитан.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_advance(c,l,'2026-10-31',null,null,true,false);
 if (select bank_balance from public.bank_statement_connections where id=c)<>500 then raise exception 'Остаток стёрт';end if;

 -- Разрыв остатков при давно прочитанном соседе: шаг назад; свежего соседа не перечитываем.
 delete from public.bank_statement_days where connection_id=c;delete from public.bank_statement_operations where connection_id=c;
 insert into public.bank_statement_days(account_id,connection_id,day,bank_opening,bank_closing,final,read_at) values(acc,c,'2026-10-29',10,70,true,now()-interval '1 day');
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-30','[]','{"opening":"75.00","closing":"75.00"}','2026-10-31',75,now(),true,false,false);
 if (select next_day from public.bank_statement_connections where id=c)<>'2026-10-29' then raise exception 'Нет шага назад при разрыве остатков';end if;
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-29','[]','{"opening":"10.00","closing":"70.00"}','2026-10-30',75,now(),true,false,false);
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-30','[]','{"opening":"75.00","closing":"75.00"}','2026-10-31',75,now(),true,false,false);
 if (select next_day from public.bank_statement_connections where id=c)<>'2026-10-31' then raise exception 'Проход зациклился на разрыве остатков';end if;

 -- Один день отдельно: очередь, состояние и остаток прежние; сбой тоже ничего не меняет.
 update public.bank_statement_connections set status='error',last_error='Было',error_kind='data',next_attempt_at='2030-01-01' where id=c;
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_commit(c,l,'2026-10-29','[]','{"opening":"15.00","closing":"75.00","income":"60.00","expense":"0.00"}',null,1,'2030-01-01',true,false,false);
 select * into conn from public.bank_statement_connections where id=c;
 if conn.next_day<>'2026-10-31' or conn.status<>'error' or conn.last_error<>'Было' or conn.bank_balance<>500 or conn.lease_token is not null or conn.next_attempt_at<>'2030-01-01'::timestamptz then raise exception 'Перечитывание дня сдвинуло загрузку';end if;
 if (select bank_closing from public.bank_statement_days where connection_id=c and day='2026-10-29')<>75 or (select problem from public.bank_statement_days where connection_id=c and day='2026-10-30') is not null then raise exception 'День не перечитан';end if;
 select lease_token into strict l from public.bank_statement_claim(c,true);
 perform public.bank_statement_fail(c,l,'x',null,1);
 select * into conn from public.bank_statement_connections where id=c;
 if conn.last_error<>'Было' or conn.lease_token is not null or conn.next_attempt_at<>'2030-01-01'::timestamptz then raise exception 'Сбой перечитывания записан как сбой загрузки';end if;

 -- Оборванная загрузка: захват истёк — его берёт следующая, опоздавшая ничего не пишет.
 select lease_token into strict l from public.bank_statement_claim(c,true);
 update public.bank_statement_connections set leased_until=now()-interval '1 second' where id=c;
 begin
 perform public.bank_statement_commit(c,l,'2026-10-30','[]','{}','2026-10-31',1,now(),true,false,false);
 raise exception 'FAIL: день записан по истёкшему захвату';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 select lease_token into strict l from public.bank_statement_claim(c,true);
 -- Во время загрузки дату начала не сдвинуть.
 begin
 perform public.bank_statement_start(c,acc,'2026-09-01');
 raise exception 'FAIL: дата начала сдвинута во время загрузки';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 perform public.bank_statement_fail(c,l,'x','temporary',1);

 -- Дата начала: позже — не перечитываем и со старыми днями не сравниваем, раньше — читаем заново с неё.
 update public.bank_statement_days set bank_closing=1 where connection_id=c and day='2026-10-29';
 perform public.bank_statement_recount(acc,c,'2026-10-30');
 if public.bank_statement_start(c,gen_random_uuid(),'2026-10-30') then raise exception 'Дата сдвинута из чужого аккаунта';end if;
 if not public.bank_statement_start(c,acc,'2026-10-30') then raise exception 'Дата начала не сдвинулась';end if;
 select * into conn from public.bank_statement_connections where id=c;
 if conn.next_day<>'2026-10-31' or conn.completed_at is null or conn.status<>'active' or conn.last_error is not null then raise exception 'Поздняя дата начала записана неверно';end if;
 if (select problem from public.bank_statement_days where connection_id=c and day='2026-10-30') is not null then raise exception 'День сравнён с днём до даты начала';end if;
 perform public.bank_statement_start(c,acc,'2026-09-01');
 select * into conn from public.bank_statement_connections where id=c;
 if conn.next_day<>'2026-09-01' or conn.completed_at is not null then raise exception 'Ранняя дата начала записана неверно';end if;

 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','sber','sync_from','2026-12-01','credentials_encrypted','k2','credentials_iv','i','credentials_tag','t'));
 select * into conn from public.bank_statement_connections where id=c;
 if conn.next_day<>'2026-09-01' or conn.sync_from<>'2026-09-01' or conn.status<>'unverified' or conn.credentials_encrypted<>'k2' or conn.last_error is not null then raise exception 'Замена ключей записана неверно';end if;
 begin
 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','tbank','sync_from','2026-09-01','credentials_encrypted','k3','credentials_iv','i','credentials_tag','t'));
 raise exception 'FAIL: счёт переведён на другой банк';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 begin
 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000002','provider','sber','sync_from','2026-09-01','credentials_encrypted','k3','credentials_iv','i','credentials_tag','t'));
 raise exception 'FAIL: номер счёта подменён';
 exception when raise_exception then if sqlerrm like 'FAIL%' then raise;end if;end;
 -- Замена ключей не снимает паузу; снятая пауза возвращает «не проверено».
 perform public.bank_statement_pause(c,acc,true);
 perform public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b,'account_number','40702810000000000001','provider','sber','sync_from','2026-09-01','credentials_encrypted','k4','credentials_iv','i','credentials_tag','t'));
 if (select status from public.bank_statement_connections where id=c)<>'paused' then raise exception 'Замена ключей сняла паузу';end if;
 perform public.bank_statement_pause(c,acc,false);
 if (select status from public.bank_statement_connections where id=c)<>'unverified' then raise exception 'Новые ключи сочтены проверенными';end if;

 -- Два подключения: каждый захват берёт следующее по очереди, занятое пропускает.
 insert into public.bank_accounts(id,account_id,legal_entity_id,name,type) values(b2,acc,le,'Тест выписки 2','checking');
 c2:=public.bank_statement_save(jsonb_build_object('account_id',acc,'bank_account_id',b2,'account_number','40702810000000000002','provider','tbank','sync_from','2026-10-29','credentials_encrypted','k1','credentials_iv','i','credentials_tag','t'));
 update public.bank_statement_connections set next_attempt_at='2030-01-01' where id not in (c,c2);
 update public.bank_statement_connections set status='active',next_attempt_at=now()-interval '2 minutes' where id=c;
 update public.bank_statement_connections set status='active',next_attempt_at=now()-interval '1 minute' where id=c2;
 select id into got from public.bank_statement_claim();if got is distinct from c then raise exception 'Очередь: первым взято не то подключение';end if;
 select id into got from public.bank_statement_claim();if got is distinct from c2 then raise exception 'Очередь: занятое подключение не пропущено';end if;
 if exists(select 1 from public.bank_statement_claim()) then raise exception 'Очередь: занятое подключение взято снова';end if;

 -- Отключение удаляет ключи вместе с выпиской; серверу прав хватает.
 set local role service_role;
 delete from public.bank_statement_connections where id=c;
 reset role;
 if exists(select 1 from public.bank_statement_operations where connection_id=c) or exists(select 1 from public.bank_statement_days where connection_id=c) then raise exception 'После отключения осталась выписка';end if;

 if (select count(*) from public.transactions)<>tx or (select balance from public.bank_accounts where id=b) is distinct from bal then raise exception 'Выписка изменила учёт';end if;
 raise notice 'Выписки банков: все проверки прошли';
end $$;
rollback;
