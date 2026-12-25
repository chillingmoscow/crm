-- Комментарии сотрудников к записям зарплаты (546): кому уведомление, что «ждёт ответа»,
-- чем закрывается. Запуск: psql -v ON_ERROR_STOP=1 -f … на базе после `pnpm db:reset`.
begin;
create function pg_temp.act(p_user uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub',p_user::text,true);perform set_config('app.ctx_ready','0',true);end $$;
create function pg_temp.say(p_user uuid,p_entry uuid,p_body text) returns void language plpgsql as $$
begin
 perform pg_temp.act(p_user);
 perform public.payroll_journal_command('comment',jsonb_build_object('id',p_entry,'body',p_body,'request_key',gen_random_uuid()));
 -- В одной транзакции now() не идёт: разносим события по времени сдвигом прежних в прошлое.
 update public.payroll_adjustment_comments set created_at=created_at-interval '1 minute' where adjustment_id=p_entry and body<>p_body;
 update public.payroll_adjustment_history set created_at=created_at-interval '1 minute' where adjustment_id=p_entry
  and not(action='commented' and created_at=now());
end $$;
create function pg_temp.fine(p_kind text,p_amount numeric) returns uuid language sql as $$
 insert into public.payroll_adjustments(account_id,venue_id,employee_id,business_date,kind,medium,amount,reason,approved,managed,origin,automation_key)
 select e.account_id,e.venue_id,e.id,'2026-12-10',p_kind,case when p_kind='warning' then 'none' else 'money' end,p_amount,'Опоздание на 10 мин.',true,true,'lateness',gen_random_uuid()::text
 from public.payroll_employees e where e.name='Комментарии: Иван' returning id
$$;
create function pg_temp.open_for(p_user uuid,p_entry uuid) returns uuid language plpgsql as $$
begin perform pg_temp.act(p_user);return (select comment_id from public.payroll_open_comments() where adjustment_id=p_entry);end $$;

do $$
declare o uuid;m uuid;w uuid;a uuid;v uuid;e uuid;me uuid;f uuid;f2 uuid;own uuid;c uuid;c2 uuid;got uuid[];l text;n integer;
begin
 select id into o from auth.users where email='owner@test.com';
 select id into m from auth.users where email='manager@test.com';
 select id into w from auth.users where email='waiter@test.com';
 perform pg_temp.act(o);a:=public.get_active_account_id();v:=public.get_active_venue_id();
 insert into public.payroll_settings(account_id,venue_id,starts_on,quickresto_venue_id) values(a,v,'2026-10-01',1) on conflict(venue_id) do nothing;
 insert into public.role_permissions(role_id,permission_id,granted)
 select r.role_id,p.id,true from public.user_venue_roles r join public.permissions p on p.code=any(case when r.user_id=w then array['payroll.view_own'] else array['payroll.view','payroll.review'] end)
 where r.venue_id=v and r.user_id in(o,m,w) on conflict(role_id,permission_id) do update set granted=true;
 delete from public.role_permissions x using public.user_venue_roles r,public.permissions p where r.user_id=w and r.venue_id=v and x.role_id=r.role_id and p.id=x.permission_id and p.code in('payroll.view','payroll.review');
 update public.payroll_employees set local_user_id=null where venue_id=v and local_user_id in(w,m);
 insert into public.payroll_employees(account_id,venue_id,name,role_name,opening_confirmed,local_user_id) values(a,v,'Комментарии: Иван','Официант',true,w) returning id into e;
 insert into public.payroll_employees(account_id,venue_id,name,role_name,opening_confirmed,local_user_id) values(a,v,'Комментарии: Мария','Управляющий',true,m) returning id into me;
 f:=pg_temp.fine('deduction',-300);

 -- Автоматический штраф, автора нет: узнают оба управляющих, сам сотрудник — нет.
 perform pg_temp.say(w,f,'Я пришёл вовремя');
 select array_agg(user_id order by user_id),min(link) into got,l from public.notifications where entity_id=f and type='staff.payroll_comment';
 if got is distinct from (select array_agg(x order by x) from unnest(array[o,m]) x) then raise exception 'Получатели: %',got;end if;
 if l<>'/people/payroll?entry='||f||'&month=2026-12&view=comments' then raise exception 'Ссылка: %',l;end if;
 c:=pg_temp.open_for(o,f);
 if c is null or pg_temp.open_for(m,f) is distinct from c then raise exception 'Комментарий не ждёт ответа у управляющих';end if;
 if pg_temp.open_for(w,f) is not null then raise exception 'Сотрудник видит очередь управляющего';end if;

 -- Ответ закрывает; ответ уходит сотруднику, но не другим управляющим, которые не писали.
 perform pg_temp.say(m,f,'Проверю');
 if pg_temp.open_for(o,f) is not null then raise exception 'Ответ не закрыл вопрос';end if;
 select array_agg(user_id) into got from public.notifications where entity_id=f and actor_user_id=m;
 if got is distinct from array[w] then raise exception 'Ответ ушёл не тому: %',got;end if;

 -- Новый комментарий открывает снова; «Рассмотрено» закрывает и видно в журнале, повтор безвреден.
 perform pg_temp.say(w,f,'И что решили?');
 c2:=pg_temp.open_for(o,f);
 if c2 is null or c2=c then raise exception 'Новый комментарий не открыл вопрос';end if;
 begin perform public.payroll_comment_review(c);raise exception 'stale-accepted';
 exception when others then if sqlerrm not like 'Сотрудник написал ещё один%' then raise;end if;end;
 n:=(select count(*) from public.notifications where entity_id=f);
 perform public.payroll_comment_review(c2);perform public.payroll_comment_review(c2);
 if pg_temp.open_for(m,f) is not null then raise exception '«Рассмотрено» не закрыло вопрос';end if;
 if (select count(*) from public.payroll_adjustment_history where adjustment_id=f and action='comment_reviewed')<>1 then raise exception 'Повторное «Рассмотрено» записано дважды';end if;
 if (select count(*) from public.audit_logs where entity_id=f and action_code='payroll.adjustment.comment_reviewed' and details->>'employee_name'='Комментарии: Иван')<>1 then raise exception 'Нет записи в журнале событий';end if;
 if (select count(*) from public.notifications where entity_id=f)<>n then raise exception '«Рассмотрено» отправило уведомление';end if;

 -- Без права проверки закрыть нельзя.
 perform pg_temp.say(w,f,'Ещё вопрос');c:=pg_temp.open_for(o,f);
 perform pg_temp.act(w);
 begin perform public.payroll_comment_review(c);raise exception 'waiter-accepted';
 exception when others then if sqlerrm<>'Нет доступа к зарплате' then raise;end if;end;

 -- Пересчёт без человека не закрывает, правка суммы человеком — закрывает.
 perform set_config('request.jwt.claim.sub','',true);
 update public.payroll_adjustments set amount=-200 where id=f;
 update public.payroll_adjustment_history set created_at=now()+interval '1 minute' where adjustment_id=f and action='updated';
 if pg_temp.open_for(o,f) is null then raise exception 'Пересчёт закрыл вопрос';end if;
 perform pg_temp.act(o);
 perform public.payroll_update_entry(jsonb_build_object('id',f,'amount',100,'reason','Опоздание на 10 мин.','expected_amount',-200,'expected_reason','Опоздание на 10 мин.'));
 update public.payroll_adjustment_history set created_at=now()+interval '2 minutes' where adjustment_id=f and action='updated' and actor_id=o;
 if pg_temp.open_for(o,f) is not null then raise exception 'Правка не закрыла вопрос';end if;

 -- Удалённая запись и комментарий из прежнего учёта ответа не ждут.
 f2:=pg_temp.fine('warning',0);
 perform pg_temp.say(w,f2,'Не согласен');
 if pg_temp.open_for(o,f2) is null then raise exception 'Комментарий к предупреждению не ждёт ответа';end if;
 update public.payroll_adjustment_comments set source_ref='glide:test' where adjustment_id=f2;
 if pg_temp.open_for(o,f2) is not null then raise exception 'Перенесённый комментарий ждёт ответа';end if;
 update public.payroll_adjustment_comments set source_ref=null where adjustment_id=f2;
 perform public.payroll_journal_command('delete',jsonb_build_object('id',f2,'reason','Ошибка'));
 if pg_temp.open_for(o,f2) is not null then raise exception 'Удалённая запись ждёт ответа';end if;

 -- Управляющий о своём штрафе: ждёт другого управляющего, сам себе закрыть не может.
 insert into public.payroll_adjustments(account_id,venue_id,employee_id,business_date,kind,medium,amount,reason,approved,managed,origin,automation_key)
 values(a,v,me,'2026-12-11','deduction','money',-100,'Опоздание на 3 мин.',true,true,'lateness',gen_random_uuid()::text) returning id into own;
 perform pg_temp.say(m,own,'Был на встрече');
 if (select array_agg(user_id) from public.notifications where entity_id=own) is distinct from array[o] then raise exception 'О комментарии управляющего узнал не только владелец';end if;
 if pg_temp.open_for(m,own) is not null then raise exception 'Свой комментарий в своей очереди';end if;
 c:=pg_temp.open_for(o,own);if c is null then raise exception 'Комментарий управляющего не ждёт владельца';end if;
 perform pg_temp.act(m);
 begin perform public.payroll_comment_review(c);raise exception 'self-accepted';
 exception when others then if sqlerrm not like 'Свой комментарий%' then raise;end if;end;
 raise notice 'PASS: получатели, ссылка, ответ, рассмотрено, устаревший, права, правка, пересчёт, удаление, прежний учёт, свой штраф';
end $$;
rollback;
