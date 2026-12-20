-- Несколько гостей в одной посадке (миграция 514). Всё откатывается.
-- psql "postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/hall-seat-guests.sql
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('request.jwt.claims','',true),set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.eq(got anyelement,want anyelement,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL %: % (ждали %)',what,got,want;end if;end $f$;
create function pg_temp.a() returns uuid language sql as $f$ select current_setting('test.a')::uuid $f$;
create function pg_temp.v() returns uuid language sql as $f$ select current_setting('test.va')::uuid $f$;
create function pg_temp.tbl(c text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=pg_temp.v() and code=c and archived_at is null;
$f$;
create function pg_temp.guest(name text) returns uuid language sql as $f$
 insert into private.crm_guests(account_id,venue_id,local_data) values(pg_temp.a(),pg_temp.v(),jsonb_build_object('name',name))returning id;
$f$;
-- Резерв `back` дней назад (0 — сегодня) за столом: booked, seated или finished.
create function pg_temp.res(back integer,tcode text,g uuid,st text default 'seated') returns uuid language plpgsql as $f$
declare rid uuid;d date:=private.crm_venue_today(pg_temp.v())-back;s timestamptz:=date_trunc('minute',now())-make_interval(days=>back,mins=>10);begin
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,finished_at,confirmed)
  values(pg_temp.a(),pg_temp.v(),g,d,s,120,2,'call',st,case when st in('seated','finished') then s end,case when st='finished' then s+interval '5 minutes' end,true)returning id into rid;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active)
  values(pg_temp.a(),rid,pg_temp.tbl(tcode),tstzrange(s,s+interval '120 minutes'),true);
 return rid;
end $f$;
create function pg_temp.rev(rid uuid) returns integer language sql as $f$ select revision from public.reservations where id=rid $f$;
create function pg_temp.set(rid uuid,guests uuid[],rv integer default null,rq uuid default null) returns jsonb language sql as $f$
 select public.crm_reservation_companions_set(pg_temp.v(),rid,coalesce(rv,pg_temp.rev(rid)),coalesce(rq,gen_random_uuid()),
  coalesce((select jsonb_agg(jsonb_build_object('id',u.id) order by u.n) from unnest(guests)with ordinality u(id,n)),'[]'));
$f$;
create function pg_temp.companions(rid uuid) returns uuid[] language sql as $f$
 select coalesce(array_agg(guest_id order by position),'{}') from private.crm_reservation_companions where reservation_id=rid;
$f$;
create function pg_temp.stat(g uuid,k text) returns text language sql as $f$
 select s.stats->>k from private.crm_guest_stats_many(pg_temp.a(),array[g])s;
$f$;
create function pg_temp.cmd(act text,rid uuid,input jsonb default '{}') returns jsonb language sql as $f$
 select public.crm_reservation_command(pg_temp.v(),act,rid,pg_temp.rev(rid),gen_random_uuid(),input);
$f$;

do $$
declare u uuid;a uuid;va uuid;h uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 delete from public.venue_table_orders where venue_id=va;
 update public.reservations set voided=true where venue_id=va and state in('booked','seated');
 insert into public.venue_halls(venue_id,name)values(va,'QA seat guests')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)
  select a,va,h,'G'||n,'QA guests '||n,1,6,n from generate_series(1,12)n;
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

do $$
declare anna uuid;boris uuid;vera uuid;gleb uuid;r uuid;r2 uuid;n integer;res jsonb;day jsonb;rq uuid;made uuid;begin
 anna:=pg_temp.guest('Анна');boris:=pg_temp.guest('Борис');vera:=pg_temp.guest('Вера');gleb:=pg_temp.guest('Глеб');

 -- 1. Добавили второго гостя: он в зале, визит засчитан, число гостей не меняется.
 r:=pg_temp.res(0,'G1',anna);n:=pg_temp.rev(r);
 perform pg_temp.eq(pg_temp.stat(boris,'visits'),'0','1: до добавления');
 res:=pg_temp.set(r,array[boris]);
 perform pg_temp.eq(pg_temp.companions(r),array[boris],'1: записан');
 perform pg_temp.eq(pg_temp.rev(r),n+1,'1: ревизия');
 perform pg_temp.eq((res->'changed')?(boris::text),true,'1: чей статус пересчитать');
 perform pg_temp.eq((select party_size from public.reservations where id=r),2,'1: число гостей прежнее');
 select x into day from jsonb_array_elements(public.crm_hall_day(pg_temp.v(),private.crm_venue_today(pg_temp.v()))->'reservations')x where x->>'id'=r::text;
 perform pg_temp.eq(day->'companions',jsonb_build_array(jsonb_build_object('id',boris,'name','Борис')),'1: в зале');
 perform pg_temp.eq(day->'guest'->>'name','Анна','1: главный прежний');
 perform pg_temp.eq(pg_temp.stat(boris,'visits'),'1','1: визит второму');
 perform pg_temp.eq(pg_temp.stat(anna,'visits'),'1','1: и главному, один раз');
 perform pg_temp.eq((select count(*)::integer from private.crm_guest_seen(pg_temp.a(),array[boris],pg_temp.v()) s where not s.is_new and s.last_visit=private.crm_venue_today(pg_temp.v())),1,'1: последний визит');
 perform pg_temp.eq(jsonb_array_length(public.crm_guest_visits(pg_temp.v(),boris)->'visits'),1,'1: в истории гостя');
 perform pg_temp.eq((select count(*)::integer from public.audit_logs where entity_id=r and action_code='crm.reservation.updated'
   and details->>'action'='companions' and details->'added'='["Борис"]'::jsonb),1,'1: журнал');

 -- 2. Повтор после потерянного ответа ничего не меняет; другой список со старой версией — отказ.
 perform pg_temp.set(r,array[boris],n);
 perform pg_temp.eq(pg_temp.rev(r),n+1,'2: повтор');
 perform pg_temp.fails(format('select pg_temp.set(%L,array[%L]::uuid[],%s)',r,vera,n),'Резерв уже изменился');

 -- 3. Главный и двойники в список не идут; порядок — как выбрали.
 perform pg_temp.set(r,array[vera,anna,boris,vera]);
 perform pg_temp.eq(pg_temp.companions(r),array[vera,boris],'3: без главного и повторов');
 perform pg_temp.set(r,array[boris]);
 perform pg_temp.eq(pg_temp.companions(r),array[boris],'3: убрали');
 perform pg_temp.eq(pg_temp.stat(vera,'visits'),'0','3: убранному визит не идёт');

 -- 4. Второго сделали главным — из списка он уходит.
 perform pg_temp.cmd('update',r,jsonb_build_object('guest',jsonb_build_object('id',boris)));
 perform pg_temp.eq(pg_temp.companions(r),'{}'::uuid[],'4: не дважды');

 -- 5. Неявка и опоздание — только главному.
 r2:=pg_temp.res(0,'G2',anna,'booked');
 perform pg_temp.set(r2,array[vera]);
 update public.reservations set state='no_show' where id=r2;
 perform pg_temp.eq(pg_temp.stat(anna,'noshow'),'1','5: неявка главному');
 perform pg_temp.eq(pg_temp.stat(vera,'noshow'),'0','5: не второму');
 update public.reservations set state='finished',arrived_at=starts_at+interval '15 minutes',finished_at=starts_at+interval '30 minutes',late_min=15 where id=r2;
 perform pg_temp.eq(pg_temp.stat(vera,'visits'),'1','5: визит второму');
 perform pg_temp.eq(pg_temp.stat(vera,'late'),'0','5: опоздание не его');
 perform pg_temp.eq((pg_temp.stat(anna,'late'))::integer>0,true,'5: опоздание главному');
 perform pg_temp.fails(format('select pg_temp.set(%L,array[%L]::uuid[])',r2,gleb),'Стол уже закрыли');

 -- 6. Без главного список не заводится; новый гость заводится по имени и контакту один раз.
 r2:=pg_temp.res(0,'G3',null);
 perform pg_temp.fails(format('select pg_temp.set(%L,array[%L]::uuid[])',r2,gleb),'Сначала укажите гостя');
 r2:=pg_temp.res(0,'G4',anna);rq:=gen_random_uuid();n:=pg_temp.rev(r2);
 perform public.crm_reservation_companions_set(pg_temp.v(),r2,n,rq,'[{"name":"Дина Проверочная","contactKind":"phone","contact":"+79990001122"}]');
 perform public.crm_reservation_companions_set(pg_temp.v(),r2,n,rq,'[{"name":"Дина Проверочная","contactKind":"phone","contact":"+79990001122"}]');
 made:=(pg_temp.companions(r2))[1];
 perform pg_temp.eq(made is not null,true,'6: новый гость');
 perform pg_temp.eq(cardinality(pg_temp.companions(r2)),1,'6: один');
 perform pg_temp.eq(pg_temp.rev(r2),n+1,'6: повтор');

 -- 7. Гостя, который сидит с кем-то, не удаляют вместе с чужим резервом и не чистят.
 r:=pg_temp.res(1,'G5',gleb,'finished');
 insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position) values(pg_temp.a(),r,made,1);
 perform pg_temp.eq(private.crm_reservation_guest_disposable(pg_temp.a(),r2,made),false,'7: есть другие визиты');
 perform pg_temp.eq((select prosrc like '%crm_reservation_companions%' from pg_proc where proname='crm_guest_qr_cleanup_ids'),true,'7: чистка не трогает');

 -- 8. Объединение карточек переносит и «сидел вместе»; у главного второй раз не пишется.
 r:=pg_temp.res(0,'G6',anna);perform pg_temp.set(r,array[vera,gleb]);
 r2:=pg_temp.res(0,'G7',gleb);perform pg_temp.set(r2,array[vera]);
 perform public.crm_guest_merge(pg_temp.v(),gleb,vera,gen_random_uuid());
 perform pg_temp.eq(pg_temp.companions(r),array[gleb],'8: перенесён без повтора');
 perform pg_temp.eq(pg_temp.companions(r2),'{}'::uuid[],'8: он уже главный');

 -- 9. Любимые столы — и по визитам вторым гостем.
 made:=pg_temp.guest('Егор');
 r:=pg_temp.res(3,'G8',anna,'finished');r2:=pg_temp.res(2,'G8',anna,'finished');
 insert into private.crm_reservation_companions(account_id,reservation_id,guest_id,position) values(pg_temp.a(),r,made,1),(pg_temp.a(),r2,made,1);
 perform pg_temp.eq((select f.ids from private.crm_guest_fav_tables(pg_temp.a(),pg_temp.v(),array[made])f),jsonb_build_array(pg_temp.tbl('G8')),'9: любимый стол');

 -- 11. Пересчёт статусов после события резерва: названо главного — считаются и сидящие с ним.
 made:=pg_temp.guest('Жанна');
 r:=pg_temp.res(0,'G9',anna);perform pg_temp.set(r,array[made]);
 delete from private.crm_guest_metrics where venue_id=pg_temp.v() and guest_id=made;
 perform public.crm_guest_metrics_refresh(pg_temp.v(),array[anna]);
 perform pg_temp.eq((select visits_total from private.crm_guest_metrics where venue_id=pg_temp.v() and guest_id=made),1,'11: пересчитан');

 -- 12. Приход отменили — записанные за столом не переезжают в ждущий резерв.
 made:=pg_temp.guest('Зоя');
 r:=pg_temp.res(0,'G10',anna);perform pg_temp.set(r,array[made]);
 insert into private.crm_guest_metrics_runs(venue_id,refreshed_at,first_refreshed_at) values(pg_temp.v(),now(),now())
  on conflict(venue_id) do update set refreshed_at=now(),failed_at=null;
 update public.reservations set state='booked',arrived_at=null where id=r;
 perform pg_temp.eq(pg_temp.companions(r),'{}'::uuid[],'12: список очищен');
 perform pg_temp.eq((public.crm_guest_metrics_due())@>array[pg_temp.v()],true,'12: статусы пересчитаются');

 -- 13. Посадку оставили без главного гостя — статусы тоже пересчитаются.
 r:=pg_temp.res(0,'G11',anna);perform pg_temp.set(r,array[made]);
 update private.crm_guest_metrics_runs set refreshed_at=now() where venue_id=pg_temp.v();
 update public.reservations set guest_id=null,channel='walk_in' where id=r;
 perform pg_temp.eq(pg_temp.companions(r),'{}'::uuid[],'13: без главного списка нет');
 perform pg_temp.eq((public.crm_guest_metrics_due())@>array[pg_temp.v()],true,'13: статусы пересчитаются');

 -- 14. Карточка уже записанного гостя ушла в архив — список всё равно можно менять.
 r:=pg_temp.res(0,'G12',anna);perform pg_temp.set(r,array[made]);
 update private.crm_guests set archived_at=now() where id=made;
 boris:=pg_temp.guest('Игорь');
 perform pg_temp.set(r,array[made,boris]);
 perform pg_temp.eq(pg_temp.companions(r),array[made,boris],'14: добавили рядом с архивным');
 perform pg_temp.fails(format('select pg_temp.set(%L,array[%L]::uuid[])',pg_temp.res(0,'G12',anna),made),'Гость недоступен');

 -- 15. Новый гость заводится один раз: повтор той же команды отвечает той же карточкой.
 rq:=gen_random_uuid();
 made:=public.crm_hall_new_guest(pg_temp.v(),rq,'{"name":"Клим","contactKind":null,"contact":null}');
 perform pg_temp.eq(public.crm_hall_new_guest(pg_temp.v(),rq,'{"name":"Клим","contactKind":null,"contact":null}'),made,'15: тот же гость');
 perform pg_temp.eq((select count(*) from private.crm_guests where account_id=pg_temp.a() and local_data->>'name'='Клим'),1::bigint,'15: без двойника');
 boris:=public.crm_hall_new_guest(pg_temp.v(),gen_random_uuid(),'{"name":"Лев","contactKind":"phone","contact":"+79990000514"}');
 perform pg_temp.eq(public.crm_hall_new_guest(pg_temp.v(),gen_random_uuid(),'{"name":"Другое имя","contactKind":"phone","contact":"+79990000514"}'),boris,'15: по телефону — он же');
 perform pg_temp.fails(format('select public.crm_hall_new_guest(%L,%L,%L)',pg_temp.v(),gen_random_uuid(),jsonb_build_object('id',made)),'Укажите гостя');

 -- 10. Права.
 perform pg_temp.eq(has_function_privilege('authenticated','public.crm_hall_new_guest(uuid,uuid,jsonb)','execute'),true,'10: новый гость');
 perform pg_temp.eq(has_function_privilege('anon','public.crm_hall_new_guest(uuid,uuid,jsonb)','execute'),false,'10: новый гость anon');
 perform pg_temp.eq(has_function_privilege('authenticated','public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb)','execute'),true,'10: authenticated');
 perform pg_temp.eq(has_function_privilege('anon','public.crm_reservation_companions_set(uuid,uuid,integer,uuid,jsonb)','execute'),false,'10: anon');
 perform pg_temp.eq(has_table_privilege('authenticated','private.crm_reservation_companions','select'),false,'10: таблица закрыта');
end $$;
rollback;
