-- «Что нового» на рабочей станции (спека docs/superpowers/specs/2026-12-03-station-whats-new-design.md).
-- Сами обновления лежат в приложении (src/content/station-news), здесь — только кто что видел:
-- отметка на человека, не на заведение и не на компьютер.
--
--   private.station_news_seen        — показы после входа и «досмотрено»;
--   public.station_news_state()      — свои отметки;
--   public.station_news_mark(ids,ev) — 'shown' (ещё один показ) или 'done'.
-- Обе функции — только в сессии станции с доступом (private.ws_home_venue).
--
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 503_station_news.sql

create table private.station_news_seen(
 user_id uuid not null references auth.users(id) on delete cascade,
 release_id text not null,
 shows integer not null default 0,
 first_shown_at timestamptz not null default now(),
 done_at timestamptz,
 primary key(user_id,release_id)
);
alter table private.station_news_seen enable row level security;
revoke all on private.station_news_seen from public,anon,authenticated,service_role;

create function public.station_news_state() returns jsonb
 language plpgsql stable security definer set search_path=public,pg_catalog as $$
begin
 perform private.ws_home_venue();
 return coalesce((select jsonb_agg(jsonb_build_object('releaseId',s.release_id,'shows',s.shows,'done',s.done_at is not null)
   order by s.release_id)
  from private.station_news_seen s where s.user_id=(select auth.uid())),'[]'::jsonb);
end $$;

create function public.station_news_mark(p_ids text[],p_event text) returns void
 language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 perform private.ws_home_venue();
 if p_event is null or p_event not in('shown','done') then raise exception 'Неверная отметка';end if;
 if p_ids is null or cardinality(p_ids) not between 1 and 50
   or exists(select 1 from unnest(p_ids) i where i is null or i!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]{1,60}$') then
  raise exception 'Неверный список обновлений';end if;
 insert into private.station_news_seen as s(user_id,release_id,shows,done_at)
  select (select auth.uid()),i,case when p_event='shown' then 1 else 0 end,case when p_event='done' then now() end
  from (select distinct unnest(p_ids) i) x
  on conflict(user_id,release_id) do update set
   shows=least(s.shows+excluded.shows,100),
   done_at=coalesce(s.done_at,excluded.done_at);
 -- Списка обновлений в базе нет (иначе каждое — миграция), поэтому ограничены строки человека:
 -- выдуманными id таблицу не раздуть. Уходят самые старые (id начинается с даты).
 delete from private.station_news_seen d where d.user_id=(select auth.uid()) and d.release_id in(
  select o.release_id from private.station_news_seen o where o.user_id=(select auth.uid())
  order by o.release_id desc offset 500);
end $$;

revoke all on function public.station_news_state() from public,anon,authenticated,service_role;
revoke all on function public.station_news_mark(text[],text) from public,anon,authenticated,service_role;
grant execute on function public.station_news_state() to authenticated;
grant execute on function public.station_news_mark(text[],text) to authenticated;

-- Владелец — тот же, что у функций станции (на проде supabase_admin): иначе они не смогут
-- вызвать private.ws_home_venue.
do $$declare o name;begin
 o:=(select pg_get_userbyid(proowner) from pg_proc where oid='public.station_home_shift()'::regprocedure);
 execute format('alter table private.station_news_seen owner to %I',o);
 execute format('alter function public.station_news_state() owner to %I',o);
 execute format('alter function public.station_news_mark(text[],text) owner to %I',o);
 if not has_function_privilege(o,'private.ws_home_venue()','execute') then
  raise exception 'Владелец функций станции (%) не может вызвать ws_home_venue: применяйте 503 под supabase_admin',o;end if;
 if has_function_privilege('anon','public.station_news_state()','execute')
   or has_function_privilege('anon','public.station_news_mark(text[],text)','execute')
   or has_function_privilege('service_role','public.station_news_mark(text[],text)','execute')
   or not has_function_privilege('authenticated','public.station_news_state()','execute')
   or not has_function_privilege('authenticated','public.station_news_mark(text[],text)','execute')
   or has_table_privilege('authenticated','private.station_news_seen','select') then
  raise exception 'station_news: права не применились';end if;
end $$;
