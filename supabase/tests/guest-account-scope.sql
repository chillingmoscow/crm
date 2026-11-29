-- Account-level guests (migration 431). Every fixture rolls back; no provider calls.
begin;
-- Publishing runs in parts (crm_guest_publish + crm_guest_publish_next); the helper drives it to the end.
create function pg_temp.publish_all(j uuid,lease uuid,facts jsonb,provider text,groups jsonb) returns jsonb language plpgsql as $f$
declare outcome jsonb;begin
 outcome:=public.crm_guest_publish(j,lease,facts,provider,groups,groups);
 while not (outcome->>'done')::boolean loop outcome:=public.crm_guest_publish_next(j,lease);end loop;
 return outcome;
end $f$;
-- Phone keys: every vector of src/lib/hall/phone.test.mts against the SQL mirror.
do $$
declare t text;begin
 -- 1. phoneKey normalizes
 if private.crm_phone_key('8 916 482-42-18') is distinct from '9164824218' then raise exception 'phone_key: 8 916 482-42-18';end if;
 if private.crm_phone_key('+7 (916) 4824218') is distinct from '9164824218' then raise exception 'phone_key: +7 (916) 4824218';end if;
 if private.crm_phone_key('79164824218') is distinct from '9164824218' then raise exception 'phone_key: 79164824218';end if;
 -- 2. phoneKey rejects non-phones
 if private.crm_phone_key('@igor') is not null or private.crm_phone_key('12345') is not null or private.crm_phone_key(null) is not null then raise exception 'phone_key accepted non-phone';end if;
 -- 3. phoneKey rejects over-long
 if private.crm_phone_key('891648242181234') is not null then raise exception 'phone_key accepted over-long';end if;
 -- 4. phoneKey rejects foreign
 if private.crm_phone_key('+44 20 7946 0958') is not null then raise exception 'phone_key accepted foreign';end if;
 -- 5. firstPhoneKey picks first valid
 if private.crm_first_phone_key('Игорь 8 916 482-42-18, жена +7 903 255 55 01') is distinct from '9164824218' then raise exception 'first: picks first valid';end if;
 -- 6. firstPhoneKey none
 if private.crm_first_phone_key('@igor, без телефона') is not null or private.crm_first_phone_key(null) is not null then raise exception 'first: none';end if;
 -- 7. firstPhoneKey splits space-joined groups
 if private.crm_first_phone_key('8 916 482-42-18 8 903 255 55 01') is distinct from '9164824218' then raise exception 'first: two joined numbers';end if;
 if private.crm_first_phone_key('8 916 482-42-18 2 гостя') is distinct from '9164824218' then raise exception 'first: trailing count';end if;
 if private.crm_first_phone_key('стол 5 8 916 482-42-18') is distinct from '9164824218' then raise exception 'first: leading table';end if;
 if private.crm_first_phone_key('891648242181234') is not null then raise exception 'first: over-long';end if;
 -- 8. firstPhoneKey does not build keys from dates, times, amounts
 foreach t in array array['чек 4 850 ₽ 12 03 2026 18 30','12 03 2026 18 30','брони 12 03 2026 1830','15 03 2026 19 00 6 чел','1 2 3 4 5 6 7 8 9 0','12 3456 7890','стол 12 15 человек 2025'] loop
  if private.crm_first_phone_key(t) is not null then raise exception 'first: key from non-phone %',t;end if;
 end loop;
 -- 9. firstPhoneKey accepts a standalone number among other numbers
 if private.crm_first_phone_key('89164824218 (основной) 2 9031234567') is distinct from '9164824218' then raise exception 'first: standalone among numbers';end if;
 if private.crm_first_phone_key('+7 (916) 482-42-18') is distinct from '9164824218' then raise exception 'first: +7 (916) 482-42-18';end if;
 if private.crm_first_phone_key('916 482 42 18') is distinct from '9164824218' then raise exception 'first: 916 482 42 18';end if;
 if private.crm_first_phone_key('+7(916)482-42-18') is distinct from '9164824218' then raise exception 'first: +7(916)482-42-18';end if;
 -- 10. prefix plus solid mobile
 if private.crm_first_phone_key('+7 9164824218') is distinct from '9164824218' or private.crm_first_phone_key('8 9164824218') is distinct from '9164824218' then raise exception 'first: prefix plus solid';end if;
 -- 11. firstPhoneKey rejects bare 10-digit runs with non-RU first digit
 if private.crm_first_phone_key('чек 1203202618') is not null or private.crm_first_phone_key('заказ 0320261830') is not null then raise exception 'first: bare non-RU run';end if;
 if private.crm_first_phone_key('2 9164824218') is distinct from '9164824218' then raise exception 'first: 2 9164824218';end if;
 if private.crm_first_phone_key('Москва 8 495 123-45-67') is distinct from '4951234567' then raise exception 'first: Москва 8 495';end if;
 -- 12. prefix plus city code group
 if private.crm_first_phone_key('8 495 123-45-67') is distinct from '4951234567' or private.crm_first_phone_key('8 (812) 555-12-34') is distinct from '8125551234' then raise exception 'first: prefix plus city code';end if;
 -- 13. grouped joins need a real layout and prefix for landlines
 foreach t in array array['912 3 4 5 6 7 8','495 123 45 67','Москва 495 123-45-67'] loop
  if private.crm_first_phone_key(t) is not null then raise exception 'first: grouped join without layout/prefix %',t;end if;
 end loop;
 if private.crm_first_phone_key('8 495 123 45 67') is distinct from '4951234567' then raise exception 'first: 8 495 123 45 67';end if;
 if private.crm_first_phone_key('916 482 4218') is distinct from '9164824218' or private.crm_first_phone_key('916 4824218') is distinct from '9164824218' then raise exception 'first: mobile 3+3+4 / 3+7';end if;
 -- JS \s covers no-break space; the SQL mirror must too.
 if private.crm_first_phone_key('8'||chr(160)||'916'||chr(160)||'482-42-18') is distinct from '9164824218' then raise exception 'first: no-break space';end if;
 raise notice 'PASS: phone keys mirror src/lib/hall/phone.ts';
end $$;

-- Fixtures: venue A (seed), venue B in the same account, foreign account C.
do $$
declare u uuid;a uuid;va uuid;vb uuid;other uuid;ac uuid;vc uuid;rc uuid;rh uuid;h uuid;n uuid;rn uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA second venue')returning id into vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u,vb,'00000000-0000-0000-0000-000000000001','active');
 insert into public.sales_settings(account_id,venue_id)values(a,va)on conflict(venue_id)do nothing;
 insert into public.integration_connections(account_id,provider,login,password_encrypted,password_iv,password_tag,status,created_by)
  select a,'quickresto','qa-guest-scope','x','x','x','active',u where not exists(select 1 from public.integration_connections where account_id=a and provider='quickresto' and status='active');
 -- Foreign account with a guest viewer.
 other:=gen_random_uuid();insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(other,'authenticated','authenticated','crm-scope-'||other||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name)values(other,'QA')on conflict(id)do nothing;
 insert into public.accounts(name,owner_id)values('QA foreign account',other)returning id into ac;
 insert into public.venues(account_id,name)values(ac,'QA foreign venue')returning id into vc;
 insert into public.roles(venue_id,name,code)values(vc,'QA foreign guests','qa_foreign_guests')returning id into rc;
 insert into public.role_permissions(role_id,permission_id,granted)select rc,id,true from public.permissions where code in('crm.view_guests','crm.view_guest_details','crm.manage_guests','crm.manage_reservations');
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(other,vc,rc,'active');
 update public.profiles set active_venue_id=vc where id=other;
 -- Hostess with the reservation right only, and a user without any guest right.
 insert into public.roles(venue_id,name,code)values(va,'QA reservations only','qa_reservations_only')returning id into rh;
 insert into public.role_permissions(role_id,permission_id,granted)select rh,id,true from public.permissions where code='crm.manage_reservations';
 insert into public.roles(venue_id,name,code)values(va,'QA no guests','qa_no_guests')returning id into rn;
 h:=gen_random_uuid();n:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)select x,'authenticated','authenticated','crm-scope-'||x||'@qa.invalid','{}','{}',now(),now()from unnest(array[h,n])x;
 insert into public.profiles(id,first_name,active_venue_id)select x,'QA',va from unnest(array[h,n])x on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(h,va,rh,'active'),(n,va,rn,'active');
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);perform set_config('test.vb',vb::text,true);perform set_config('test.vc',vc::text,true);perform set_config('test.ac',ac::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.other',other::text,true);perform set_config('test.h',h::text,true);perform set_config('test.n',n::text,true);
end $$;

-- same phone links one guest; find_or_create is idempotent per request.
do $$
declare va uuid:=current_setting('test.va')::uuid;a uuid:=current_setting('test.a')::uuid;req uuid:=gen_random_uuid();r1 jsonb;r2 jsonb;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 r1:=public.crm_guest_find_or_create(va,'QA Phone guest','phone','8 916 482-42-18',req);
 if (r1->>'created')::boolean is distinct from true then raise exception 'First find_or_create did not create: %',r1;end if;
 if public.crm_guest_find_or_create(va,'QA Phone guest','phone','8 916 482-42-18',req) is distinct from r1 then raise exception 'find_or_create retry changed result';end if;
 begin perform public.crm_guest_find_or_create(va,'Другое имя','phone','8 916 482-42-18',req);raise exception 'Reused request accepted for other input';exception when raise_exception then if sqlerrm not like 'Запрос уже использован%' then raise;end if;end;
 r2:=public.crm_guest_find_or_create(va,'QA Phone guest 2','phone','+79164824218',gen_random_uuid());
 if r2->>'id' is distinct from r1->>'id' or (r2->>'created')::boolean is distinct from false then raise exception 'Same phone made a second guest: % %',r1,r2;end if;
 if (select count(*) from private.crm_guests where account_id=a and phone_key='9164824218')<>1 then raise exception 'Phone key not stored once';end if;
 if (select count(*) from private.crm_guest_history where guest_id=(r1->>'id')::uuid)<>1 then raise exception 'find_or_create history not written once';end if;
 if (select count(*) from public.audit_logs where entity_id=(r1->>'id')::uuid and action_code='crm.guest.created')<>1 then raise exception 'find_or_create audit not written once';end if;
 if public.crm_guest_detail(va,(r1->>'id')::uuid)->'data'->>'contacts' is distinct from '+79164824218' then raise exception 'Phone contact not stored';end if;
 begin perform public.crm_guest_find_or_create(va,'QA bad phone','phone','12345',gen_random_uuid());raise exception 'Invalid phone accepted';exception when raise_exception then if sqlerrm not like 'Проверьте номер телефона%' then raise;end if;end;
 perform set_config('test.g1',r1->>'id',true);
 raise notice 'PASS: same phone links one guest';
end $$;

-- guest visible from second venue of the account, not from another account.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;vc uuid:=current_setting('test.vc')::uuid;g uuid:=current_setting('test.g1')::uuid;x jsonb;begin
 update public.profiles set active_venue_id=vb where id=current_setting('test.u')::uuid;
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_list(vb,'QA Phone guest');
 if (x->>'total')::integer<>1 or x->'rows'->0->>'id' is distinct from g::text then raise exception 'Guest of venue A not visible from venue B: %',x;end if;
 if public.crm_guest_detail(vb,g)->'data'->>'name' is distinct from 'QA Phone guest' then raise exception 'Detail from venue B lost the guest';end if;
 if jsonb_array_length(public.crm_guest_search(vb,'QA Phone'))<>1 then raise exception 'Search from venue B lost the guest';end if;
 if (public.crm_guest_find_or_create(vb,'QA from B','phone','8 (916) 482-42-18',gen_random_uuid())->>'id') is distinct from g::text then raise exception 'Venue B created a duplicate of a known phone';end if;
 perform set_config('request.jwt.claim.sub',current_setting('test.other'),true);perform set_config('app.ctx_ready','0',true);
 if (public.crm_guest_list(vc,'QA Phone guest')->>'total')::integer<>0 then raise exception 'Foreign account sees the guest';end if;
 if jsonb_array_length(public.crm_guest_search(vc,'9164'))<>0 then raise exception 'Foreign account finds the guest by phone';end if;
 begin perform public.crm_guest_detail(vc,g);raise exception 'Foreign account opened the guest';exception when raise_exception then if sqlerrm<>'Гость недоступен' then raise;end if;end;
 if (public.crm_guest_find_or_create(vc,'QA foreign','phone','+79164824218',gen_random_uuid())->>'created')::boolean is distinct from true then raise exception 'Foreign account linked to another account guest';end if;
 update public.profiles set active_venue_id=current_setting('test.va')::uuid where id=current_setting('test.u')::uuid;
 raise notice 'PASS: guest visible from second venue, not from another account';
end $$;

-- group shown per venue: Quick Resto links of each venue carry their own group.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;g uuid:=current_setting('test.g1')::uuid;provider text;facts jsonb;j uuid;lease uuid;x jsonb;n integer;fresh uuid;begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 provider:=private.finance_execution_provider(a,va);
 -- Venue A publishes a QR client with the known phone: it links to the guest, no new card.
 facts:=jsonb_build_array(
  jsonb_build_object('id',900000101,'name','QA QR name','contacts','+7 916 482 42 18','groupId',4,'groupTitle','Silver','discountPercent',5,'day',null,'month',null,'year',null,'issues','[]'::jsonb),
  jsonb_build_object('id',900000102,'name','QA QR newcomer','contacts','8 903 255 55 01','groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb));
 select count(*) into n from private.crm_guests where account_id=a;
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,va,'running','verify',2,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":0}]'::jsonb,'verifiedGroups','[{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":0}]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=va returning id into j;
 perform pg_temp.publish_all(j,lease,facts,provider,'[{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":0}]');
 if (select guest_id from private.crm_guest_links where venue_id=va and qr_id=900000101) is distinct from g then raise exception 'QR client with known phone not linked to the guest';end if;
 if (select count(*) from private.crm_guests where account_id=a)<>n+1 then raise exception 'Publish should create exactly the newcomer';end if;
 select guest_id into fresh from private.crm_guest_links where venue_id=va and qr_id=900000102;
 if (select phone_key from private.crm_guests where id=fresh) is distinct from '9032555501' then raise exception 'New QR guest lacks phone key';end if;
 -- Venue B has its own Quick Resto client id and group for the same person.
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,vb,g,900000201,'{"name":"QA QR name","contacts":"+79164824218","groupId":7,"groupTitle":"Gold","discountPercent":10,"day":null,"month":null,"year":null,"issues":[]}');
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_detail(va,g);
 if x->'data'->>'groupTitle' is distinct from 'Silver' or x->>'qrId' is distinct from '900000101' then raise exception 'Venue A shows wrong group: %',x;end if;
 if x->'data'->>'name' is distinct from 'QA Phone guest' then raise exception 'Source overwrote the manual name';end if;
 x:=public.crm_guest_search(va,'9164')->0;
 if x->>'group' is distinct from 'Silver' or (x->>'discount')::numeric<>5 or x->>'phone' is distinct from '+79164824218' then raise exception 'Search shows wrong group/phone in A: %',x;end if;
 if x->'stats' is distinct from '{"visits":0,"late":0,"avgLate":0,"noshow":0,"cancel":0,"lastVisit":null}'::jsonb then raise exception 'Search stats shape changed: %',x;end if;
 update public.profiles set active_venue_id=vb where id=current_setting('test.u')::uuid;perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_detail(vb,g);
 if x->'data'->>'groupTitle' is distinct from 'Gold' or x->>'qrId' is distinct from '900000201' then raise exception 'Venue B shows wrong group: %',x;end if;
 x:=public.crm_guest_detail(vb,fresh);
 if x->'data'->>'name' is distinct from 'QA QR newcomer' or x->'data'?'groupTitle' and x->'data'->>'groupTitle' is not null or x->>'qrId' is not null then raise exception 'Venue B leaked venue A group or lost the name: %',x;end if;
 update public.profiles set active_venue_id=va where id=current_setting('test.u')::uuid;perform set_config('app.ctx_ready','0',true);
 -- Missing from a full source marks the link, not the guest.
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 facts:=jsonb_build_array(facts->1);
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,va,'running','verify',1,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":0}]'::jsonb,'verifiedGroups','[{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":0}]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=va returning id into j;
 perform pg_temp.publish_all(j,lease,facts,provider,'[{"id":4,"title":"Silver","discountPercent":5,"promotable":true,"threshold":0}]');
 if not (select missing from private.crm_guest_links where venue_id=va and qr_id=900000101) or (select missing from private.crm_guest_links where venue_id=vb and qr_id=900000201) then raise exception 'Missing flag not on the venue A link only';end if;
 if (select archived_at from private.crm_guests where id=g) is not null then raise exception 'Missing source archived the guest';end if;
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 if (public.crm_guest_detail(va,g)->'data'->>'sourceMissing')::boolean is distinct from true then raise exception 'Venue A does not show the missing source';end if;
 perform set_config('test.g2',fresh::text,true);
 raise notice 'PASS: group shown per venue, QR links by phone, missing marks the link';
end $$;

-- duplicate phone on update rejected; new fields round-trip.
do $$
declare va uuid:=current_setting('test.va')::uuid;g2 uuid:=current_setting('test.g2')::uuid;x jsonb;rev integer;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 rev:=(public.crm_guest_detail(va,g2)->>'revision')::integer;
 begin perform public.crm_guest_command(va,'update',g2,rev,gen_random_uuid(),'{"contacts":"тел. 8 (916) 482-42-18"}','QA duplicate phone');raise exception 'Duplicate phone accepted';
 exception when raise_exception then if sqlerrm not like 'Гость с таким телефоном уже есть: QA Phone guest%' then raise;end if;end;
 begin perform public.crm_guest_command(va,'create',null,0,gen_random_uuid(),'{"name":"QA dup create","contacts":"+7 916 482-42-18"}','QA duplicate create');raise exception 'Duplicate phone create accepted';
 exception when raise_exception then if sqlerrm not like 'Гость с таким телефоном уже есть%' then raise;end if;end;
 x:=public.crm_guest_command(va,'update',g2,rev,gen_random_uuid(),'{"logins":[{"kind":"telegram","value":"@qa_newcomer"}],"cars":["А123ВС777"],"faceId":true}','QA new fields');
 x:=public.crm_guest_detail(va,g2);
 if x->'data'->'logins' is distinct from '[{"kind":"telegram","value":"@qa_newcomer"}]'::jsonb or x->'data'->'cars' is distinct from '["А123ВС777"]'::jsonb or x->'data'->'faceId' is distinct from 'true'::jsonb then raise exception 'New fields not stored: %',x->'data';end if;
 if (select local_data?|array['logins','cars','faceId'] from private.crm_guests where id=g2) then raise exception 'New fields leaked into local_data';end if;
 begin perform public.crm_guest_command(va,'update',g2,(x->>'revision')::integer,gen_random_uuid(),'{"logins":[{"kind":"vk","value":"qa"}]}','QA bad login');raise exception 'Unknown login kind accepted';
 exception when raise_exception then if sqlerrm not like 'Проверьте логины%' then raise;end if;end;
 if jsonb_array_length(public.crm_guest_search(va,'@qa_newcomer'))<>1 then raise exception 'Search by login failed';end if;
 x:=public.crm_guest_command(va,'update',g2,(x->>'revision')::integer,gen_random_uuid(),'{"contacts":"+7 999 000-00-01"}','QA change phone');
 if (select phone_key from private.crm_guests where id=g2) is distinct from '9990000001' then raise exception 'Phone key not recomputed from contacts';end if;
 raise notice 'PASS: duplicate phone on update rejected, logins/cars/faceId stored';
end $$;

-- partial phone search with details
do $$
declare va uuid:=current_setting('test.va')::uuid;x jsonb;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_search(va,'916');
 if not exists(select 1 from jsonb_array_elements(x)e where e->>'id'=current_setting('test.g1') and e->>'phone'='+79164824218') then raise exception 'Partial phone with details not found: %',x;end if;
 if jsonb_array_length(public.crm_guest_search(va,'+7916'))<1 or jsonb_array_length(public.crm_guest_search(va,'qa_newc'))<>1 then raise exception 'Prefix phone / partial login with details not found';end if;
 raise notice 'PASS: partial phone search with details';
end $$;

-- reservation right can create a minimal guest but not edit guests.
do $$
declare va uuid:=current_setting('test.va')::uuid;x jsonb;y jsonb;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.h'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_find_or_create(va,'QA hostess guest','telegram','@qa_hostess_guest',gen_random_uuid());
 if (x->>'created')::boolean is distinct from true then raise exception 'Reservation right could not create a guest';end if;
 if (select logins from private.crm_guests where id=(x->>'id')::uuid) is distinct from '[{"kind":"telegram","value":"@qa_hostess_guest"}]'::jsonb then raise exception 'Login contact not stored';end if;
 if public.crm_guest_find_or_create(va,'QA again','phone','89164824218',gen_random_uuid())->>'id' is distinct from current_setting('test.g1') then raise exception 'Hostess duplicated a known phone';end if;
 -- no partial phone search without details
 if jsonb_array_length(public.crm_guest_search(va,'916'))<>0 or jsonb_array_length(public.crm_guest_search(va,'9164824'))<>0 then raise exception 'Partial phone matched without details right';end if;
 if jsonb_array_length(public.crm_guest_search(va,'qa_hostess'))<>0 then raise exception 'Partial login matched without details right';end if;
 y:=public.crm_guest_search(va,'8 916 482-42-18');
 if jsonb_array_length(y)<>1 or y->0->>'id' is distinct from current_setting('test.g1') or y->0->>'phone' is not null then raise exception 'Full phone without details: wrong result %',y;end if;
 if jsonb_array_length(public.crm_guest_search(va,'@QA_Hostess_Guest'))<>1 or jsonb_array_length(public.crm_guest_search(va,'qa_hostess_guest'))<>1 then raise exception 'Exact login without details not found';end if;
 if jsonb_array_length(public.crm_guest_search(va,'QA hostess'))<1 then raise exception 'Name search without details broken';end if;
 begin perform public.crm_guest_command(va,'update',(x->>'id')::uuid,1,gen_random_uuid(),'{"note":"QA"}','QA denied');raise exception 'Reservation right edited a guest';
 exception when raise_exception then if sqlerrm<>'Нет доступа к гостям' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',current_setting('test.n'),true);perform set_config('app.ctx_ready','0',true);
 begin perform public.crm_guest_find_or_create(va,'QA no right','phone','+79990000002',gen_random_uuid());raise exception 'User without rights created a guest';
 exception when raise_exception then if sqlerrm<>'Нет доступа к гостям' then raise;end if;end;
 begin perform public.crm_guest_search(va,'QA');raise exception 'User without rights searched guests';
 exception when raise_exception then if sqlerrm<>'Нет доступа к гостям' then raise;end if;end;
 raise notice 'PASS: reservation right can create minimal guest; no partial phone search without details';
end $$;

-- archived card frees its phone; restoring it over a live owner is refused.
do $$
declare va uuid:=current_setting('test.va')::uuid;x jsonb;y jsonb;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_command(va,'create',null,0,gen_random_uuid(),'{"name":"QA archived phone","contacts":"8 999 111-22-33"}','QA create');
 x:=public.crm_guest_command(va,'archive',(x->>'id')::uuid,1,gen_random_uuid(),'{}','QA archive');
 y:=public.crm_guest_find_or_create(va,'QA new owner','phone','+7 999 111 22 33',gen_random_uuid());
 if (y->>'created')::boolean is distinct from true then raise exception 'Archived card still holds the phone';end if;
 begin perform public.crm_guest_command(va,'restore',(x->>'id')::uuid,2,gen_random_uuid(),'{}','QA restore');raise exception 'Restore over a live phone owner accepted';
 exception when raise_exception then if sqlerrm not like 'Гость с таким телефоном уже есть: QA new owner%' then raise;end if;end;
 raise notice 'PASS: archived card frees its phone, restore conflict refused';
end $$;

-- guest photo is one per chain: set in venue A, accepted and readable from venue B, closed to another account.
do $$
declare a uuid:=current_setting('test.a')::uuid;va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;g uuid:=current_setting('test.g1')::uuid;g2 uuid:=current_setting('test.g2')::uuid;
 fresh text:=current_setting('test.a')||'/guests/'||gen_random_uuid()||'.jpg';old_shape text:=current_setting('test.a')||'/'||current_setting('test.va')||'/'||gen_random_uuid()||'.png';foreign_path text:=current_setting('test.ac')||'/guests/'||gen_random_uuid()||'.jpg';x jsonb;begin
 insert into storage.objects(bucket_id,name)values('crm-guest-photos',fresh),('crm-guest-photos',old_shape),('crm-guest-photos',foreign_path);
 perform set_config('test.photo',fresh,true);perform set_config('test.photo_old',old_shape,true);
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 x:=public.crm_guest_command(va,'update',g,(public.crm_guest_detail(va,g)->>'revision')::integer,gen_random_uuid(),jsonb_build_object('photoPath',fresh),'QA photo in A');
 update public.profiles set active_venue_id=vb where id=current_setting('test.u')::uuid;perform set_config('app.ctx_ready','0',true);
 if public.crm_guest_detail(vb,g)->'data'->>'photoPath' is distinct from fresh then raise exception 'Photo set in A lost from B';end if;
 -- A photo of the old venue-folder shape stays valid when the card is edited from another venue.
 x:=public.crm_guest_command(vb,'update',g2,(public.crm_guest_detail(vb,g2)->>'revision')::integer,gen_random_uuid(),jsonb_build_object('photoPath',old_shape),'QA old photo path from B');
 begin perform public.crm_guest_command(vb,'update',g2,(x->>'revision')::integer,gen_random_uuid(),jsonb_build_object('photoPath',foreign_path),'QA foreign photo');raise exception 'Foreign account photo accepted';
 exception when raise_exception then if sqlerrm<>'Фотография гостя недоступна' then raise;end if;end;
 begin perform public.crm_guest_command(vb,'update',g2,(x->>'revision')::integer,gen_random_uuid(),jsonb_build_object('photoPath',a||'/'||current_setting('test.vc')||'/'||gen_random_uuid()||'.jpg'),'QA foreign venue folder');raise exception 'Photo in a foreign venue folder accepted';
 exception when raise_exception then if sqlerrm<>'Фотография гостя недоступна' then raise;end if;end;
end $$;
-- Storage policy from venue B (owner) and from the foreign account.
set local role authenticated;
do $$declare n integer;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 select count(*) into n from storage.objects where bucket_id='crm-guest-photos' and name in(current_setting('test.photo'),current_setting('test.photo_old'));
 if n<>2 then raise exception 'Venue B cannot read the guest photos (% of 2)',n;end if;
 insert into storage.objects(bucket_id,name)values('crm-guest-photos',current_setting('test.a')||'/guests/'||gen_random_uuid()||'.jpg');
 begin insert into storage.objects(bucket_id,name)values('crm-guest-photos',current_setting('test.a')||'/'||current_setting('test.vb')||'/'||gen_random_uuid()||'.jpg');raise exception 'Upload into a venue folder accepted';
 exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub',current_setting('test.other'),true);perform set_config('app.ctx_ready','0',true);
 select count(*) into n from storage.objects where bucket_id='crm-guest-photos' and name in(current_setting('test.photo'),current_setting('test.photo_old'));
 if n<>0 then raise exception 'Foreign account reads the guest photos';end if;
 raise notice 'PASS: guest photo readable from every venue of the account, closed to another account';
end $$;
reset role;
do $$begin
 update public.profiles set active_venue_id=current_setting('test.va')::uuid where id=current_setting('test.u')::uuid;
end $$;

-- Venue B reads its own Quick Resto: same phone twice stays two guests; a phone known
-- from venue A links (one client each); a second client of the same guest in B does not.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;provider text;facts jsonb;j uuid;lease uuid;x uuid;y uuid;z uuid;begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 insert into public.sales_settings(account_id,venue_id)values(a,vb)on conflict(venue_id)do nothing;
 provider:=private.finance_execution_provider(a,vb);
 facts:=jsonb_build_array(
  jsonb_build_object('id',700000001,'name','QA shared A','contacts','+7 905 111 22 33','groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb),
  jsonb_build_object('id',700000002,'name','QA shared B','contacts','8 905 111-22-33','groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb),
  jsonb_build_object('id',700000003,'name','QA newcomer in B','contacts','+7 999 000-00-01','groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb),
  jsonb_build_object('id',700000004,'name','QA second client of g1','contacts','+7 916 482-42-18','groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb));
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,vb,'running','verify',4,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=vb returning id into j;
 perform pg_temp.publish_all(j,lease,facts,provider,'[]');
 -- same phone twice in one venue stays two guests
 select guest_id into x from private.crm_guest_links where venue_id=vb and qr_id=700000001;
 select guest_id into y from private.crm_guest_links where venue_id=vb and qr_id=700000002;
 if x=y or (select count(*) from private.crm_guests where id in(x,y) and phone_key is null)<>2 then raise exception 'Two clients with one phone in one venue were merged or keyed';end if;
 if (select count(*) from private.crm_guest_history where guest_id in(x,y) and action='phone_conflict')<>2 then raise exception 'Shared phone conflict not recorded';end if;
 -- shared phone across venues links (one client each)
 if (select guest_id from private.crm_guest_links where venue_id=vb and qr_id=700000003) is distinct from current_setting('test.g2')::uuid then raise exception 'Phone known from venue A did not link in venue B';end if;
 -- the guest already has a client in B: a second B client with that phone is a separate card
 select guest_id into z from private.crm_guest_links where venue_id=vb and qr_id=700000004;
 if z=current_setting('test.g1')::uuid or (select phone_key from private.crm_guests where id=z) is not null then raise exception 'Second client in one venue merged into the guest';end if;
 if not exists(select 1 from private.crm_guest_history where guest_id=z and action='phone_conflict' and reason like '%«QA Phone guest»%') then raise exception 'Second-client conflict not recorded';end if;
 raise notice 'PASS: same phone twice in one venue stays two guests; shared phone across venues links (one client each)';
end $$;

-- A full Quick Resto base publishes in parts of 500: each call is short (PostgREST
-- cancels after 8 s), holds one account phone lock and no lock per phone.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;provider text;facts jsonb;j uuid;lease uuid;outcome jsonb;started timestamptz;slow interval:='0';total_started timestamptz:=clock_timestamp();n0 bigint;calls integer:=0;begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 provider:=private.finance_execution_provider(a,vb);
 select jsonb_agg(jsonb_build_object('id',600000000+i,'name','QA bulk '||i,'contacts','+7 9'||lpad(i::text,9,'0'),'groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb)order by i)into facts from generate_series(1,20000)i;
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,vb,'running','verify',20000,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=vb returning id into j;
 select count(*) into n0 from pg_locks where locktype='advisory' and pid=pg_backend_pid();
 started:=clock_timestamp();outcome:=public.crm_guest_publish(j,lease,facts,provider,'[]','[]');slow:=greatest(slow,clock_timestamp()-started);
 if (outcome->>'done')::boolean or (select phase from private.crm_guest_jobs where id=j)<>'publish' then raise exception 'Changed source did not start a parted publish: %',outcome;end if;
 raise notice 'publish prepare: % ms',round(extract(epoch from clock_timestamp()-started)::numeric*1000);
 while not (outcome->>'done')::boolean loop
  started:=clock_timestamp();outcome:=public.crm_guest_publish_next(j,lease);calls:=calls+1;slow:=greatest(slow,clock_timestamp()-started);
  if (select count(*) from pg_locks where locktype='advisory' and pid=pg_backend_pid())-n0>3 then raise exception 'Publish part kept per-phone locks';end if;
  if calls>45 then raise exception 'Publish does not finish';end if;
 end loop;
 if calls<>40 then raise exception 'Expected 40 parts of 500, got %',calls;end if;
 if (outcome->>'created')::integer<>20000 or (select count(*) from private.crm_guests where account_id=a and phone_key like '900%')<20000 then raise exception 'Bulk publish incomplete: %',outcome;end if;
 if (select state from private.crm_guest_jobs where id=j)<>'done' or (select count(*) from public.audit_logs where venue_id=vb and action_code='crm.guest.source_updated' and (details->>'rows')::integer=20000)<>1 then raise exception 'Final part did not close the job with one audit row';end if;
 -- PostgREST cancels at 8 s; under load a part may be slower than locally, so fail only near the limit.
 raise notice 'slowest publish call: % ms',round(extract(epoch from slow)::numeric*1000);
 if extract(epoch from slow)>7 then raise exception 'A publish part took % (PostgREST limit 8 s)',slow;end if;
 raise notice 'PASS: 20000 QR clients published in % parts, slowest call % ms, total % s',calls,round(extract(epoch from slow)::numeric*1000),round(extract(epoch from clock_timestamp()-total_started)::numeric,1);
end $$;

-- Parts survive a released lease: the next claim continues the publish phase.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;provider text;facts jsonb;j uuid;lease uuid;outcome jsonb;claimed jsonb;calls integer:=0;started timestamptz;slow interval:='0';begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 provider:=private.finance_execution_provider(a,vb);
 select jsonb_agg(jsonb_build_object('id',600000000+i,'name','QA bulk '||i,'contacts','+7 9'||lpad(i::text,9,'0'),'groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb)order by i)into facts from generate_series(1,1500)i;
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,vb,'running','verify',1500,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=vb returning id into j;
 outcome:=public.crm_guest_publish(j,lease,facts,provider,'[]','[]');
 outcome:=public.crm_guest_publish_next(j,lease,true);
 if (outcome->>'done')::boolean or (select state from private.crm_guest_jobs where id=j)<>'pending' then raise exception 'Released part did not free the job';end if;
 begin perform public.crm_guest_publish_next(j,lease);raise exception 'Released lease still publishes';exception when raise_exception then if sqlerrm<>'Чтение передано другому обработчику' then raise;end if;end;
 claimed:=public.crm_guest_claim();
 if claimed->>'id' is distinct from j::text or claimed->>'phase'<>'publish' or (claimed->>'cursor')::integer<>500 then raise exception 'Claim did not resume the publish: %',claimed-'payload';end if;
 -- 18 505 earlier links of venue B are gone from this source: they are marked in parts too.
 loop
  started:=clock_timestamp();outcome:=public.crm_guest_publish_next(j,(claimed->>'lease')::uuid);calls:=calls+1;slow:=greatest(slow,clock_timestamp()-started);
  exit when (outcome->>'done')::boolean or calls>50;
 end loop;
 if not (outcome->>'done')::boolean or (select count(*) from private.crm_guest_links where venue_id=vb and not missing)<>1500 or (select count(*) from private.crm_guest_links where venue_id=vb and missing)<18505 then raise exception 'Resumed publish incomplete: % after % calls',outcome,calls;end if;
 raise notice 'slowest missing-marking call: % ms',round(extract(epoch from slow)::numeric*1000);
 if extract(epoch from slow)>7 then raise exception 'A missing-marking part took % (PostgREST limit 8 s)',slow;end if;
 raise notice 'PASS: released publish resumes from its cursor; % parts mark missing clients, slowest % ms',calls,round(extract(epoch from slow)::numeric*1000);
end $$;

-- A failed publish part goes back to the queue and resumes from its cursor (up to 5 times);
-- it does not hold back Quick Resto for the account.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;provider text;facts jsonb;j uuid;lease uuid;outcome jsonb;claimed jsonb;attempt integer;retry_before timestamptz;begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 provider:=private.finance_execution_provider(a,vb);
 select provider_retry_at into retry_before from public.sales_settings where venue_id=vb;
 select jsonb_agg(jsonb_build_object('id',600000000+i,'name','QA bulk '||i,'contacts','+7 9'||lpad(i::text,9,'0'),'groupId',null,'groupTitle',null,'discountPercent',null,'day',null,'month',null,'year',null,'issues','[]'::jsonb)order by i)into facts from generate_series(1,1200)i;
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,vb,'running','verify',1200,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=vb returning id into j;
 outcome:=public.crm_guest_publish(j,lease,facts,provider,'[]','[]');
 outcome:=public.crm_guest_publish_next(j,lease);
 perform public.crm_guest_fail(j,lease,'QA part failed',60);
 if (select state||'/'||phase||'/'||cursor from private.crm_guest_jobs where id=j)<>'pending/publish/500' or (select next_retry_at from private.crm_guest_jobs where id=j)<now()+interval '59 seconds' then raise exception 'Failed part did not return to the queue at its cursor';end if;
 if (select provider_retry_at from public.sales_settings where venue_id=vb) is distinct from retry_before then raise exception 'Failed publish part held back Quick Resto';end if;
 update private.crm_guest_jobs set next_retry_at=now() where id=j;
 claimed:=public.crm_guest_claim();
 if claimed->>'id' is distinct from j::text or claimed->>'phase'<>'publish' or (claimed->>'cursor')::integer<>500 then raise exception 'Claim did not resume after a failed part: %',claimed-'payload';end if;
 -- A successful part resets the count, so the limit is five failures in a row.
 perform public.crm_guest_fail(j,(claimed->>'lease')::uuid,'QA part failed',60);
 update private.crm_guest_jobs set next_retry_at=now() where id=j;claimed:=public.crm_guest_claim();
 outcome:=public.crm_guest_publish_next(j,(claimed->>'lease')::uuid);
 if (select (progress->>'failures')::integer||'/'||cursor from private.crm_guest_jobs where id=j)<>'0/1000' then raise exception 'Successful part did not reset failures';end if;
 -- Six failures in a row end the job as an error: the next scheduled read starts over.
 for attempt in 1..6 loop
  perform public.crm_guest_fail(j,(claimed->>'lease')::uuid,'QA part failed again',60);
  update private.crm_guest_jobs set next_retry_at=now() where id=j;
  exit when (select state from private.crm_guest_jobs where id=j)='error';
  claimed:=public.crm_guest_claim();
 end loop;
 if (select state from private.crm_guest_jobs where id=j)<>'error' or (select (progress->>'failures')::integer from private.crm_guest_jobs where id=j)<>6 then raise exception 'Repeated part failures did not stop the job';end if;
 raise notice 'PASS: failed publish part resumes from its cursor, gives up after 5 retries';
end $$;

-- One representative Quick Resto link and one «today» for card, list and search.
do $$
declare va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;g uuid:=current_setting('test.g2')::uuid;x jsonb;t date;begin
 perform set_config('request.jwt.claim.sub',current_setting('test.u'),true);perform set_config('app.ctx_ready','0',true);
 -- The newcomer has only a venue A link: the card in A and the list/search in A show the same name.
 x:=public.crm_guest_list(va,'QA QR newcomer');
 if x->'rows'->0->'data'->>'name' is distinct from (public.crm_guest_detail(va,g)->'data'->>'name') or (x->>'total')::integer<>1 then raise exception 'List and card disagree on the source link: %',x;end if;
 if (select e->>'name' from jsonb_array_elements(public.crm_guest_search(va,'newcomer'))e where e->>'id'=g::text) is distinct from 'QA QR newcomer' then raise exception 'Search does not find the guest by the source name';end if;
 -- Business date: with the day starting 12 hours from now, «today» is yesterday's calendar date for list and hall alike.
 update public.sales_settings set timezone='Europe/Moscow',day_start_hour=(extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24 where venue_id=va;
 t:=private.crm_business_date(now(),'Europe/Moscow',(extract(hour from now() at time zone 'Europe/Moscow')::integer+12)%24);
 if (public.crm_guest_list(va)->>'today')::date is distinct from t or private.crm_venue_today(va) is distinct from t then raise exception 'Guest list «today» is not the venue business date';end if;
 update public.sales_settings set day_start_hour=9 where venue_id=va;
 raise notice 'PASS: one source link and one business «today» for card, list and search';
end $$;

-- anon cannot execute; private storage stays closed.
do $$begin
 if has_function_privilege('anon','public.crm_guest_find_or_create(uuid,text,text,text,uuid)','execute') or has_function_privilege('anon','public.crm_guest_search(uuid,text)','execute') then raise exception 'anon can execute new guest functions';end if;
 if not has_function_privilege('authenticated','public.crm_guest_search(uuid,text)','execute') then raise exception 'authenticated lost new guest functions';end if;
 -- Guest cards from a booking are made only inside the reservation command (the hall, the workstation check).
 if has_function_privilege('authenticated','public.crm_guest_find_or_create(uuid,text,text,text,uuid)','execute') then raise exception 'find_or_create callable outside the reservation command';end if;
 if has_function_privilege('authenticated','private.crm_guest_source(private.crm_guests,uuid)','execute') or has_function_privilege('authenticated','private.crm_venue_today(uuid)','execute') then raise exception 'Guest source/today helpers exposed';end if;
 if has_table_privilege('authenticated','private.crm_guest_links','select') or has_table_privilege('anon','private.crm_guest_links','select') or has_function_privilege('authenticated','private.crm_phone_key(text)','execute') then raise exception 'Guest links or helpers exposed';end if;
 raise notice 'PASS: anon cannot execute';
end $$;
rollback;
