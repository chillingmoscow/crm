/** Кросс-модульные категории действий журнала. Классификация по
 *  суффиксу `action_code` (`<entity>.<verb>`) — без реестра сотен
 *  кодов: конвенция именования даёт тип действия из последнего
 *  сегмента. Используется фильтром «Действие» в общем журнале
 *  (`/org/audit`) и во вкладках «Журнал» / «Активность» карточек —
 *  один набор категорий для всех разделов. */

export type AuditActionCategory =
  | "created"
  | "staffing"
  | "changed"
  | "deleted"
  | "restored"
  | "moved";

export const AUDIT_ACTION_CATEGORIES: {
  id: AuditActionCategory;
  name: string;
}[] = [
  { id: "created", name: "Создание" },
  { id: "staffing", name: "Приём и увольнение" },
  { id: "changed", name: "Изменение" },
  { id: "deleted", name: "Удаление" },
  { id: "restored", name: "Восстановление" },
  { id: "moved", name: "Перемещение" },
];

/** Суффиксы action_code на категорию. Любой не перечисленный суффикс
 *  под фильтр не попадает (фильтр аддитивный — выбрал «Создание»,
 *  видишь только *.created). «Прочее»-категории намеренно нет:
 *  чистый фильтр по понятным типам действий. */
const CATEGORY_SUFFIXES: Record<AuditActionCategory, string[]> = {
  // `_imported`, `_requested`: `stock.writeoffs.archive_imported`,
  // `stock.writeoffs.refresh_requested` (в LIKE `_` ловит и точку).
  // `.issued` — выдача зарплаты по плану выплат (`payroll.payout_plan.issued`).
  // `_sent`: напоминание прочитать (`kb_page.reminder_sent`), оповещения
  // кассы и гостей (`cash.control.alert_sent`, `crm.guest.notification_sent`).
  // `.rows_added` — в план выплат дописаны сотрудники (`payroll.payout_plan.rows_added`).
  // `.checked_in` — отметка прихода на рабочей станции (`payroll.attendance.checked_in`).
  created: [".created", ".sent", "_sent", "_imported", "_requested", ".issued", ".rows_added", ".code_issued", ".checked_in"],
  // Приём в команду (сотрудник, кандидат) и увольнение с закрытием доступов.
  // `.ended` — официальное увольнение (`payroll.official_employment.ended`),
  // `.converted_to_staff` — перевод разового в штат.
  staffing: [".hired", ".fired", ".access_removed", ".ended", ".converted_to_staff"],
  changed: [
    ".edited",
    ".renamed",
    ".updated",
    ".profile_updated",
    ".required_reading_toggled",
    ".locked",
    ".unlocked",
    ".role_changed",
    ".permissions_changed",
    ".toggled",
    ".changed",
    // `staff.chat_invites.not_revoked` — ссылки-приглашения отменить не удалось.
    ".not_revoked",
    ".saved",
    // Настройки разделов: `crm.guest.rules_saved`, `crm.guest.taste_saved`, `cash.control.rules_saved`.
    "_saved",
    ".alcohol_set",
    ".commented",
    ".photo_added",
    // `role.department_changed`, `department.head_changed`,
    // `staff.account_details_updated`: суффикс после подчёркивания.
    // В LIKE `_` — любой один символ, поэтому шаблон ловит и `.changed`.
    "_changed",
    "_updated",
    // `stock.writeoffs.pool_assigned`, `…pool_bulk_assigned` и `.assigned`.
    "_assigned",
    // Обновление из внешней системы: `stock.writeoffs.synced`, `cash.*.synced`;
    // `_synced` ловит и `payroll.employee.hired_on_synced` (дата приёма из карточки).
    "_synced",
    ".reviewed",
    // `payroll.adjustment.comment_reviewed` — комментарий отмечен рассмотренным.
    "_reviewed",
    ".resolved",
    ".unresolved",
    // Сверка выдачи зарплаты с изъятием из кассы (`payroll.payout_plan.reconciled`).
    ".reconciled",
    ".expense_linked",
    ".supplier_added",
    ".supplier_removed",
    // Гости: заметки сотрудников и знакомства (`crm.guest.note_added`, `…friend_removed`).
    ".note_added",
    ".note_deleted",
    ".friend_added",
    ".friend_removed",
    // Гости: слияние карточек и решение «разные гости» в разборе дублей
    // (`crm.guest.merged`, `crm.guest.dup_kept`).
    ".merged",
    ".dup_kept",
    // Гости: удалена отметка «Из Notion»; игры со страниц Notion перенесены в анкету
    // (`crm.guest.notion_pref_removed`, `crm.guest.notion_games_moved`).
    ".notion_pref_removed",
    ".notion_games_moved",
    // Гости: вкладки статусов — связались, «Не беспокоить» поставлено и снято
    // (`crm.guest.contacted`, `crm.guest.dnd_set`, `crm.guest.dnd_cleared`).
    ".contacted",
    ".dnd_set",
    ".dnd_cleared",
    // Расписание: публикация, решения по чек-листам, заменам и отчётам.
    ".published",
    ".applied",
    // Шаблон прав должности (`role.template_applied`).
    "_applied",
    ".approved",
    ".returned",
    ".rejected",
    ".answered",
    // Повторяющиеся платежи: пауза шаблона и разбор ожидаемого платежа.
    ".paused",
    ".resumed",
    ".posted",
    ".skipped",
    ".postponed",
    // План выплат: пересчёт черновика; автовыдача, которая не прошла.
    ".recalculated",
    ".auto_failed",
    // «Не нужно» по правке обязательной страницы (`kb_page.reread_dismissed`).
    "_dismissed",
    // «Зал»: посадка, продление, закрытие стола, неявка, «Отменить» из уведомления
    // (`crm.reservation.*`) и порядок столов (`crm.venue_table.reordered`).
    ".seated",
    ".extended",
    ".finished",
    ".no_show",
    ".reverted",
    ".reordered",
    // Пропуск на парковку у резерва (`crm.reservation.pass_ordered` / `pass_cleared`).
    ".pass_ordered",
    ".pass_cleared",
    // Забытый резерв по кассе и исправление (`crm.reservation.cash_*` / `corrected`).
    ".cash_came",
    ".cash_absent",
    ".corrected",
    // Рабочая станция: блокировка, вход и выход, 5 неверных ПИНов (`org.workstation.*`).
    ".blocked",
    ".login",
    ".logout",
    ".pin_locked",
    // Подключение станции кодом и сброс кодов после перебора.
    ".activated",
    ".codes_reset",
    // Отметка «Выдал(а)» на станции и её снятие — только отметка, деньги не
    // двигает (`payroll.payout_plan.handed_out` / `hand_out_cancelled`).
    ".handed_out",
    ".hand_out_cancelled",
    // Акты из Sheerly: «Кто платит», отмена проведения, сбой отправки и проведения (`stock.acts.*`).
    // `.created` и `.updated`, `.posted`, `.rejected`, `.deleted`, `_saved` уже выше.
    ".payer_set",
    ".unposted",
    ".send_failed",
    ".post_failed",
    // Отметка об оплате накладной и её снятие (`stock.supplies.*`).
    ".paid",
    ".unpaid",
    // Сотрудник подключил свой Telegram кнопкой (`staff.telegram.connected`).
    ".connected",
    // Расхождение в рабочих чатах скрыли или вернули (`staff.chats.*`).
    ".hidden",
    ".shown",
  ],
  // `.revoked` — отзыв рабочей станции (`org.workstation.revoked`).
  deleted: [".deleted", ".archived", ".cancelled", ".revoked"],
  restored: [".restored"],
  // `.carried` — перенос остатка месяца после второй выплаты (`payroll.payout_plan.carried`).
  moved: [".moved", ".carried"],
};

/** Категории → список like-паттернов для PostgREST (`*` = `%`).
 *  Невалидные id игнорируются. Пустой результат = фильтр не
 *  применять. */
export function categoriesToLikePatterns(
  categories: string[],
): string[] {
  const out: string[] = [];
  for (const c of categories) {
    const suffixes = CATEGORY_SUFFIXES[c as AuditActionCategory];
    if (suffixes) for (const s of suffixes) out.push(`*${s}`);
  }
  return out;
}
