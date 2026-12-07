-- Портрет гостя и вкусовые категории (миграция 489): позиция — продукт независимо от вида
-- строки; модификаторы, пустые строки, позиции без названия и группы «не считать заказом»
-- не считаются; окна 90 дней / 12 месяцев (вкусы) и 6 / 12 месяцев (приход, столы);
-- «любит» ≥ 50%; последние визиты (и старше года); пересадка; режим выжимки и её пороги;
-- гость без визитов — пустой портрет; без права на
-- подробности — без сумм; стартовый набор категорий; настройка и сохранение (версия,
-- проверки, журнал, пересчёт выжимки brief в метриках и в статистике «Резервов»); права.
-- Всё откатывается.
-- Запуск из корня репозитория:
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/tests/guest-portrait.sql
begin;

create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true)
$f$;
create function pg_temp.fails(sql text,prefix text) returns void language plpgsql as $f$
begin
 begin execute sql;exception when raise_exception then if sqlerrm not like prefix||'%' then raise exception 'FAIL: ожидалась ошибка «%», получено «%»',prefix,sqlerrm;end if;return;end;
 raise exception 'FAIL: ожидалась ошибка «%», вызов прошёл: %',prefix,sql;
end $f$;
create function pg_temp.eq(got jsonb,want jsonb,what text) returns void language plpgsql as $f$
begin if got is distinct from want then raise exception 'FAIL: % — % вместо %',what,coalesce(got::text,'null'),coalesce(want::text,'null');end if;end $f$;

-- Фикстуры: заведение B аккаунта владельца (seed) — активное у владельца; сотрудник B с
-- правом на гостей без права на подробности; зал, столы, группы меню и позиции.
do $$
declare u uuid;a uuid;vb uuid;r uuid;m uuid;h uuid;tz text;ds integer;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();
 insert into public.venues(account_id,name)values(a,'QA guest portrait B')returning id into vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(u,vb,'00000000-0000-0000-0000-000000000001','active');
 update public.profiles set active_venue_id=vb where id=u;
 if public.get_active_venue_id() is distinct from vb then raise exception 'fixture: active venue B';end if;
 insert into public.roles(venue_id,name,code)values(vb,'QA portrait viewer','qa_portrait_viewer')returning id into r;
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where code in('crm.view_guests','crm.view_reservations');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','crm-portrait-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',vb)on conflict(id)do update set active_venue_id=vb;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,vb,r,'active');
 select c.tz,c.day_start into tz,ds from private.crm_hall_clock(vb) c;
 insert into public.venue_halls(venue_id,name)values(vb,'QA Веранда')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,max_guests,quickresto_table_id)values
  (a,vb,h,'P1','QA Камин',4,9901),(a,vb,h,'P2','QA Окно',4,9902);
 insert into public.ingredient_groups(account_id,external_id,name,kind)values
  (a,'qa-pg-hook','QA Кальяны','dish'),(a,'qa-pg-tea','QA Чай и улуны','dish'),(a,'qa-pg-dep','QA Депозит','dish'),
  (a,'qa-pg-lem','QA Лимонады','dish'),(a,'qa-pg-mod','QA Добавки','modifier'),(a,'qa-pg-misc','QA Прочее','dish');
 insert into public.ingredient_groups(account_id,external_id,name,kind,parent_group_id)
  select a,'qa-pg-classic','QA Классика','dish',g.id from public.ingredient_groups g where g.account_id=a and g.external_id='qa-pg-hook';
 insert into public.ingredients(account_id,external_id,name,kind,group_id)
  select a,x.e,x.n,x.k::public.nomenclature_kind_enum,g.id from(values
   ('990001','QA Кальян Классика','dish','qa-pg-hook'),('990002','QA Молочный улун','dish','qa-pg-tea'),
   ('990003','QA Депозит 5000','dish','qa-pg-dep'),('990004','QA Сгущенка','modifier','qa-pg-mod'),
   ('990006','QA Лимонад','dish','qa-pg-lem'),('990007','QA Кальян Мята','dish','qa-pg-classic'),('990008','QA Чипсы','dish','qa-pg-misc'),
   -- Пересозданная позиция: другой продукт с тем же названием.
   ('990009','QA Кальян Классика','dish','qa-pg-hook')
  ) x(e,n,k,grp) join public.ingredient_groups g on g.account_id=a and g.external_id=x.grp;
 perform set_config('test.a',a::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.tz',tz,true);perform set_config('test.ds',ds::text,true);
 perform set_config('test.today',private.crm_venue_today(vb)::text,true);
end $$;
create function pg_temp.today() returns date language sql as $f$ select current_setting('test.today')::date $f$;
create function pg_temp.gid(ext text) returns uuid language sql as $f$
 select id from public.ingredient_groups where account_id=current_setting('test.a')::uuid and external_id=ext
$f$;
create function pg_temp.tid(c text) returns uuid language sql as $f$
 select t.id from public.venue_tables t where t.venue_id=current_setting('test.vb')::uuid and t.code=c
$f$;
-- Время: рабочий день «сегодня − days», minute минут от его начала, по часам заведения.
create function pg_temp.at(days int,minute int) returns timestamptz language sql as $f$
 select ((pg_temp.today()-days)::timestamp+make_interval(hours=>current_setting('test.ds')::integer,mins=>minute)) at time zone current_setting('test.tz')
$f$;
create function pg_temp.mk(name text) returns uuid language sql as $f$
 insert into private.crm_guests(account_id,venue_id,local_data)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,jsonb_build_object('name',name)) returning id
$f$;
create function pg_temp.link(g uuid,qr bigint) returns void language sql as $f$
 insert into private.crm_guest_links(account_id,venue_id,guest_id,qr_id)values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,g,qr)
$f$;
-- Строка чека: [productId, quantity, amount, kind].
create function pg_temp.ln(pid bigint,q numeric,amt numeric,kind text default 'dish') returns jsonb language sql as $f$
 select jsonb_build_object('productId',pid,'quantity',q,'amount',amt,'kind',kind)
$f$;
create function pg_temp.chk(id bigint,qr bigint,days int,total numeric,lines jsonb,qt bigint default null,minute int default null,staff boolean default false) returns void language sql as $f$
 insert into private.crm_guest_checks(account_id,venue_id,order_id,business_date,qr_id,total,lines,qr_table_id,opened_at,staff)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,id,pg_temp.today()-days,qr,total,lines,qt,
  case when minute is not null then pg_temp.at(days,minute) end,staff)
$f$;
-- Завершённый резерв: строка его стола открыта (released_at — только у стола, освобождённого
-- пересадкой); active=false — чтобы не пересечься по времени с данными стенда.
create function pg_temp.res(g uuid,days int,minute int,tbl text) returns uuid language plpgsql as $f$
declare r uuid;t timestamptz:=pg_temp.at(days,minute);begin
 insert into public.reservations(account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,arrived_at,finished_at,channel)
 values(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,g,pg_temp.today()-days,t,120,2,'finished',t,t+interval '2 hours','call') returning id into r;
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active,since,released_at)
 values(current_setting('test.a')::uuid,r,pg_temp.tid(tbl),tstzrange(t,t+interval '2 hours'),false,t,null);
 return r;
end $f$;
-- Настройка категорий для теста: Кальян (группа кальянов), Чай, Лимонады; депозит — «не считать заказом».
create function pg_temp.cfg() returns jsonb language sql as $f$
 select jsonb_build_object('categories',jsonb_build_array(
   jsonb_build_object('id','11111111-1111-4111-8111-111111111111','name','QA Кальян'),
   jsonb_build_object('id','22222222-2222-4222-8222-222222222222','name','QA Чай'),
   jsonb_build_object('id','33333333-3333-4333-8333-333333333333','name','QA Лимонады')),
  'groups',jsonb_build_array(
   jsonb_build_object('id',pg_temp.gid('qa-pg-hook'),'categoryId','11111111-1111-4111-8111-111111111111','ignored',false),
   jsonb_build_object('id',pg_temp.gid('qa-pg-tea'),'categoryId','22222222-2222-4222-8222-222222222222','ignored',false),
   jsonb_build_object('id',pg_temp.gid('qa-pg-lem'),'categoryId','33333333-3333-4333-8333-333333333333','ignored',false),
   jsonb_build_object('id',pg_temp.gid('qa-pg-dep'),'categoryId',null,'ignored',true)))
$f$;
create function pg_temp.ver() returns integer language sql as $f$
 select (public.crm_guest_taste_config(current_setting('test.vb')::uuid)->>'version')::integer
$f$;
create function pg_temp.p(g uuid) returns jsonb language sql as $f$
 select public.crm_guest_portrait_get(current_setting('test.vb')::uuid,g)
$f$;

-- 1. Стартовый набор: по подстроке названия своей группы или предка; депозит — «не считать
-- заказом»; группа только с модификаторами и группа без совпадений — без строки. Повторный
-- засев аккаунту с категориями ничего не делает.
do $$
declare a uuid:=current_setting('test.a')::uuid;n integer;begin
 if not exists(select 1 from private.crm_guest_taste_categories k where k.account_id=a) then raise exception 'FAIL: migration did not seed account';end if;
 begin
  delete from private.crm_guest_taste_groups where account_id=a;delete from private.crm_guest_taste_categories where account_id=a;
  n:=private.crm_guest_taste_seed(a);
  if n<>8 or (select string_agg(name,',' order by sort) from private.crm_guest_taste_categories where account_id=a)
   <>'Настойки,Коктейли,Лимонады,Чай,Кофе,Кальян,Еда,Пиво и сидр' then raise exception 'FAIL: seed categories %',n;end if;
  if (select k.name from private.crm_guest_taste_groups t join private.crm_guest_taste_categories k on k.account_id=t.account_id and k.id=t.category_id
    where t.account_id=a and t.group_id=pg_temp.gid('qa-pg-hook')) is distinct from 'Кальян'
   or (select k.name from private.crm_guest_taste_groups t join private.crm_guest_taste_categories k on k.account_id=t.account_id and k.id=t.category_id
    where t.account_id=a and t.group_id=pg_temp.gid('qa-pg-classic')) is distinct from 'Кальян'
   or (select k.name from private.crm_guest_taste_groups t join private.crm_guest_taste_categories k on k.account_id=t.account_id and k.id=t.category_id
    where t.account_id=a and t.group_id=pg_temp.gid('qa-pg-tea')) is distinct from 'Чай'
   or (select k.name from private.crm_guest_taste_groups t join private.crm_guest_taste_categories k on k.account_id=t.account_id and k.id=t.category_id
    where t.account_id=a and t.group_id=pg_temp.gid('qa-pg-lem')) is distinct from 'Лимонады'
   or not (select t.ignored and t.category_id is null from private.crm_guest_taste_groups t where t.account_id=a and t.group_id=pg_temp.gid('qa-pg-dep'))
   or exists(select 1 from private.crm_guest_taste_groups t where t.account_id=a and t.group_id in(pg_temp.gid('qa-pg-mod'),pg_temp.gid('qa-pg-misc'))) then
   raise exception 'FAIL: seed groups';end if;
  if private.crm_guest_taste_seed(a)<>0 then raise exception 'FAIL: second seed';end if;
  raise exception 'QA rollback seed';
 exception when raise_exception then if sqlerrm<>'QA rollback seed' then raise;end if;
 end;
 raise notice 'PASS: starter seed';
end $$;

-- 2. Настройка и сохранение: форма ответа, только владелец, проверки, версия, журнал.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;c jsonb;v integer;v2 integer;g jsonb;begin
 c:=public.crm_guest_taste_config(vb);
 if jsonb_typeof(c->'categories')<>'array' or jsonb_typeof(c->'groups')<>'array' or jsonb_typeof(c->'unassigned')<>'number' or jsonb_typeof(c->'version')<>'number' then
  raise exception 'FAIL: config shape %',c;end if;
 v:=(c->>'version')::integer;
 v2:=public.crm_guest_taste_save(vb,pg_temp.cfg(),v);
 if v2<>v+1 or pg_temp.ver()<>v+1 then raise exception 'FAIL: version % → %',v,v2;end if;
 if (select count(*) from public.audit_logs l where l.action_code='crm.guest.taste_saved' and l.entity_id=current_setting('test.a')::uuid and (l.details->>'version')::integer=v2)<>1 then
  raise exception 'FAIL: audit taste_saved';end if;
 c:=public.crm_guest_taste_config(vb);
 if (select string_agg(e->>'name',',' order by (e->>'sort')::integer) from jsonb_array_elements(c->'categories') e)<>'QA Кальян,QA Чай,QA Лимонады' then raise exception 'FAIL: categories %',c->'categories';end if;
 select e into g from jsonb_array_elements(c->'groups') e where e->>'id'=pg_temp.gid('qa-pg-hook')::text;
 if g->>'categoryId'<>'11111111-1111-4111-8111-111111111111' or g->'ignored'<>'false' or g->'dishes'<>'2' or g->>'name'<>'QA Кальяны' then raise exception 'FAIL: group %',g;end if;
 select e into g from jsonb_array_elements(c->'groups') e where e->>'id'=pg_temp.gid('qa-pg-dep')::text;
 if g->'ignored'<>'true' or g->'categoryId'<>'null' then raise exception 'FAIL: ignored group %',g;end if;
 select e into g from jsonb_array_elements(c->'groups') e where e->>'id'=pg_temp.gid('qa-pg-classic')::text;
 if g->>'parent'<>'QA Кальяны' or g->'categoryId'<>'null' then raise exception 'FAIL: subgroup %',g;end if;
 -- Группа только с модификаторами в настройке не показывается; unassigned — группы без отметки.
 if exists(select 1 from jsonb_array_elements(c->'groups') e where e->>'id'=pg_temp.gid('qa-pg-mod')::text) then raise exception 'FAIL: modifier group listed';end if;
 if (c->>'unassigned')::integer<>(select count(*) from jsonb_array_elements(c->'groups') e where e->'categoryId'='null' and e->'ignored'='false') or (c->>'unassigned')::integer<2 then
  raise exception 'FAIL: unassigned %',c->'unassigned';end if;
 -- Повтор того же сохранения со старой версией — без записи; другое со старой — отказ.
 if public.crm_guest_taste_save(vb,pg_temp.cfg(),v)<>v2 or pg_temp.ver()<>v2 then raise exception 'FAIL: idempotent repeat';end if;
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{categories,0,name}','"QA Кальяны"'),v),'Настройки изменились, обновите страницу');
 -- Проверки.
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,'[]',v2),'Проверьте вкусовые категории');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,pg_temp.cfg()||'{"extra":1}',v2),'Проверьте вкусовые категории');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{categories,0,name}','"  "'),v2),'Название категории — от 1 до 60 знаков');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{categories,1,name}','"qa кальян"'),v2),'Категории называются одинаково');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{categories,0,id}','"bogus"'),v2),'Проверьте вкусовые категории');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{groups,3,categoryId}','"11111111-1111-4111-8111-111111111111"'),v2),'Группа меню — либо в категории, либо «не считать заказом»');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{groups,0,categoryId}','"44444444-4444-4444-8444-444444444444"'),v2),'Проверьте вкусовые категории');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{groups,0,id}',to_jsonb(gen_random_uuid())),v2),'Группа меню не найдена');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{groups,0,ignored}','"нет"'),v2),'Проверьте вкусовые категории');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,jsonb_set(pg_temp.cfg(),'{groups,0}',(pg_temp.cfg()->'groups'->0)-'categoryId'),v2),'Проверьте вкусовые категории');
 if pg_temp.ver()<>v2 then raise exception 'FAIL: rejected config saved';end if;
 -- Не владелец: ни настройки, ни сохранения.
 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select public.crm_guest_taste_config(%L)',vb),'Вкусовые категории изменяет владелец');
 perform pg_temp.fails(format('select public.crm_guest_taste_save(%L,%L,%s)',vb,pg_temp.cfg(),v2),'Вкусовые категории изменяет владелец');
 perform pg_temp.as_user(current_setting('test.u'));
 raise notice 'PASS: taste config and save';
end $$;

-- 3. Портрет. g1 — завсегдатай (окно вкусов 90 дней, приход и столы — 6 месяцев); g2 —
-- редкий (окна — 12 месяцев); g3 — без визитов.
do $$
declare g1 uuid;g2 uuid;g3 uuid;p jsonb;lv jsonb;begin
 g1:=pg_temp.mk('QA PG regular');perform pg_temp.link(g1,8701);
 -- День 5: кальян (вид dish), модификатор, депозит, позиция без названия, ещё модификатор
 -- без вида строки (вид номенклатуры — модификатор).
 perform pg_temp.chk(88001,8701,5,6600,jsonb_build_array(pg_temp.ln(990001,1,1500),pg_temp.ln(990004,1,100,'modifier'),pg_temp.ln(990003,1,5000),
  pg_temp.ln(990005,1,100,'other'),pg_temp.ln(990004,1,0,null)),9901,720);
 -- День 10: тот же кальян в старом чеке без вида строки и улун ×2; второй чек того же дня — улун.
 perform pg_temp.chk(88002,8701,10,2000,jsonb_build_array(pg_temp.ln(990001,1,1500,null),pg_temp.ln(990002,2,500)),9901,750);
 perform pg_temp.chk(88003,8701,10,500,jsonb_build_array(pg_temp.ln(990002,1,500)),9901,800);
 -- День 20: улун, лимонад, кальян с нулём и количества, и суммы (не позиция).
 perform pg_temp.chk(88004,8701,20,1000,jsonb_build_array(pg_temp.ln(990002,1,500),pg_temp.ln(990006,1,500),pg_temp.ln(990001,0,0)),9902,720);
 -- Дни 100 и 200 — вне 90 дней (вкусы — только за 90: там 3 дня с чеками); день 200 — вне 6 месяцев.
 perform pg_temp.chk(88005,8701,100,1500,jsonb_build_array(pg_temp.ln(990001,1,1500)),9902,720);
 perform pg_temp.chk(88006,8701,200,1500,jsonb_build_array(pg_temp.ln(990001,1,1500)),9902,720);
 -- Чек сотрудника по той же карте — не визит.
 perform pg_temp.chk(88007,8701,3,9999,jsonb_build_array(pg_temp.ln(990006,5,2500)),9902,720,true);
 -- Резерв за столом P1 два дня назад, без чека.
 perform pg_temp.res(g1,2,780,'P1');

 g2:=pg_temp.mk('QA PG rare');perform pg_temp.link(g2,8702);
 perform pg_temp.chk(88011,8702,30,1200,jsonb_build_array(pg_temp.ln(990001,1,1200)),9901,600);
 perform pg_temp.chk(88012,8702,150,800,jsonb_build_array(pg_temp.ln(990002,1,800)),9901,660);
 perform pg_temp.chk(88013,8702,400,3000,jsonb_build_array(pg_temp.ln(990001,1,3000)),9901,600);
 perform pg_temp.res(g2,250,690,'P2');
 g3:=pg_temp.mk('QA PG none');
 perform set_config('test.g1',g1::text,true);perform set_config('test.g2',g2::text,true);perform set_config('test.g3',g3::text,true);

 p:=pg_temp.p(g1);
 perform pg_temp.eq(p->'came','6','g1 came (дни 2,5,10,20,100,200; чек сотрудника — не визит)');
 perform pg_temp.eq(p->'visits12m','6','g1 visits12m');
 perform pg_temp.eq(p->'firstVisit',to_jsonb(pg_temp.today()-200),'g1 firstVisit');
 -- Средний чек — по дням с чеками: (6600 + 2500 + 1000 + 1500 + 1500) / 5.
 perform pg_temp.eq(p->'avgCheck12m','2620.00','g1 avgCheck12m');
 perform pg_temp.eq(p->'checks12m','5','g1 checks12m (дни с чеками за год)');
 -- Вкусы за 90 дней (3 дня с чеками): кальян — одна строка (dish и пустой вид), 2 из 3;
 -- улун 2 из 3 (два чека дня 10 — один визит); лимонад 1 из 3; депозит, модификатор, без
 -- названия и нулевая строка — нет; дни 100 и 200 — вне окна.
 perform pg_temp.eq(p->'items','[{"name":"QA Кальян Классика","share":67,"visits":2},{"name":"QA Молочный улун","share":67,"visits":2},{"name":"QA Лимонад","share":33,"visits":1}]','g1 items');
 perform pg_temp.eq(p->'loves','[{"name":"QA Кальян","share":67},{"name":"QA Чай","share":67}]','g1 loves (лимонады 33% — нет)');
 -- Столы за 6 месяцев (5 дней со столом): P1 — дни 2,5,10; P2 — 20,100; день 200 — вне окна.
 perform pg_temp.eq(p->'tables','[{"hall":"QA Веранда","name":"P1","title":"QA Камин","visits":3},{"hall":"QA Веранда","name":"P2","title":"QA Окно","visits":2}]','g1 tables');
 -- Приход за 6 месяцев: самое раннее за день (день 10 — 750, не 800), резерв — по приходу.
 perform pg_temp.eq(p->'arrivals',jsonb_build_array(
  jsonb_build_array(extract(isodow from pg_temp.today()-2)::int,780),jsonb_build_array(extract(isodow from pg_temp.today()-5)::int,720),
  jsonb_build_array(extract(isodow from pg_temp.today()-10)::int,750),jsonb_build_array(extract(isodow from pg_temp.today()-20)::int,720),
  jsonb_build_array(extract(isodow from pg_temp.today()-100)::int,720)),'g1 arrivals');
 -- Последние 5 визитов: резерв без чека, день 5 (позиции без депозита и модификаторов), …
 lv:=p->'lastVisits';
 perform pg_temp.eq(to_jsonb(jsonb_array_length(lv)),'5','g1 lastVisits count');
 perform pg_temp.eq(lv->0,jsonb_build_object('date',pg_temp.today()-2,'tables','["P1"]'::jsonb,'total',null,'items','[]'::jsonb,'kind','reservation'),'g1 last visit (резерв)');
 perform pg_temp.eq(lv->1,jsonb_build_object('date',pg_temp.today()-5,'tables','["P1"]'::jsonb,'total',6600,'items','[{"name":"QA Кальян Классика","quantity":1}]'::jsonb,'kind','check'),'g1 visit day 5');
 perform pg_temp.eq(lv->2->'items','[{"name":"QA Молочный улун","quantity":3},{"name":"QA Кальян Классика","quantity":1}]','g1 visit day 10 items');
 perform pg_temp.eq(lv->2->'total','2500','g1 visit day 10 total');
 perform pg_temp.eq(lv->4->'date',to_jsonb(pg_temp.today()-100),'g1 5th visit');
 perform pg_temp.eq(p->'dayStart',to_jsonb(current_setting('test.ds')::integer),'dayStart');

 -- g2: в 90 днях один день с чеками — вкусы за 12 месяцев (дни 30 и 150; 400 — вне года;
 -- резерв дня 250 без чека долю не размывает): кальян и улун по 1 из 2 = 50% — «любит» оба.
 p:=pg_temp.p(g2);
 perform pg_temp.eq(p->'came','4','g2 came');
 perform pg_temp.eq(p->'visits12m','3','g2 visits12m');
 perform pg_temp.eq(p->'items','[{"name":"QA Кальян Классика","share":50,"visits":1},{"name":"QA Молочный улун","share":50,"visits":1}]','g2 items');
 perform pg_temp.eq(p->'loves','[{"name":"QA Кальян","share":50},{"name":"QA Чай","share":50}]','g2 loves (50% — граница)');
 perform pg_temp.eq(p->'avgCheck12m','1000.00','g2 avgCheck12m');
 perform pg_temp.eq(p->'checks12m','2','g2 checks12m (день 400 — вне года)');
 -- Приход и столы: за 6 месяцев 2 визита — окно 12 месяцев (дни 30, 150, 250).
 perform pg_temp.eq(to_jsonb(jsonb_array_length(p->'arrivals')),'3','g2 arrivals 12m');
 perform pg_temp.eq(p->'tables','[{"hall":"QA Веранда","name":"P1","title":"QA Камин","visits":2},{"hall":"QA Веранда","name":"P2","title":"QA Окно","visits":1}]','g2 tables 12m');
 perform pg_temp.eq(to_jsonb(jsonb_array_length(p->'lastVisits')),'4','g2 lastVisits');

 -- g3: без визитов — пустой портрет, без ошибок и без долей.
 perform pg_temp.eq(pg_temp.p(g3)-'dayStart'-'metrics','{"came":0,"visitDays":0,"items":[],"loves":[],"tables":[],"arrivals":[],"checks12m":0,"visits12m":0,"firstVisit":null,"lastVisits":[],"avgCheck12m":null}','g3 empty');
 -- Объединённая карточка — портрет оставшейся (не пустой).
 g3:=pg_temp.mk('QA PG merged');
 update private.crm_guests set merged_into=g1 where id=g3;
 perform pg_temp.eq(pg_temp.p(g3),pg_temp.p(g1),'merged card shows kept guest portrait');
 -- Чужой или несуществующий гость.
 perform pg_temp.fails(format('select public.crm_guest_portrait_get(%L,%L)',current_setting('test.vb'),gen_random_uuid()),'Гость недоступен');
 raise notice 'PASS: portrait windows, items, loves, tables, arrivals, last visits, empty';
end $$;

-- 3а. Позиция — по названию: два продукта с одним названием (пересозданная позиция) — одна
-- строка; визиты — дни с любым из них; в один день оба — одна строка с суммой количества.
do $$
declare g uuid;p jsonb;begin
 g:=pg_temp.mk('QA PG renamed');perform pg_temp.link(g,8705);
 perform pg_temp.chk(88021,8705,7,1000,jsonb_build_array(pg_temp.ln(990001,1,1000)));
 perform pg_temp.chk(88022,8705,8,2000,jsonb_build_array(pg_temp.ln(990009,2,2000)));
 perform pg_temp.chk(88023,8705,9,2000,jsonb_build_array(pg_temp.ln(990001,1,1000),pg_temp.ln(990009,1,1000)));
 perform pg_temp.chk(88024,8705,12,500,jsonb_build_array(pg_temp.ln(990002,1,500)));
 p:=pg_temp.p(g);
 perform pg_temp.eq(p->'items','[{"name":"QA Кальян Классика","share":75,"visits":3},{"name":"QA Молочный улун","share":25,"visits":1}]','items by name');
 perform pg_temp.eq(p->'lastVisits'->1->'items','[{"name":"QA Кальян Классика","quantity":2}]','last visit: two products of one name summed');
 perform pg_temp.eq(p->'lastVisits'->2->'items','[{"name":"QA Кальян Классика","quantity":2}]','last visit: renamed product');
 perform pg_temp.eq(p->'loves','[{"name":"QA Кальян","share":75}]','loves by name group');
 raise notice 'PASS: positions grouped by name';
end $$;

-- 3б. Вход портрета — год и дни пяти последних визитов: визит старше года в «Последних
-- визитах» — с позициями, столом и суммой. Пересадка: стол, освобождённый пересадкой, — не
-- стол визита. Режим выжимки — без прихода и последних визитов, остальное как у карточки.
-- Выжимка: стол — от 2 визитов за ним, позиции и категории — от 2 дней с чеками за год.
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;g1 uuid:=current_setting('test.g1')::uuid;
 g2 uuid:=current_setting('test.g2')::uuid;g uuid;r uuid;p jsonb;q jsonb;begin
 perform pg_temp.eq(pg_temp.p(g2)->'lastVisits'->3,jsonb_build_object('date',pg_temp.today()-400,'tables','["P1"]'::jsonb,'total',3000,
  'items','[{"name":"QA Кальян Классика","quantity":1}]'::jsonb,'kind','check'),'visit older than a year in lastVisits');
 g:=pg_temp.mk('QA PG reseated');perform pg_temp.link(g,8706);
 r:=pg_temp.res(g,3,700,'P1');
 insert into public.reservation_tables(account_id,reservation_id,table_id,period,active,since,released_at)
 values(a,r,pg_temp.tid('P2'),tstzrange(pg_temp.at(3,640),pg_temp.at(3,700)),false,pg_temp.at(3,640),pg_temp.at(3,700));
 perform pg_temp.chk(88031,8706,3,900,jsonb_build_array(pg_temp.ln(990002,1,900)));
 p:=pg_temp.p(g);
 perform pg_temp.eq(p->'tables','[{"hall":"QA Веранда","name":"P1","title":"QA Камин","visits":1}]','reseated: released table is not a visit table');
 perform pg_temp.eq(p->'lastVisits'->0->'tables','["P1"]','reseated: last visit tables');
 perform pg_temp.eq(private.crm_guest_portrait_brief(p),'{"items":[],"loves":[],"table":null}','brief after one visit is empty');
 perform pg_temp.eq(private.crm_guest_portrait_brief(pg_temp.p(g2)),
  '{"items":["QA Кальян Классика","QA Молочный улун"],"loves":["QA Кальян","QA Чай"],"table":"P1"}','brief of rare guest (2 checks, P1 twice)');
 select x.portrait into q from private.crm_guest_portrait(a,vb,array[g1],true) x;
 p:=pg_temp.p(g1);
 perform pg_temp.eq(q->'arrivals','[]','brief mode: no arrivals');
 perform pg_temp.eq(q->'lastVisits','[]','brief mode: no last visits');
 perform pg_temp.eq(q-'arrivals'-'lastVisits',p-'arrivals'-'lastVisits'-'dayStart'-'metrics','brief mode: rest as in the card');
 raise notice 'PASS: input window, reseated tables, brief mode and thresholds';
end $$;

-- 3а. Визиты — одно правило с метриками (493): чек накоплений Quick Resto, которого нет среди
-- чеков 480, — визит (без стола, позиций, суммы); чек накоплений, который есть в 480, второй раз
-- не считается; день чека накоплений совпал с резервом — один визит. «Последний визит» Notion —
-- по правилу метрик: визит (came) только если раньше первого нашего и (или наших нет и карточка
-- в заведении); в «Последних визитах» виден, если не совпал с днём чека. В каждом случае
-- came/firstVisit/visits12m портрета сравниваются с metrics.visits_total/first_visit/visits_12m.
create function pg_temp.notion(g uuid,days int) returns void language sql as $f$
 delete from private.crm_guest_origins where guest_id=g;
 insert into private.crm_guest_origins(account_id,guest_id,source,external_id,data)
 select current_setting('test.a')::uuid,g,'notion','qa-one-rule-'||g,jsonb_build_object('fields',jsonb_build_object('Последний визит',to_char(pg_temp.today()-days,'YYYY-MM-DD')||'T12:00:00.000Z'))
 where days is not null
$f$;
create function pg_temp.same_as_metrics(g uuid,what text) returns jsonb language plpgsql as $f$
declare vb uuid:=current_setting('test.vb')::uuid;p jsonb;m private.crm_guest_metrics;begin
 perform public.crm_guest_metrics_refresh(vb,array[g]);
 p:=pg_temp.p(g);
 select * into m from private.crm_guest_metrics x where x.venue_id=vb and x.guest_id=g;
 perform pg_temp.eq(p->'came',to_jsonb(m.visits_total),what||': came = visits_total');
 perform pg_temp.eq(p->'firstVisit',to_jsonb(m.first_visit),what||': firstVisit = first_visit');
 perform pg_temp.eq(p->'visits12m',to_jsonb(m.visits_12m),what||': visits12m = visits_12m');
 -- «Последний» карточки (crm_guest_seen) — самый поздний день списка.
 perform pg_temp.eq(to_jsonb((select s.last_visit from private.crm_guest_seen(current_setting('test.a')::uuid,array[g],vb) s)),p->'lastVisits'->0->'date',what||': «Последний» = первая строка');
 return p;
end $f$;
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;g uuid;p jsonb;lv jsonb;begin
 g:=pg_temp.mk('QA PG one rule');perform pg_temp.link(g,8801);
 perform pg_temp.chk(880101,8801,60,1000,jsonb_build_array(pg_temp.ln(9001,1,1000)));
 perform pg_temp.res(g,30,700,'P1');
 insert into private.crm_guest_qr_checks(account_id,venue_id,tran_id,order_id,qr_id,reg_time,total,approved)values
  (a,vb,'qa-one-rule-1',880101,8801,pg_temp.at(60,600),1000,true),   -- он же в 480
  (a,vb,'qa-one-rule-2',880102,8801,pg_temp.at(120,600),500,true),    -- только накопления
  (a,vb,'qa-one-rule-3',880103,8801,pg_temp.at(30,650),700,true),     -- день резерва
  (a,vb,'qa-one-rule-4',880104,8801,pg_temp.at(200,600),300,false);   -- не подтверждён — не визит
 -- Без Notion: дни 120 (накопления), 60 (чек), 30 (резерв + накопления).
 p:=pg_temp.same_as_metrics(g,'no notion');lv:=p->'lastVisits';
 perform pg_temp.eq(p->'came','3','no notion: came');
 perform pg_temp.eq(p->'visitDays','3','no notion: visitDays');
 perform pg_temp.eq(p->'firstVisit',to_jsonb(pg_temp.today()-120),'no notion: firstVisit — чек накоплений');
 perform pg_temp.eq(lv->0->'kind','"reservation"','one rule: день резерва и чека накоплений — один визит');
 perform pg_temp.eq(lv->1->'kind','"check"','one rule: чек 480');
 perform pg_temp.eq(lv->2,jsonb_build_object('date',pg_temp.today()-120,'tables','[]'::jsonb,'total',null,'items','[]'::jsonb,'kind','accrual'),'one rule: накопления');
 -- Notion в день чека: тот же визит.
 perform pg_temp.notion(g,60);
 p:=pg_temp.same_as_metrics(g,'notion on a check day');
 perform pg_temp.eq(p->'came','3','notion on a check day: came');perform pg_temp.eq(p->'visitDays','3','notion on a check day: visitDays');
 -- Notion между визитами: в список входит, в счётчик нет.
 perform pg_temp.notion(g,90);
 p:=pg_temp.same_as_metrics(g,'notion between');
 perform pg_temp.eq(p->'came','3','notion between: came');perform pg_temp.eq(p->'visitDays','4','notion between: visitDays');
 -- Notion позже последнего: он «Последний» и первая строка списка, в счётчик не входит.
 perform pg_temp.notion(g,10);
 p:=pg_temp.same_as_metrics(g,'notion after last');lv:=p->'lastVisits';
 perform pg_temp.eq(p->'came','3','notion after last: came');perform pg_temp.eq(p->'visitDays','4','notion after last: visitDays');
 perform pg_temp.eq(lv->0,jsonb_build_object('date',pg_temp.today()-10,'tables','[]'::jsonb,'total',null,'items','[]'::jsonb,'kind','notion'),'notion after last: строка списка');
 -- Notion раньше первого нашего визита: ещё один визит, и он же «Первый».
 perform pg_temp.notion(g,300);
 p:=pg_temp.same_as_metrics(g,'notion before first');
 perform pg_temp.eq(p->'came','4','notion before first: came');perform pg_temp.eq(p->'firstVisit',to_jsonb(pg_temp.today()-300),'notion before first: firstVisit');
 -- Гость только с Notion: визит, если карточка в этом заведении (mk — в заведении B).
 g:=pg_temp.mk('QA PG notion only');perform pg_temp.notion(g,15);
 p:=pg_temp.same_as_metrics(g,'notion only');
 perform pg_temp.eq(p->'came','1','notion only: came');perform pg_temp.eq(p->'visitDays','1','notion only: visitDays');
 -- Один чек и Notion на соседний день позже: «Приходили» 1 (и статус «Новый» по visits_total=1).
 g:=pg_temp.mk('QA PG one check + notion');perform pg_temp.link(g,8802);
 perform pg_temp.chk(880201,8802,6,900,jsonb_build_array(pg_temp.ln(9001,1,900)));
 perform pg_temp.notion(g,5);
 p:=pg_temp.same_as_metrics(g,'one check + notion next day');
 perform pg_temp.eq(p->'came','1','one check + notion next day: came');
 raise notice 'PASS: one rule';
end $$;

-- 4. Без права на подробности: позиции, категории, столы, время и визиты — есть; сумм нет.
do $$
declare p jsonb;begin
 perform pg_temp.as_user(current_setting('test.m'));
 if public.has_permission('crm.view_guest_details') or not public.has_permission('crm.view_guests') then raise exception 'fixture: viewer rights';end if;
 p:=pg_temp.p(current_setting('test.g1')::uuid);
 if p?'avgCheck12m' or exists(select 1 from jsonb_array_elements(p->'lastVisits') e where e?'total') then raise exception 'FAIL: sums leaked without details %',p;end if;
 if jsonb_array_length(p->'items')<>3 or jsonb_array_length(p->'loves')<>2 or jsonb_array_length(p->'tables')<>2 or jsonb_array_length(p->'lastVisits')<>5
  or p->'came'<>'6' or jsonb_array_length(p->'lastVisits'->1->'items')<>1 then raise exception 'FAIL: viewer lost portrait %',p;end if;
 perform pg_temp.as_user(current_setting('test.u'));
 raise notice 'PASS: portrait without details has no sums';
end $$;

-- 5. Выжимка в метриках: пишется пересчётом, сохранение категорий её пересчитывает; в
-- статистике «Резервов» — рядом со статусом.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;a uuid:=current_setting('test.a')::uuid;g1 uuid:=current_setting('test.g1')::uuid;v integer;b jsonb;begin
 -- Депозит снова «не отнесён»: в выжимке он третий (1 из 3, по алфавиту раньше лимонада).
 v:=public.crm_guest_taste_save(vb,jsonb_set(pg_temp.cfg(),'{groups}',(pg_temp.cfg()->'groups')-3),pg_temp.ver());
 perform public.crm_guest_metrics_refresh(vb);
 b:=(select m.brief from private.crm_guest_metrics m where m.venue_id=vb and m.guest_id=g1);
 perform pg_temp.eq(b,'{"items":["QA Кальян Классика","QA Молочный улун","QA Депозит 5000"],"loves":["QA Кальян","QA Чай"],"table":"P1"}','brief before');
 -- Сохранение категорий (депозит — «не считать заказом») пересчитывает выжимку сразу.
 perform public.crm_guest_taste_save(vb,pg_temp.cfg(),pg_temp.ver());
 b:=(select m.brief from private.crm_guest_metrics m where m.venue_id=vb and m.guest_id=g1);
 perform pg_temp.eq(b,'{"items":["QA Кальян Классика","QA Молочный улун","QA Лимонад"],"loves":["QA Кальян","QA Чай"],"table":"P1"}','brief after taste save');
 -- Выжимка — по гостям тоже (пересчёт после посадки).
 update private.crm_guest_metrics set brief=null where venue_id=vb and guest_id=g1;
 perform public.crm_guest_metrics_refresh(vb,array[g1]);
 perform pg_temp.eq((select m.brief from private.crm_guest_metrics m where m.venue_id=vb and m.guest_id=g1)->'table','"P1"','brief by guest');
 -- «Резервы» и поиск: brief вместе со status (активное заведение B); гость без визитов — null.
 perform pg_temp.eq((select s.stats->'brief' from private.crm_guest_stats_many(a,array[g1]) s),b,'stats_many brief');
 if (select s.stats->>'status' from private.crm_guest_stats_many(a,array[g1]) s) is null then raise exception 'FAIL: stats_many lost status';end if;
 perform pg_temp.eq((select s.stats->'brief' from private.crm_guest_stats_many(a,array[current_setting('test.g3')::uuid]) s),'null','stats_many brief without visits');
 -- Карточка и список читают статус по-прежнему.
 if public.crm_guest_detail(vb,g1)->>'status' is null then raise exception 'FAIL: detail status';end if;
 -- Метрики — для статуса и порогов (rules — все пороги заведения, для пояснения статусов).
 perform pg_temp.eq(pg_temp.p(g1)->'metrics',(select jsonb_build_object('visitsTotal',m.visits_total,'firstVisit',m.first_visit,
   'visits12m',m.visits_12m,'visits90d',m.visits_90d,'visitsPrev90d',m.visits_prev_90d,'avgCheck12m',m.avg_check_12m,'avgCheck90d',m.avg_check_90d,
   'trendDays',r->'trendDays','trendRatio',r->'trendRatio','trendMin',r->'trendMin','rules',r)
  from private.crm_guest_metrics m cross join private.crm_guest_status_rules(vb) r where m.venue_id=vb and m.guest_id=g1),'portrait metrics');
 if pg_temp.p(g1)->'metrics'->'trendMin' is null then raise exception 'FAIL: portrait metrics without trend rules';end if;
 -- Без права на подробности — метрики без средних чеков.
 perform pg_temp.as_user(current_setting('test.m'));
 if pg_temp.p(g1)->'metrics'?|array['avgCheck12m','avgCheck90d'] or not pg_temp.p(g1)->'metrics'?'visits90d' then raise exception 'FAIL: metrics sums without details %',pg_temp.p(g1)->'metrics';end if;
 perform pg_temp.as_user(current_setting('test.u'));
 if pg_temp.p(g1)->'metrics'->'visitsTotal' is null then raise exception 'FAIL: portrait metrics empty';end if;
 perform pg_temp.eq(pg_temp.p(current_setting('test.g3')::uuid)->'metrics','null','portrait metrics without visits');
 raise notice 'PASS: brief in metrics and hall stats, metrics in portrait';
end $$;

-- 5а. Любимые столы (миграция 498) — одно правило с портретом: чеки и резервы, рабочие дни,
-- окно 6 месяцев (если в нём 3 дня и больше, иначе 12), от двух визитов, не больше трёх,
-- чаще — первыми; архивный стол не называется. Поиск гостя отдаёт те же столы, а заметку и
-- анкету — только с правом на подробности.
create function pg_temp.fav(g uuid) returns jsonb language sql as $f$
 select coalesce((select jsonb_agg(t.code order by x.n) from private.crm_guest_fav_tables(current_setting('test.a')::uuid,current_setting('test.vb')::uuid,array[g]) f
   cross join lateral jsonb_array_elements_text(f.ids) with ordinality x(id,n) join public.venue_tables t on t.id=x.id::uuid where f.guest_id=g),'[]')
$f$;
do $$
declare a uuid:=current_setting('test.a')::uuid;vb uuid:=current_setting('test.vb')::uuid;g uuid;h uuid;r uuid;x jsonb;i integer;begin
 perform pg_temp.as_user(current_setting('test.u'));
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,max_guests,quickresto_table_id)
  select a,vb,t.hall_id,v.c,'QA '||v.c,4,v.q from public.venue_tables t,(values('P3',9903),('P4',9904))v(c,q) where t.id=pg_temp.tid('P1');
 -- Только чеки, два дня.
 g:=pg_temp.mk('QA FAV checks');perform pg_temp.link(g,97801);
 perform pg_temp.chk(88101,97801,5,100,'[]',9901);
 perform pg_temp.eq(pg_temp.fav(g),'[]','fav: one visit');
 perform pg_temp.chk(88102,97801,5,100,'[]',9901);
 perform pg_temp.eq(pg_temp.fav(g),'[]','fav: two checks of one day are one visit');
 perform pg_temp.chk(88103,97801,10,100,'[]',9901);
 perform pg_temp.eq(pg_temp.fav(g),'["P1"]','fav: two days by checks only');
 -- Чек и резерв одного дня — один визит; чек и резерв разных дней — два.
 g:=pg_temp.mk('QA FAV mixed');perform pg_temp.link(g,97802);
 perform pg_temp.res(g,3,700,'P2');perform pg_temp.chk(88111,97802,3,100,'[]',9902);
 perform pg_temp.eq(pg_temp.fav(g),'[]','fav: check and reservation of one day');
 perform pg_temp.chk(88112,97802,9,100,'[]',9902);
 perform pg_temp.eq(pg_temp.fav(g),'["P2"]','fav: check and reservation on different days');
 -- Окно: в последних 6 месяцах меньше трёх дней — берётся 12 месяцев…
 g:=pg_temp.mk('QA FAV window');perform pg_temp.link(g,97803);
 perform pg_temp.chk(88121,97803,200,100,'[]',9902);perform pg_temp.chk(88122,97803,210,100,'[]',9902);
 perform pg_temp.chk(88123,97803,5,100,'[]',9901);
 perform pg_temp.eq(pg_temp.fav(g),'["P2"]','fav: 12 months when recent days are few');
 -- …а с тремя днями — только 6 месяцев.
 perform pg_temp.chk(88124,97803,6,100,'[]',9901);perform pg_temp.chk(88125,97803,7,100,'[]',9901);
 perform pg_temp.eq(pg_temp.fav(g),'["P1"]','fav: 6 months when 3+ recent days');
 -- Старше года не считается.
 g:=pg_temp.mk('QA FAV old');perform pg_temp.link(g,97804);
 perform pg_temp.chk(88131,97804,400,100,'[]',9901);perform pg_temp.chk(88132,97804,410,100,'[]',9901);
 perform pg_temp.eq(pg_temp.fav(g),'[]','fav: older than a year');
 -- Не больше трёх, чаще — первыми, при равенстве — по номеру.
 g:=pg_temp.mk('QA FAV order');perform pg_temp.link(g,97805);i:=88140;
 for x in select jsonb_build_array(q,d) from (values(9903,1),(9903,2),(9903,3),(9903,4),(9901,5),(9901,6),(9901,7),(9904,8),(9904,9),(9902,10),(9902,11))v(q,d) loop
  i:=i+1;perform pg_temp.chk(i,97805,(x->>1)::integer,100,'[]',(x->>0)::bigint);
 end loop;
 perform pg_temp.eq(pg_temp.fav(g),'["P3","P1","P2"]','fav: top three by visits');
 -- Тот же порядок, что у столов портрета.
 perform pg_temp.eq(pg_temp.fav(g),(select jsonb_agg(e->'name' order by n) from jsonb_array_elements(pg_temp.p(g)->'tables') with ordinality y(e,n)),'fav: same order as portrait tables');
 -- Архивный стол не называется.
 update public.venue_tables set archived_at=now() where id=pg_temp.tid('P3');
 perform pg_temp.eq(pg_temp.fav(g),'["P1","P2","P4"]','fav: archived table is skipped');
 -- Объединённая карточка: визиты считаются у оставшегося гостя.
 g:=pg_temp.mk('QA FAV kept');h:=pg_temp.mk('QA FAV dup');perform pg_temp.link(g,97806);perform pg_temp.link(h,97807);
 perform pg_temp.chk(88161,97806,5,100,'[]',9901);perform pg_temp.chk(88162,97807,6,100,'[]',9901);
 update private.crm_guests set merged_into=g where id=h;
 perform pg_temp.eq(pg_temp.fav(g),'["P1"]','fav: merged card visits');
 -- Стол, освобождённый пересадкой, — не стол визита.
 h:=pg_temp.mk('QA FAV reseated');
 for i in 1..2 loop
  r:=pg_temp.res(h,i+2,700,'P1');
  insert into public.reservation_tables(account_id,reservation_id,table_id,period,active,since,released_at)
  values(a,r,pg_temp.tid('P2'),tstzrange(pg_temp.at(i+2,640),pg_temp.at(i+2,700)),false,pg_temp.at(i+2,640),pg_temp.at(i+2,700));
 end loop;
 perform pg_temp.eq(pg_temp.fav(h),'["P1"]','fav: released table is not a visit table');
 -- Поиск гостя: те же столы; заметка и анкета — только с подробностями.
 update private.crm_guests set local_data=local_data||'{"note":"QA заметка","alcohol":"Вино","hobbies":["Футбол"]}' where id=g;
 x:=public.crm_guest_search(vb,g::text)->0;
 perform pg_temp.eq(x->'favTables',jsonb_build_array(pg_temp.tid('P1')),'search: favourite tables by checks');
 perform pg_temp.eq(x->'note','"QA заметка"','search: note');
 perform pg_temp.eq(x->'prefs','[{"kind":"hobbies","values":["Футбол"]},{"kind":"alcohol","values":["Вино"]}]','search: prefs');
 perform pg_temp.as_user(current_setting('test.m'));
 x:=public.crm_guest_search(vb,g::text)->0;
 perform pg_temp.eq(x->'note','null','search without details: no note');
 perform pg_temp.eq(x->'prefs','[]','search without details: no prefs');
 perform pg_temp.eq(x->'favTables',jsonb_build_array(pg_temp.tid('P1')),'search without details: favourite tables stay');
 perform pg_temp.as_user(current_setting('test.u'));
 raise notice 'PASS: favourite tables one rule, search carries note and prefs';
end $$;

-- 6. Права.
do $$
declare f text;begin
 foreach f in array array['public.crm_guest_portrait_get(uuid,uuid)','public.crm_guest_taste_config(uuid)','public.crm_guest_taste_save(uuid,jsonb,integer)'] loop
  if not has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'FAIL: права %',f;end if;
 end loop;
 foreach f in array array['private.crm_guest_portrait(uuid,uuid,uuid[],boolean)','private.crm_guest_portrait_brief(jsonb)','private.crm_guest_taste_seed(uuid)',
  'private.crm_guest_fav_tables(uuid,uuid,uuid[])','private.crm_guest_taste_menu_groups(uuid)','private.crm_guest_status_read(uuid,uuid[])','private.crm_guest_stats_many(uuid,uuid[])'] loop
  if has_function_privilege('authenticated',f,'execute') or has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute') then
   raise exception 'FAIL: % доступна снаружи',f;end if;
 end loop;
 if has_function_privilege('authenticated','public.crm_guest_metrics_refresh(uuid,uuid[])','execute') or not has_function_privilege('service_role','public.crm_guest_metrics_refresh(uuid,uuid[])','execute') then
  raise exception 'FAIL: права пересчёта';end if;
 foreach f in array array['private.crm_guest_taste_categories','private.crm_guest_taste_groups','private.crm_guest_taste_state'] loop
  if has_table_privilege('authenticated',f,'select') or has_table_privilege('anon',f,'select') or has_table_privilege('service_role',f,'select') then
   raise exception 'FAIL: таблица % доступна снаружи',f;end if;
  if not (select relrowsecurity from pg_class where oid=f::regclass) then raise exception 'FAIL: RLS %',f;end if;
 end loop;
 raise notice 'PASS: privileges';
end $$;

rollback;
