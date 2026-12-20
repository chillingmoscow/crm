-- Слияние карточек гостей и источники гостя (миграция 458), «С нами с» (459), предпочтения из Notion (461), игры в анкете, удаление отметок Notion и слияние без разбора дублей (462), «Совпадения телефона» (465, пары без записанного номера и карты Quick Resto — 523), перенос отметок «Разные люди» при слиянии (475). Всё откатывается.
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

-- merge «Разные люди» (475): отметки второго переходят к оставляемому — пара по порядку id,
-- без пары с самим собой; уже отмеченная у оставляемого пара не дублируется; у второго
-- отметок не остаётся.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;x uuid;y uuid;begin
 k:=pg_temp.mk('{"name":"QA ND keep"}');d:=pg_temp.mk('{"name":"QA ND drop"}');x:=pg_temp.mk('{"name":"QA ND X"}');y:=pg_temp.mk('{"name":"QA ND Y"}');
 insert into private.crm_guest_not_duplicates(account_id,guest_a,guest_b,decided_by,decided_at)values
  (a,least(k,x),greatest(k,x),null,now()-interval '3 days'),(a,least(d,x),greatest(d,x),null,now()-interval '2 days'),
  (a,least(k,d),greatest(k,d),null,now()-interval '1 day'),(a,least(d,y),greatest(d,y),current_setting('test.u')::uuid,'2026-11-01T10:00:00Z');
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 if (select count(*) from private.crm_guest_not_duplicates where account_id=a and guest_a=least(k,x) and guest_b=greatest(k,x))<>1 then raise exception 'not dup: keep–X not once';end if;
 if (select decided_at from private.crm_guest_not_duplicates where account_id=a and guest_a=least(k,x) and guest_b=greatest(k,x))>now()-interval '3 days' then raise exception 'not dup: keep–X decision replaced';end if;
 if not exists(select 1 from private.crm_guest_not_duplicates where account_id=a and guest_a=least(k,y) and guest_b=greatest(k,y)
   and decided_by=current_setting('test.u')::uuid and decided_at='2026-11-01T10:00:00Z') then raise exception 'not dup: drop–Y not moved with its decision';end if;
 if exists(select 1 from private.crm_guest_not_duplicates where account_id=a and(guest_a=d or guest_b=d)) then raise exception 'not dup: drop still has pairs';end if;
 if exists(select 1 from private.crm_guest_not_duplicates where account_id=a and guest_a=guest_b) then raise exception 'not dup: self pair';end if;
 raise notice 'PASS: merge moves «Разные люди»';
end $$;

-- merge qr same venue: обе карточки связаны с Quick Resto в одном заведении — отказ, ничего не меняется.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;begin
 k:=pg_temp.mk('{"name":"QA QR keep"}');d:=pg_temp.mk('{"name":"QA QR drop"}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,k,900000461),(a,va,d,900000462);
 perform pg_temp.as_owner();
 begin perform public.crm_guest_merge(va,k,d,gen_random_uuid());raise exception 'same-venue QR merge accepted';
 exception when raise_exception then if sqlerrm<>'У обоих гостей есть карта Quick Resto в одном заведении — объединить нельзя' then raise;end if;end;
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

-- merge_data: склейка анкет при объединении (имя и заполненное не меняются, пустое заполняется, списки без повторов).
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
  (a,n,'notion','qa-since-page','2022-03-01 12:00+00','2023-05-06 12:00+00'),(a,n,'glide','qa-since-glide',null,null);
 perform pg_temp.as_owner();
 x:=public.crm_guest_detail(va,n);
 if coalesce(x->>'since','') not like '2022-03-01%' then raise exception 'since from origin: %',x->>'since';end if;
 if x->'origins' is distinct from jsonb_build_array(
   jsonb_build_object('source','notion','createdAt','2022-03-01','updatedAt','2023-05-06'),
   jsonb_build_object('source','glide','createdAt',null,'updatedAt',null)) then raise exception 'detail origins: %',x->'origins';end if;
 -- Рабочая дата заведения (475): страница Notion в 22:30 UTC — в Москве 01:30 следующего
 -- дня, рабочий день (с 9:00) ещё прежний; в 06:30 UTC (9:30 по Москве) — уже новый.
 update private.crm_guest_origins set source_created_at='2022-02-28 22:30+00' where account_id=a and external_id='qa-since-page';
 x:=public.crm_guest_detail(va,n);
 if x->>'since' is distinct from '2022-02-28' or x->'origins'->0->>'createdAt' is distinct from '2022-02-28' then raise exception 'since as venue business date: % %',x->>'since',x->'origins'->0;end if;
 update private.crm_guest_origins set source_created_at='2022-03-01 06:30+00' where account_id=a and external_id='qa-since-page';
 x:=public.crm_guest_detail(va,n);
 if x->>'since' is distinct from '2022-03-01' or x->'origins'->0->>'createdAt' is distinct from '2022-03-01' then raise exception 'since after day start: % %',x->>'since',x->'origins'->0;end if;
 -- Без источников — дата создания карточки (рабочая дата заведения).
 x:=public.crm_guest_detail(va,plain);
 if x->>'since' is distinct from (select private.crm_business_date(g.created_at,c.tz,c.day_start)::text from private.crm_guests g,private.crm_hall_clock(va) c where g.id=plain) or x->'origins' is distinct from '[]'::jsonb then raise exception 'since without origins: % %',x->>'since',x->'origins';end if;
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
-- Источник Notion гостя напрямую (перенос выполнен, его функций больше нет — 462).
create function pg_temp.origin(g uuid,ext text,created timestamptz,data jsonb default '{}') returns void language sql as $f$
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,source_created_at,source_updated_at,data)
 values(current_setting('test.a')::uuid,g,'notion',ext,created,created,data)
$f$;

-- notion prefs (461, 462): кальянные свойства страниц Notion (fields и fields дублей страницы) — в карточке с правом
-- на подробности, по порядку страниц, без пустых и повторов; у объединённых — объединение; без права ключа нет.
-- Игры («Настольные игры», «Игры PlayStation») с 462 — поля анкеты, в блоке их нет.
do $$
declare va uuid:=current_setting('test.va')::uuid;n1 text:='qa-notion-'||gen_random_uuid();n2 text:='qa-notion-'||gen_random_uuid();n3 text:='qa-notion-'||gen_random_uuid();k uuid;d uuid;plain uuid;x jsonb;begin
 k:=pg_temp.mk('{"name":"QA Prefs Keep"}');d:=pg_temp.mk('{"name":"QA Prefs Drop"}');plain:=pg_temp.mk('{"name":"QA Prefs Plain"}');
 perform pg_temp.origin(k,n1,'2021-05-06T10:00:00Z',jsonb_build_object(
  'fields','{"Крепость":["Средний"],"Любит":["Ягоды"," Цитрус ",""],"Зона":"Веранда","Фрукты":null,"Миксы":"  ","Время посещения":"Вечер","Настольные игры":["Uno"]}'::jsonb,
  'duplicates',jsonb_build_array(jsonb_build_object('notionId',n2,'fields','{"Любит":["Цитрус","Мята"],"Премиум":"Да","Миксы":[7,false," ",{"x":1}]}'::jsonb)),
  'clipped','{"Любит":["Хвост"]}'::jsonb));
 perform pg_temp.origin(k,n2,'2021-05-06T10:00:00Z');
 perform pg_temp.origin(d,n3,'2022-01-01T00:00:00Z','{"fields":{"Крепость":"Крепкий","Не любит":["Мята"],"Игры PlayStation":["FIFA","FIFA"]}}');
 perform pg_temp.as_owner();
 x:=public.crm_guest_detail(va,k);
 -- Число — текстом, «нет» и не-значения (объект, пробелы) не показываются.
 if x->'notionPrefs' is distinct from '{"Крепость":["Средний"],"Любит":["Ягоды","Цитрус","Мята"],"Миксы":["7"],"Премиум":["Да"],"Время посещения":["Вечер"]}'::jsonb then raise exception 'notion prefs: %',x->'notionPrefs';end if;
 if public.crm_guest_detail(va,plain)->'notionPrefs' is distinct from '{}'::jsonb then raise exception 'notion prefs without notion: %',public.crm_guest_detail(va,plain)->'notionPrefs';end if;
 -- Объединённый гость: страницы обоих, раньше созданная страница Notion — первой.
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 x:=public.crm_guest_detail(va,k)->'notionPrefs';
 if x is distinct from '{"Крепость":["Средний","Крепкий"],"Любит":["Ягоды","Цитрус","Мята"],"Миксы":["7"],"Не любит":["Мята"],"Премиум":["Да"],"Время посещения":["Вечер"]}'::jsonb
  then raise exception 'notion prefs merged: %',x;end if;
 if x->'Крепость'->>0<>'Средний' then raise exception 'notion prefs order: %',x->'Крепость';end if;
 -- Без права на подробности — ключа нет.
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 update public.role_permissions set granted=false where role_id=(select id from public.roles where code='qa_guest_manager' and venue_id=va) and permission_id=(select id from public.permissions where code='crm.view_guest_details');
 x:=public.crm_guest_detail(va,k);
 if x?'notionPrefs' then raise exception 'notion prefs without details permission: %',x->'notionPrefs';end if;
 raise notice 'PASS: notion prefs';
end $$;

-- games: validate (462): «Настольные игры» и «Игры PlayStation» — списки строк в анкете: до 50 значений по 1–100 знаков,
-- без пробелов по краям и повторов; карточка их сохраняет, без права на подробности их не видно.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;g uuid;rev integer;x jsonb;bad jsonb;f text;begin
 perform private.crm_validate_guest_patch('{"boardGames":["Мафия","Uno"],"consoleGames":[]}',a,va);
 perform private.crm_validate_guest_patch('{"boardGames":null}',a,va);
 perform private.crm_validate_guest_patch(jsonb_build_object('consoleGames',(select jsonb_agg('Игра '||i) from generate_series(1,50)i)),a,va);
 perform private.crm_validate_guest_patch(jsonb_build_object('boardGames',jsonb_build_array(repeat('я',100))),a,va);
 foreach f in array array['boardGames','consoleGames'] loop
  foreach bad in array array[(select jsonb_agg('Игра '||i) from generate_series(1,51)i),'["Uno","Uno"]','[" Uno"]','["Uno "]','[""]','["  "]','[1]','[null]',
    jsonb_build_array(repeat('я',101)),'"Uno"','{"x":"Uno"}'] loop
   begin perform private.crm_validate_guest_patch(jsonb_build_object(f,bad),a,va);raise exception 'games accepted %: %',f,bad;
   exception when raise_exception then if sqlerrm<>'Проверьте список игр гостя' then raise;end if;end;
  end loop;
 end loop;
 g:=pg_temp.mk('{"name":"QA Games Edit"}');
 select revision into rev from private.crm_guests where id=g;
 perform pg_temp.as_owner();
 perform public.crm_guest_command(va,'update',g,rev,gen_random_uuid(),'{"boardGames":["Мафия","Uno"],"consoleGames":["FIFA"]}','QA');
 x:=public.crm_guest_detail(va,g)->'data';
 if x->'boardGames' is distinct from '["Мафия","Uno"]'::jsonb or x->'consoleGames' is distinct from '["FIFA"]'::jsonb then raise exception 'games saved: %',x;end if;
 -- Без права на подробности — как остальная анкета: ни в карточке, ни в списке.
 x:=private.crm_guest_projection((select g2 from private.crm_guests g2 where g2.id=g),va,false)->'data';
 if x?|array['boardGames','consoleGames'] or x->>'name' is distinct from 'QA Games Edit' then raise exception 'games without details: %',x;end if;
 -- Склейка карточек объединяет игры как списки.
 x:=private.crm_guest_merge_data('{"boardGames":["Uno"],"consoleGames":[]}','{"boardGames":["Мафия","Uno"],"consoleGames":["FIFA"]}');
 if x->'boardGames' is distinct from '["Uno","Мафия"]'::jsonb or x->'consoleGames' is distinct from '["FIFA"]'::jsonb then raise exception 'games merge data: %',x;end if;
 -- Не больше 50 после склейки — первые по порядку (иначе следующее сохранение анкеты не пройдёт проверку).
 x:=private.crm_guest_merge_data(jsonb_build_object('boardGames',(select jsonb_agg('К'||i order by i) from generate_series(1,30)i)),
  jsonb_build_object('boardGames',(select jsonb_agg('Д'||i order by i) from generate_series(1,30)i),'hobbies','["a"]'::jsonb));
 if x->'boardGames' is distinct from (select jsonb_agg(v order by o) from(select 'К'||i v,i o from generate_series(1,30)i union all select 'Д'||i,30+i from generate_series(1,20)i)q) then raise exception 'games merge cap: %',x->'boardGames';end if;
 perform private.crm_validate_guest_patch(jsonb_build_object('boardGames',x->'boardGames'),current_setting('test.a')::uuid,va);
 raise notice 'PASS: games validate';
end $$;

-- games: moved from notion (462): значения «Настольные игры» / «Игры PlayStation» всех страниц Notion гостя (fields и
-- fields дублей) — в boardGames / consoleGames: к уже записанным, по порядку страниц, без пустых и повторов; ревизия +1;
-- повтор ничего не меняет; истории нет, журнал — одна строка на аккаунт; в блоке «Из Notion» ключей нет.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;g uuid;other uuid;rev integer;n integer;x jsonb;audit_before integer;hist_before integer;begin
 g:=pg_temp.mk('{"name":"QA Games Notion","boardGames":["Мафия"]}');
 other:=pg_temp.mk('{"name":"QA Games None"}');
 perform pg_temp.origin(g,'qa-games-'||gen_random_uuid(),'2021-05-06T10:00:00Z',jsonb_build_object(
  'fields','{"Настольные игры":["Uno"," Мафия ","",null],"Игры PlayStation":"FIFA 23","Крепость":"Средний"}'::jsonb,
  'duplicates','[{"notionId":"x","fields":{"Настольные игры":["Имаджинариум","Uno"]}},{"notionId":"y","fields":null}]'::jsonb));
 perform pg_temp.origin(g,'qa-games-'||gen_random_uuid(),'2020-01-01T00:00:00Z','{"fields":{"Игры PlayStation":["Mortal Kombat"," "],"Настольные игры":null}}');
 perform pg_temp.origin(other,'qa-games-'||gen_random_uuid(),'2020-01-01T00:00:00Z','{"fields":{"Крепость":"Лёгкий"}}');
 select revision into rev from private.crm_guests where id=g;
 select count(*) into hist_before from private.crm_guest_history where account_id=a;
 select count(*) into audit_before from public.audit_logs where account_id=a and action_code='crm.guest.notion_games_moved';
 n:=private.crm_guest_notion_games_move();
 if n<1 then raise exception 'games moved count: %',n;end if;
 select local_data into x from private.crm_guests where id=g;
 if x->'boardGames' is distinct from '["Мафия","Uno","Имаджинариум"]'::jsonb or x->'consoleGames' is distinct from '["Mortal Kombat","FIFA 23"]'::jsonb then raise exception 'games moved: %',x;end if;
 if (select revision from private.crm_guests where id=g)<>rev+1 then raise exception 'games moved revision';end if;
 if (select local_data from private.crm_guests where id=other)?|array['boardGames','consoleGames'] then raise exception 'games moved to guest without games';end if;
 if (select count(*) from private.crm_guest_history where account_id=a)<>hist_before then raise exception 'games move wrote history';end if;
 if (select count(*) from public.audit_logs where account_id=a and action_code='crm.guest.notion_games_moved')<>audit_before+1
  or (select (details->>'guests')::integer from public.audit_logs where account_id=a and action_code='crm.guest.notion_games_moved' order by created_at desc,id limit 1)<1 then raise exception 'games move audit';end if;
 -- Повтор: значения уже в анкете — гостей, ревизий и журнала не прибавилось.
 if private.crm_guest_notion_games_move()<>0 or (select revision from private.crm_guests where id=g)<>rev+1 then raise exception 'games move not idempotent';end if;
 if (select count(*) from public.audit_logs where account_id=a and action_code='crm.guest.notion_games_moved')<>audit_before+1 then raise exception 'games move repeated audit';end if;
 -- Гость без заведения: строка журнала всё равно с заведением аккаунта (видна в журнале с фильтром).
 update private.crm_guests set venue_id=null where id=other;
 perform pg_temp.origin(other,'qa-games-'||gen_random_uuid(),'2020-01-02T00:00:00Z','{"fields":{"Настольные игры":"Дженга"}}');
 if private.crm_guest_notion_games_move()<>1 then raise exception 'games move no-venue guest';end if;
 -- Строки этой транзакции (created_at = now()): у всех заведение аккаунта.
 if (select count(*) from public.audit_logs where account_id=a and action_code='crm.guest.notion_games_moved' and created_at=now())<>2
  or exists(select 1 from public.audit_logs where account_id=a and action_code='crm.guest.notion_games_moved' and created_at=now()
   and(venue_id is null or entity_id is distinct from venue_id or venue_id not in(select id from public.venues where account_id=a))) then raise exception 'games move audit without venue';end if;
 perform pg_temp.as_owner();
 x:=public.crm_guest_detail(va,g);
 if x->'notionPrefs' is distinct from '{"Крепость":["Средний"]}'::jsonb then raise exception 'games still in notion prefs: %',x->'notionPrefs';end if;
 if x->'data'->'boardGames' is distinct from '["Мафия","Uno","Имаджинариум"]'::jsonb then raise exception 'games in detail: %',x->'data';end if;
 raise notice 'PASS: games moved from notion';
end $$;

-- games: option values (462): различные значения поля у живых гостей аккаунта, по алфавиту без учёта регистра;
-- архивные не попадают; неизвестное поле и нет права на подробности — отказ.
do $$
declare va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;g3 uuid;x jsonb;begin
 perform pg_temp.mk('{"name":"QA Options 1","boardGames":["qa-uno","QA-Мафия"]}');
 perform pg_temp.mk('{"name":"QA Options 2","boardGames":["QA-Activity","QA-Мафия"],"consoleGames":["QA-FIFA"]}');
 g3:=pg_temp.mk('{"name":"QA Options archived","boardGames":["QA-zzz-archived"]}');
 update private.crm_guests set archived_at=now() where id=g3;
 perform pg_temp.as_owner();
 x:=public.crm_guest_option_values(va,'boardGames');
 if jsonb_typeof(x)<>'array' or jsonb_array_length(x)>500 then raise exception 'option values shape: %',x;end if;
 if (select jsonb_agg(v order by o) from jsonb_array_elements_text(x) with ordinality t(v,o) where v like 'qa-%' or v like 'QA-%') is distinct from '["QA-Activity","QA-Мафия","qa-uno"]'::jsonb
  and (select jsonb_agg(v order by o) from jsonb_array_elements_text(x) with ordinality t(v,o) where v like 'qa-%' or v like 'QA-%') is distinct from '["QA-Activity","qa-uno","QA-Мафия"]'::jsonb
  then raise exception 'option values: %',x;end if;
 if x is distinct from (select jsonb_agg(v order by lower(v),v) from jsonb_array_elements_text(x)v) then raise exception 'option values order: %',x;end if;
 if (select count(*) from jsonb_array_elements_text(x)v)<>(select count(distinct v) from jsonb_array_elements_text(x)v) then raise exception 'option values repeat: %',x;end if;
 if not public.crm_guest_option_values(va,'consoleGames')?'QA-FIFA' or public.crm_guest_option_values(va,'consoleGames')?'qa-uno' then raise exception 'option values console';end if;
 begin perform public.crm_guest_option_values(va,'hobbies');raise exception 'option values unknown key';
 exception when raise_exception then if sqlerrm<>'Неизвестное поле анкеты' then raise;end if;end;
 begin perform public.crm_guest_option_values(vb,'boardGames');raise exception 'option values other venue';
 exception when raise_exception then if sqlerrm<>'Заведение изменилось или недоступно' then raise;end if;end;
 -- Не-владелец без права на подробности (снято выше).
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 begin perform public.crm_guest_option_values(va,'boardGames');raise exception 'option values without details';
 exception when raise_exception then if sqlerrm<>'Нет доступа к гостям' then raise;end if;end;
 if has_function_privilege('anon','public.crm_guest_option_values(uuid,text)','execute') or not has_function_privilege('authenticated','public.crm_guest_option_values(uuid,text)','execute') then raise exception 'option values privileges';end if;
 raise notice 'PASS: games option values';
end $$;

-- notion pref remove (462): значение (или вся строка) убирается из всех страниц Notion гостя (fields и дублей); строка —
-- значение — ключ уходит; история гостя без смены ревизии и одна строка журнала; повтор — removed 0 без записей;
-- игры и чужие ключи — отказ; без права на подробности — отказ.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;g uuid;rev integer;x jsonb;h private.crm_guest_history;l public.audit_logs;hist integer;aud integer;begin
 g:=pg_temp.mk('{"name":"QA Pref Remove"}');
 perform pg_temp.origin(g,'qa-prefrm-'||gen_random_uuid(),'2021-05-06T10:00:00Z',jsonb_build_object(
  'fields','{"Любит":["Ягоды"," Цитрус "],"Крепость":"Средний","Премиум":true,"Миксы":["Цитрус"],"Настольные игры":["Uno"],"Фрукты":[null],"Любимые зоны":[]}'::jsonb,
  'duplicates','[{"notionId":"x","fields":{"Любит":["Цитрус","Мята"],"Крепость":"Средний"}},{"notionId":"y"}]'::jsonb));
 perform pg_temp.origin(g,'qa-prefrm-'||gen_random_uuid(),'2022-01-01T00:00:00Z','{"fields":{"Любит":"Цитрус"}}');
 select revision into rev from private.crm_guests where id=g;
 perform pg_temp.as_owner();
 x:=public.crm_guest_notion_pref_remove(va,g,'Любит','Цитрус');
 if x is distinct from '{"removed":3}'::jsonb then raise exception 'pref remove value: %',x;end if;
 x:=public.crm_guest_detail(va,g)->'notionPrefs';
 if x is distinct from '{"Любит":["Ягоды","Мята"],"Крепость":["Средний"],"Премиум":["Да"],"Миксы":["Цитрус"]}'::jsonb then raise exception 'pref remove value prefs: %',x;end if;
 -- Строка, где было только это значение, ушла целиком.
 if exists(select 1 from private.crm_guest_origins where guest_id=g and data->'fields'?'Любит' and data->'fields'->'Любит'='"Цитрус"'::jsonb) then raise exception 'pref remove string key left';end if;
 if (select revision from private.crm_guests where id=g)<>rev then raise exception 'pref remove changed revision';end if;
 select * into h from private.crm_guest_history where guest_id=g order by id desc limit 1;
 if h.action is distinct from 'notion_pref_removed' or h.reason is distinct from 'Любит: Цитрус' or h.revision<>rev or h.actor_id is distinct from current_setting('test.u')::uuid then raise exception 'pref remove history: %',to_jsonb(h);end if;
 select * into l from public.audit_logs where action_code='crm.guest.notion_pref_removed' and entity_id=g order by created_at desc limit 1;
 if not found or l.entity_type<>'guest' or l.venue_id<>va or l.details is distinct from '{"name":"QA Pref Remove","key":"Любит","value":"Цитрус"}'::jsonb then raise exception 'pref remove audit: %',to_jsonb(l);end if;
 -- Повтор: ничего не нашлось — без истории и журнала.
 select count(*) into hist from private.crm_guest_history where guest_id=g;
 select count(*) into aud from public.audit_logs where action_code='crm.guest.notion_pref_removed' and entity_id=g;
 if public.crm_guest_notion_pref_remove(va,g,'Любит','Цитрус') is distinct from '{"removed":0}'::jsonb then raise exception 'pref remove repeat';end if;
 if (select count(*) from private.crm_guest_history where guest_id=g)<>hist or (select count(*) from public.audit_logs where action_code='crm.guest.notion_pref_removed' and entity_id=g)<>aud then raise exception 'pref remove repeat wrote';end if;
 -- Значения нет в списке без значений ([null], []) — ничего не удалено, ключи на месте, записей нет.
 if public.crm_guest_notion_pref_remove(va,g,'Фрукты','Яблоко') is distinct from '{"removed":0}'::jsonb
  or public.crm_guest_notion_pref_remove(va,g,'Любимые зоны','Веранда') is distinct from '{"removed":0}'::jsonb then raise exception 'pref remove absent value counted';end if;
 if not exists(select 1 from private.crm_guest_origins where guest_id=g and data->'fields'?&array['Фрукты','Любимые зоны']) then raise exception 'pref remove absent value dropped key';end if;
 if (select count(*) from private.crm_guest_history where guest_id=g)<>hist then raise exception 'pref remove absent value wrote history';end if;
 -- Вся строка: ключ уходит со всех страниц.
 if public.crm_guest_notion_pref_remove(va,g,'Крепость',null) is distinct from '{"removed":2}'::jsonb then raise exception 'pref remove row';end if;
 select * into h from private.crm_guest_history where guest_id=g order by id desc limit 1;
 if h.reason is distinct from 'Крепость' then raise exception 'pref remove row reason: %',h.reason;end if;
 if (select details from public.audit_logs where action_code='crm.guest.notion_pref_removed' and entity_id=g and details->>'key'='Крепость')->'value'<>'null'::jsonb then raise exception 'pref remove row audit';end if;
 -- Галочка «Да».
 if public.crm_guest_notion_pref_remove(va,g,'Премиум','Да') is distinct from '{"removed":1}'::jsonb then raise exception 'pref remove flag';end if;
 x:=public.crm_guest_detail(va,g)->'notionPrefs';
 if x is distinct from '{"Любит":["Ягоды","Мята"],"Миксы":["Цитрус"]}'::jsonb then raise exception 'pref remove result: %',x;end if;
 -- Сами страницы целы: игры и прочие свойства на месте.
 if not exists(select 1 from private.crm_guest_origins where guest_id=g and data->'fields'->'Настольные игры'='["Uno"]'::jsonb) then raise exception 'pref remove touched other keys';end if;
 begin perform public.crm_guest_notion_pref_remove(va,g,'Настольные игры','Uno');raise exception 'pref remove games accepted';
 exception when raise_exception then if sqlerrm<>'Неизвестная отметка Notion' then raise;end if;end;
 begin perform public.crm_guest_notion_pref_remove(va,g,'Зона',null);raise exception 'pref remove unknown accepted';
 exception when raise_exception then if sqlerrm<>'Неизвестная отметка Notion' then raise;end if;end;
 begin perform public.crm_guest_notion_pref_remove(va,g,'Любит','  ');raise exception 'pref remove blank accepted';
 exception when raise_exception then if sqlerrm<>'Укажите значение отметки Notion' then raise;end if;end;
 begin perform public.crm_guest_notion_pref_remove(va,gen_random_uuid(),'Любит',null);raise exception 'pref remove unknown guest';
 exception when raise_exception then if sqlerrm<>'Гость недоступен' then raise;end if;end;
 -- Не-владелец без права на подробности (снято выше) — отказ, страницы не тронуты.
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 begin perform public.crm_guest_notion_pref_remove(va,g,'Любит','Ягоды');raise exception 'pref remove without details';
 exception when raise_exception then if sqlerrm<>'Нет доступа к гостям' then raise;end if;end;
 perform pg_temp.as_owner();
 if not public.crm_guest_detail(va,g)->'notionPrefs'->'Любит'?'Ягоды' then raise exception 'refused pref remove changed data';end if;
 if has_function_privilege('anon','public.crm_guest_notion_pref_remove(uuid,uuid,text,text)','execute') or not has_function_privilege('authenticated','public.crm_guest_notion_pref_remove(uuid,uuid,text,text)','execute') then raise exception 'pref remove privileges';end if;
 raise notice 'PASS: notion pref remove';
end $$;

-- merge core without pairs (462): разбора дублей и переноса из Notion больше нет; слияние работает без них.
do $$
declare va uuid:=current_setting('test.va')::uuid;k uuid;d uuid;g private.crm_guests;f text;begin
 if to_regclass('private.crm_guest_dup_reviews') is not null then raise exception 'dup reviews table left';end if;
 foreach f in array array['public.crm_guest_dup_list(uuid)','public.crm_guest_dup_count(uuid)','public.crm_guest_dup_decide(uuid,uuid,text,uuid,uuid,uuid)',
   'private.crm_guest_dup_seed_phones()','private.crm_guest_dup_seed_account(uuid)','public.crm_guest_import_notion(uuid,uuid,jsonb,jsonb,jsonb)',
   'public.crm_guest_import_snapshot(uuid)','private.crm_iso_ts(text)'] loop
  if to_regprocedure(f) is not null then raise exception '% left',f;end if;
 end loop;
 if has_function_privilege('anon','private.crm_guest_notion_games_move()','execute') or has_function_privilege('authenticated','private.crm_guest_notion_games_move()','execute') or has_function_privilege('service_role','private.crm_guest_notion_games_move()','execute') then raise exception 'games move open';end if;
 -- Подсказки зовут проверку доступа (volatile) — сами не stable.
 if (select provolatile from pg_proc where oid=to_regprocedure('public.crm_guest_option_values(uuid,text)'))<>'v' then raise exception 'option values volatility';end if;
 k:=pg_temp.mk('{"name":"QA NoPairs keep","boardGames":["Uno"]}');d:=pg_temp.mk('{"name":"QA NoPairs drop","boardGames":["Мафия"],"consoleGames":["FIFA"]}');
 perform pg_temp.as_owner();
 perform public.crm_guest_merge(va,k,d,gen_random_uuid());
 select * into g from private.crm_guests where id=d;
 if g.archived_at is null or g.merged_into is distinct from k then raise exception 'merge without pairs: %',to_jsonb(g);end if;
 select * into g from private.crm_guests where id=k;
 if g.local_data->'boardGames' is distinct from '["Uno","Мафия"]'::jsonb or g.local_data->'consoleGames' is distinct from '["FIFA"]'::jsonb then raise exception 'merge games: %',g.local_data;end if;
 raise notice 'PASS: merge core without pairs';
end $$;

-- phone matches (465): живой гость без ключа телефона, чей номер — ключ другого живого гостя.
-- Пары считаются на лету; «Разные люди» убирает пару; после слияния пара пропадает;
-- номер больше чем у 10 живых гостей — заглушка, пар нет; не владелец — отказ.
create function pg_temp.has_pair(x jsonb,ka uuid,kb uuid) returns boolean language sql as $f$
 select exists(select 1 from jsonb_array_elements(x->'rows')r where (r->'a'->>'id')::uuid=ka and (r->'b'->>'id')::uuid=kb)
$f$;
do $$
declare va uuid:=current_setting('test.va')::uuid;a1 uuid;b1 uuid;a2 uuid;b2 uuid;a3 uuid;b3 uuid;crowd uuid;edge uuid;x jsonb;side jsonb;n0 integer;n integer;aud integer;i integer;f text;begin
 perform pg_temp.as_owner();
 n0:=public.crm_guest_phone_match_count(va);
 -- Пара: у a1 ключ, у b1 тот же номер в контактах, ключа нет (как после синхронизации Quick Resto).
 a1:=pg_temp.mk('{"name":"QA PM Анна","contacts":"+7 916 555-00-01"}','9165550001');
 b1:=pg_temp.mk('{"name":"QA PM Анна Q","contacts":"89165550001"}');
 -- Вторая пара, для слияния.
 a2:=pg_temp.mk('{"name":"QA PM Борис","contacts":"+7 916 555-00-02"}','9165550002');
 b2:=pg_temp.mk('{"name":"QA PM Борис Q","contacts":"8 916 555 00 02"}');
 -- Гость без ключа и без совпадения (номера нет ни у кого) и гость без телефона — пар не дают.
 perform pg_temp.mk('{"name":"QA PM одиночка","contacts":"+7 916 555-00-09"}');
 perform pg_temp.mk('{"name":"QA PM без телефона"}');
 -- Заглушка: номер у 11 живых гостей (1 с ключом + 10 без) — пар нет.
 crowd:=pg_temp.mk('{"name":"QA PM заглушка","contacts":"+7 900 000-00-00"}','9000000000');
 for i in 1..10 loop perform pg_temp.mk(jsonb_build_object('name','QA PM заглушка '||i,'contacts','+79000000000'));end loop;
 -- Граница: ровно 10 живых гостей с номером (1 + 9) — пары есть.
 edge:=pg_temp.mk('{"name":"QA PM десять","contacts":"+7 900 000-00-10"}','9000000010');
 for i in 1..9 loop perform pg_temp.mk(jsonb_build_object('name','QA PM десять '||i,'contacts','+79000000010'));end loop;
 x:=public.crm_guest_phone_matches(va);
 n:=public.crm_guest_phone_match_count(va);
 if n<>n0+11 or (x->>'open')::integer<>n then raise exception 'phone matches count: % (было %, open %)',n,n0,x->>'open';end if;
 if not pg_temp.has_pair(x,a1,b1) or not pg_temp.has_pair(x,a2,b2) then raise exception 'phone matches pairs: %',x;end if;
 if exists(select 1 from jsonb_array_elements(x->'rows')r where (r->'a'->>'id')::uuid=crowd) then raise exception 'crowded number gave pairs';end if;
 if (select count(*) from jsonb_array_elements(x->'rows')r where (r->'a'->>'id')::uuid=edge)<>9 then raise exception 'ten guests on a number gave no pairs';end if;
 -- Сторона пары: проекция карточки с подробностями и число визитов.
 select e into side from jsonb_array_elements(x->'rows')e where (e->'a'->>'id')::uuid=a1;
 if side->'a'->'data'->>'contacts' is distinct from '+7 916 555-00-01' or side->'b'->>'visits' is distinct from '0' or side->'a'->>'since' is null then raise exception 'phone match side: %',side;end if;

 -- «Разные люди»: пара хранится по порядку id, больше не показывается, журнал — одна строка; повтор безопасен.
 select count(*) into aud from public.audit_logs where action_code='crm.guest.dup_kept' and entity_id=a1;
 if public.crm_guest_not_duplicate(va,a1,b1) is distinct from '{"changed":true}'::jsonb then raise exception 'not duplicate result';end if;
 if not exists(select 1 from private.crm_guest_not_duplicates where guest_a=least(a1,b1) and guest_b=greatest(a1,b1)) then raise exception 'not duplicate stored';end if;
 if pg_temp.has_pair(public.crm_guest_phone_matches(va),a1,b1) or public.crm_guest_phone_match_count(va)<>n-1 then raise exception 'not duplicate pair still shown';end if;
 if public.crm_guest_not_duplicate(va,b1,a1) is distinct from '{"changed":false}'::jsonb then raise exception 'not duplicate repeat';end if;
 if (select count(*) from public.audit_logs where action_code='crm.guest.dup_kept' and entity_id=a1)<>aud+1 then raise exception 'not duplicate audit';end if;
 if (select details from public.audit_logs where action_code='crm.guest.dup_kept' and entity_id=a1 order by created_at desc limit 1)
  is distinct from jsonb_build_object('name','QA PM Анна','otherId',b1,'otherName','QA PM Анна Q') then raise exception 'not duplicate audit details';end if;
 begin perform public.crm_guest_not_duplicate(va,a1,a1);raise exception 'self pair accepted';exception when raise_exception then if sqlerrm<>'Выберите пару гостей' then raise;end if;end;
 begin perform public.crm_guest_not_duplicate(va,a1,gen_random_uuid());raise exception 'unknown guest accepted';exception when raise_exception then if sqlerrm<>'Гость недоступен' then raise;end if;end;
 -- Только текущая пара: два живых гостя без совпадения телефона и пара по номеру-заглушке — отказ, ничего не записано.
 begin perform public.crm_guest_not_duplicate(va,a1,a2);raise exception 'not a pair accepted';exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;
 begin perform public.crm_guest_not_duplicate(va,crowd,(select id from private.crm_guests where local_data->>'name'='QA PM заглушка 1'));raise exception 'crowded pair accepted';exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;
 if exists(select 1 from private.crm_guest_not_duplicates where least(a1,a2) in(guest_a,guest_b) and greatest(a1,a2) in(guest_a,guest_b)) then raise exception 'not a pair stored';end if;

 -- Слияние: «Оставить справа» — гость без ключа остаётся и получает номер; пара пропадает.
 perform public.crm_guest_merge(va,b2,a2,gen_random_uuid());
 if pg_temp.has_pair(public.crm_guest_phone_matches(va),a2,b2) or public.crm_guest_phone_match_count(va)<>n-2 then raise exception 'merged pair still shown';end if;
 if (select phone_key from private.crm_guests where id=b2) is distinct from '9165550002' then raise exception 'kept guest has no phone key after merge';end if;
 -- Пара со вторым в архиве — «Разные люди» отказывает: пара изменилась.
 begin perform public.crm_guest_not_duplicate(va,a2,b2);raise exception 'stale pair accepted';exception when raise_exception then if sqlerrm<>'Пара изменилась — обновите список' then raise;end if;end;

 -- Не владелец со всеми правами на гостей (подробности, снятые выше, возвращаем) — отказ.
 update public.role_permissions set granted=true where role_id=(select id from public.roles where code='qa_guest_manager' and venue_id=va) and permission_id=(select id from public.permissions where code='crm.view_guest_details');
 perform set_config('request.jwt.claim.sub',current_setting('test.m'),true);perform set_config('app.ctx_ready','0',true);
 begin perform public.crm_guest_phone_matches(va);raise exception 'matches by non-owner';exception when raise_exception then if sqlerrm<>'Совпадения телефона разбирает только владелец аккаунта' then raise;end if;end;
 begin perform public.crm_guest_phone_match_count(va);raise exception 'count by non-owner';exception when raise_exception then if sqlerrm<>'Совпадения телефона разбирает только владелец аккаунта' then raise;end if;end;
 a3:=pg_temp.mk('{"name":"QA PM Вера","contacts":"+7 916 555-00-03"}','9165550003');
 b3:=pg_temp.mk('{"name":"QA PM Вера Q","contacts":"+79165550003"}');
 begin perform public.crm_guest_not_duplicate(va,a3,b3);raise exception 'not duplicate by non-owner';exception when raise_exception then if sqlerrm<>'Совпадения телефона разбирает только владелец аккаунта' then raise;end if;end;
 perform pg_temp.as_owner();
 if not pg_temp.has_pair(public.crm_guest_phone_matches(va),a3,b3) then raise exception 'refused not duplicate stored';end if;

 -- Права: публичные функции — только authenticated; внутренние и таблица закрыты.
 foreach f in array array['public.crm_guest_phone_matches(uuid)','public.crm_guest_phone_match_count(uuid)','public.crm_guest_not_duplicate(uuid,uuid,uuid)'] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then raise exception 'phone matches privileges: %',f;end if;
 end loop;
 if has_function_privilege('anon','private.crm_guest_phone_pairs(uuid)','execute') or has_function_privilege('authenticated','private.crm_guest_phone_pairs(uuid)','execute') or has_function_privilege('service_role','private.crm_guest_phone_pairs(uuid)','execute') then raise exception 'phone pairs open';end if;
 if has_table_privilege('anon','private.crm_guest_not_duplicates','select') or has_table_privilege('authenticated','private.crm_guest_not_duplicates','select') or has_table_privilege('service_role','private.crm_guest_not_duplicates','select') then raise exception 'not duplicates table open';end if;
 raise notice 'PASS: phone matches';
end $$;
-- Пары без записанного номера и карты Quick Resto (523): номер не записан ни у кого —
-- пары из каждых двоих гостей без ключа (слева — созданный раньше); у стороны — карта
-- заведения, у пары — bothCards (условие отказа объединения), такие пары первыми и не больше
-- 50 на странице; объединение двух карт по-прежнему отклоняется.
create function pg_temp.pair(ka uuid,kb uuid) returns boolean language sql as $f$
 select exists(select 1 from private.crm_guest_phone_pairs(current_setting('test.a')::uuid)p where p.guest_a=ka and p.guest_b=kb)
$f$;
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;
 o1 uuid;o2 uuid;o3 uuid;h uuid;p1 uuid;d2 uuid;k1 uuid;k2 uuid;c1 uuid;c2 uuid;x jsonb;r jsonb;n0 integer;b0 integer;i integer;begin
 perform pg_temp.as_owner();
 -- Рабочая дата заведения: Москва, день с 9 утра.
 insert into public.sales_settings(venue_id,account_id,timezone,day_start_hour)values(va,a,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 x:=public.crm_guest_phone_matches(va);n0:=(x->>'open')::integer;b0:=(x->>'bothCards')::integer;
 -- Три гостя без ключа с одним номером, владельца номера нет: три пары, слева — созданный раньше.
 o1:=pg_temp.mk('{"name":"QA OR Гена","contacts":"+7 916 555-00-71"}');
 update private.crm_guests set created_at=now()-interval '1 day' where id=o1;
 o2:=pg_temp.mk('{"name":"QA OR Гена 2","contacts":"89165550071"}');
 o3:=pg_temp.mk('{"name":"QA OR Гена 3","contacts":"+79165550071"}');
 -- В одной транзакции now() одинаков: o3 позже o2 по времени создания.
 update private.crm_guests set created_at=now()+interval '1 minute' where id=o3;
 -- Владелец номера в архиве: пара тоже из гостей без ключа.
 h:=pg_temp.mk('{"name":"QA OR архив","contacts":"+7 916 555-00-72"}','9165550072');
 update private.crm_guests set archived_at=now(),phone_key=null where id=h;
 p1:=pg_temp.mk('{"name":"QA OR Дина","contacts":"+7 916 555-00-72"}');
 update private.crm_guests set created_at=now()-interval '1 day' where id=p1;
 d2:=pg_temp.mk('{"name":"QA OR Дина 2","contacts":"8 916 555 00 72"}');
 x:=public.crm_guest_phone_matches(va);
 if (x->>'open')::integer<>n0+4 or public.crm_guest_phone_match_count(va)<>n0+4 then raise exception 'orphan pairs count: %',x->>'open';end if;
 if not pg_temp.pair(o1,o2) or not pg_temp.pair(o1,o3) or not pg_temp.pair(o2,o3) or pg_temp.pair(o2,o1) or pg_temp.pair(o3,o2) then raise exception 'orphan pairs';end if;
 if not pg_temp.pair(p1,d2) or exists(select 1 from private.crm_guest_phone_pairs(a)p where h in(p.guest_a,p.guest_b)) then raise exception 'orphan pair after archived owner';end if;
 if (x->>'bothCards')::integer<>b0 then raise exception 'both cards without cards';end if;
 -- Карты Quick Resto у o1 и o2: пара первая, bothCards, данные карты; у o3 карта пропала из Quick Resto — её нет.
 -- Последний чек 06.06.2022 в 06:30 по Москве — до начала дня, рабочая дата 05.06.
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,o1,990071),(a,va,o2,990072);
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,missing)values(a,va,o3,990073,true);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,turnover,last_check_at)values(a,va,990071,2,8330,'2022-06-06 03:30:00+00');
 x:=public.crm_guest_phone_matches(va);
 r:=x->'rows'->0;
 if (r->>'bothCards')::boolean is not true or (r->'a'->>'id')::uuid<>o1 then raise exception 'both cards pair not first: %',r;end if;
 select e into r from jsonb_array_elements(x->'rows')e where (e->'a'->>'id')::uuid=o1 and (e->'b'->>'id')::uuid=o2;
 if r->'a'->'qrCard' is distinct from '{"qrId":990071,"checks":2,"turnover":8330,"lastCheckAt":"2022-06-05"}'::jsonb then raise exception 'qr card: %',r->'a'->'qrCard';end if;
 if r->'b'->'qrCard' is distinct from '{"qrId":990072,"checks":0,"turnover":0,"lastCheckAt":null}'::jsonb then raise exception 'qr card without stats: %',r->'b'->'qrCard';end if;
 -- Вторая связь o1 в том же заведении с большим оборотом — карта стороны она.
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,o1,990074);
 insert into private.crm_guest_qr_stats(account_id,venue_id,qr_id,checks,turnover,last_check_at)values(a,va,990074,1,9000,'2022-07-01 12:00:00+00');
 if private.crm_guest_qr_card(va,o1) is distinct from '{"qrId":990074,"checks":1,"turnover":9000,"lastCheckAt":"2022-07-01"}'::jsonb then raise exception 'qr card of two links: %',private.crm_guest_qr_card(va,o1);end if;
 -- Пропавшая карта не показывается, но объединить нельзя и с ней (как в crm_guest_merge_core): o1–o3 и o2–o3.
 x:=public.crm_guest_phone_matches(va);
 if (x->>'bothCards')::integer<>b0+3 then raise exception 'both cards count with missing card: %',x->>'bothCards';end if;
 select e into r from jsonb_array_elements(x->'rows')e where (e->'a'->>'id')::uuid=o1 and (e->'b'->>'id')::uuid=o3;
 if (r->>'bothCards')::boolean is not true or r->'b'->'qrCard'<>'null'::jsonb then raise exception 'missing card pair: %',r;end if;
 begin perform public.crm_guest_merge(va,o1,o3,gen_random_uuid());raise exception 'merged with missing card';
 exception when raise_exception then if sqlerrm<>'У обоих гостей есть карта Quick Resto в одном заведении — объединить нельзя' then raise;end if;end;
 -- Объединить две карты нельзя; «Разные люди» по такой паре работает и не прячет остальные пары номера.
 begin perform public.crm_guest_merge(va,o1,o2,gen_random_uuid());raise exception 'merged two cards';
 exception when raise_exception then if sqlerrm<>'У обоих гостей есть карта Quick Resto в одном заведении — объединить нельзя' then raise;end if;end;
 if public.crm_guest_not_duplicate(va,o1,o2) is distinct from '{"changed":true}'::jsonb then raise exception 'orphan not duplicate';end if;
 if public.crm_guest_not_duplicate(va,o1,o3) is distinct from '{"changed":true}'::jsonb then raise exception 'orphan not duplicate 2';end if;
 x:=public.crm_guest_phone_matches(va);
 if pg_temp.pair(o1,o2) or pg_temp.pair(o1,o3) or not pg_temp.pair(o2,o3) or (x->>'bothCards')::integer<>b0+1 then raise exception 'orphan not duplicate: %',x->>'bothCards';end if;
 -- Пара с владельцем номера тоже бывает с двумя картами.
 k1:=pg_temp.mk('{"name":"QA OR Кира","contacts":"+7 916 555-00-76"}','9165550076');
 k2:=pg_temp.mk('{"name":"QA OR Кира Q","contacts":"+79165550076"}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,k1,990076),(a,va,k2,990077);
 -- Карты обоих в другом заведении: объединить нельзя, на экране этого заведения карт не видно.
 c1:=pg_temp.mk('{"name":"QA OR Сева","contacts":"+7 916 555-00-78"}','9165550078');
 c2:=pg_temp.mk('{"name":"QA OR Сева Q","contacts":"+79165550078"}');
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,vb,c1,990078),(a,vb,c2,990079);
 x:=public.crm_guest_phone_matches(va);
 select e into r from jsonb_array_elements(x->'rows')e where (e->'a'->>'id')::uuid=k1 and (e->'b'->>'id')::uuid=k2;
 if (r->>'bothCards')::boolean is not true or r->'a'->'qrCard'->>'qrId'<>'990076' or r->'b'->'qrCard'->>'qrId'<>'990077' then raise exception 'keyed both cards: %',r;end if;
 select e into r from jsonb_array_elements(x->'rows')e where (e->'a'->>'id')::uuid=c1 and (e->'b'->>'id')::uuid=c2;
 if (r->>'bothCards')::boolean is not true or r->'a'->'qrCard'<>'null'::jsonb or r->'b'->'qrCard'<>'null'::jsonb then raise exception 'other venue both cards: %',r;end if;
 begin perform public.crm_guest_merge(va,c1,c2,gen_random_uuid());raise exception 'merged cards of other venue';
 exception when raise_exception then if sqlerrm<>'У обоих гостей есть карта Quick Resto в одном заведении — объединить нельзя' then raise;end if;end;
 if (x->>'bothCards')::integer<>b0+3 then raise exception 'both cards count: %',x->>'bothCards';end if;
 -- Предел заглушки без владельца номера: ровно 10 гостей без ключа — все 45 пар, 11 — ни одной.
 for i in 1..10 loop perform pg_temp.mk(jsonb_build_object('name','QA OR десять '||i,'contacts','+79165550081'));end loop;
 for i in 1..11 loop perform pg_temp.mk(jsonb_build_object('name','QA OR одиннадцать '||i,'contacts','+79165550082'));end loop;
 if (select count(*) from private.crm_guest_phone_pairs(a)p join private.crm_guests g on g.id=p.guest_a where g.local_data->>'name' like 'QA OR десять %')<>45 then raise exception 'ten keyless guests: not 45 pairs';end if;
 if exists(select 1 from private.crm_guest_phone_pairs(a)p join private.crm_guests g on g.id=p.guest_a where g.local_data->>'name' like 'QA OR одиннадцать %') then raise exception 'eleven keyless guests gave pairs';end if;
 -- Пар с двумя картами на странице не больше 50, остальные места — парам, которые можно решить.
 x:=public.crm_guest_phone_matches(va);b0:=(x->>'bothCards')::integer;
 for i in 1..55 loop
  k1:=pg_temp.mk(jsonb_build_object('name','QA OR пачка '||i,'contacts','+7916556'||lpad(i::text,4,'0')),'916556'||lpad(i::text,4,'0'));
  k2:=pg_temp.mk(jsonb_build_object('name','QA OR пачка Q '||i,'contacts','8916556'||lpad(i::text,4,'0')));
  insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,va,k1,991000+2*i),(a,va,k2,991001+2*i);
 end loop;
 x:=public.crm_guest_phone_matches(va);
 if (x->>'bothCards')::integer<>b0+55 then raise exception 'both cards total: %',x->>'bothCards';end if;
 if (select count(*) from jsonb_array_elements(x->'rows')e where (e->>'bothCards')::boolean)<>50 then raise exception 'both cards on page not capped';end if;
 if (select count(*) from jsonb_array_elements(x->'rows')e where not (e->>'bothCards')::boolean)<>least(200-50,(x->>'open')::integer-(x->>'bothCards')::integer) then raise exception 'mergeable pairs squeezed out';end if;
 if exists(select 1 from(select (e->>'bothCards')::boolean b,o from jsonb_array_elements(x->'rows')with ordinality t(e,o))q
  where not b and o<(select max(o) from jsonb_array_elements(x->'rows')with ordinality t2(e2,o) where (e2->>'bothCards')::boolean)) then raise exception 'both cards pairs not first';end if;
 if has_function_privilege('authenticated','private.crm_guest_qr_card(uuid,uuid)','execute') or has_function_privilege('anon','private.crm_guest_qr_card(uuid,uuid)','execute') then raise exception 'qr card open';end if;
 raise notice 'PASS: phone pairs without owner and QR cards';
end $$;
rollback;
