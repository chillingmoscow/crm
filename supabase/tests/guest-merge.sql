-- Слияние карточек гостей и источники гостя (миграция 451). Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-merge.sql
begin;

-- Гость аккаунта напрямую (без команд): имя/анкета, ключ телефона.
create function pg_temp.mk(data jsonb,k text default null) returns uuid language sql as $f$
 insert into private.crm_guests(account_id,venue_id,local_data,phone_key)
 values(current_setting('test.a')::uuid,current_setting('test.va')::uuid,data,k) returning id
$f$;
create function pg_temp.as_owner() returns void language sql as $f$
 select set_config('request.jwt.claim.sub',current_setting('test.u'),true),set_config('app.ctx_ready','0',true)
$f$;

-- Фикстуры: заведение A (seed), заведение B того же аккаунта, не-владелец со всеми правами на гостей.
do $$
declare u uuid;a uuid;va uuid;vb uuid;r uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA merge venue B')returning id into vb;
 insert into public.roles(venue_id,name,code)values(va,'QA guest manager','qa_guest_manager')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in('crm.view_guests','crm.view_guest_details','crm.manage_guests','crm.manage_reservations','crm.view_reservations');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-merge-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,r,'active');
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
end $$;

-- merge data: правило склейки анкеты.
do $$
declare x jsonb;begin
 x:=private.crm_guest_merge_data('{"name":"Иван Петров","work":"","hobbies":["Футбол"],"note":null,"gender":"male"}','{"name":"Иван","work":"Яндекс","hobbies":["Кино","Футбол"],"note":"из второй","gender":"female","alcohol":"Виски"}');
 if x->>'name' is distinct from 'Иван Петров' or x->>'work' is distinct from 'Яндекс' or x->'hobbies' is distinct from '["Футбол","Кино"]'::jsonb
  or x->>'note' is distinct from 'из второй' or x->>'gender' is distinct from 'male' or x->>'alcohol' is distinct from 'Виски' then raise exception 'merge data: %',x;end if;
 -- День рождения — одной группой: у оставляемого есть день и месяц — год второго не берётся.
 x:=private.crm_guest_merge_data('{"day":5,"month":3}','{"day":7,"month":8,"year":1990}');
 if x->'day' is distinct from '5' or x->'month' is distinct from '3' or x?'year' then raise exception 'merge birthday kept group: %',x;end if;
 x:=private.crm_guest_merge_data('{"day":null,"month":null}','{"day":7,"month":8,"year":1990}');
 if x->'day' is distinct from '7' or x->'month' is distinct from '8' or x->'year' is distinct from '1990' then raise exception 'merge birthday took group: %',x;end if;
 -- Контакты: строки второго, которых нет у оставляемого, дописываются; тот же номер в другой записи не дублируется.
 x:=private.crm_guest_merge_data('{"contacts":"+7 916 123-45-67"}','{"contacts":"89161234567\nТелеграм @ivan"}');
 if x->>'contacts' is distinct from E'+7 916 123-45-67\nТелеграм @ivan' then raise exception 'merge contacts: %',x->>'contacts';end if;
 x:=private.crm_guest_merge_data('{"contacts":"  "}','{"contacts":"+79161234567"}');
 if x->>'contacts' is distinct from '+79161234567' then raise exception 'merge empty contacts: %',x->>'contacts';end if;
 -- Логины и машины — объединение без повторов.
 x:=private.crm_guest_merge_data('{"logins":[{"kind":"telegram","value":"ivan"}],"cars":["А123ВС77"]}','{"logins":[{"kind":"telegram","value":"ivan"},{"kind":"instagram","value":"iv"}],"cars":["А123ВС77","В456ОР99"]}');
 if x->'logins' is distinct from '[{"kind":"telegram","value":"ivan"},{"kind":"instagram","value":"iv"}]'::jsonb or x->'cars' is distinct from '["А123ВС77","В456ОР99"]'::jsonb then raise exception 'merge lists: %',x;end if;
 -- Признаки «постоянный» и «узнаём» — «или», как Face ID.
 x:=private.crm_guest_merge_data('{"regular":false,"recognized":true}','{"regular":true,"recognized":false}');
 if x->'regular' is distinct from 'true' or x->'recognized' is distinct from 'true' then raise exception 'merge flags: %',x;end if;
 x:=private.crm_guest_merge_data('{"regular":false}','{"regular":false}');
 if x->'regular' is distinct from 'false' then raise exception 'merge flags false: %',x;end if;
 raise notice 'PASS: merge data';
end $$;

-- merge basic: анкета склеивается, второй гость — в архиве со ссылкой на оставшегося.
do $$
declare va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;req uuid:=gen_random_uuid();x jsonb;g private.crm_guests;begin
 k:=pg_temp.mk('{"name":"Иван Петров","work":"","hobbies":["Футбол"]}');
 d:=pg_temp.mk('{"name":"Иван","work":"Яндекс","hobbies":["Кино"]}');
 update private.crm_guests set face_id=true,rules_ack_at='2026-01-02',logins='[{"kind":"telegram","value":"ivan"}]',cars='{А123ВС77}' where id=d;
 update private.crm_guests set rules_ack_at='2026-03-04' where id=k;
 perform pg_temp.as_owner();
 x:=public.crm_guest_merge(va,k,d,req);
 select * into g from private.crm_guests where id=k;
 if x is distinct from jsonb_build_object('id',k,'revision',g.revision) or g.revision<>2 then raise exception 'merge result: % (revision %)',x,g.revision;end if;
 if g.local_data->>'work' is distinct from 'Яндекс' or g.local_data->'hobbies' is distinct from '["Футбол","Кино"]'::jsonb or g.local_data->>'name' is distinct from 'Иван Петров' then raise exception 'merge basic data: %',g.local_data;end if;
 if not g.face_id or g.rules_ack_at<>'2026-01-02'::timestamptz or g.logins is distinct from '[{"kind":"telegram","value":"ivan"}]'::jsonb or g.cars is distinct from '{А123ВС77}'::text[] or g.local_data?|array['logins','cars'] then raise exception 'merge basic columns: %',to_jsonb(g);end if;
 select * into g from private.crm_guests where id=d;
 if g.archived_at is null or g.merged_into is distinct from k or g.phone_key is not null then raise exception 'merge basic drop: %',to_jsonb(g);end if;
 -- Повтор с тем же ключом запроса — тот же ответ; новый ключ — отказ (уже объединён).
 if public.crm_guest_merge(va,k,d,req) is distinct from x then raise exception 'merge retry changed result';end if;
 begin perform public.crm_guest_merge(va,d,k,req);raise exception 'reused request accepted';exception when raise_exception then if sqlerrm not like 'Запрос уже использован%' then raise;end if;end;
 begin perform public.crm_guest_merge(va,k,d,gen_random_uuid());raise exception 'merged twice';exception when raise_exception then if sqlerrm<>'Гость уже объединён с другой карточкой' then raise;end if;end;
 begin perform public.crm_guest_merge(va,k,k,gen_random_uuid());raise exception 'self merge accepted';exception when raise_exception then if sqlerrm<>'Нельзя объединить карточку гостя саму с собой' then raise;end if;end;
 begin perform public.crm_guest_merge(va,k,gen_random_uuid(),gen_random_uuid());raise exception 'unknown guest accepted';exception when raise_exception then if sqlerrm<>'Гость недоступен' then raise;end if;end;
 perform set_config('test.basic_keep',k::text,true);perform set_config('test.basic_drop',d::text,true);
 raise notice 'PASS: merge basic';
end $$;

-- merge moves: резерв (отметка о пропуске сохраняется), заметка, связь QR другого заведения, событие, источник.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;u uuid:=current_setting('test.u')::uuid;k uuid;d uuid;res uuid;note uuid;ev uuid;r public.reservations;begin
 k:=pg_temp.mk('{"name":"QA Move keep"}');d:=pg_temp.mk('{"name":"QA Move drop"}');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel,pass_ordered_at,pass_ordered_by)
  values(a,va,d,current_date,now(),120,2,'call',now(),u) returning id into res;
 insert into private.crm_guest_notes(account_id,guest_id,venue_id,body,author_id)values(a,d,va,'QA заметка',u)returning id into note;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vb,d,900000451),(a,va,k,900000452);
 insert into private.crm_guest_events(account_id,venue_id,event_key,kind,guest_id,payload)values(a,va,'birthday:p:'||d||':2025','birthday',d,'{}')returning id into ev;
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id)values(a,d,'notion','qa-notion-page');
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 select * into r from public.reservations where id=res;
 if r.guest_id is distinct from k or r.pass_ordered_at is null or r.pass_ordered_by is distinct from u or r.revision<>2 then raise exception 'merge moves reservation: %',to_jsonb(r);end if;
 if (select guest_id from private.crm_guest_notes where id=note) is distinct from k then raise exception 'merge moves note';end if;
 if (select guest_id from private.crm_guest_links where venue_id=vb and qr_id=900000451) is distinct from k then raise exception 'merge moves QR link';end if;
 if (select guest_id from private.crm_guest_events where id=ev) is distinct from k then raise exception 'merge moves event';end if;
 if (select guest_id from private.crm_guest_origins where account_id=a and source='notion' and external_id='qa-notion-page') is distinct from k then raise exception 'merge moves origin';end if;
 raise notice 'PASS: merge moves';
end $$;

-- merge effective data: имя, контакты и ДР из Quick Resto у оставляемого не перетираются своими полями второго;
-- данные Quick Resto второго (только из связи) не теряются ни у оставляемого, ни в архивной карточке.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;k uuid;d uuid;d2 uuid;x jsonb;begin
 k:=pg_temp.mk('{}','9035550101');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,va,k,900000471,'{"name":"Пётр Сидоров","contacts":"+79035550101","day":1,"month":2,"year":null}');
 d:=pg_temp.mk('{"name":"Петя","contacts":"+79035550102","day":9,"month":9,"year":1990,"work":"Почта"}','9035550102');
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 x:=public.crm_guest_detail(va,k)->'data';
 if x->>'name' is distinct from 'Пётр Сидоров' or x->'day' is distinct from '1' or x->'month' is distinct from '2' or x?'year' and x->'year'<>'null' or x->>'work' is distinct from 'Почта' then raise exception 'effective keep data overwritten: %',x;end if;
 if x->>'contacts' is distinct from E'+79035550101\n+79035550102' then raise exception 'effective contacts: %',x->>'contacts';end if;
 if (select phone_key from private.crm_guests where id=k) is distinct from '9035550101' then raise exception 'effective phone key changed';end if;
 if (select local_data?|array['name','day','month','year'] from private.crm_guests where id=k) then raise exception 'QR fields copied into local data: %',(select local_data from private.crm_guests where id=k);end if;
 -- Второй только с данными Quick Resto (в другом заведении): поля переходят, архивная карточка сохраняет имя.
 d2:=pg_temp.mk('{}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,vb,d2,900000472,'{"name":"Только QR","alcohol":"Ром","groupTitle":"Gold","discountPercent":10}');
 perform public.crm_guest_merge(va,k,d2,gen_random_uuid());
 x:=public.crm_guest_detail(va,k)->'data';
 if x->>'name' is distinct from 'Пётр Сидоров' or x->>'alcohol' is distinct from 'Ром' then raise exception 'drop QR data lost: %',x;end if;
 if (select local_data?|array['groupTitle','discountPercent'] from private.crm_guests where id=k) then raise exception 'venue group copied into local data';end if;
 if public.crm_guest_detail(va,d2)->'data'->>'name' is distinct from 'Только QR' then raise exception 'archived drop lost its name: %',public.crm_guest_detail(va,d2)->'data';end if;
 raise notice 'PASS: merge effective data';
end $$;

-- merge chain, Glide и события: объединённые ранее во второго указывают на оставляемого;
-- перенос Glide переходит, если у оставляемого его нет; ключ дня рождения — на оставляемого.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;c uuid;k2 uuid;d2 uuid;begin
 k:=pg_temp.mk('{"name":"QA Chain keep"}');d:=pg_temp.mk('{"name":"QA Chain drop"}');c:=pg_temp.mk('{"name":"QA Chain old"}');
 update private.crm_guests set legacy_id='qa-legacy-drop',legacy_data='{"x":1}' where id=d;
 insert into private.crm_guest_events(account_id,venue_id,event_key,kind,guest_id,payload)values
  (a,va,'birthday:p:'||d||':2026','birthday',d,jsonb_build_object('guestId',d)),
  (a,va,'birthday_upcoming:p:'||d||':2026','birthday_upcoming',d,'{}'),
  (a,va,'birthday_upcoming:p:'||k||':2026','birthday_upcoming',k,'{}');
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,d,c,gen_random_uuid());
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 if (select merged_into from private.crm_guests where id=c) is distinct from k then raise exception 'merge chain not repointed';end if;
 if (select legacy_id from private.crm_guests where id=k) is distinct from 'qa-legacy-drop' or (select legacy_data from private.crm_guests where id=k) is distinct from '{"x":1}'::jsonb
  or (select legacy_id from private.crm_guests where id=d) is not null then raise exception 'legacy not moved';end if;
 if not exists(select 1 from private.crm_guest_events where venue_id=va and event_key='birthday:p:'||k||':2026' and guest_id=k and payload->>'guestId'=k::text) then raise exception 'birthday event key not moved';end if;
 if (select count(*) from private.crm_guest_events where venue_id=va and event_key='birthday_upcoming:p:'||k||':2026')<>1
  or (select guest_id from private.crm_guest_events where venue_id=va and event_key='birthday_upcoming:p:'||d||':2026') is distinct from k then raise exception 'conflicting event key handled wrong';end if;
 -- У оставляемого свой перенос Glide — у второго остаётся его.
 k2:=pg_temp.mk('{"name":"QA Legacy keep"}');d2:=pg_temp.mk('{"name":"QA Legacy drop"}');
 update private.crm_guests set legacy_id='qa-legacy-k2' where id=k2;update private.crm_guests set legacy_id='qa-legacy-d2' where id=d2;
 perform public.crm_guest_merge(va,k2,d2,gen_random_uuid());
 if (select legacy_id from private.crm_guests where id=k2) is distinct from 'qa-legacy-k2' or (select legacy_id from private.crm_guests where id=d2) is distinct from 'qa-legacy-d2' then raise exception 'legacy overwritten';end if;
 raise notice 'PASS: merge chain, legacy and events';
end $$;

-- merge refusals: гость другого аккаунта и гость в архиве.
do $$
declare va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;fo uuid;ou uuid;ac uuid;begin
 k:=pg_temp.mk('{"name":"QA Refuse keep"}');d:=pg_temp.mk('{"name":"QA Refuse drop"}');
 ou:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(ou,'authenticated','authenticated','crm-merge-'||ou||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name)values(ou,'QA')on conflict(id)do nothing;
 insert into public.accounts(name,owner_id)values('QA merge foreign',ou)returning id into ac;
 insert into private.crm_guests(account_id,local_data)values(ac,'{"name":"QA Foreign"}')returning id into fo;
 perform pg_temp.as_owner();
 begin perform public.crm_guest_merge(va,k,fo,gen_random_uuid());raise exception 'foreign drop merged';exception when raise_exception then if sqlerrm<>'Гость недоступен' then raise;end if;end;
 begin perform public.crm_guest_merge(va,fo,k,gen_random_uuid());raise exception 'foreign keep merged';exception when raise_exception then if sqlerrm<>'Гость недоступен' then raise;end if;end;
 update private.crm_guests set archived_at=now() where id=d;
 begin perform public.crm_guest_merge(va,k,d,gen_random_uuid());raise exception 'archived drop merged';exception when raise_exception then if sqlerrm<>'Гость в архиве — сначала восстановите карточку' then raise;end if;end;
 begin perform public.crm_guest_merge(va,d,k,gen_random_uuid());raise exception 'archived keep merged';exception when raise_exception then if sqlerrm<>'Гость в архиве — сначала восстановите карточку' then raise;end if;end;
 raise notice 'PASS: merge refusals';
end $$;

-- merge friends: keep–X, drop–X, keep–drop → одна пара keep–X, без пары гостя с самим собой.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;x uuid;y uuid;begin
 k:=pg_temp.mk('{"name":"QA Friend keep"}');d:=pg_temp.mk('{"name":"QA Friend drop"}');x:=pg_temp.mk('{"name":"QA Friend X"}');y:=pg_temp.mk('{"name":"QA Friend Y"}');
 insert into private.crm_guest_friends(account_id,guest_a,guest_b)values(a,least(k,x),greatest(k,x)),(a,least(d,x),greatest(d,x)),(a,least(k,d),greatest(k,d)),(a,least(d,y),greatest(d,y));
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 if (select count(*) from private.crm_guest_friends where account_id=a and guest_a=least(k,x) and guest_b=greatest(k,x))<>1 then raise exception 'merge friends: keep–X not once';end if;
 if (select count(*) from private.crm_guest_friends where account_id=a and guest_a=least(k,y) and guest_b=greatest(k,y))<>1 then raise exception 'merge friends: drop–Y not moved';end if;
 if exists(select 1 from private.crm_guest_friends where account_id=a and(guest_a=d or guest_b=d)) then raise exception 'merge friends: drop still has friends';end if;
 if exists(select 1 from private.crm_guest_friends where account_id=a and guest_a=guest_b) then raise exception 'merge friends: self pair';end if;
 raise notice 'PASS: merge friends';
end $$;

-- merge qr same venue: обе карточки связаны с Quick Resto в одном заведении — отказ, ничего не меняется.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;begin
 k:=pg_temp.mk('{"name":"QA QR keep"}');d:=pg_temp.mk('{"name":"QA QR drop"}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,k,900000461),(a,va,d,900000462);
 perform pg_temp.as_owner();
 begin perform public.crm_guest_merge(va,k,d,gen_random_uuid());raise exception 'same-venue QR merge accepted';
 exception when raise_exception then if sqlerrm<>'У обоих гостей есть карта Quick Resto в этом заведении — объединить нельзя' then raise;end if;end;
 if (select archived_at from private.crm_guests where id=d) is not null then raise exception 'refused merge archived the guest';end if;
 raise notice 'PASS: merge qr same venue';
end $$;

-- restore merged: объединённого гостя восстановить нельзя.
do $$
declare va uuid:=current_setting('test.va')::uuid;d uuid:=current_setting('test.basic_drop')::uuid;begin
 perform pg_temp.as_owner();
 begin perform public.crm_guest_command(va,'restore',d,(select revision from private.crm_guests where id=d),gen_random_uuid(),'{}','QA restore');raise exception 'merged guest restored';
 exception when raise_exception then if sqlerrm<>'Гость объединён с другой карточкой — восстановить нельзя' then raise;end if;end;
 raise notice 'PASS: restore merged';
end $$;

-- merge phone key: у оставляемого ключ снят из-за совпадения, после слияния номер переходит к нему.
do $$
declare va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;begin
 k:=pg_temp.mk('{"name":"QA Phone keep","contacts":"+7 916 123-45-67"}');
 d:=pg_temp.mk('{"name":"QA Phone drop","contacts":"89161234567"}','9161234567');
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 if (select phone_key from private.crm_guests where id=k) is distinct from '9161234567' then raise exception 'merge phone key: %',(select phone_key from private.crm_guests where id=k);end if;
 raise notice 'PASS: merge phone key';
end $$;

-- merge owner only: не-владелец со всеми правами на гостей получает отказ.
do $$
declare va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;begin
 k:=pg_temp.mk('{"name":"QA Owner keep"}');d:=pg_temp.mk('{"name":"QA Owner drop"}');
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 if not public.has_permission('crm.manage_guests') then raise exception 'fixture: manager lacks guest rights';end if;
 begin perform public.crm_guest_merge(va,k,d,gen_random_uuid());raise exception 'non-owner merged';
 exception when raise_exception then if sqlerrm<>'Объединять карточки гостей может только владелец аккаунта' then raise;end if;end;
 if (select archived_at from private.crm_guests where id=d) is not null then raise exception 'non-owner merge archived the guest';end if;
 raise notice 'PASS: merge owner only';
end $$;

-- merge history: события истории у обоих, одна строка журнала.
do $$
declare k uuid:=current_setting('test.basic_keep')::uuid;d uuid:=current_setting('test.basic_drop')::uuid;h private.crm_guest_history;l public.audit_logs;begin
 select * into h from private.crm_guest_history where guest_id=k and action='merged_from';
 if not found or h.before_data->>'work' is distinct from 'Яндекс' or h.after_data->>'work' is distinct from 'Яндекс' or h.reason not like '%«Иван»%' or h.actor_id is distinct from current_setting('test.u')::uuid then raise exception 'merged_from history: %',to_jsonb(h);end if;
 if (select count(*) from private.crm_guest_history where guest_id=k and action='merged_from')<>1 then raise exception 'merged_from not once';end if;
 select * into h from private.crm_guest_history where guest_id=d and action='merged_into';
 if not found or h.reason not like '%«Иван Петров»%' then raise exception 'merged_into history: %',to_jsonb(h);end if;
 if (select count(*) from private.crm_guest_history where guest_id=d and action='merged_into')<>1 then raise exception 'merged_into not once';end if;
 if (select count(*) from public.audit_logs where action_code='crm.guest.merged' and entity_id=k)<>1 then raise exception 'audit not written once';end if;
 select * into l from public.audit_logs where action_code='crm.guest.merged' and entity_id=k;
 if l.entity_type<>'guest' or l.details is distinct from jsonb_build_object('name','Иван Петров','mergedId',d,'mergedName','Иван') then raise exception 'audit details: %',l.details;end if;
 raise notice 'PASS: merge history';
end $$;

-- merge_data mirror: те же входы, что у mergeGuestData в src/lib/guests/merge-rules.test.mts.
do $$
declare x jsonb;begin
 x:=private.crm_guest_merge_data('{"name":"Иван","work":"","hobbies":["Футбол"],"day":null}','{"name":"Ваня","work":"Яндекс","hobbies":["Кино","Футбол"],"day":3,"month":12,"year":1990}');
 if x is distinct from '{"name":"Иван","work":"Яндекс","hobbies":["Футбол","Кино"],"day":3,"month":12,"year":1990}'::jsonb then raise exception 'merge_data mirror 1: %',x;end if;
 x:=private.crm_guest_merge_data('{"day":1,"month":2}','{"day":3,"month":4,"year":1990}');
 if x is distinct from '{"day":1,"month":2}'::jsonb then raise exception 'merge_data mirror 2: %',x;end if;
 x:=private.crm_guest_merge_data('{"regular":false,"recognized":true}','{"regular":true,"recognized":false}');
 if x is distinct from '{"regular":true,"recognized":true}'::jsonb then raise exception 'merge_data mirror 3: %',x;end if;
 x:=private.crm_guest_merge_data(jsonb_build_object('contacts',E'+7 916 123-45-67\ntg @ivan'),jsonb_build_object('contacts',E'8 (916) 123-45-67\nTG @IVAN\n+7 926 000-11-22'));
 if x is distinct from jsonb_build_object('contacts',E'+7 916 123-45-67\ntg @ivan\n+7 926 000-11-22') then raise exception 'merge_data mirror 4: %',x;end if;
 x:=private.crm_guest_merge_data('{"contacts":"  "}','{"contacts":"+7 926 000-11-22"}');
 if x is distinct from '{"contacts":"+7 926 000-11-22"}'::jsonb then raise exception 'merge_data mirror 5: %',x;end if;
 raise notice 'PASS: merge_data mirror';
end $$;

-- Источники: Glide перенесён из legacy_id; таблица и внутренние функции закрыты, команда — для authenticated.
do $$
declare f text;begin
 if exists(select 1 from private.crm_guests g where length(g.legacy_id) between 1 and 200 and g.legacy_id not like 'qa-legacy-%' and not exists(select 1 from private.crm_guest_origins o where o.account_id=g.account_id and o.guest_id=g.id and o.source='glide' and o.external_id=g.legacy_id)) then raise exception 'glide origins not backfilled';end if;
 if has_table_privilege('authenticated','private.crm_guest_origins','select') or has_table_privilege('anon','private.crm_guest_origins','select') or has_table_privilege('service_role','private.crm_guest_origins','select') then raise exception 'origins open';end if;
 if has_function_privilege('anon','public.crm_guest_merge(uuid,uuid,uuid,uuid)','execute') or not has_function_privilege('authenticated','public.crm_guest_merge(uuid,uuid,uuid,uuid)','execute') then raise exception 'crm_guest_merge privileges';end if;
 foreach f in array array['private.crm_guest_merge_data(jsonb,jsonb)','private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception '% open',f;end if;
 end loop;
 raise notice 'PASS: origins and privileges';
end $$;

-- since (452): «С нами с» — самая ранняя дата: создание карточки или карточка в источнике.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;n uuid;plain uuid;x jsonb;l jsonb;begin
 n:=pg_temp.mk('{"name":"QA Since Notion"}');plain:=pg_temp.mk('{"name":"QA Since Plain"}');
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at)values
  (a,n,'notion','qa-since-page','2022-03-01','2023-05-06'),(a,n,'glide','qa-since-glide',null,null);
 perform pg_temp.as_owner();
 x:=public.crm_guest_detail(va,n);
 if coalesce(x->>'since','') not like '2022-03-01%' then raise exception 'since from origin: %',x->>'since';end if;
 if x->'origins' is distinct from jsonb_build_array(
   jsonb_build_object('source','notion','createdAt','2022-03-01','updatedAt','2023-05-06'),
   jsonb_build_object('source','glide','createdAt',null,'updatedAt',null)) then raise exception 'detail origins: %',x->'origins';end if;
 -- Календарная дата заведения: страница Notion в 22:30 UTC — в Москве уже следующий день.
 update private.crm_guest_origins set source_created_at='2022-02-28 22:30+00' where account_id=a and external_id='qa-since-page';
 x:=public.crm_guest_detail(va,n);
 if x->>'since' is distinct from '2022-03-01' or x->'origins'->0->>'createdAt' is distinct from '2022-03-01' then raise exception 'since in venue timezone: % %',x->>'since',x->'origins'->0;end if;
 -- Без источников — дата создания карточки (в поясе заведения).
 x:=public.crm_guest_detail(va,plain);
 if x->>'since' is distinct from (select ((g.created_at at time zone c.tz)::date)::text from private.crm_guests g,private.crm_hall_clock(va) c where g.id=plain) or x->'origins' is distinct from '[]'::jsonb then raise exception 'since without origins: % %',x->>'since',x->'origins';end if;
 -- Список: сортировка «С нами с» ставит гостя из Notion первым, по убыванию — не первым.
 l:=public.crm_guest_list(va,p_sort=>'since');
 if l->'rows'->0->>'id' is distinct from n::text or coalesce(l->'rows'->0->>'since','') not like '2022-03-01%' then raise exception 'list since asc: %',l->'rows'->0;end if;
 l:=public.crm_guest_list(va,p_sort=>'since',p_desc=>true,p_size=>100);
 if l->'rows'->0->>'id' = n::text then raise exception 'list since desc put notion guest first';end if;
 -- Без права на подробности источников в карточке нет.
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 update public.role_permissions set granted=false where role_id=(select id from public.roles where code='qa_guest_manager' and venue_id=va) and permission_id=(select id from public.permissions where code='crm.view_guest_details');
 x:=public.crm_guest_detail(va,n);
 if x?'origins' or coalesce(x->>'since','') not like '2022-03-01%' then raise exception 'origins without details permission: %',x;end if;
 raise notice 'PASS: since';
end $$;
rollback;
