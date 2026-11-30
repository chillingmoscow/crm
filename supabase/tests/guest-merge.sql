-- Слияние карточек гостей и источники гостя (миграция 458), «С нами с» (459), пары на разбор дублей (460), перенос из Notion и предпочтения из Notion (461). Всё откатывается.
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

-- since (459): «С нами с» — самая ранняя дата: создание карточки или карточка в источнике.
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
-- Пары на разбор дублей (460). Пара — по порядку id; проверка по своей строке (в общей базе бывают чужие пары).
create function pg_temp.pair(x uuid,y uuid,src text default 'notion') returns uuid language sql as $f$
 insert into private.crm_guest_dup_reviews(account_id,guest_a,guest_b,source) values(current_setting('test.a')::uuid,least(x,y),greatest(x,y),src) returning id
$f$;
create function pg_temp.listed(p uuid) returns jsonb language sql as $f$
 select r from jsonb_array_elements(public.crm_guest_dup_list(current_setting('test.va')::uuid)->'rows')r where r->>'id'=p::text
$f$;

-- dup seed: гость без ключа телефона с номером другого живого гостя → одна открытая пара; повтор не дублирует.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;x uuid;y uuid;z uuid;p private.crm_guest_dup_reviews;r jsonb;n integer;begin
 x:=pg_temp.mk('{"name":"QA Dup phone X","contacts":"+7 903 555-04-54"}','9035550454');
 y:=pg_temp.mk('{"name":"QA Dup phone Y","contacts":"8 903 555 04 54"}');
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,channel,state,arrived_at,finished_at)
  values(a,va,x,current_date-1,now()-interval '1 day',120,2,'call','finished',now()-interval '1 day',now()-interval '22 hours'),(a,va,x,current_date,now(),120,2,'call','booked',null,null);
 -- Гость в архиве с тем же номером пары не получает.
 z:=pg_temp.mk('{"name":"QA Dup phone Z","contacts":"89035550454"}');
 update private.crm_guests set archived_at=now() where id=z;
 perform private.crm_guest_dup_seed_phones();
 perform private.crm_guest_dup_seed_phones();
 if exists(select 1 from private.crm_guest_dup_reviews where account_id=a and z in(guest_a,guest_b)) then raise exception 'dup seed paired archived guest';end if;
 select count(*) into n from private.crm_guest_dup_reviews where account_id=a and guest_a=least(x,y) and guest_b=greatest(x,y);
 select * into p from private.crm_guest_dup_reviews where account_id=a and guest_a=least(x,y) and guest_b=greatest(x,y);
 if n<>1 or p.source<>'phone_conflict' or p.status<>'open' then raise exception 'dup seed: % rows, %',n,to_jsonb(p);end if;
 perform pg_temp.as_owner();
 r:=pg_temp.listed(p.id);
 if r is null or r->>'source'<>'phone_conflict' then raise exception 'dup seed not listed: %',r;end if;
 if r->'a'->>'id' is distinct from least(x,y)::text or r->'b'->>'id' is distinct from greatest(x,y)::text then raise exception 'dup list sides: %',r;end if;
 if (case when x<y then r->'a' else r->'b' end)->>'visits' is distinct from '1' or (case when x<y then r->'b' else r->'a' end)->>'visits' is distinct from '0' then raise exception 'dup list visits: %',r;end if;
 if (case when x<y then r->'a' else r->'b' end)->'data'->>'contacts' is null or not (r->'a' ? 'since') then raise exception 'dup list details: %',r;end if;
 if (public.crm_guest_dup_list(va)->>'open')::integer<1 then raise exception 'dup list open count';end if;
 -- Счётчик для кнопки — то же число, что open у списка.
 if public.crm_guest_dup_count(va) is distinct from (public.crm_guest_dup_list(va)->>'open')::integer then raise exception 'dup count differs from list: % %',public.crm_guest_dup_count(va),public.crm_guest_dup_list(va)->>'open';end if;
 raise notice 'PASS: dup seed';
end $$;

-- dup seed crowded: номер у 12 живых гостей — заглушка, пар нет (ни при заполнении, ни при переносе);
-- у 10 — пары есть (предел — больше 10); у двух — одна пара.
do $$
declare a uuid:=current_setting('test.a')::uuid;crowd uuid[]:='{}';ten uuid[]:='{}';x uuid;y uuid;n bigint;begin
 crowd:=crowd||pg_temp.mk('{"name":"QA Crowded 0","contacts":"+7 903 555-04-70"}','9035550470');
 for i in 1..11 loop crowd:=crowd||pg_temp.mk(jsonb_build_object('name','QA Crowded '||i,'contacts','8 903 555 04 70'));end loop;
 ten:=ten||pg_temp.mk('{"name":"QA Ten 0","contacts":"+7 903 555-04-72"}','9035550472');
 for i in 1..9 loop ten:=ten||pg_temp.mk(jsonb_build_object('name','QA Ten '||i,'contacts','8 903 555 04 72'));end loop;
 x:=pg_temp.mk('{"name":"QA Pair X","contacts":"+7 903 555-04-71"}','9035550471');y:=pg_temp.mk('{"name":"QA Pair Y","contacts":"89035550471"}');
 perform private.crm_guest_dup_seed_phones();
 perform private.crm_guest_dup_seed_account(a);
 if exists(select 1 from private.crm_guest_dup_reviews where account_id=a and(guest_a=any(crowd) or guest_b=any(crowd))) then raise exception 'dup seed crowded: pairs on placeholder';end if;
 select count(*) into n from private.crm_guest_dup_reviews where account_id=a and source='phone_conflict' and guest_a=any(ten) and guest_b=any(ten);
 if n<>9 then raise exception 'dup seed crowded: 10 guests gave % pairs',n;end if;
 if (select count(*) from private.crm_guest_dup_reviews where account_id=a and guest_a=least(x,y) and guest_b=greatest(x,y) and source='phone_conflict')<>1 then raise exception 'dup seed crowded: pair of two missing';end if;
 raise notice 'PASS: dup seed crowded';
end $$;

-- dup keep: «разные гости» — пара закрыта как kept, в списке её нет, одна строка журнала; повтор запроса — тот же ответ.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;x uuid;y uuid;p uuid;req uuid:=gen_random_uuid();res jsonb;l public.audit_logs;cnt integer;begin
 x:=pg_temp.mk('{"name":"QA Dup keep X"}');y:=pg_temp.mk('{"name":"QA Dup keep Y"}');p:=pg_temp.pair(x,y);
 perform pg_temp.as_owner();
 cnt:=(public.crm_guest_dup_list(va)->>'open')::integer;
 begin perform public.crm_guest_dup_decide(va,p,'keep',gen_random_uuid(),x,gen_random_uuid());raise exception 'keep with foreign guest accepted';
 exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;
 -- Оставляемый без второго, второй без оставляемого, один гость дважды — не пара.
 begin perform public.crm_guest_dup_decide(va,p,'keep',x,null,gen_random_uuid());raise exception 'keep without other accepted';
 exception when raise_exception then if sqlerrm<>'Выберите пару гостей' then raise;end if;end;
 begin perform public.crm_guest_dup_decide(va,p,'keep',null,y,gen_random_uuid());raise exception 'other without keep accepted';
 exception when raise_exception then if sqlerrm<>'Выберите пару гостей' then raise;end if;end;
 begin perform public.crm_guest_dup_decide(va,p,'keep',x,x,gen_random_uuid());raise exception 'keep equal to other accepted';
 exception when raise_exception then if sqlerrm<>'Выберите пару гостей' then raise;end if;end;
 res:=public.crm_guest_dup_decide(va,p,'keep',null,null,req);
 if res is distinct from '{"status":"kept"}'::jsonb then raise exception 'dup keep result: %',res;end if;
 if (select status from private.crm_guest_dup_reviews where id=p)<>'kept' or (select decided_by from private.crm_guest_dup_reviews where id=p) is distinct from current_setting('test.u')::uuid
  or (select decided_at from private.crm_guest_dup_reviews where id=p) is null then raise exception 'dup keep row: %',(select to_jsonb(r) from private.crm_guest_dup_reviews r where id=p);end if;
 if pg_temp.listed(p) is not null or (public.crm_guest_dup_list(va)->>'open')::integer<>cnt-1 then raise exception 'dup keep still listed';end if;
 if public.crm_guest_dup_decide(va,p,'keep',null,null,req) is distinct from res then raise exception 'dup keep retry';end if;
 begin perform public.crm_guest_dup_decide(va,p,'merge',x,y,gen_random_uuid());raise exception 'decided pair merged';
 exception when raise_exception then if sqlerrm<>'Пара уже разобрана' then raise;end if;end;
 if (select archived_at from private.crm_guests where id=y) is not null then raise exception 'dup keep archived a guest';end if;
 select count(*) into cnt from public.audit_logs where action_code='crm.guest.dup_kept' and details->>'otherId' in(x::text,y::text);
 select * into l from public.audit_logs where action_code='crm.guest.dup_kept' and details->>'otherId' in(x::text,y::text);
 if cnt<>1 or l.entity_type<>'guest' or l.details->>'name' not like 'QA Dup keep%' or l.details->>'otherName' not like 'QA Dup keep%' or l.entity_id::text=l.details->>'otherId' then raise exception 'dup keep audit: % %',cnt,to_jsonb(l);end if;
 begin perform public.crm_guest_dup_decide(va,p,'skip',null,null,gen_random_uuid());raise exception 'unknown action accepted';
 exception when raise_exception then if sqlerrm<>'Неизвестное решение по паре' then raise;end if;end;
 raise notice 'PASS: dup keep';
end $$;

-- dup merge: «один человек» — второй гость в архиве со ссылкой на оставленного, пара merged, журнал — одна строка слияния.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;x uuid;y uuid;z uuid;p uuid;req uuid:=gen_random_uuid();res jsonb;l public.audit_logs;begin
 x:=pg_temp.mk('{"name":"QA Dup merge X","work":""}');y:=pg_temp.mk('{"name":"QA Dup merge Y","work":"Почта"}');z:=pg_temp.mk('{"name":"QA Dup merge Z"}');p:=pg_temp.pair(x,y);
 perform pg_temp.as_owner();
 begin perform public.crm_guest_dup_decide(va,p,'merge',z,x,gen_random_uuid());raise exception 'foreign keep accepted';
 exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;
 begin perform public.crm_guest_dup_decide(va,p,'merge',y,z,gen_random_uuid());raise exception 'foreign other accepted';
 exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;
 begin perform public.crm_guest_dup_decide(va,p,'merge',null,null,gen_random_uuid());raise exception 'merge without keep accepted';
 exception when raise_exception then if sqlerrm<>'Оставить можно только одну из карточек пары' then raise;end if;end;
 res:=public.crm_guest_dup_decide(va,p,'merge',y,x,req);
 if res is distinct from '{"status":"merged"}'::jsonb then raise exception 'dup merge result: %',res;end if;
 if (select status from private.crm_guest_dup_reviews where id=p)<>'merged' then raise exception 'dup merge status';end if;
 if (select merged_into from private.crm_guests where id=x) is distinct from y or (select archived_at from private.crm_guests where id=x) is null or (select archived_at from private.crm_guests where id=y) is not null then raise exception 'dup merge guests';end if;
 if (select local_data->>'work' from private.crm_guests where id=y) is distinct from 'Почта' then raise exception 'dup merge data';end if;
 if public.crm_guest_dup_decide(va,p,'merge',y,x,req) is distinct from res then raise exception 'dup merge retry';end if;
 if (select count(*) from public.audit_logs where action_code='crm.guest.merged' and entity_id=y)<>1 then raise exception 'dup merge audit not once';end if;
 select * into l from public.audit_logs where action_code='crm.guest.merged' and entity_id=y;
 if l.details is distinct from jsonb_build_object('name','QA Dup merge Y','mergedId',x,'mergedName','QA Dup merge X','source','dup_review') then raise exception 'dup merge audit: %',l.details;end if;
 if (select reason from private.crm_guest_history where guest_id=y and action='merged_from') not like '%Разбор дублей' then raise exception 'dup merge history reason';end if;
 if pg_temp.listed(p) is not null then raise exception 'dup merge still listed';end if;
 raise notice 'PASS: dup merge';
end $$;

-- dup repoint: пары A–B, B–C, B–D, A–D; B слит в A → A–B merged, A–C открыта, B–D закрыта (A–D уже есть), A–D открыта.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;ga uuid;gb uuid;gc uuid;gd uuid;ab uuid;bc uuid;bd uuid;ad uuid;r private.crm_guest_dup_reviews;begin
 ga:=pg_temp.mk('{"name":"QA Dup A"}');gb:=pg_temp.mk('{"name":"QA Dup B"}');gc:=pg_temp.mk('{"name":"QA Dup C"}');gd:=pg_temp.mk('{"name":"QA Dup D"}');
 ab:=pg_temp.pair(ga,gb);bc:=pg_temp.pair(gb,gc,'phone_conflict');bd:=pg_temp.pair(gb,gd);ad:=pg_temp.pair(ga,gd);
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,ga,gb,gen_random_uuid());
 if (select status from private.crm_guest_dup_reviews where id=ab)<>'merged' then raise exception 'repoint: A–B not merged';end if;
 select * into r from private.crm_guest_dup_reviews where id=bc;
 if r.status<>'open' or r.guest_a<>least(ga,gc) or r.guest_b<>greatest(ga,gc) or r.source<>'phone_conflict' then raise exception 'repoint: B–C → %',to_jsonb(r);end if;
 if (select status from private.crm_guest_dup_reviews where id=bd)<>'merged' or (select status from private.crm_guest_dup_reviews where id=ad)<>'open' then raise exception 'repoint: duplicate pair';end if;
 if pg_temp.listed(bc) is null or pg_temp.listed(ad) is null or pg_temp.listed(bd) is not null then raise exception 'repoint: list';end if;
 if exists(select 1 from private.crm_guest_dup_reviews where account_id=a and status='open' and gb in(guest_a,guest_b)) then raise exception 'repoint: open pair with merged guest';end if;
 -- Владелец видел B–C, а пара уже A–C: решение по устаревшей паре не применяется.
 begin perform public.crm_guest_dup_decide(va,bc,'merge',gc,gb,gen_random_uuid());raise exception 'repoint: stale pair merged';
 exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;
 if (select status from private.crm_guest_dup_reviews where id=bc)<>'open' or (select archived_at from private.crm_guests where id=ga) is not null then raise exception 'repoint: stale decision applied';end if;
 raise notice 'PASS: dup repoint';
end $$;

-- dup repoint kept: у оставляемого пара A–X решена «разные гости»; открытая B–X после слияния B в A
-- закрывается как merged, A–X остаётся kept.
do $$
declare va uuid:=current_setting('test.va')::uuid;ga uuid;gb uuid;gx uuid;ax uuid;bx uuid;begin
 ga:=pg_temp.mk('{"name":"QA Dup kept A"}');gb:=pg_temp.mk('{"name":"QA Dup kept B"}');gx:=pg_temp.mk('{"name":"QA Dup kept X"}');
 ax:=pg_temp.pair(ga,gx);bx:=pg_temp.pair(gb,gx);
 perform pg_temp.as_owner();
 perform public.crm_guest_dup_decide(va,ax,'keep',ga,gx,gen_random_uuid());
 perform public.crm_guest_merge(va,ga,gb,gen_random_uuid());
 if (select status<>'merged' or guest_a<>least(gb,gx) or guest_b<>greatest(gb,gx) from private.crm_guest_dup_reviews where id=bx) then raise exception 'repoint kept: B–X %',(select to_jsonb(r) from private.crm_guest_dup_reviews r where id=bx);end if;
 if (select status from private.crm_guest_dup_reviews where id=ax)<>'kept' then raise exception 'repoint kept: A–X reopened';end if;
 if pg_temp.listed(ax) is not null or pg_temp.listed(bx) is not null then raise exception 'repoint kept: listed';end if;
 raise notice 'PASS: dup repoint kept';
end $$;

-- dup repoint race: пока слияние переводит B–X в A–X, параллельное слияние успело создать A–X.
-- Гонку изображает триггер: перед переводом он вставляет целевую пару — перевод упирается в
-- уникальность и закрывает B–X как merged, без английского «duplicate key».
-- Триггер на общей таблице берёт её блокировку до конца транзакции: блок — в точке сохранения,
-- откат к ней сразу снимает блокировку; ждать чужие блокировки — не дольше 5 с.
savepoint race;
set local lock_timeout='5s';
create function pg_temp.dup_race() returns trigger language plpgsql as $f$
begin
 if (new.guest_a,new.guest_b) is distinct from (old.guest_a,old.guest_b) then
  insert into private.crm_guest_dup_reviews(account_id,guest_a,guest_b,source) values(new.account_id,new.guest_a,new.guest_b,'notion');
 end if;
 return new;
end $f$;
do $$
declare va uuid:=current_setting('test.va')::uuid;ga uuid;gb uuid;gx uuid;bx uuid;begin
 ga:=pg_temp.mk('{"name":"QA Dup race A"}');gb:=pg_temp.mk('{"name":"QA Dup race B"}');gx:=pg_temp.mk('{"name":"QA Dup race X"}');
 bx:=pg_temp.pair(gb,gx);
 create trigger qa_dup_race before update on private.crm_guest_dup_reviews for each row execute function pg_temp.dup_race();
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,ga,gb,gen_random_uuid());
 drop trigger qa_dup_race on private.crm_guest_dup_reviews;
 if (select status<>'merged' or guest_a<>least(gb,gx) or guest_b<>greatest(gb,gx) from private.crm_guest_dup_reviews where id=bx) then raise exception 'repoint race: B–X %',(select to_jsonb(r) from private.crm_guest_dup_reviews r where id=bx);end if;
 if (select merged_into from private.crm_guests where id=gb) is distinct from ga then raise exception 'repoint race: merge rolled back';end if;
 raise notice 'PASS: dup repoint race';
end $$;
rollback to savepoint race;

-- dup owner only: не-владелец со всеми правами на гостей не видит пары и не решает; функции — только для authenticated.
do $$
declare va uuid:=current_setting('test.va')::uuid;x uuid;y uuid;p uuid;f text;begin
 x:=pg_temp.mk('{"name":"QA Dup owner X"}');y:=pg_temp.mk('{"name":"QA Dup owner Y"}');p:=pg_temp.pair(x,y);
 update public.role_permissions set granted=true where role_id=(select id from public.roles where code='qa_guest_manager' and venue_id=va) and permission_id=(select id from public.permissions where code='crm.view_guest_details');
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 if not public.has_permission('crm.manage_guests') or not public.has_permission('crm.view_guest_details') then raise exception 'fixture: manager lacks guest rights';end if;
 begin perform public.crm_guest_dup_list(va);raise exception 'non-owner listed pairs';
 exception when raise_exception then if sqlerrm<>'Разбирать дубли гостей может только владелец аккаунта' then raise;end if;end;
 begin perform public.crm_guest_dup_decide(va,p,'keep',null,null,gen_random_uuid());raise exception 'non-owner decided';
 exception when raise_exception then if sqlerrm<>'Разбирать дубли гостей может только владелец аккаунта' then raise;end if;end;
 begin perform public.crm_guest_dup_count(va);raise exception 'non-owner counted pairs';
 exception when raise_exception then if sqlerrm<>'Разбирать дубли гостей может только владелец аккаунта' then raise;end if;end;
 if (select status from private.crm_guest_dup_reviews where id=p)<>'open' then raise exception 'non-owner changed pair';end if;
 foreach f in array array['public.crm_guest_dup_list(uuid)','public.crm_guest_dup_count(uuid)','public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception '% privileges',f;end if;
 end loop;
 if has_function_privilege('authenticated','private.crm_guest_dup_seed_phones()','execute') or has_function_privilege('service_role','private.crm_guest_dup_seed_phones()','execute')
  or has_table_privilege('authenticated','private.crm_guest_dup_reviews','select') or has_table_privilege('anon','private.crm_guest_dup_reviews','select') then raise exception 'dup internals open';end if;
 raise notice 'PASS: dup owner only';
end $$;
-- Перенос из Notion (461): сервисные функции, вызов — от сервиса (здесь postgres), права — через has_function_privilege.
-- Строка переноса: всё, кроме notionIds, patch и guestId, — по умолчанию.
create function pg_temp.nrow(ids jsonb,patch jsonb,guest uuid default null,extra jsonb default '{}') returns jsonb language sql as $f$
 select jsonb_build_object('notionIds',ids,'createdAt','2021-05-06T10:00:00.000Z','updatedAt','2024-01-02T03:04:05Z','guestId',guest,'patch',patch,
  'cars','[]'::jsonb,'faceId',null,'notes','[]'::jsonb,'legacyData','{}'::jsonb)||extra
$f$;
create function pg_temp.imp(rows_ jsonb,friends jsonb default '[]',reviews jsonb default '[]',actor uuid default null) returns jsonb language sql as $f$
 select public.crm_guest_import_notion(current_setting('test.va')::uuid,coalesce(actor,current_setting('test.u')::uuid),rows_,friends,reviews)
$f$;
create function pg_temp.by_notion(id text) returns uuid language sql as $f$
 select guest_id from private.crm_guest_origins where account_id=current_setting('test.a')::uuid and source='notion' and external_id=id
$f$;

-- import new: строка без guestId — новый гость заведения; источники с датами Notion; заметка без автора; история и журнал.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;u uuid:=current_setting('test.u')::uuid;
 n1 text:='qa-notion-'||gen_random_uuid();n2 text:='qa-notion-'||gen_random_uuid();res jsonb;g private.crm_guests;o private.crm_guest_origins;nt private.crm_guest_notes;l public.audit_logs;begin
 perform set_config('test.n1',n1,true);perform set_config('test.n2',n2,true);
 res:=pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n1,n2),'{"name":"QA Notion New","work":"Банк","day":5,"month":6,"hobbies":["Кино"]}',null,
  jsonb_build_object('cars','["а123вс77"," А123ВС77 ","В456ОР99"]'::jsonb,'faceId',true,'legacyData','{"Имя":"QA Notion New"}'::jsonb,
   'notes',jsonb_build_array(jsonb_build_object('body','  Из Notion: любит веранду ','createdAt','2022-01-01T12:00:00Z'))))));
 if res is distinct from '{"created":1,"enriched":0,"skipped":0,"partial":0,"notes":1,"friends":0,"reviews":0,"phoneConflicts":0}'::jsonb then raise exception 'import new result: %',res;end if;
 select * into g from private.crm_guests where id=pg_temp.by_notion(n1);
 if g.id is null or pg_temp.by_notion(n2) is distinct from g.id then raise exception 'import new origins guest';end if;
 if g.venue_id<>va or g.created_by<>u or g.archived_at is not null or g.local_data->>'name'<>'QA Notion New' or g.local_data->>'work'<>'Банк' or (g.local_data->>'day')::int<>5
  or not g.face_id or g.cars is distinct from '{а123вс77,В456ОР99}'::text[] or g.revision<>1 or g.created_at<>now() then raise exception 'import new guest: %',to_jsonb(g);end if;
 select * into o from private.crm_guest_origins where account_id=a and source='notion' and external_id=n1;
 if o.source_created_at<>'2021-05-06T10:00:00Z'::timestamptz or o.source_updated_at<>'2024-01-02T03:04:05Z'::timestamptz or o.data<>'{"Имя":"QA Notion New"}'::jsonb then raise exception 'import new origin 1: %',to_jsonb(o);end if;
 if (select data from private.crm_guest_origins where account_id=a and source='notion' and external_id=n2)<>'{}'::jsonb then raise exception 'import new origin 2 data';end if;
 select * into nt from private.crm_guest_notes where account_id=a and guest_id=g.id;
 if nt.author_id is not null or nt.venue_id<>va or nt.created_at<>'2022-01-01T12:00:00Z'::timestamptz or nt.body<>'Из Notion: любит веранду' or nt.reservation_id is not null then raise exception 'import new note: %',to_jsonb(nt);end if;
 if (select count(*) from private.crm_guest_history where guest_id=g.id and action='notion_imported' and actor_id=u and before_data is null and after_data->>'name'='QA Notion New')<>1 then raise exception 'import new history';end if;
 select * into l from public.audit_logs where account_id=a and action_code='crm.guest.notion_imported' and created_at=now();
 if l.entity_type<>'venue' or l.entity_id<>va or l.user_id<>u or l.details<>res then raise exception 'import new audit: %',to_jsonb(l);end if;
 -- «С нами с» — дата Notion, хоть карточка создана сегодня.
 perform pg_temp.as_owner();
 if public.crm_guest_detail(va,g.id)->>'since' is distinct from '2021-05-06' then raise exception 'import new since: %',public.crm_guest_detail(va,g.id)->>'since';end if;
 raise notice 'PASS: import new';
end $$;

-- import enrich: guestId — пустое заполняется, заполненное не трогается, машины и Face ID объединяются.
do $$
declare a uuid:=current_setting('test.a')::uuid;k uuid;n text:='qa-notion-'||gen_random_uuid();res jsonb;g private.crm_guests;begin
 k:=pg_temp.mk('{"name":"QA Enrich Name","work":"","hobbies":["Футбол"]}');
 update private.crm_guests set cars='{А111АА77}' where id=k;
 perform set_config('test.enrich',k::text,true);perform set_config('test.n_enrich',n,true);
 res:=pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"Другое имя","work":"Завод","hobbies":["Кино","Футбол"]}',k,'{"cars":["а111аа77","В222ВВ77"],"faceId":true}')));
 if res->>'created'<>'0' or res->>'enriched'<>'1' then raise exception 'import enrich result: %',res;end if;
 select * into g from private.crm_guests where id=k;
 if g.local_data->>'name'<>'QA Enrich Name' or g.local_data->>'work'<>'Завод' or g.local_data->'hobbies'<>'["Футбол","Кино"]'::jsonb or g.cars is distinct from '{А111АА77,В222ВВ77}'::text[] or not g.face_id or g.revision<>2 then raise exception 'import enrich guest: %',to_jsonb(g);end if;
 if pg_temp.by_notion(n) is distinct from k then raise exception 'import enrich origin';end if;
 if (select count(*) from private.crm_guest_history where guest_id=k and action='notion_imported' and before_data->>'work'='' and after_data->>'work'='Завод')<>1 then raise exception 'import enrich history';end if;
 raise notice 'PASS: import enrich';
end $$;

-- import enrich QR: имя и дата рождения из Quick Resto не перекрываются Notion; пустое у QR заполняется.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;k uuid;k2 uuid;res jsonb;g private.crm_guests;begin
 k:=pg_temp.mk('{}');k2:=pg_temp.mk('{}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values
  (a,va,k,900000551,'{"name":"QR Имя","day":1,"month":2,"year":null}'),(a,va,k2,900000552,'{"name":"QR Без даты"}');
 res:=pg_temp.imp(jsonb_build_array(
  pg_temp.nrow(jsonb_build_array('qa-notion-'||gen_random_uuid()),'{"name":"Notion Имя","day":9,"month":9,"year":1990,"alcohol":"Ром"}',k),
  pg_temp.nrow(jsonb_build_array('qa-notion-'||gen_random_uuid()),'{"name":"Notion Имя 2","day":9,"month":9,"year":1990}',k2)));
 if res->>'enriched'<>'2' then raise exception 'import enrich QR result: %',res;end if;
 select * into g from private.crm_guests where id=k;
 if g.local_data?|array['name','day','month','year'] or g.local_data->>'alcohol'<>'Ром' then raise exception 'import enrich QR overrode QR data: %',g.local_data;end if;
 if private.crm_guest_data(g,va)->>'name'<>'QR Имя' or (private.crm_guest_data(g,va)->>'day')::int<>1 then raise exception 'import enrich QR shown: %',private.crm_guest_data(g,va);end if;
 select * into g from private.crm_guests where id=k2;
 if g.local_data?'name' or g.local_data->'day'<>'9' or g.local_data->'month'<>'9' or g.local_data->'year'<>'1990' then raise exception 'import enrich QR birthday: %',g.local_data;end if;
 raise notice 'PASS: import enrich QR';
end $$;

-- import twice: тот же пакет второй раз — пропуск, гостей и заметок не прибавилось.
do $$
declare a uuid:=current_setting('test.a')::uuid;n1 text:=current_setting('test.n1');n2 text:=current_setting('test.n2');res jsonb;guests bigint;notes bigint;begin
 select count(*) into guests from private.crm_guests where account_id=a;select count(*) into notes from private.crm_guest_notes where account_id=a;
 res:=pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n1,n2),'{"name":"QA Notion New"}',null,
  jsonb_build_object('notes',jsonb_build_array(jsonb_build_object('body','Из Notion: любит веранду','createdAt','2022-01-01T12:00:00Z')))),
  pg_temp.nrow(jsonb_build_array(current_setting('test.n_enrich')),'{"work":"Другое"}',current_setting('test.enrich')::uuid)));
 if res is distinct from '{"created":0,"enriched":0,"skipped":2,"partial":0,"notes":0,"friends":0,"reviews":0,"phoneConflicts":0}'::jsonb then raise exception 'import twice result: %',res;end if;
 if (select count(*) from private.crm_guests where account_id=a)<>guests or (select count(*) from private.crm_guest_notes where account_id=a)<>notes then raise exception 'import twice added rows';end if;
 if (select local_data->>'work' from private.crm_guests where id=current_setting('test.enrich')::uuid)<>'Завод' then raise exception 'import twice changed guest';end if;
 -- Пакет без изменений журнал не пишет.
 if (select count(*) from public.audit_logs where account_id=a and action_code='crm.guest.notion_imported' and created_at=now())<>3 then raise exception 'import twice audit';end if;
 raise notice 'PASS: import twice';
end $$;

-- import friends: пары по страницам Notion (в том же пакете и из прежнего); неизвестная страница и пара с собой — пропуск.
do $$
declare a uuid:=current_setting('test.a')::uuid;n1 text:=current_setting('test.n1');n2 text:=current_setting('test.n2');n3 text:='qa-notion-'||gen_random_uuid();n4 text:='qa-notion-'||gen_random_uuid();res jsonb;x uuid;y uuid;z uuid;begin
 perform set_config('test.n3',n3,true);perform set_config('test.n4',n4,true);
 res:=pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n3),'{"name":"QA Friend 3"}'),pg_temp.nrow(jsonb_build_array(n4),'{"name":"QA Friend 4"}')),
  jsonb_build_array(jsonb_build_object('a',n3,'b',n4),jsonb_build_object('a',n4,'b',n3),jsonb_build_object('a',n3,'b','qa-notion-unknown'),jsonb_build_object('a',n1,'b',n2),jsonb_build_object('a',n1,'b',n3)));
 if res->>'created'<>'2' or res->>'friends'<>'2' then raise exception 'import friends result: %',res;end if;
 x:=pg_temp.by_notion(n1);y:=pg_temp.by_notion(n3);z:=pg_temp.by_notion(n4);
 if not exists(select 1 from private.crm_guest_friends where account_id=a and guest_a=least(y,z) and guest_b=greatest(y,z))
  or not exists(select 1 from private.crm_guest_friends where account_id=a and guest_a=least(x,y) and guest_b=greatest(x,y))
  or (select count(*) from private.crm_guest_friends where account_id=a and x in(guest_a,guest_b))<>1 then raise exception 'import friends rows';end if;
 -- Повтор — без новых пар; пакет только со знакомыми — без строк гостей.
 res:=pg_temp.imp('[]',jsonb_build_array(jsonb_build_object('a',n3,'b',n4)));
 if res->>'friends'<>'0' then raise exception 'import friends repeat: %',res;end if;
 raise notice 'PASS: import friends';
end $$;

-- import reviews: пары на разбор дублей из Notion (с другой страницей или с гостем базы); повтор не дублирует, решённую не открывает.
do $$
declare a uuid:=current_setting('test.a')::uuid;n3 text:=current_setting('test.n3');n4 text:=current_setting('test.n4');k uuid:=current_setting('test.enrich')::uuid;res jsonb;y uuid;z uuid;begin
 y:=pg_temp.by_notion(n3);z:=pg_temp.by_notion(n4);
 res:=pg_temp.imp('[]','[]',jsonb_build_array(jsonb_build_object('notionId',n3,'otherNotionId',n4),jsonb_build_object('notionId',n3,'guestId',k),
  jsonb_build_object('notionId','qa-notion-unknown','guestId',k),jsonb_build_object('notionId',n3,'guestId',gen_random_uuid()),jsonb_build_object('notionId',n3,'otherNotionId',n3)));
 if res is distinct from '{"created":0,"enriched":0,"skipped":0,"partial":0,"notes":0,"friends":0,"reviews":2,"phoneConflicts":0}'::jsonb then raise exception 'import reviews result: %',res;end if;
 if (select count(*) from private.crm_guest_dup_reviews where account_id=a and source='notion' and status='open' and ((guest_a,guest_b)=(least(y,z),greatest(y,z)) or (guest_a,guest_b)=(least(y,k),greatest(y,k))))<>2 then raise exception 'import reviews rows';end if;
 update private.crm_guest_dup_reviews set status='kept' where account_id=a and guest_a=least(y,z) and guest_b=greatest(y,z);
 res:=pg_temp.imp('[]','[]',jsonb_build_array(jsonb_build_object('notionId',n4,'otherNotionId',n3)));
 if res->>'reviews'<>'0' or (select status from private.crm_guest_dup_reviews where account_id=a and guest_a=least(y,z) and guest_b=greatest(y,z))<>'kept' then raise exception 'import reviews repeat: %',res;end if;
 -- Ровно один из otherNotionId и guestId.
 begin perform pg_temp.imp('[]','[]',jsonb_build_array(jsonb_build_object('notionId',n3,'otherNotionId',n4,'guestId',k)));raise exception 'review with both accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте пары переноса гостей' then raise;end if;end;
 raise notice 'PASS: import reviews';
end $$;

-- import partial: часть страниц строки уже перенесена — недостающие привязываются к той же карточке со своими свойствами
-- и заметками, которых у карточки нет; анкета не трогается; повтор строки — пропуск без новых заметок;
-- страницы в разных карточках — отказ.
do $$
declare a uuid:=current_setting('test.a')::uuid;n1 text:=current_setting('test.n1');n2 text:=current_setting('test.n2');n3 text:=current_setting('test.n3');x uuid;
 nn text:='qa-notion-'||gen_random_uuid();nf text:='qa-notion-'||gen_random_uuid();rw jsonb;res jsonb;rev integer;notes bigint;begin
 x:=pg_temp.by_notion(n1);rev:=(select revision from private.crm_guests where id=x);select count(*) into notes from private.crm_guest_notes where guest_id=x;
 -- Заметка «любит веранду» уже перенесена с первой страницы — не повторяется; «ещё» — новая.
 rw:=pg_temp.nrow(jsonb_build_array(n1,nn),'{"name":"QA Notion New","work":"Другое"}',null,
  jsonb_build_object('notes',jsonb_build_array(jsonb_build_object('body','Из Notion: любит веранду','createdAt','2022-01-01T12:00:00Z'),jsonb_build_object('body','ещё','createdAt','2022-01-01T12:00:00Z')),
   'legacyData',jsonb_build_object('fields','{"Имя":"QA Notion New"}'::jsonb,'duplicates',jsonb_build_array(jsonb_build_object('notionId',nn,'fields','{"Кальян":"Мята"}'::jsonb)))));
 res:=pg_temp.imp(jsonb_build_array(rw));
 if res is distinct from '{"created":0,"enriched":0,"skipped":0,"partial":1,"notes":1,"friends":0,"reviews":0,"phoneConflicts":0}'::jsonb then raise exception 'import partial result: %',res;end if;
 if pg_temp.by_notion(nn) is distinct from x or (select source_created_at from private.crm_guest_origins where account_id=a and source='notion' and external_id=nn)<>'2021-05-06T10:00:00Z'::timestamptz then raise exception 'import partial origin';end if;
 if (select data from private.crm_guest_origins where account_id=a and source='notion' and external_id=nn) is distinct from '{"fields":{"Кальян":"Мята"}}'::jsonb then raise exception 'import partial origin data: %',(select data from private.crm_guest_origins where account_id=a and source='notion' and external_id=nn);end if;
 if (select revision from private.crm_guests where id=x)<>rev or (select local_data->>'work' from private.crm_guests where id=x)<>'Банк' then raise exception 'import partial touched guest';end if;
 if (select count(*) from private.crm_guest_notes where guest_id=x)<>notes+1 or (select count(*) from private.crm_guest_notes where guest_id=x and body='ещё' and author_id is null)<>1 then raise exception 'import partial notes';end if;
 -- Повтор той же строки — пропуск, заметок не прибавилось.
 if pg_temp.imp(jsonb_build_array(rw))->>'skipped'<>'1' or (select count(*) from private.crm_guest_notes where guest_id=x)<>notes+1 then raise exception 'import partial rerun';end if;
 -- Новая первая страница при уже перенесённом дубле — свойства первой без дублей, которые уже есть.
 res:=pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(nf,n2),'{"name":"QA Notion New"}',null,
  jsonb_build_object('legacyData',jsonb_build_object('fields','{"A":1}'::jsonb,'duplicates',jsonb_build_array(jsonb_build_object('notionId',n2,'fields','{"B":2}'::jsonb)))))));
 if res->>'partial'<>'1' or pg_temp.by_notion(nf) is distinct from x or (select data from private.crm_guest_origins where account_id=a and source='notion' and external_id=nf) is distinct from '{"fields":{"A":1}}'::jsonb then raise exception 'import partial first page: % %',res,(select data from private.crm_guest_origins where account_id=a and source='notion' and external_id=nf);end if;
 -- Знакомые по новой странице находят карточку.
 if pg_temp.imp('[]',jsonb_build_array(jsonb_build_object('a',nn,'b',current_setting('test.n4'))))->>'friends'<>'1' then raise exception 'import partial friend';end if;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n1,n3,'qa-notion-'||gen_random_uuid()),'{"name":"QA"}')));raise exception 'pages of two guests accepted';
 exception when raise_exception then if sqlerrm<>'Страницы Notion уже перенесены в разные карточки' then raise;end if;end;
 raise notice 'PASS: import partial';
end $$;

-- import phones: номер нового гостя уже у живого гостя — ключ не ставится, пара phone_conflict появляется сразу; в ответе — только
-- пары с гостями пакета (чужое совпадение заполняется, но не считается); снимок отдаёт номера и признак фото.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;x uuid;y uuid;z uuid;w uuid;w2 uuid;ph uuid;n text:='qa-notion-'||gen_random_uuid();res jsonb;snap jsonb;begin
 x:=pg_temp.mk('{"name":"QA Phone Base","contacts":"+7 903 555-04-55"}','9035550455');
 z:=pg_temp.mk('{"name":"QA Phone Archived","contacts":"+7 903 555-04-56"}','9035550456');update private.crm_guests set archived_at=now() where id=z;
 w:=pg_temp.mk('{"name":"QA Phone Other","contacts":"+7 903 555-04-57"}','9035550457');w2:=pg_temp.mk('{"name":"QA Phone Other 2","contacts":"89035550457"}');
 res:=pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA Phone Notion","contacts":"8 903 555 04 55"}')));
 y:=pg_temp.by_notion(n);
 if (select phone_key from private.crm_guests where id=y) is not null then raise exception 'import phones key taken';end if;
 if res->>'phoneConflicts'<>'1' or not exists(select 1 from private.crm_guest_dup_reviews where account_id=a and guest_a=least(x,y) and guest_b=greatest(x,y) and source='phone_conflict' and status='open') then raise exception 'import phones pair: %',res;end if;
 if not exists(select 1 from private.crm_guest_dup_reviews where account_id=a and guest_a=least(w,w2) and guest_b=greatest(w,w2) and source='phone_conflict') then raise exception 'import phones: account seeding skipped';end if;
 -- Фото — по показанным данным карточки; пустой путь — без фото.
 ph:=pg_temp.mk(jsonb_build_object('name','QA Phone Photo','contacts','+7 903 555-04-58','photoPath',a||'/guests/'||gen_random_uuid()||'.jpg'),'9035550458');
 update private.crm_guests set local_data=local_data||'{"photoPath":" "}' where id=x;
 snap:=public.crm_guest_import_snapshot(va);
 if not snap@>jsonb_build_array(jsonb_build_object('id',x,'name','QA Phone Base','phoneKey','9035550455','hasPhoto',false),
   jsonb_build_object('id',y,'name','QA Phone Notion','phoneKey','9035550455','hasPhoto',false),jsonb_build_object('id',ph,'name','QA Phone Photo','phoneKey','9035550458','hasPhoto',true))
  or exists(select 1 from jsonb_array_elements(snap)e where e->>'id'=z::text or e->>'phoneKey' is null or jsonb_typeof(e->'hasPhoto')<>'boolean' or e-array['id','name','phoneKey','hasPhoto']<>'{}') then raise exception 'import snapshot';end if;
 raise notice 'PASS: import phones';
end $$;

-- import denied: только сервис и только от имени владельца; строгие строки и размеры пакета.
do $$
declare f text;n text:='qa-notion-'||gen_random_uuid();m uuid:=current_setting('test.m')::uuid;begin
 foreach f in array array['public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb)','public.crm_guest_import_snapshot(uuid)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or not has_function_privilege('service_role',f,'execute') then raise exception 'import denied: % privileges',f;end if;
 end loop;
 if has_function_privilege('service_role','private.crm_guest_dup_seed_account(uuid)','execute') or has_function_privilege('authenticated','private.crm_guest_dup_seed_account(uuid)','execute') then raise exception 'import denied: seed open';end if;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}')),'[]','[]',m);raise exception 'non-owner actor accepted';
 exception when raise_exception then if sqlerrm<>'Не подтверждены заведение и владелец переноса гостей' then raise;end if;end;
 begin perform public.crm_guest_import_notion(gen_random_uuid(),current_setting('test.u')::uuid,'[]','[]','[]');raise exception 'unknown venue accepted';
 exception when raise_exception then if sqlerrm<>'Не подтверждены заведение и владелец переноса гостей' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,'{"photos":[]}')));raise exception 'unknown row key accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow('[]','{"name":"QA"}')));raise exception 'no notion ids accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,'{"createdAt":"вчера"}')));raise exception 'bad date accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 -- Дата по образцу ISO, но несуществующая, — наш текст, а не ошибка Postgres; дата в будущем — отказ.
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,'{"updatedAt":"2021-02-30T00:00Z"}')));raise exception 'Feb 30 accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,'{"createdAt":"2021-01-01T25:00:00+03:00"}')));raise exception 'hour 25 accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,jsonb_build_object('createdAt',to_char((now()+interval '3 days') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')))));raise exception 'future date accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,jsonb_build_object('notes',jsonb_build_array(jsonb_build_object('body','x','createdAt','2022-13-01T00:00:00Z'))))));raise exception 'bad note date accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 if private.crm_iso_ts('2024-02-29T23:59:59.123+03:00') is distinct from '2024-02-29T20:59:59.123Z'::timestamptz or private.crm_iso_ts('2023-02-29T00:00Z') is not null then raise exception 'crm_iso_ts';end if;
 -- Месяц вне 1–12 и день вне месяца — null, без ошибки make_date.
 if private.crm_iso_ts('2024-13-01T00:00Z') is not null or private.crm_iso_ts('2024-00-10T00:00Z') is not null or private.crm_iso_ts('2024-04-31T00:00Z') is not null
  or private.crm_iso_ts('1800-01-01T00:00Z') is not null or private.crm_iso_ts('не дата') is not null then raise exception 'crm_iso_ts bounds';end if;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',null,jsonb_build_object('notes',(select jsonb_agg(jsonb_build_object('body','x','createdAt','2022-01-01T00:00:00Z')) from generate_series(1,51))))));raise exception '51 notes accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA","cars":["А1"]}')));raise exception 'cars in patch accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA","groupTitle":"Gold"}')));raise exception 'group in patch accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте строку переноса гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"work":"без имени"}')));raise exception 'nameless guest accepted';
 exception when raise_exception then if sqlerrm<>'Не указано имя гостя из Notion' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA","day":31,"month":2}')));raise exception 'bad birthday accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте дату рождения гостя' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}'),pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}')));raise exception 'repeated page accepted';
 exception when raise_exception then if sqlerrm<>'Повторные страницы Notion в переносе' then raise;end if;end;
 begin perform pg_temp.imp((select jsonb_agg(pg_temp.nrow(jsonb_build_array('qa-notion-big-'||i),'{"name":"QA"}')) from generate_series(1,1001)i));raise exception '1001 rows accepted';
 exception when raise_exception then if sqlerrm<>'Проверьте состав переноса гостей' then raise;end if;end;
 begin perform pg_temp.imp(jsonb_build_array(pg_temp.nrow(jsonb_build_array(n),'{"name":"QA"}',gen_random_uuid())));raise exception 'unknown guest accepted';
 exception when raise_exception then if sqlerrm<>'Гость для переноса недоступен — обновите снимок гостей' then raise;end if;end;
 if pg_temp.by_notion(n) is not null then raise exception 'refused import left origin';end if;
 raise notice 'PASS: import denied';
end $$;
-- notion prefs (461): кальянные свойства страниц Notion (legacyData.fields и fields дублей страницы) — в карточке с правом
-- на подробности, по порядку страниц, без пустых и повторов; у объединённых — объединение; без права ключа нет.
do $$
declare va uuid:=current_setting('test.va')::uuid;n1 text:='qa-notion-'||gen_random_uuid();n2 text:='qa-notion-'||gen_random_uuid();n3 text:='qa-notion-'||gen_random_uuid();k uuid;d uuid;plain uuid;x jsonb;begin
 perform pg_temp.imp(jsonb_build_array(
  pg_temp.nrow(jsonb_build_array(n1,n2),'{"name":"QA Prefs Keep"}',null,jsonb_build_object('legacyData',jsonb_build_object(
   'fields','{"Крепость":["Средний"],"Любит":["Ягоды"," Цитрус ",""],"Зона":"Веранда","Фрукты":null,"Миксы":"  ","Время посещения":"Вечер","Настольные игры":[{"x":1}]}'::jsonb,
   'duplicates',jsonb_build_array(jsonb_build_object('notionId',n2,'fields','{"Любит":["Цитрус","Мята"],"Премиум":"Да"}'::jsonb)),
   'clipped','{"Любит":["Хвост"]}'::jsonb))),
  pg_temp.nrow(jsonb_build_array(n3),'{"name":"QA Prefs Drop"}',null,
   '{"createdAt":"2022-01-01T00:00:00Z","legacyData":{"fields":{"Крепость":"Крепкий","Не любит":["Мята"],"Игры PlayStation":["FIFA","FIFA"]}}}')));
 k:=pg_temp.by_notion(n1);d:=pg_temp.by_notion(n3);plain:=pg_temp.mk('{"name":"QA Prefs Plain"}');
 perform pg_temp.as_owner();
 x:=public.crm_guest_detail(va,k);
 if x->'notionPrefs' is distinct from '{"Крепость":["Средний"],"Любит":["Ягоды","Цитрус","Мята"],"Премиум":["Да"],"Время посещения":["Вечер"]}'::jsonb then raise exception 'notion prefs: %',x->'notionPrefs';end if;
 if public.crm_guest_detail(va,plain)->'notionPrefs' is distinct from '{}'::jsonb then raise exception 'notion prefs without notion: %',public.crm_guest_detail(va,plain)->'notionPrefs';end if;
 -- Объединённый гость: страницы обоих, раньше созданная страница Notion — первой.
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 x:=public.crm_guest_detail(va,k)->'notionPrefs';
 if x is distinct from '{"Крепость":["Средний","Крепкий"],"Любит":["Ягоды","Цитрус","Мята"],"Не любит":["Мята"],"Премиум":["Да"],"Время посещения":["Вечер"],"Игры PlayStation":["FIFA"]}'::jsonb
  then raise exception 'notion prefs merged: %',x;end if;
 if x->'Крепость'->>0<>'Средний' then raise exception 'notion prefs order: %',x->'Крепость';end if;
 -- Без права на подробности — ключа нет.
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 update public.role_permissions set granted=false where role_id=(select id from public.roles where code='qa_guest_manager' and venue_id=va) and permission_id=(select id from public.permissions where code='crm.view_guest_details');
 x:=public.crm_guest_detail(va,k);
 if x?'notionPrefs' then raise exception 'notion prefs without details permission: %',x->'notionPrefs';end if;
 raise notice 'PASS: notion prefs';
end $$;
rollback;
