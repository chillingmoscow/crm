"use server";

import { actionResult } from "@/lib/actions/result";
import { readVenueBoard } from "@/lib/telegram-chats/board";
import { RECHECK_FRESH_MS } from "@/lib/telegram-chats/check";
import { createCooldown } from "@/lib/telegram-chats/mine-core";
import { recheckReport } from "@/lib/telegram-chats/summary";
import { processChatChecks } from "@/lib/telegram-chats/worker";
import { chatManagerContext, toPeopleView } from "./context";

const DEADLINE_MS = 20_000;
/** Дольше кнопку не держим, даже если запрос к Telegram ещё идёт. */
const WAIT_MS = 25_000;
/** Не чаще раза в минуту на организацию: память процесса, прод — один контейнер. */
const limit = createCooldown(60_000);

/** «Проверить сейчас»: люди выбранного заведения, не больше одного прохода проверки. */
export async function recheckStaffChats() {
  return actionResult(async () => {
    const context = await chatManagerContext();
    if (!context) throw new Error("Нет права менять сотрудников");
    const { db, accountId, venueId, canOpenCard } = context;
    let board = await readVenueBoard(db, accountId, venueId);
    const view = (note: string | null) => ({ ready: board.ready, people: toPeopleView(board, canOpenCard), note });
    if (!board.ready || !board.people.length) return view(null);
    const wait = limit.take(accountId);
    if (wait) return view(`Только что проверяли. Повторить можно через ${wait} с`);

    const before = board.rows;
    try {
      const run = processChatChecks({
        accountId,
        personIds: board.people.map((p) => p.personId),
        force: true,
        expectedFirst: true,
        skipAttemptedMs: RECHECK_FRESH_MS,
        deadline: Date.now() + DEADLINE_MS,
      });
      run.catch((e) => console.error("[telegram-chats] recheck:", e instanceof Error ? e.message : "unknown"));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([run, new Promise<void>((done) => (timer = setTimeout(done, WAIT_MS)))]).finally(() => clearTimeout(timer));
    } catch (error) {
      limit.release(accountId);
      throw error;
    }
    board = await readVenueBoard(db, accountId, venueId);
    return view(recheckReport(board.people, board.chats, board.rows, before, Date.now()) ?? "Проверили всех");
  }, "Не удалось проверить чаты");
}
