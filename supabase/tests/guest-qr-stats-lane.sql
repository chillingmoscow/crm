-- Полоса 11 обработчика Quick Resto (миграция 468): ротация на 12 полос с переходами
-- 9→10→11→0 (389 забыла ограничение — переход на новую полосу падал), выбор заведения
-- для статистики клиентов, отметка перечитывания накоплений. Всё откатывается.
-- Запуск из корня репозитория (после 467 и 468):
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-qr-stats-lane.sql
begin;

create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'Ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'Ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;

-- Ротация: каждый переход, включая на новую полосу и с неё на 0, проходит ограничение.
do $$declare l integer;seen integer[]:='{}';i integer;begin
 insert into private.sales_worker_rotation(id,lane) values(true,8) on conflict(id) do update set lane=8;
 foreach i in array array[9,10,11,0,1] loop
  l:=public.sales_next_worker_lane();
  if l<>i then raise exception 'rotation: expected %, got %',i,l;end if;
 end loop;
 for i in 1..24 loop seen:=seen||public.sales_next_worker_lane();end loop;
 if (select count(distinct x) from unnest(seen) x)<>12 or (select max(x) from unnest(seen) x)<>11 then raise exception 'rotation lanes: %',seen;end if;
 begin update private.sales_worker_rotation set lane=12;raise exception 'lane 12 accepted';exception when check_violation then null;end;
 raise notice 'PASS: rotation 9→10→11→0, twelve lanes';
end $$;

-- Выбор заведения: только живые, с прочитанными гостями и включённым обновлением, без
-- паузы Quick Resto; по очереди. Другие заведения общей базы на время теста выключены.
do $$
declare u uuid;a uuid;v1 uuid;v2 uuid;x jsonb;y jsonb;p text:=repeat('ab',32);begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 update private.crm_guest_rules set config=jsonb_set(config,'{autoRead}','false');
 insert into public.venues(account_id,name)values(a,'QA qr lane 1')returning id into v1;
 insert into public.venues(account_id,name)values(a,'QA qr lane 2')returning id into v2;
 insert into public.sales_settings(account_id,venue_id)values(a,v1),(a,v2) on conflict(venue_id) do nothing;
 update public.sales_settings set provider_retry_at=null where account_id=a;
 insert into private.crm_guest_sources(venue_id,account_id,provider,version,source_hash,facts)values(v1,a,p,1,'h','[]'),(v2,a,p,1,'h','[]');
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_name)values
  (a,v1,1,'{"autoRead":true}','qa','QA'),(a,v2,1,'{"autoRead":false}','qa','QA'),(a,v2,2,'{"autoRead":true}','qa','QA');
 x:=public.crm_guest_qr_next_venue();y:=public.crm_guest_qr_next_venue();
 if x->>'venueId' is null or y->>'venueId' is null or x->>'venueId'=y->>'venueId' or not (x->>'venueId' in (v1::text,v2::text)) or not (y->>'venueId' in (v1::text,v2::text)) then raise exception 'round robin: % / %',x,y;end if;
 if x->>'accountId'<>a::text or x->>'provider'<>p or x->>'timezone' is null or jsonb_typeof(x->'dayStartHour')<>'number' or x->'rereadAt'<>'null'::jsonb then raise exception 'next venue payload: %',x;end if;
 if (select count(*) from private.crm_guest_qr_accrual_reads where venue_id in(v1,v2) and picked_at is not null and phase='backfill' and read_offset=0)<>2 then raise exception 'picked_at not stored';end if;
 if public.crm_guest_qr_next_venue()->>'venueId'<>x->>'venueId' then raise exception 'third pick is not the first venue again';end if;
 -- Последняя версия правил решает: у v2 обновление выключено — остаётся v1.
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_name)values(a,v2,3,'{"autoRead":false}','qa','QA');
 if public.crm_guest_qr_next_venue()->>'venueId'<>v1::text or public.crm_guest_qr_next_venue()->>'venueId'<>v1::text then raise exception 'disabled venue picked';end if;
 -- Пауза Quick Resto у аккаунта — ни одного.
 update public.sales_settings set provider_retry_at=now()+interval '5 minutes' where venue_id=v2;
 if public.crm_guest_qr_next_venue() is not null then raise exception 'paused account picked';end if;
 update public.sales_settings set provider_retry_at=now()-interval '1 second' where venue_id=v2;
 -- Заведение в архиве — нет.
 update public.venues set archived_at=now() where id=v1;
 if public.crm_guest_qr_next_venue() is not null then raise exception 'archived venue picked';end if;
 raise notice 'PASS: next venue — live, read, enabled, not paused, round robin';
end $$;

-- Отметка перечитывания: только после законченного прохода дочитывания; rereadAt —
-- позднейшее из полного прохода и перечитывания.
do $$
declare u uuid;a uuid;v uuid;r jsonb;t1 timestamptz;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();
 update private.crm_guest_rules set config=jsonb_set(config,'{autoRead}','false');
 insert into public.venues(account_id,name)values(a,'QA qr lane reread')returning id into v;
 insert into public.sales_settings(account_id,venue_id)values(a,v) on conflict(venue_id) do nothing;
 update public.sales_settings set provider_retry_at=null where account_id=a;
 insert into private.crm_guest_sources(venue_id,account_id,provider,version,source_hash,facts)values(v,a,repeat('cd',32),1,'h','[]');
 insert into private.crm_guest_rules(account_id,venue_id,version,config,reason,actor_name)values(a,v,1,'{"autoRead":true}','qa','QA');
 -- До полного прохода — отказ.
 perform pg_temp.fails(format('select public.crm_guest_qr_accrual_reread_done(%L)',v),'Перечитывание накоплений Quick Resto не закончено');
 -- Полный проход: страница и пустая страница.
 r:='[{"tranId":"1","qrId":5,"orderId":7,"regTime":"2026-11-29T12:00:00.000Z","total":100,"approved":true}]';
 perform public.crm_guest_qr_accruals_save(v,0,1,r,false);
 perform public.crm_guest_qr_accruals_save(v,1,0,'[]',true,1);
 select full_read_at into t1 from private.crm_guest_qr_accrual_reads where venue_id=v;
 if (public.crm_guest_qr_next_venue()->>'rereadAt')::timestamptz is distinct from t1 then raise exception 'rereadAt after full pass';end if;
 -- Перечитывание: страница (проход не закончен — отказ), затем пустая страница.
 perform public.crm_guest_qr_accruals_save(v,0,1,r,false);
 perform pg_temp.fails(format('select public.crm_guest_qr_accrual_reread_done(%L)',v),'Перечитывание накоплений Quick Resto не закончено');
 perform public.crm_guest_qr_accruals_save(v,1,0,'[]',true,1);
 update private.crm_guest_qr_accrual_reads set full_read_at=full_read_at-interval '8 days' where venue_id=v;
 perform public.crm_guest_qr_accrual_reread_done(v);
 if (select reread_at from private.crm_guest_qr_accrual_reads where venue_id=v) is null then raise exception 'reread_at not set';end if;
 if (public.crm_guest_qr_next_venue()->>'rereadAt')::timestamptz<>(select reread_at from private.crm_guest_qr_accrual_reads where venue_id=v) then raise exception 'rereadAt is not the latest';end if;
 -- Давно законченный проход — отметку не ставим.
 update private.crm_guest_qr_accrual_reads set last_run_at=now()-interval '1 hour' where venue_id=v;
 perform pg_temp.fails(format('select public.crm_guest_qr_accrual_reread_done(%L)',v),'Перечитывание накоплений Quick Resto не закончено');
 raise notice 'PASS: reread marker only after a finished pass';
end $$;

-- Права.
do $$declare f text;begin
 foreach f in array array['public.sales_next_worker_lane()','public.crm_guest_qr_next_venue()','public.crm_guest_qr_accrual_reread_done(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'privileges: %',f;end if;
 end loop;
 raise notice 'PASS: privileges';
end $$;
rollback;
