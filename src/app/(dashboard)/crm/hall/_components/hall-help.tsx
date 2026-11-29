import { StatusBadge } from "@/components/ui/status-badge";
import { UNCLOSED_LABEL } from "@/lib/hall/reservations";
import { statusTone } from "@/lib/hall/status";
import type { DisplayStatus, StatusTone } from "@/lib/hall/types";

// Статусы столов и броней с правилами — как в спеке экрана «Зал» (раздел «Статусы»).
const STATUSES: { status: DisplayStatus | null; tone?: StatusTone; label: string; rule: string }[] = [
  { status: "free", label: "Свободен", rule: "На ближайшие 30 минут резервов нет — можно разместить гостей." },
  { status: "soon", label: "Скоро придут", rule: "До резерва 30 минут или меньше. Стол лучше не занимать." },
  { status: "due", label: "Ждём сейчас", rule: "Время резерва наступило, прошло меньше 5 минут." },
  { status: "late", label: "Опаздывают 8 мин", rule: "Прошло от 5 до 15 минут после времени резерва." },
  { status: "late_red", label: "Опаздывают 17 мин", rule: "Прошло 15 минут и больше — метка красная." },
  {
    status: "noshow_prompt",
    label: "Не пришли? · 32 мин",
    rule: "С 30 минут опоздания можно отметить «Не пришли». Сама неявка не ставится — решает хостес.",
  },
  { status: "seated", label: "Сидят", rule: "Гости за столом; кольцо у аватара и время «22:30–01:30» показывают, сколько осталось." },
  { status: "ending", label: "Заканчивают", rule: "До конца резерва 15 минут или меньше, а на стол есть следующий резерв." },
  { status: "over", label: "Время вышло", rule: "Резерв закончился, а стол не закрыт; видно, на сколько засиделись." },
  { status: "closed", label: "Не используется", rule: "Стол закрыт на сегодня." },
  // Прошедший день: то, что забыли закрыть (`UNCLOSED_LABEL`).
  {
    status: null, tone: "warning", label: UNCLOSED_LABEL.booked,
    rule: "Прошедший день: резерв так и остался «ждём». Отметьте «Не пришли» или отмените резерв.",
  },
  {
    status: null, tone: "warning", label: UNCLOSED_LABEL.seated,
    rule: "Прошедший день: стол не закрыли. «Закрыть стол» — со временем, когда ушли гости.",
  },
];

// Справка «Зала» (/crm/hall) для кнопки «?» в верхней панели.
export function HallHelp() {
  return (
    <>
      <section className="space-y-2">
        <h3 className="font-semibold">Что здесь</h3>
        <p>
          Рабочий экран хостес: столы заведения, резервы на выбранный день и кто
          сейчас сидит. Стрелки у даты листают дни, «Сегодня» возвращает к
          текущему вечеру. Резерв на время после полуночи относится к вечеру
          предыдущего дня.
        </p>
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">Виды и залы</h3>
        <p>
          «Столы» — карточки столов, «Список» — резервы дня списком,
          «Таймлайн» — резервы по часам на каждом столе. Кнопка с плитками
          выбирает залы — можно отметить несколько, например без летней
          веранды; у каждого видно, сколько столов занято. Там же в «Столах»
          выбирается, сколько столов ставить в ряд. Выбор запоминается в этом
          браузере. Волшебная палочка открывает подбор свободного стола,
          «Новый резерв» — запись гостя.
        </p>
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">Обзор</h3>
        <p>
          Сколько гостей в зале и за сколькими столами, загрузка сейчас и её
          пик по резервам, сколько резервов ещё ждём и кто опаздывает,
          оборачиваемость — посадки на стол за день и среднее время за
          столом. График показывает загрузку по часам: что было — тёмным, что
          будет по резервам — светло-синим, текущий час — синим. Сначала обзор
          свёрнут — кнопка «Обзор» справа от вкладок раскрывает его.
        </p>
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">Статусы</h3>
        <p>Статус и таймеры обновляются сами. Изменения с другого устройства появляются без перезагрузки.</p>
        <dl className="divide-y divide-border rounded-lg border border-border">
          {STATUSES.map((s) => (
            <div key={s.label} className="space-y-1.5 px-3 py-2.5">
              <dt>
                <StatusBadge tone={s.status ? statusTone(s.status) : s.tone ?? "neutral"}>{s.label}</StatusBadge>
              </dt>
              <dd className="text-[13px] text-muted-foreground">{s.rule}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}
