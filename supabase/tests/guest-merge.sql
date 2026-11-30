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
 insert into private.crm_guest_events(account_id,venue_id,event_key,kind,guest_id,payload)values(a,va,'qa-merge-'||d,'birthday',d,'{}')returning id into ev;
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

-- Источники: Glide перенесён из legacy_id; таблица и внутренние функции закрыты, команда — для authenticated.
do $$
declare f text;begin
 if exists(select 1 from private.crm_guests g where g.legacy_id is not null and not exists(select 1 from private.crm_guest_origins o where o.account_id=g.account_id and o.guest_id=g.id and o.source='glide' and o.external_id=g.legacy_id)) then raise exception 'glide origins not backfilled';end if;
 if has_table_privilege('authenticated','private.crm_guest_origins','select') or has_table_privilege('anon','private.crm_guest_origins','select') or has_table_privilege('service_role','private.crm_guest_origins','select') then raise exception 'origins open';end if;
 if has_function_privilege('anon','public.crm_guest_merge(uuid,uuid,uuid,uuid)','execute') or not has_function_privilege('authenticated','public.crm_guest_merge(uuid,uuid,uuid,uuid)','execute') then raise exception 'crm_guest_merge privileges';end if;
 foreach f in array array['private.crm_guest_merge_data(jsonb,jsonb)','private.crm_guest_merge_core(uuid,uuid,uuid,uuid,uuid,text)'] loop
  if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute') or has_function_privilege('service_role',f,'execute') then raise exception '% open',f;end if;
 end loop;
 raise notice 'PASS: origins and privileges';
end $$;
rollback;
