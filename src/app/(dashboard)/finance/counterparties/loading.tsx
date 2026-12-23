import { FinanceListLoading } from "../_components/list-loading";

export default function CounterpartiesLoading() {
  return (
    <FinanceListLoading
      label="Загружаем контрагентов"
      title="Контрагенты"
      tools={5}
      primaryClassName="w-10 sm:w-[175px]"
      period
    />
  );
}
