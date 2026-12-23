import { FinanceListLoading } from "../_components/list-loading";

export default function TransactionsLoading() {
  return (
    <FinanceListLoading
      label="Загружаем операции"
      title="Транзакции"
      tools={5}
      primaryClassName="w-[116px] sm:w-[190px]"
    />
  );
}
