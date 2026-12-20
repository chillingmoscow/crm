-- ПИН сотрудника с заблокированной в auth учётной записью находится, как у всех.
--
-- Баг: у части действующих сотрудников (импорт 15.10.2026: Козлов, Попов, Усманов,
-- Нарзуллаева) в auth.users стоит вечная блокировка — войти в приложение они не могут и
-- не должны. `private.ws_pin_people` (469) отсеивал таких, поэтому их ПИН на станции
-- считался «Неверным» и ещё шёл в счёт неудач (5 за 15 минут — и ввод закрывался на всех).
--
-- Теперь: ПИН находится, а войти на станцию такому сотруднику нельзя
-- (`ws_pin_eligible` = false → `workstation_pin_login` отвечает noAccess → отметка прихода
-- без входа, 494). Сессию станции заблокированной учётной записи GoTrue всё равно не даст.

create or replace function private.ws_pin_people(p_venue uuid, p_pin text)
returns table(user_id uuid, employee_id uuid)
language sql stable security definer
set search_path = public, pg_catalog
as $$
 select uvr.user_id,pe.id from public.user_venue_roles uvr
  join auth.users u on u.id=uvr.user_id
  left join public.payroll_employees pe on pe.venue_id=uvr.venue_id and pe.local_user_id=uvr.user_id
  where uvr.venue_id=p_venue and uvr.status='active' and uvr.fired_at is null
    and uvr.terminal_pin is not null and uvr.terminal_pin=p_pin
 union all
 select null::uuid,e.id from public.payroll_employees e
  where e.venue_id=p_venue and e.casual and e.active
    and e.quickresto_pin is not null and e.quickresto_pin=p_pin
    and not exists(select 1 from public.user_venue_roles x
     where x.user_id=e.local_user_id and x.venue_id=e.venue_id and x.status='active' and x.fired_at is null and x.terminal_pin=p_pin)
$$;

create or replace function private.ws_pin_eligible(u uuid, v uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_catalog
as $$
 select private.ws_has_access(u,v,private.crm_venue_today(v))
  and not exists(select 1 from auth.users au where au.id=u and au.banned_until is not null and au.banned_until>now())
$$;

do $$ begin
 if has_function_privilege('anon','private.ws_pin_people(uuid,text)','execute')
  or has_function_privilege('authenticated','private.ws_pin_eligible(uuid,uuid)','execute') then
  raise exception 'Функции станции не должны вызываться из приложения';
 end if;
end $$;
