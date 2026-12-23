/**
 * Имя в узкой колонке: переносится по словам, слово уходит на новую строку
 * целиком. Рвётся (по слогам, с дефисом) только слово шире всей строки.
 *
 * Обычный `break-words` с `hyphens-auto` рвёт и то слово, которое целиком
 * поместилось бы ниже («Константинопольск-ая»), поэтому каждое слово — свой
 * строчный блок. Рисует фрагмент: размер и начертание задаёт родитель.
 */
export function PersonName({ name }: { name: string }) {
  return name.split(/\s+/).filter(Boolean).map((word, index) => (
    <span key={index}>
      {index > 0 && " "}
      <span className="inline-block max-w-full hyphens-auto break-words align-top">{word}</span>
    </span>
  ));
}
