import { FinanceListLoading } from "../_components/list-loading";

export default function BankAccountsLoading() {
  return (
    <FinanceListLoading
      label="Загружаем счета"
      title="Счета и кассы"
      tools={5}
      primaryClassName="w-[116px] sm:w-[151px]"
    />
  );
}
