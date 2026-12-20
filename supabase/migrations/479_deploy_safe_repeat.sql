-- 479. Безопасная выкатка: повтор создания с тем же ключом запроса не создаёт дубль.
--
-- Хостес сохраняла резерв (или нового гостя) во время деплоя: ответ не дошёл, страница
-- перезагрузилась на новую версию и открыла форму с черновиком и тем же ключом запроса
-- (src/lib/deploy/client.ts). Тот же ввод база и раньше узнавала (возвращала прежний
-- ответ); но если хостес после перезагрузки что-то поправила, повтор падал с «Запрос уже
-- использован для другого изменения». Теперь для создания (create, walk_in, новый гость)
-- база возвращает уже созданную запись с пометкой `"repeated": true` — клиент говорит
-- «уже был сохранён — проверьте» и открывает его. Остальные команды — как раньше.
--
-- Повтор другой команды (правка, посадка, отмена…) с тем же ключом и поправленным вводом —
-- «Изменение уже сохранено — обновите карточку и проверьте» вместо «Запрос уже использован…».
-- Повтор создания возвращает и записанные число гостей и гостя (`partySize`, `guestId`).
--
-- Прод: применять под supabase_admin (функции принадлежат ему; от другой роли
-- create or replace упадёт «must be owner»):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 479_deploy_safe_repeat.sql
--
-- Тела функций — из последних версий: crm_reservation_command — 442, crm_guest_command —
-- 431 (в main и открытых PR других версий нет); изменён только разбор повтора ключа.

create or replace function public.crm_reservation_command(p_venue uuid,p_action text,p_id uuid,p_revision integer,p_request uuid,p_input jsonb) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare
 i jsonb:=coalesce(p_input,'{}');uid uuid:=auth.uid();a uuid;tz text;dsh integer;hash text;
 prior private.crm_reservation_requests;target private.crm_reservation_requests;
 r public.reservations;n public.reservations;bf public.reservations;
 old_tables uuid[];tables uuid[];tables_changed boolean:=false;act boolean;msg text;
 nxt timestamptz;verb text;extra jsonb:='{}';result jsonb;actor text;
 k text;gg private.crm_guests;g_before jsonb;new_cars text[];amount numeric;reason text;other_name text;
 bj jsonb;aj jsonb;changed text[];tid uuid;seated_move boolean:=false;moved boolean:=false;recalc boolean:=false;dep jsonb;cn text;cars_dropped integer:=0;today date;raw_late integer;
begin
 if p_request is null or p_action is null or p_action not in('create','walk_in','update','details','deposit','seat','move','extend','finish','cancel','no_show','revert')
  or jsonb_typeof(i)<>'object' or octet_length(i::text)>20000 then raise exception 'Проверьте действие с резервом';end if;
 -- «Отменить» проверяет право по отменяемому действию (отмена брони — право отмены).
 a:=private.crm_hall_access(p_venue,case when p_action in('cancel','no_show') then 'crm.cancel_reservation' when p_action='revert' then 'crm.view_reservations' else 'crm.manage_reservations' end);
 -- Сначала право, потом устройство (рабочая станция заведения).
 if not private.crm_hall_device_allowed(p_venue) then raise exception 'Резервы меняются только с рабочей станции заведения';end if;
 hash:=md5(jsonb_build_object('action',p_action,'id',p_id,'revision',p_revision,'input',i)::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-reservation-request:'||p_request,0));
 select * into prior from private.crm_reservation_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id<>p_venue or prior.actor_id is distinct from uid then raise exception 'Запрос уже использован для другого изменения';end if;
  if prior.input_hash=hash then return prior.result;end if;
  -- 479: создание с тем же ключом, но поправленным вводом (форма восстановлена после
  -- обновления приложения, а первый ответ потерялся) — второго резерва не создаём,
  -- возвращаем созданный с пометкой `repeated`.
  -- Число гостей и гость — из базы: окно могли поправить, а экран должен показать то, что записано.
  if p_action in('create','walk_in') and prior.action=p_action then
   select * into r from public.reservations where id=prior.reservation_id;
   return prior.result||jsonb_build_object('repeated',true,'partySize',r.party_size,'guestId',r.guest_id);
  end if;
  -- Та же команда того же резерва с поправленным вводом: изменение с этим ключом уже
  -- записано (ответ потерялся при выкатке) — второй раз не применяем, просим проверить.
  if prior.action=p_action and prior.reservation_id is not distinct from p_id then
   raise exception 'Изменение уже сохранено — обновите карточку и проверьте';
  end if;
  raise exception 'Запрос уже использован для другого изменения';
 end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 today:=private.crm_business_date(now(),tz,dsh);
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь') into actor from public.profiles where id=uid;
 actor:=coalesce(actor,'Пользователь');

 if p_action in('create','walk_in') then
  if p_id is not null or coalesce(p_revision,0)<>0 then raise exception 'Проверьте действие с резервом';end if;
  if i-array['guest','startsAt','businessDate','durationMin','partySize','tableIds','channel','wants','wishes']<>'{}' or(p_action='walk_in' and i-array['guest','partySize','tableIds']<>'{}') then raise exception 'Проверьте поля резерва';end if;
  tables:=private.crm_hall_table_ids(i->'tableIds');tables_changed:=true;
  n.id:=gen_random_uuid();n.account_id:=a;n.venue_id:=p_venue;n.revision:=1;n.confirmed:=true;n.voided:=false;
  n.party_size:=private.crm_hall_int(i,'partySize',1,60,'Проверьте число гостей');
  n.cars:='{}';n.rules_ack:=false;n.created_by:=uid;
  if p_action='create' then
   if jsonb_typeof(i->'guest') is distinct from 'object' then raise exception 'Укажите гостя';end if;
   n.starts_at:=private.crm_hall_ts(i->'startsAt');
   n.duration_min:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность резерва');
   if coalesce(i->>'channel','') not in('call','telegram','whatsapp','instagram') then raise exception 'Укажите, откуда резерв';end if;
   n.channel:=i->>'channel';n.state:='booked';
   n.wants:=private.crm_hall_wants(i->'wants');n.wishes:=private.crm_hall_text(i->'wishes',2000,'Пожелания слишком длинные');
  else
   -- Посадка без брони: начало — сейчас, до следующей брони на этих столах или 3 часа.
   select min(lower(x.period)) into nxt from public.reservation_tables x where x.table_id=any(tables) and x.active and lower(x.period)>now();
   n.starts_at:=now();n.arrived_at:=now();n.late_min:=0;n.state:='seated';n.channel:='walk_in';n.wants:='{}';
   n.duration_min:=greatest(30,least(180,coalesce(floor(extract(epoch from nxt-now())/60)::integer,180)));
  end if;
  n.business_date:=private.crm_business_date(n.starts_at,tz,dsh);
  -- Клиент шлёт рабочую дату, которую видел: время «0730» при начале дня в 9 — ночь, а не утро.
  if i?'businessDate' and(jsonb_typeof(i->'businessDate') is distinct from 'string' or n.business_date::text is distinct from i->>'businessDate') then raise exception 'Время не попадает в выбранный день';end if;
  -- Бронь на прошедший рабочий день не записываем: разместить гостей по ней уже нельзя.
  if n.business_date<today then raise exception 'Этот день уже прошёл — выберите сегодня или позже';end if;
  perform private.crm_hall_check_tables(p_venue,a,tables,n.business_date);
  n.guest_id:=private.crm_hall_guest(p_venue,a,i->'guest',p_request);
  recalc:=true;
 else
  select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
  if not found or(r.voided and p_action<>'revert') then raise exception 'Резерв недоступен. Обновите зал';end if;
  if p_revision is distinct from r.revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
  bf:=r;n:=r;
  select array_agg(table_id order by table_id) into old_tables from public.reservation_tables where reservation_id=r.id and released_at is null;
  tables:=old_tables;
  case p_action
  when 'update' then
   if i-array['startsAt','businessDate','durationMin','partySize','tableIds','guest','channel','wishes','confirmed','wants']<>'{}' then raise exception 'Проверьте поля резерва';end if;
   if r.state not in('booked','seated') then raise exception 'Резерв уже закрыт';end if;
   if r.state='seated' and(i?'startsAt' or i?'tableIds') then raise exception 'Гости уже за столом — пересадите или продлите резерв';end if;
   if i?'startsAt' then n.starts_at:=private.crm_hall_ts(i->'startsAt');end if;
   if i?'durationMin' then n.duration_min:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность резерва');end if;
   if i?'partySize' then n.party_size:=private.crm_hall_int(i,'partySize',1,60,'Проверьте число гостей');end if;
   if i?'tableIds' then tables:=private.crm_hall_table_ids(i->'tableIds');end if;
   if i?'guest' then
    n.guest_id:=private.crm_hall_guest(p_venue,a,i->'guest',p_request);
    if n.guest_id is null and r.channel<>'walk_in' then raise exception 'Укажите гостя';end if;
   end if;
   if i?'channel' then
    if r.channel='walk_in' then if i->>'channel' is distinct from 'walk_in' then raise exception 'У посадки без резерва нет канала';end if;
    elsif coalesce(i->>'channel','') not in('call','telegram','whatsapp','instagram') then raise exception 'Укажите, откуда резерв';
    else n.channel:=i->>'channel';end if;
   end if;
   if i?'wishes' then n.wishes:=private.crm_hall_text(i->'wishes',2000,'Пожелания слишком длинные');end if;
   if i?'confirmed' then if jsonb_typeof(i->'confirmed')<>'boolean' then raise exception 'Проверьте поля резерва';end if;n.confirmed:=(i->>'confirmed')::boolean;end if;
   if i?'wants' then n.wants:=private.crm_hall_wants(i->'wants');end if;
   -- Только когда меняют время: гостя и пожелания засидевшимся записать можно.
   if r.state='seated' and(i?'startsAt' or i?'durationMin') and n.starts_at+make_interval(mins=>n.duration_min)<=now() then raise exception 'Новое время окончания уже прошло';end if;
   -- Рабочая дата — только когда меняют время: после смены начала рабочего дня правка
   -- гостя или пожеланий не переносит бронь в другой день.
   if i?'startsAt' then n.business_date:=private.crm_business_date(n.starts_at,tz,dsh);end if;
   -- Клиент шлёт рабочую дату, которую видел: время «0730» при начале дня в 9 — ночь, а не утро.
   if i?'businessDate' and(jsonb_typeof(i->'businessDate') is distinct from 'string' or n.business_date::text is distinct from i->>'businessDate') then raise exception 'Время не попадает в выбранный день';end if;
   -- Бронь (ещё не пришли) в прошедшем рабочем дне не правится: её можно только отменить
   -- или отметить неявку. Сидящих — можно (гость за столом с вечера до утра).
   if r.state='booked' and n.business_date<today then raise exception 'Этот день уже прошёл — выберите сегодня или позже';end if;
   tables_changed:=tables is distinct from old_tables;
   if tables_changed or n.business_date<>r.business_date then perform private.crm_hall_check_tables(p_venue,a,tables,n.business_date);end if;
   recalc:=true;
  when 'details' then
   if i-array['cars','carsToGuest','hookah','rulesAck','wishes','channel','phone']<>'{}' then raise exception 'Проверьте поля резерва';end if;
   -- 442: номера машин запоминаются у гостя, только если хостес так решила (по умолчанию — да,
   -- как раньше): гость мог приехать на машине друга или на такси.
   if i?'carsToGuest' and jsonb_typeof(i->'carsToGuest')<>'boolean' then raise exception 'Проверьте поля резерва';end if;
   if r.state not in('booked','seated','finished') then raise exception 'Резерв уже закрыт';end if;
   if i?'cars' then
    if jsonb_typeof(i->'cars')<>'array' or jsonb_array_length(i->'cars')>20 or exists(select 1 from jsonb_array_elements(i->'cars')e where jsonb_typeof(e)<>'string' or length(trim(e#>>'{}')) not between 1 and 20) then raise exception 'Проверьте номера автомобилей';end if;
    n.cars:=array(select c from(select upper(trim(e)) c,min(o) o from jsonb_array_elements_text(i->'cars')with ordinality t(e,o) group by 1)q order by o);
   end if;
   if i?'hookah' then
    if i->'hookah'='null'::jsonb then n.hookah:=null;
    elsif jsonb_typeof(i->'hookah')<>'object' or (i->'hookah')-array['prepare','mix']<>'{}' or jsonb_typeof(i->'hookah'->'prepare') is distinct from 'boolean'
     or(i->'hookah'?'mix' and jsonb_typeof(i->'hookah'->'mix') not in('string','null')) or length(i->'hookah'->>'mix')>200 then raise exception 'Проверьте кальян к приходу';
    else n.hookah:=jsonb_build_object('prepare',(i->'hookah'->>'prepare')::boolean,'mix',nullif(trim(i->'hookah'->>'mix'),''));end if;
   end if;
   if i?'rulesAck' then if jsonb_typeof(i->'rulesAck')<>'boolean' then raise exception 'Проверьте поля резерва';end if;n.rules_ack:=(i->>'rulesAck')::boolean;end if;
   if i?'wishes' then n.wishes:=private.crm_hall_text(i->'wishes',2000,'Пожелания слишком длинные');end if;
   if i?'channel' then
    if r.channel='walk_in' then if i->>'channel' is distinct from 'walk_in' then raise exception 'У посадки без резерва нет канала';end if;
    elsif coalesce(i->>'channel','') not in('call','telegram','whatsapp','instagram') then raise exception 'Укажите, откуда резерв';
    else n.channel:=i->>'channel';end if;
   end if;
   if i?'phone' and i->'phone'<>'null'::jsonb then
    if jsonb_typeof(i->'phone')<>'string' or length(i->>'phone')>40 then raise exception 'Проверьте номер телефона гостя';end if;
    k:=private.crm_phone_key(i->>'phone');
    if k is null then raise exception 'Проверьте номер телефона гостя';end if;
   end if;
   -- Гостю: правила (запоминаются), новые номера машин, телефон, если его не было.
   if r.guest_id is null then
    if k is not null then raise exception 'Сначала укажите гостя';end if;
   elsif k is not null or(n.rules_ack and not r.rules_ack) or(cardinality(n.cars)>0 and coalesce((i->>'carsToGuest')::boolean,true)) then
    -- Порядок блокировок — как у карточки гостя (crm_guest_command): аккаунт, строка
    -- гостя, потом номер. Иначе бронь и карточка с тем же номером ждут друг друга.
    perform private.crm_guest_phone_lock(a,null);
    select * into gg from private.crm_guests where id=r.guest_id for update;
    perform private.crm_guest_phone_lock(a,k);
    g_before:=private.crm_guest_data(gg,p_venue);
    if k is not null and gg.phone_key is distinct from k then
     if gg.phone_key is not null then raise exception 'У гостя уже записан другой телефон — измените его в карточке гостя';end if;
     select private.crm_guest_name(o,p_venue) into other_name from private.crm_guests o where o.account_id=a and o.phone_key=k and o.archived_at is null and o.id<>gg.id;
     if found then
      if public.has_permission('crm.view_guest_details') then raise exception 'Этот телефон уже записан у гостя «%»',other_name;end if;
      raise exception 'Этот телефон уже записан у другого гостя';
     end if;
    else k:=null;end if;
    -- Сравнение без учёта регистра (в карточке номера могли записать строчными). В карточке
    -- до 20 машин: не вошедшие номера остаются в брони, хостес получает об этом ответ.
    new_cars:=gg.cars||case when coalesce((i->>'carsToGuest')::boolean,true)
     then array(select c from unnest(n.cars)c where upper(c)<>all(array(select upper(x) from unnest(gg.cars)x))) else '{}'::text[] end;
    if cardinality(new_cars)>20 then cars_dropped:=cardinality(new_cars)-20;new_cars:=new_cars[1:20];end if;
    if k is not null or new_cars is distinct from gg.cars or(n.rules_ack and gg.rules_ack_at is null) then
     update private.crm_guests set
      local_data=case when k is not null then local_data||jsonb_build_object('contacts','+7'||k||coalesce(', '||nullif(trim(local_data->>'contacts'),''),'')) else local_data end,
      phone_key=coalesce(k,phone_key),cars=new_cars,
      rules_ack_at=case when n.rules_ack then coalesce(rules_ack_at,now()) else rules_ack_at end,
      revision=revision+1,updated_at=now() where id=gg.id returning * into gg;
     insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason)
      values(gg.id,a,p_venue,'update',gg.revision,g_before,private.crm_guest_data(gg,p_venue),uid,actor,'Из резерва');
    end if;
   end if;
  when 'deposit' then
   if i-array['final','reason']<>'{}' then raise exception 'Проверьте поля резерва';end if;
   if r.state not in('booked','seated') then raise exception 'Резерв уже закрыт';end if;
   if r.deposit is null then raise exception 'У резерва нет VIP-стола — депозит не считается';end if;
   if jsonb_typeof(i->'final') is distinct from 'number' then raise exception 'Проверьте сумму депозита';end if;
   amount:=(i->>'final')::numeric;
   if amount<0 or amount>100000000 or amount<>round(amount,2) then raise exception 'Проверьте сумму депозита';end if;
   reason:=private.crm_hall_text(i->'reason',500,'Причина слишком длинная');
   if reason is null then raise exception 'Укажите причину';end if;
   n.deposit:=r.deposit||jsonb_build_object('final',trim_scale(amount),'reason',reason,'changedBy',actor,'changedById',uid,'changedAt',now());
  when 'seat' then
   -- late — выбор хостес, когда опоздание больше 15 минут: true — «Опоздали на N мин»,
   -- false — «Пришли вовремя, отмечаю позже». Без него опоздание не записывается.
   if i-'late'<>'{}' or(i?'late' and jsonb_typeof(i->'late')<>'boolean') then raise exception 'Проверьте поля резерва';end if;
   if r.state<>'booked' then raise exception 'Резерв уже в другом состоянии. Обновите зал';end if;
   -- Сажаем только бронь текущего рабочего дня и не раньше чем за 3 часа до начала.
   if r.business_date>private.crm_business_date(now(),tz,dsh) or now()<r.starts_at-interval '3 hours' then raise exception 'Рано отмечать приход: резерв на %',to_char(r.starts_at at time zone tz,'DD.MM HH24:MI');end if;
   if r.business_date<private.crm_business_date(now(),tz,dsh) then raise exception 'Резерв был на % — отметьте неявку или разместите гостей без резерва',to_char(r.starts_at at time zone tz,'DD.MM HH24:MI');end if;
   if now()>=r.starts_at+make_interval(mins=>r.duration_min) then raise exception 'Время резерва уже закончилось — продлите резерв перед посадкой';end if;
   -- Стол брони могли за это время убрать в архив или закрыть на сегодня.
   perform private.crm_hall_check_tables(p_venue,a,old_tables,r.business_date);
   n.state:='seated';n.arrived_at:=now();
   -- src/lib/hall/status.ts lateness: минуты от начала, раньше времени — 0; записывается
   -- по правилу crm_recorded_late. Приход — «сейчас» при любом выборе.
   raw_late:=greatest(0,floor(extract(epoch from date_trunc('minute',now())-date_trunc('minute',r.starts_at))/60))::integer;
   n.late_min:=private.crm_recorded_late(raw_late,(i->>'late')::boolean);
   -- Хостес выбрала «Пришли вовремя» там, где опоздание считалось бы: журнал так и скажет.
   if i->'late'='false'::jsonb and private.crm_recorded_late(raw_late,true)>0 then extra:=jsonb_build_object('onTime',true,'lateBy',raw_late);end if;
  when 'move' then
   if i-'tableIds'<>'{}' then raise exception 'Проверьте поля резерва';end if;
   if r.state not in('booked','seated') then raise exception 'Резерв уже закрыт';end if;
   tables:=private.crm_hall_table_ids(i->'tableIds');tables_changed:=tables is distinct from old_tables;
   if not tables_changed then raise exception 'Выберите другой стол';end if;
   perform private.crm_hall_check_tables(p_venue,a,tables,r.business_date);
   recalc:=true;
  when 'extend' then
   if i-'durationMin'<>'{}' then raise exception 'Проверьте поля резерва';end if;
   if r.state not in('booked','seated') then raise exception 'Резерв уже закрыт';end if;
   n.duration_min:=private.crm_hall_int(i,'durationMin',30,900,'Проверьте продолжительность резерва');
   if r.state='seated' and r.starts_at+make_interval(mins=>n.duration_min)<=now() then raise exception 'Новое время окончания уже прошло';end if;
   recalc:=true;
  when 'finish' then
   if i-'finishedAt'<>'{}' then raise exception 'Проверьте поля резерва';end if;
   if r.state<>'seated' then raise exception 'Резерв уже в другом состоянии. Обновите зал';end if;
   n.state:='finished';n.finished_at:=now();
   -- Стол прошлого дня без времени ухода записал бы уход «сейчас» — спустя дни.
   if not i?'finishedAt' and r.business_date<today then raise exception 'Укажите, во сколько ушли гости';end if;
   -- Стол прошлого рабочего дня, который забыли закрыть, закрывают задним числом: со
   -- временем ухода (не раньше прихода и пересадки, не позже «сейчас» и конца рабочего
   -- дня брони — время вводят часами того дня; те же границы у экрана, departureWindow).
   -- Сегодня время ухода — всегда «сейчас». Период стола от ухода — по общему правилу (ниже).
   if i?'finishedAt' then
    if r.business_date>=today then raise exception 'Время ухода указывают только для стола прошлого дня';end if;
    if jsonb_typeof(i->'finishedAt') is distinct from 'string' or length(i->>'finishedAt')>40 then raise exception 'Проверьте время ухода';end if;
    begin n.finished_at:=(i->>'finishedAt')::timestamptz;exception when others then raise exception 'Проверьте время ухода';end;
    -- Экран выбирает время с точностью до минуты: минута прихода (пересадки) — допустима.
    if n.finished_at<date_trunc('minute',r.arrived_at) then raise exception 'Гости не могли уйти раньше, чем пришли (%)',to_char(r.arrived_at at time zone tz,'HH24:MI');end if;
    if n.finished_at>now() then raise exception 'Время ухода ещё не наступило';end if;
    if n.finished_at>=private.crm_business_day_end(r.business_date,tz,dsh) then
     raise exception 'Время ухода — не позже конца рабочего дня резерва (%)',to_char(private.crm_business_day_end(r.business_date,tz,dsh) at time zone tz,'DD.MM HH24:MI');end if;
    select max(x.since) into nxt from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null;
    if n.finished_at<date_trunc('minute',nxt) then raise exception 'Гостей пересадили за этот стол в % — уйти раньше они не могли',to_char(nxt at time zone tz,'HH24:MI');end if;
    n.finished_at:=greatest(n.finished_at,r.arrived_at,nxt);
    extra:=jsonb_build_object('backdated',true,'left',to_char(n.finished_at at time zone tz,'HH24:MI'));
   end if;
  when 'cancel','no_show' then
   if i-'reason'<>'{}' then raise exception 'Проверьте поля резерва';end if;
   if r.state<>'booked' then raise exception 'Резерв уже в другом состоянии. Обновите зал';end if;
   -- Неявка — только когда время брони наступило: случайное нажатие днём не записывает
   -- гостю «не пришёл» на вечернюю бронь.
   if p_action='no_show' and now()<r.starts_at then raise exception 'Неявку можно отметить после начала резерва';end if;
   reason:=private.crm_hall_text(i->'reason',500,'Причина слишком длинная');
   if reason is not null then extra:=jsonb_build_object('reason',reason);end if;
   n.state:=case p_action when 'cancel' then 'cancelled' else 'no_show' end;
  when 'revert' then
   if i<>'{}' then raise exception 'Проверьте поля резерва';end if;
   -- «Отменить» — последнее изменение брони (подробности и депозит не в счёт), если это
   -- посадка, создание, закрытие стола, отмена брони или неявка, сделанные этим же
   -- человеком не раньше 5 минут назад.
   select * into target from private.crm_reservation_requests q where q.account_id=a and q.reservation_id=r.id and q.action not in('details','deposit') order by q.seq desc limit 1;
   if not found or target.action not in('create','walk_in','seat','finish','cancel','no_show') or target.reverted_at is not null or target.actor_id is distinct from uid or target.created_at<now()-interval '5 minutes'
    or(target.action in('create','walk_in') and r.voided) or(target.action='seat' and r.state<>'seated') or(target.action='finish' and r.state<>'finished')
    or(target.action='cancel' and r.state<>'cancelled') or(target.action='no_show' and r.state<>'no_show') then
    raise exception 'Отменить можно только своё последнее действие в течение 5 минут';
   end if;
   if not public.has_permission(case when target.action in('cancel','no_show') then 'crm.cancel_reservation' else 'crm.manage_reservations' end) then
    raise exception '%',case when target.action in('cancel','no_show') then 'Нет права отменять резервы' else 'Нет права менять резервы' end;
   end if;
   case target.action
   when 'seat' then n.state:='booked';n.arrived_at:=null;n.late_min:=null;
   when 'finish' then n.state:='seated';n.finished_at:=null;
   -- Бронь возвращается и снова держит столы — если их за это время не заняли.
   when 'cancel','no_show' then n.state:='booked';
   else n.voided:=true;
   end case;
   update private.crm_reservation_requests set reverted_at=now() where id=target.id;
   extra:=jsonb_build_object('reverted',target.action);
  end case;
 end if;

 -- Период столов и проверка пересечений (понятный текст вместо ошибки ограничения).
 act:=n.state in('booked','seated','finished') and not n.voided;
 -- Посадка, пересадка гостей и возврат за стол: за столом не должно быть других гостей.
 if act and n.state='seated' and(p_action in('walk_in','seat','move') or(p_action='revert' and target.action='finish')) then
  -- Две посадки за один стол с разных устройств: блокировка на каждый стол (по порядку
  -- id, без взаимных ожиданий) до проверок — «засидевшихся» ограничение не ловит.
  for tid in select t from unnest(tables)t order by t loop
   perform pg_advisory_xact_lock(hashtextextended('crm-hall-table:'||tid::text,0));
  end loop;
  msg:=private.crm_hall_occupied(a,p_venue,n.id,tables);
  if msg is not null then raise exception 'Стол % ещё занят: закройте стол предыдущих гостей',msg;end if;
 end if;
 -- Пересадка сидящих: новые столы заняты с «сейчас», прежний стол освобождается.
 -- Новый стол при пересадке или правке брони занят не раньше «сейчас» (бронь, время
 -- которой уже идёт, за ним в прошлом не была).
 seated_move:=p_action='move' and n.state='seated';
 moved:=p_action in('move','update');
 if act then
  -- Каждый стол — со своим периодом: после пересадки стол занят с момента пересадки,
  -- и прошлые гости этого стола (ушли до пересадки) не мешают.
  msg:=private.crm_hall_tables_conflict(p_venue,n.id,tables,n.state,n.starts_at,n.duration_min,n.arrived_at,n.finished_at,moved,tz);
  if msg is not null then raise exception '%',msg;end if;
 end if;
 if p_action in('create','walk_in') then
  insert into public.reservations(id,account_id,venue_id,guest_id,business_date,starts_at,duration_min,party_size,state,confirmed,arrived_at,late_min,channel,wishes,wants,cars,rules_ack,deposit,voided,revision,created_by)
   values(n.id,a,p_venue,n.guest_id,n.business_date,n.starts_at,n.duration_min,n.party_size,n.state,n.confirmed,n.arrived_at,n.late_min,n.channel,n.wishes,n.wants,n.cars,n.rules_ack,n.deposit,false,1,uid) returning * into r;
 else
  update public.reservations set guest_id=n.guest_id,business_date=n.business_date,starts_at=n.starts_at,duration_min=n.duration_min,party_size=n.party_size,state=n.state,
   confirmed=n.confirmed,arrived_at=n.arrived_at,finished_at=n.finished_at,late_min=n.late_min,channel=n.channel,wishes=n.wishes,wants=n.wants,cars=n.cars,hookah=n.hookah,
   rules_ack=n.rules_ack,deposit=n.deposit,voided=n.voided,revision=revision+1,updated_at=now() where id=r.id returning * into r;
 end if;
 if tables_changed then
  if seated_move then
   -- Прежний стол: строка закрывается в момент пересадки и остаётся в истории.
   update public.reservation_tables set released_at=now(),period=period*tstzrange(null,now())
    where reservation_id=r.id and released_at is null and table_id<>all(tables);
   delete from public.reservation_tables where reservation_id=r.id and released_at is not null and isempty(period);
  else
   delete from public.reservation_tables where reservation_id=r.id and released_at is null and table_id<>all(tables);
  end if;
  insert into public.reservation_tables(account_id,reservation_id,table_id,since,period,active)
   select a,r.id,p.table_id,p.since,p.period,act from private.crm_hall_table_periods(r.id,tables,r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,moved)p
   where not exists(select 1 from public.reservation_tables o where o.reservation_id=r.id and o.table_id=p.table_id and o.released_at is null);
 end if;
 -- Открытые строки растут и укорачиваются вместе с бронью (от своего since); закрытые — только active.
 update public.reservation_tables x set period=p.period,active=act
  from(select y.id,tstzrange(b.lo,b.hi) period from public.reservation_tables y
   cross join lateral private.crm_hall_table_bounds(r.state,r.starts_at,r.duration_min,r.arrived_at,r.finished_at,y.since)b
   where y.reservation_id=r.id and y.released_at is null)p
  where x.id=p.id and(x.period,x.active) is distinct from(p.period,act);
 update public.reservation_tables set active=act where reservation_id=r.id and released_at is not null and active is distinct from act;
 -- Депозит — по записанным отрезкам столов (пересадка с VIP и на VIP).
 if recalc then
  dep:=private.crm_reservation_deposit(case when p_action in('create','walk_in') then null else bf.deposit end,r.id,r.starts_at,r.duration_min);
  if dep is distinct from r.deposit then update public.reservations set deposit=dep where id=r.id returning * into r;end if;
 end if;

 -- Журнал: что поменялось (поля брони до/после и номера столов). Гость, рабочая дата и
 -- часы брони по поясу заведения — для фразы журнала («продлил(а) до 23:30»): сам журнал
 -- пояса заведения не знает.
 bj:=case when bf.id is not null then to_jsonb(bf) else '{}' end-array['id','account_id','venue_id','revision','created_at','updated_at','created_by'];
 aj:=to_jsonb(r)-array['id','account_id','venue_id','revision','created_at','updated_at','created_by'];
 select coalesce(array_agg(key order by key),'{}') into changed from jsonb_object_keys(aj)key where bj->key is distinct from aj->key;
 -- Номера машин «Зал» показывает только с правом на подробности гостя, а журнал читают и без
 -- него: в значения — только число машин, само поле остаётся в fields («Записано: машины»).
 -- Остальные поля брони (пожелания, кальян, откуда) зал показывает всем с доступом к броням.
 if bj?'cars' then bj:=bj||jsonb_build_object('cars',jsonb_array_length(bj->'cars'));end if;
 if aj?'cars' then aj:=aj||jsonb_build_object('cars',jsonb_array_length(aj->'cars'));end if;
 verb:=case p_action when 'create' then 'created' when 'walk_in' then 'seated' when 'details' then 'updated' when 'deposit' then 'updated' when 'update' then 'updated'
  when 'seat' then 'seated' when 'move' then 'moved' when 'extend' then 'extended' when 'finish' then 'finished' when 'cancel' then 'cancelled' when 'no_show' then 'no_show' else 'reverted' end;
 if p_action='walk_in' then extra:=extra||'{"walkIn":true}';end if;
 if p_action='details' and k is not null then extra:=extra||'{"guestPhone":true}';end if;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,uid,'crm.reservation.'||verb,'reservation',r.id,jsonb_build_object('revision',r.revision,'action',p_action,
   'tables',(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.venue_tables t where t.id=any(tables)),
   'tablesBefore',case when tables_changed and old_tables is not null then(select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') from public.venue_tables t where t.id=any(old_tables)) end,
   'fields',to_jsonb(changed),
   'before',case when bf.id is not null then(select coalesce(jsonb_object_agg(c,bj->c),'{}') from unnest(changed)c) end,
   'after',(select coalesce(jsonb_object_agg(c,aj->c),'{}') from unnest(changed)c),
   'state',r.state,'date',r.business_date,
   'start',to_char(r.starts_at at time zone tz,'HH24:MI'),'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'was',case when bf.id is not null and(bf.starts_at,bf.duration_min) is distinct from(r.starts_at,r.duration_min) then jsonb_build_object('date',bf.business_date,
    'start',to_char(bf.starts_at at time zone tz,'HH24:MI'),'end',to_char((bf.starts_at+make_interval(mins=>bf.duration_min)) at time zone tz,'HH24:MI')) end,
   'guest',(select private.crm_guest_name(g,p_venue) from private.crm_guests g where g.id=r.guest_id))||extra);
 -- Посадка отдаёт записанное опоздание (уведомление хостес), «Детали» — сколько номеров
 -- машин не вошло в карточку гостя (там до 20).
 -- Число не вошедших номеров — только с правом на подробности гостя (иначе оно говорит,
 -- сколько машин у гостя); без права — только признак, что вошли не все.
 result:=jsonb_build_object('id',r.id,'revision',r.revision)||case when cars_dropped=0 then '{}'
   when public.has_permission('crm.view_guest_details') then jsonb_build_object('carsDropped',cars_dropped) else '{"carsCapped":true}' end
  ||case when p_action='seat' then jsonb_build_object('lateMin',r.late_min) else '{}' end;
 insert into private.crm_reservation_requests(id,account_id,venue_id,actor_id,action,reservation_id,input_hash,result,before_state)
  values(p_request,a,p_venue,uid,p_action,r.id,hash,result,case when bf.id is not null then to_jsonb(bf) end);
 return result;
exception when exclusion_violation then
 -- Соседнее устройство заняло стол между проверкой и записью.
 msg:=private.crm_hall_tables_conflict(p_venue,n.id,tables,n.state,n.starts_at,n.duration_min,n.arrived_at,n.finished_at,moved,tz);
 raise exception '%',coalesce(msg,'Стол уже занят в это время. Обновите зал');
when unique_violation then
 -- Телефон из «Деталей» успели записать другому гостю между проверкой и записью.
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Этот телефон уже записан у другого гостя';end if;
 raise;
end $$;
revoke all on function public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb) from public,anon,service_role;
grant execute on function public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb) to authenticated;

create or replace function public.crm_guest_command(p_venue uuid,p_action text,p_id uuid,p_revision integer,p_request uuid,p_patch jsonb,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare a uuid:=private.crm_guest_scope(p_venue,true,true);g private.crm_guests;other private.crm_guests;before_data jsonb;after_data jsonb;actor text;prior private.crm_guest_requests;hash text;result jsonb;changed jsonb;k text;birth date;local_patch jsonb;cn text;begin
 if p_request is null or p_action not in ('create','update','archive','restore') or p_reason is null or length(trim(p_reason)) not between 1 and 1000 then raise exception 'Укажите действие и основание';end if;
 if p_patch?|array['groupTitle','discountPercent'] then raise exception 'Действующие группа и скидка берутся из Quick Resto';end if;
 perform private.crm_validate_guest_patch(p_patch,a,p_venue);
 hash:=md5(jsonb_build_object('action',p_action,'id',p_id,'revision',p_revision,'patch',p_patch,'reason',trim(p_reason))::text);
 perform pg_advisory_xact_lock(hashtextextended('crm-guest-request:'||p_request,0));
 select * into prior from private.crm_guest_requests where id=p_request;
 if found then
  if prior.account_id<>a or prior.venue_id is distinct from p_venue or prior.actor_id is distinct from auth.uid() then raise exception 'Запрос уже использован для другого изменения';end if;
  if prior.input_hash=hash then return prior.result;end if;
  -- 479: новый гость с тем же ключом, но поправленной карточкой (форма восстановлена после
  -- обновления приложения) — второго гостя не заводим, возвращаем созданного с `repeated`.
  -- Что ключ создал гостя — по истории карточки (запись «create» той же ревизии).
  if p_action='create' and exists(select 1 from private.crm_guest_history h
    where h.guest_id=(prior.result->>'id')::uuid and h.account_id=a and h.action='create' and h.revision=(prior.result->>'revision')::integer)
  then return prior.result||'{"repeated":true}';end if;
  -- Правка той же карточки с тем же ключом, но другим вводом: она уже записана
  -- (ответ потерялся при выкатке) — второй раз не применяем, просим проверить.
  if p_action in('update','archive','restore') and prior.result->>'id'=p_id::text then
   raise exception 'Изменение уже сохранено — обновите карточку и проверьте';
  end if;
  raise exception 'Запрос уже использован для другого изменения';
 end if;
 perform private.crm_guest_phone_lock(a,null);
 -- Логины, машины и Face ID — колонки гостя (по ним ищем), остальное — local_data.
 -- Номера машин — заглавными и без повторов, как в брони (сравнение «а123вс» и «А123ВС»).
 local_patch:=p_patch-array['logins','cars','faceId'];
 if p_action='create' then
  if p_id is not null or p_revision is distinct from 0 or trim(coalesce(p_patch->>'name',''))='' then raise exception 'Укажите имя нового гостя';end if;
  local_patch:=private.crm_complete_guest_birthday(local_patch,'{}');
  insert into private.crm_guests(account_id,venue_id,local_data,logins,cars,face_id,created_by)
   values(a,p_venue,local_patch,case when jsonb_typeof(p_patch->'logins')='array' then p_patch->'logins' else '[]' end,case when jsonb_typeof(p_patch->'cars')='array' then array(select q.c from(select upper(trim(e)) c,min(o) o from jsonb_array_elements_text(p_patch->'cars')with ordinality t(e,o) group by 1)q order by q.o) else '{}' end,coalesce((p_patch->>'faceId')::boolean,false),auth.uid()) returning * into g;
  before_data:=null;
 else
  select * into g from private.crm_guests where account_id=a and id=p_id for update;
  if not found then raise exception 'Гость недоступен';end if;
  if g.revision is distinct from p_revision then raise exception 'Карточка уже изменилась. Обновите её перед сохранением';end if;
  if (p_action='update' and g.archived_at is not null) or(p_action='archive' and g.archived_at is not null) or(p_action='restore' and g.archived_at is null) then raise exception 'Состояние карточки изменилось';end if;
  if p_action in ('archive','restore') and p_patch<>'{}' then raise exception 'Для изменения архива не нужны новые поля';end if;
  if p_action='restore' and g.phone_key is not null then
   perform private.crm_guest_phone_lock(a,g.phone_key);
   select * into other from private.crm_guests where account_id=a and phone_key=g.phone_key and archived_at is null and id<>g.id limit 1;
   if found then raise exception 'Гость с таким телефоном уже есть: %',private.crm_guest_name(other,p_venue);end if;
  end if;
  before_data:=private.crm_guest_data(g,p_venue);
  if p_action='update'then local_patch:=private.crm_complete_guest_birthday(local_patch,before_data-array['logins','cars','faceId']);end if;
  update private.crm_guests set local_data=case when p_action='update' then local_data||local_patch else local_data end,
   logins=case when p_action='update' and p_patch?'logins' then case when jsonb_typeof(p_patch->'logins')='array' then p_patch->'logins' else '[]' end else logins end,
   cars=case when p_action='update' and p_patch?'cars' then case when jsonb_typeof(p_patch->'cars')='array' then array(select q.c from(select upper(trim(e)) c,min(o) o from jsonb_array_elements_text(p_patch->'cars')with ordinality t(e,o) group by 1)q order by q.o) else '{}' end else cars end,
   face_id=case when p_action='update' and p_patch?'faceId' then coalesce((p_patch->>'faceId')::boolean,false) else face_id end,
   archived_at=case when p_action='archive' then now() when p_action='restore' then null else archived_at end,revision=revision+1,updated_at=now() where id=g.id returning * into g;
 end if;
 if p_action in('create','restore') or p_patch?'contacts' then perform private.crm_guest_set_key(g.id,p_venue,true,false);end if;
 after_data:=private.crm_guest_data(g,p_venue);
 if (after_data->>'day' is null) is distinct from (after_data->>'month' is null) or (after_data->>'year' is not null and after_data->>'day' is null) then raise exception 'Укажите день и месяц рождения вместе';end if;
 if after_data->>'day' is not null then
  begin birth:=make_date(coalesce((after_data->>'year')::integer,2000),(after_data->>'month')::integer,(after_data->>'day')::integer);exception when datetime_field_overflow then raise exception 'Проверьте дату рождения';end;
 end if;
 if trim(coalesce(after_data->>'name',''))='' then raise exception 'Укажите имя гостя';end if;
 select coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),'Пользователь') into actor from public.profiles where id=auth.uid();
 insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,before_data,after_data,actor_id,actor_name,reason) values(g.id,a,p_venue,p_action,g.revision,before_data,after_data,auth.uid(),coalesce(actor,'Пользователь'),trim(p_reason));
 select coalesce(jsonb_agg(key order by key),'[]') into changed from jsonb_object_keys(coalesce(before_data,'{}')||after_data)key where before_data->key is distinct from after_data->key;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details) values(a,p_venue,auth.uid(),'crm.guest.'||case p_action when 'create' then 'created' when 'update' then 'updated' when 'archive' then 'archived' else 'restored' end,'guest',g.id,jsonb_build_object('name',after_data->>'name','fields',changed,'revision',g.revision));
 result:=jsonb_build_object('id',g.id,'revision',g.revision);
 insert into private.crm_guest_requests(id,account_id,venue_id,actor_id,input_hash,result) values(p_request,a,p_venue,auth.uid(),hash,result);
 return result;
exception when unique_violation then
 get stacked diagnostics cn=constraint_name;
 if cn='crm_guests_phone' then raise exception 'Гость с таким телефоном уже есть';end if;
 raise;
end $$;
revoke all on function public.crm_guest_command(uuid,text,uuid,integer,uuid,jsonb,text) from public,anon,service_role;
grant execute on function public.crm_guest_command(uuid,text,uuid,integer,uuid,jsonb,text) to authenticated;

do $$begin
 if has_function_privilege('anon','public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)','execute') then
  raise exception 'crm_reservation_command доступна anon';end if;
 if not has_function_privilege('authenticated','public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)','execute') then
  raise exception 'crm_reservation_command недоступна authenticated';end if;
 if has_function_privilege('anon','public.crm_guest_command(uuid,text,uuid,integer,uuid,jsonb,text)','execute') then
  raise exception 'crm_guest_command доступна anon';end if;
 if not has_function_privilege('authenticated','public.crm_guest_command(uuid,text,uuid,integer,uuid,jsonb,text)','execute') then
  raise exception 'crm_guest_command недоступна authenticated';end if;
 -- search_path пересозданных функций на месте (create or replace его не наследует).
 if not exists(select 1 from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure
   and proconfig @> array['search_path=public, pg_catalog']) then raise exception 'crm_reservation_command без search_path';end if;
 if not exists(select 1 from pg_proc where oid='public.crm_guest_command(uuid,text,uuid,integer,uuid,jsonb,text)'::regprocedure
   and proconfig @> array['search_path=""']) then raise exception 'crm_guest_command без search_path';end if;
end$$;
