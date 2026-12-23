import { FinanceListLoading } from "../_components/list-loading";

export default function RecurringLoading() {
  return (
    <FinanceListLoading
      label="Загружаем повторяющиеся платежи"
      title="Повторяющиеся платежи"
      tools={4}
      primaryClassName="w-10 sm:w-[148px]"
    />
  );
}
