import { BookCopy, KeyRound, Landmark } from "lucide-react";
import { cn } from "@/lib/utils";

export type IntegrationProvider = "tilda" | "telegram" | "quickresto" | "office-codes" | "bot" | "banks" | "adesk";

const TELEGRAM_PLANE = "M28.9700376,63.3244248 C47.6273373,55.1957357 60.0684594,49.8368063 66.2934036,47.2476366 C84.0668845,39.855031 87.7600616,38.5708563 90.1672227,38.528 C90.6966555,38.5191258 91.8804274,38.6503351 92.6472251,39.2725385 C93.294694,39.7979149 93.4728387,40.5076237 93.5580865,41.0057381 C93.6433345,41.5038525 93.7494885,42.63857 93.6651041,43.5252052 C92.7019529,53.6451182 88.5344133,78.2034783 86.4142057,89.5379542 C85.5170662,94.3339958 83.750571,95.9420841 82.0403991,96.0994568 C78.3237996,96.4414641 75.5015827,93.6432685 71.9018743,91.2836143 C66.2690414,87.5912212 63.0868492,85.2926952 57.6192095,81.6896017 C51.3004058,77.5256038 55.3966232,75.2369981 58.9976911,71.4967761 C59.9401076,70.5179421 76.3155302,55.6232293 76.6324771,54.2720454 C76.6721165,54.1030573 76.7089039,53.4731496 76.3346867,53.1405352 C75.9604695,52.8079208 75.4081573,52.921662 75.0095933,53.0121213 C74.444641,53.1403447 65.4461175,59.0880351 48.0140228,70.8551922 C45.4598218,72.6091037 43.1463059,73.4636682 41.0734751,73.4188859 C38.7883453,73.3695169 34.3926725,72.1268388 31.1249416,71.0646282 C27.1169366,69.7617838 23.931454,69.0729605 24.208838,66.8603276 C24.3533167,65.7078514 25.9403832,64.5292172 28.9700376,63.3244248 Z";

/**
 * Official marks: tilda.cc, quickresto.ru, telegram.org. Brand colours are part of the marks,
 * so they stay as they are; Tilda's mark follows the text colour for the dark theme.
 */
function Mark({ provider }: { provider: IntegrationProvider }) {
  if (provider === "tilda") return <svg viewBox="20 20 280 280" fill="currentColor" aria-hidden="true" className="size-[60%]">
    <path d="M168.317 149.006V226.947H151.858V142.477L168.317 149.006Z" />
    <path d="M131.645 105.609C140.744 105.609 147.717 108.514 162.431 115.484C173.273 120.712 181.213 124.585 189.344 124.585C197.088 124.584 200.808 118.144 201.002 106.333H214.182C215.343 130.536 202.703 139.3 189.151 139.301C180.438 139.301 172.691 136.783 157.783 129.812C147.522 124.779 139.582 120.325 131.838 120.324C124.094 120.324 119.484 125.748 119.29 138.913H105.873C105.293 117.228 116.736 105.609 131.645 105.609Z" />
    <path fillRule="evenodd" clipRule="evenodd" d="M161.809 20.0114C238.295 20.9801 300 83.2841 300 160L299.989 161.809C299.02 238.295 236.716 300 160 300L158.191 299.989C82.3072 299.027 20.9725 237.693 20.0114 161.809L20 160C20 82.6804 82.6805 20.0004 160 20L161.809 20.0114ZM160 29.5202C87.9382 29.5206 29.5202 87.9381 29.5202 160C29.5202 232.062 87.9382 290.479 160 290.48C232.062 290.48 290.48 232.062 290.48 160C290.48 87.9379 232.062 29.5202 160 29.5202Z" />
  </svg>;
  if (provider === "quickresto") return <svg viewBox="0 0 36 36" fill="none" aria-hidden="true" className="size-[60%]">
    <path d="M10.945 22.057c0-3.905 0-5.861.763-7.354a6.978 6.978 0 0 1 3.046-3.053c1.493-.756 3.449-.756 7.36-.756h2.618c3.905 0 5.86 0 7.353.756a6.992 6.992 0 0 1 3.053 3.053c.757 1.493.757 3.449.757 7.354v2.596c0 3.905 0 5.861-.757 7.354a6.992 6.992 0 0 1-3.053 3.053c-1.492.756-3.448.756-7.353.756h-2.59c-3.912 0-5.868 0-7.36-.756a6.978 6.978 0 0 1-3.046-3.053c-.764-1.493-.764-3.449-.764-7.354l-.027-2.596Z" fill="#3021E5" />
    <path d="M13.766 27.584c7.603 0 13.766-6.164 13.766-13.767S21.37.051 13.766.051 0 6.214 0 13.817s6.163 13.767 13.766 13.767Z" fill="#FC0B36" />
    <path d="m16.145 19.106 2.916-2.917 9.46 10.577-1.895 1.894-10.482-9.554Z" fill="#fff" />
  </svg>;
  // Бот гостей — тоже Telegram-бот: тот же знак.
  if (provider === "telegram" || provider === "bot") return <svg viewBox="0 0 128 128" aria-hidden="true" className="size-[64%]">
    <circle cx="64" cy="64" r="64" fill="#2AABEE" />
    <path fill="#fff" d={TELEGRAM_PLANE} />
  </svg>;
  if (provider === "banks") return <Landmark className="size-[45%] text-muted-foreground" aria-hidden="true" />;
  if (provider === "adesk") return <BookCopy className="size-[45%] text-muted-foreground" aria-hidden="true" />;
  return <KeyRound className="size-[45%] text-muted-foreground" aria-hidden="true" />;
}

/** Logo tile: 40px in list cards, 56px in the page header (like the department icon tile). */
export function IntegrationLogo({ provider, size = "md" }: { provider: IntegrationProvider; size?: "md" | "lg" }) {
  return <span aria-hidden="true" className={cn("flex shrink-0 items-center justify-center border bg-card text-foreground", size === "lg" ? "size-14 rounded-[14px]" : "size-10 rounded-lg")}>
    <Mark provider={provider} />
  </span>;
}
