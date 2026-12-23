import { FinanceListLoading } from "../_components/list-loading";

export default function RulesLoading() {
  return (
    <FinanceListLoading
      label="Загружаем правила"
      title="Правила"
      tools={1}
      primaryClassName="w-[178px]"
      conditions={false}
    />
  );
}
