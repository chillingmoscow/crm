import { FinanceListLoading } from "../_components/list-loading";

export default function FinanceCategoriesLoading() {
  return (
    <FinanceListLoading
      label="Загружаем статьи"
      title="Статьи"
      tools={5}
      primaryClassName="w-[140px]"
      period
    />
  );
}
