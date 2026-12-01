-- All CRM fixtures roll back; never calls a provider or sends a message.
begin;
-- Publishing runs in parts (crm_guest_publish + crm_guest_publish_next); the helper drives it to the end.
create function pg_temp.publish_all(j uuid,lease uuid,facts jsonb,provider text,groups jsonb) returns jsonb language plpgsql as $f$
declare outcome jsonb;begin
 outcome:=public.crm_guest_publish(j,lease,facts,provider,groups,groups);
 while not (outcome->>'done')::boolean loop outcome:=public.crm_guest_publish_next(j,lease);end loop;
 return outcome;
end $f$;
do $$
declare u uuid;a uuid;v uuid;x uuid;r uuid;outcome jsonb;request uuid:=gen_random_uuid();before_hash text;begin
 select id into u from auth.users where email='owner@test.com';perform set_config('request.jwt.claim.sub',u::text,true);perform set_config('app.ctx_ready','0',true);a:=public.get_active_account_id();v:=public.get_active_venue_id();
 perform set_config('test.crm_a',a::text,true);
 -- Local seed has no Quick Resto connection: the publish path needs one (never called).
 insert into public.sales_settings(account_id,venue_id)values(a,v)on conflict(venue_id)do nothing;
 insert into public.integration_connections(account_id,provider,login,password_encrypted,password_iv,password_tag,status,created_by)
  select a,'quickresto','qa-guest-crm','x','x','x','active',u where not exists(select 1 from public.integration_connections where account_id=a and provider='quickresto' and status='active');perform set_config('test.crm_v',v::text,true);perform set_config('test.crm_u',u::text,true);
 before_hash:=md5(jsonb_build_object('tx',(select jsonb_agg(to_jsonb(t)order by id)from public.transactions t),'banks',(select jsonb_agg(to_jsonb(t)order by id)from public.bank_accounts t),'salary',(select jsonb_agg(to_jsonb(t)order by id)from public.payroll_accruals t),'notifications',(select jsonb_agg(to_jsonb(t)order by id)from public.notifications t))::text);perform set_config('test.crm_protected',before_hash,true);
 outcome:=public.crm_guest_command(v,'create',null,0,request,'{"name":"QA CRM guest","contacts":"QA private contact","note":"QA private note","day":29,"month":2,"year":2000}','QA create');
 perform set_config('test.crm_id',outcome->>'id',true);
 if public.crm_guest_command(v,'create',null,0,request,'{"name":"QA CRM guest","contacts":"QA private contact","note":"QA private note","day":29,"month":2,"year":2000}','QA create') is distinct from outcome then raise exception 'Guest retry changed result';end if;
 if(select count(*)from private.crm_guest_history where guest_id=(outcome->>'id')::uuid)<>1 then raise exception 'Guest retry duplicated history';end if;
 -- 479: the same key with an edited card (form restored after an app update) returns the
 -- created guest marked repeated — no second guest, no change to the first.
 if (public.crm_guest_command(v,'create',null,0,request,'{"name":"QA CRM guest edited"}','QA create')->>'repeated')::boolean is not true then raise exception 'Edited guest repeat not marked repeated';end if;
 if(select count(*)from private.crm_guests where account_id=a and local_data->>'name' like 'QA CRM guest%')<>1 then raise exception 'Edited guest repeat created a second guest';end if;
 if(select local_data->>'name' from private.crm_guests where id=(outcome->>'id')::uuid)<>'QA CRM guest' then raise exception 'Edited guest repeat changed the guest';end if;
 declare ureq uuid:=gen_random_uuid();begin
  outcome:=public.crm_guest_command(v,'update',(outcome->>'id')::uuid,1,ureq,'{"name":"QA manual name"}','QA update');
  -- 479: the same update key with an edited card — already saved, not applied twice.
  begin perform public.crm_guest_command(v,'update',(outcome->>'id')::uuid,1,ureq,'{"name":"QA other name"}','QA update');raise exception 'Edited update repeat accepted';
  exception when raise_exception then if sqlerrm not like 'Изменение уже сохранено — обновите карточку и проверьте%' then raise;end if;end;
 end;
 begin perform public.crm_guest_command(v,'update',(outcome->>'id')::uuid,1,gen_random_uuid(),'{"name":"Lost edit"}','QA stale');raise exception 'Stale guest edit accepted';exception when raise_exception then if sqlerrm not like 'Карточка уже изменилась%' then raise;end if;end;
 begin perform public.crm_guest_command(v,'update',(outcome->>'id')::uuid,2,gen_random_uuid(),'{"day":31,"month":2}','QA impossible birthday');raise exception 'Invalid birthday accepted';exception when raise_exception then if sqlerrm not like 'Проверьте дату рождения%' then raise;end if;end;
 perform public.crm_guest_command(v,'archive',(outcome->>'id')::uuid,2,gen_random_uuid(),'{}','QA archive');
 perform public.crm_guest_command(v,'restore',(outcome->>'id')::uuid,3,gen_random_uuid(),'{}','QA restore');
 if private.crm_next_birthday(29,2,'2025-03-01')<>'2028-02-29'::date then raise exception 'Leap birthday invented';end if;
 insert into public.roles(venue_id,name,code) values(v,'CRM list QA','crm_list_qa') returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in ('crm.view_guests','crm.manage_guests','org.view_audit');
 x:=gen_random_uuid();insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(x,'authenticated','authenticated','crm-viewer-'||x||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(x,'QA',v)on conflict(id)do update set active_venue_id=v;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(x,v,r,'active');
 perform set_config('request.jwt.claim.sub',x::text,true);perform set_config('app.ctx_ready','0',true);
end $$;
set local role authenticated;
do $$declare v uuid:=current_setting('test.crm_v')::uuid;x jsonb;begin
 x:=public.crm_guest_list(v,'QA manual name');if(x->>'total')::integer<>1 then raise exception 'Guest list lost native record';end if;
 if x->'rows'->0->'data'?'contacts' or x->'rows'->0->'data'?'note' then raise exception 'List leaked contact/preferences';end if;
 x:=public.crm_guest_detail(v,current_setting('test.crm_id')::uuid);
 if x->'data'?'contacts' or x->'history'->0?'before_data' then raise exception 'List-only viewer read details/history';end if;
 if(public.crm_guest_list(v,'QA private contact')->>'total')::integer<>0 then raise exception 'Private contact leaked through search';end if;
 begin perform public.crm_guest_command(v,'update',current_setting('test.crm_id')::uuid,4,gen_random_uuid(),'{"name":"Denied"}','QA denied');raise exception 'Writer without detail permission changed card';exception when raise_exception then if sqlerrm<>'Нет доступа к гостям' then raise;end if;end;
 begin perform public.crm_guest_list(gen_random_uuid());raise exception 'Cross-venue guest list accepted';exception when raise_exception then if sqlerrm not like 'Заведение изменилось%' then raise;end if;end;
 if has_table_privilege('authenticated','private.crm_guests','select') or has_table_privilege('authenticated','private.crm_guest_links','select') or has_table_privilege('service_role','private.crm_guest_history','select') or has_function_privilege('authenticated','public.crm_guest_publish(uuid,uuid,jsonb,text,jsonb,jsonb)','execute') then raise exception 'Unsafe guest grants';end if;
end $$;
reset role;
do $$
declare a uuid:=current_setting('test.crm_a')::uuid;v uuid:=current_setting('test.crm_v')::uuid;provider text;facts jsonb;j uuid;lease uuid;outcome jsonb;h integer;expected_version integer;birthday_guest uuid;birthday_revision integer;begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('app.ctx_ready','0',true);
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(a,v,current_setting('test.crm_id')::uuid,900000001);
 provider:=private.finance_execution_provider(a,v);select coalesce(max(version),0)+1 into expected_version from private.crm_guest_sources where venue_id=v;
 facts:=jsonb_build_array(jsonb_build_object('id',900000001,'name','QA changed source name','contacts','QR changed contact','groupId',null,'groupTitle',null,'discountPercent',null,'day',1,'month',1,'year',1990,'issues','[]'::jsonb));
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,v,'running','verify',1,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=v returning id into j;
 outcome:=pg_temp.publish_all(j,lease,facts,provider,'[]');
 if outcome->>'rows'<>'1' then raise exception 'Confirmed guest source not published';end if;
 if(select private.crm_guest_data(g,v)->>'name' from private.crm_guests g where g.id=current_setting('test.crm_id')::uuid)<>'QA manual name' or(select private.crm_guest_data(g,v)->>'contacts' from private.crm_guests g where g.id=current_setting('test.crm_id')::uuid)<>'QA private contact' then raise exception 'Source overwrote manual profile';end if;
 select count(*)into h from private.crm_guest_history where guest_id=current_setting('test.crm_id')::uuid;
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,v,'running','verify',1,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now() from public.sales_settings where venue_id=v returning id into j;
 outcome:=pg_temp.publish_all(j,lease,facts,provider,'[]');
 if outcome->>'version'<>expected_version::text or(select count(*)from private.crm_guest_history where guest_id=current_setting('test.crm_id')::uuid)<>h then raise exception 'Identical guest read duplicated versions';end if;
 perform set_config('request.jwt.claim.sub',current_setting('test.crm_u'),true);perform set_config('app.ctx_ready','0',true);
 if public.crm_guest_detail(v,current_setting('test.crm_id')::uuid)->'data'->>'contacts'<>'QA private contact' then raise exception 'Owner lost guest details';end if;
 perform public.crm_guest_import_legacy(v,provider,current_setting('test.crm_u')::uuid,jsonb_build_array(jsonb_build_object('legacyId','qa-glide-crm','qrId',900000001,'patch',jsonb_build_object('name','QA legacy name','work','QA legacy work'),'legacyData',jsonb_build_object('group','Platinum','discount',20),'reason','Прежние условия Glide: Platinum, 20%. Действующие условия — Quick Resto.')),'[{"guestId":900000001,"joinedAt":"2026-10-01T00:00:00Z"}]');
 h:=(select count(*)from private.crm_guest_history where guest_id=current_setting('test.crm_id')::uuid);
 outcome:=public.crm_guest_import_legacy(v,provider,current_setting('test.crm_u')::uuid,jsonb_build_array(jsonb_build_object('legacyId','qa-glide-crm','qrId',900000001,'patch',jsonb_build_object('name','QA legacy name','work','QA legacy work'),'legacyData',jsonb_build_object('group','Platinum','discount',20),'reason','Прежние условия Glide: Platinum, 20%. Действующие условия — Quick Resto.')),'[{"guestId":900000001,"joinedAt":"2026-10-01T00:00:00Z"}]');
 if outcome->>'skipped'<>'1'or(select count(*)from private.crm_guest_history where guest_id=current_setting('test.crm_id')::uuid)<>h or public.crm_guest_detail(v,current_setting('test.crm_id')::uuid)->'data'->>'name'<>'QA manual name'then raise exception 'Legacy replay changed guest/manual fields';end if;
 if has_function_privilege('authenticated','public.crm_guest_import_legacy(uuid,text,uuid,jsonb,jsonb)','execute')then raise exception 'Legacy import exposed';end if;
 -- Review regression: a partial manual date becomes a complete override.
 insert into private.crm_guests(account_id,venue_id)values(a,v)returning id into birthday_guest;
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id,source_data)values(a,v,birthday_guest,900000002,'{"name":"QA atomic birthday","day":15,"month":1,"year":1990}');
 outcome:=public.crm_guest_command(v,'update',birthday_guest,1,gen_random_uuid(),'{"day":31}','QA manual day only');
 if(select local_data->'month'from private.crm_guests where id=birthday_guest)<>'1'::jsonb or(select local_data->'year'from private.crm_guests where id=birthday_guest)<>'1990'::jsonb then raise exception 'Partial manual birthday not pinned as complete date';end if;
 facts:=facts||jsonb_build_array(jsonb_build_object('id',900000002,'name','QA atomic birthday','contacts',null,'groupId',null,'groupTitle',null,'discountPercent',null,'day',15,'month',4,'year',2001,'issues','[]'::jsonb));
 lease:=gen_random_uuid();insert into private.crm_guest_jobs(account_id,venue_id,state,phase,cursor,payload,request,lease,claimed_at)
 select a,v,'running','verify',2,jsonb_build_object('provider',provider,'first',facts,'second',facts,'groups','[]'::jsonb,'verifiedGroups','[]'::jsonb),jsonb_build_object('timezone',timezone,'dayStartHour',day_start_hour),lease,now()from public.sales_settings where venue_id=v returning id into j;
 perform pg_temp.publish_all(j,lease,facts,provider,'[]');
 outcome:=public.crm_guest_detail(v,birthday_guest);
 if outcome->'data'->>'day'<>'31'or outcome->'data'->>'month'<>'1'or outcome->'data'->>'year'<>'1990'then raise exception 'Source mixed a manual birthday with a new source date';end if;
 birthday_revision:=(outcome->>'revision')::integer;
 outcome:=public.crm_guest_command(v,'update',birthday_guest,birthday_revision,gen_random_uuid(),'{"note":"QA unrelated edit"}','QA after source date change');
 outcome:=public.crm_guest_command(v,'archive',birthday_guest,(outcome->>'revision')::integer,gen_random_uuid(),'{}','QA archive after source date change');
 perform public.crm_guest_command(v,'restore',birthday_guest,(outcome->>'revision')::integer,gen_random_uuid(),'{}','QA restore after source date change');
 outcome:=public.crm_guest_command(v,'update',birthday_guest,(outcome->>'revision')::integer+1,gen_random_uuid(),'{"year":null}','QA unknown year override');
 if(select local_data->'year'from private.crm_guests where id=birthday_guest)<>'null'::jsonb then raise exception 'Unknown manual year was not preserved';end if;
 if current_setting('test.crm_protected')is distinct from md5(jsonb_build_object('tx',(select jsonb_agg(to_jsonb(t)order by id)from public.transactions t),'banks',(select jsonb_agg(to_jsonb(t)order by id)from public.bank_accounts t),'salary',(select jsonb_agg(to_jsonb(t)order by id)from public.payroll_accruals t),'notifications',(select jsonb_agg(to_jsonb(t)order by id)from public.notifications t))::text)then raise exception 'Guest CRM changed protected data';end if;
 raise notice 'PASS: private guest projections, scoped CRUD/archive/restore/history, exact request replay, stale edits, partial birthday/leap handling, source preserves manual data, unchanged money/payroll/messages';
end $$;
rollback;
