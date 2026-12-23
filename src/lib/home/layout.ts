/**
 * Что стоит на главной «Сегодня». Личные блоки (свои смены, начислено, задачи,
 * чтение) есть у каждого, блоки заведения добавляются по правам.
 *
 * Порядок решает не «есть ли хоть одно управленческое право», а видит ли
 * человек заведение целиком: показатели недели или смену. Право заполнять
 * назначенные акты инвентаризации (`inventory.fill_assigned_documents`) есть и у
 * обычного сотрудника, и раньше из-за него пропадали его смены и начисления.
 */
export type HomeSources = { week: boolean; shift: boolean; attention: boolean; celebrations: boolean };

export type HomeLayout = {
  /** Своё сверху, с пустыми состояниями; дела заведения рядом и только когда они есть. */
  personalFirst: boolean;
};

export function homeLayout(sources: HomeSources): HomeLayout {
  return { personalFirst: !sources.week && !sources.shift };
}
