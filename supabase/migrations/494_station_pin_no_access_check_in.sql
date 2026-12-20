-- Отметка прихода тем, кому станция не нужна для работы.
--
-- Раньше ПИН сотрудника без доступа к станции (нет права workstation.access ни в должности,
-- ни в должности сегодняшней смены) отвечал «Рабочая станция нужна только для работы в зале»
-- и шёл в счёт неудач (пятая за 15 минут закрывала ввод всем). Пока управляющий не вошёл,
-- такие сотрудники не могли отметить приход.
--
-- Теперь workstation_pin_login для такого человека отвечает { noAccess: true } и в счёт
-- неудач не идёт: ПИН верный, человека знаем. Сервер вместо входа делает отметку прихода
-- (workstation_check_in, она от доступа не зависит) и показывает приветствие. Сессии станции
-- у такого сотрудника нет и не появляется: workstation_session_open по-прежнему отказывает.
--
-- Подменный (ПИН кассы, без учётной записи; 469) тоже получает noAccess: отметиться он может.
-- Тело workstation_pin_login — из 456 (других версий нет), меняется только ветка без доступа.

create or replace function public.workstation_pin_login(p_station uuid,p_key_hash text,p_pin text,p_ip text) returns jsonb
 language plpgsql security definer set search_path=public,pg_catalog as $$
declare t jsonb;w private.workstations;users uuid[];u uuid;em text;begin
 t:=public.workstation_touch(p_station,p_key_hash,null,p_ip,null);
 if t->>'status'='blocked' then return jsonb_build_object('error','Станция заблокирована');end if;
 if t->>'status' not in('ok','rotate') then return jsonb_build_object('error','Станция не узнана');end if;
 select * into w from private.workstations where id=p_station for update;
 if w.pin_locked_until>now() then
  return jsonb_build_object('error','Слишком много неверных ПИНов. Попробуйте через '
   ||greatest(1,ceil(extract(epoch from w.pin_locked_until-now())/60))::int||' мин.');
 end if;
 -- ПИН — ровно 4 цифры. Другой ввод — опечатка, а не догадка: в счёт неудач не идёт.
 if p_pin is null or p_pin!~'^[0-9]{4}$' then return jsonb_build_object('error','Введите ПИН из 4 цифр');end if;
 select array_agg(m) into users from private.ws_match_pin(w.venue_id,p_pin) m;
 if users is null then
  -- Подменный без учётной записи (ПИН кассы в зарплатном учёте): войти не может, отметиться — да.
  if (select count(*) from private.ws_pin_people(w.venue_id,p_pin))=1 then
   return jsonb_build_object('noAccess',true);
  end if;
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','Неверный ПИН');
 end if;
 if cardinality(users)>1 then
  perform private.ws_pin_fail(w.id,p_ip);
  return jsonb_build_object('error','У этого ПИНа несколько сотрудников — обратитесь к управляющему');
 end if;
 u:=users[1];
 -- Станция этому человеку не нужна: войти нельзя, а приход отметить можно (решает сервер).
 if not private.ws_pin_eligible(u,w.venue_id) then
  return jsonb_build_object('noAccess',true);
 end if;
 select email into em from auth.users where id=u;
 return jsonb_build_object('userId',u,'email',em,'name',private.ws_person_name(u));
end $$;
revoke all on function public.workstation_pin_login(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.workstation_pin_login(uuid,text,text,text) to service_role;

do $$ begin
 if has_function_privilege('anon','public.workstation_pin_login(uuid,text,text,text)','execute')
  or has_function_privilege('authenticated','public.workstation_pin_login(uuid,text,text,text)','execute')
  or not has_function_privilege('service_role','public.workstation_pin_login(uuid,text,text,text)','execute') then
  raise exception 'Права на workstation_pin_login выданы неверно';
 end if;
end $$;
