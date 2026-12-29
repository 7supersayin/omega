import { useMemo, useSyncExternalStore } from "react";
import { runningNow, type RunningNow } from "./bottom-rows.js";
import type { TrayState } from "./background-tray.js";
import { formatPendingLoginStatus, type PendingLoginView } from "./pending-login.js";
import { type JobsSum, type SumWords, sumWords } from "./agent-groups.js";
import type { RowsBelow } from "./rows-below.js";
import type { TeamBoards } from "./team-boards.js";

export interface BottomSources {
  readonly tray: TrayState;
  readonly scheduled: number;
  readonly broken: readonly string[];
  readonly boards: TeamBoards;
  /** The one picture of all jobs: these rows and those below the message box change together. */
  readonly below: RowsBelow;
  readonly cardShown: boolean;
  readonly hasRightSide?: boolean | undefined;
}

/**
 * What the first row at the bottom of the chat says about everything that runs beside the answer. It is for whoever draws that row: a new
 * second then draws the row, and not the whole App.
 */
export function useBottomRunning({
  tray,
  scheduled,
  broken,
  boards,
  below,
  cardShown,
  hasRightSide = false,
}: BottomSources): RunningNow {
  const jobs = useSyncExternalStore(below.subscribe, below.current);
  const cards = useSyncExternalStore(below.subscribe, below.cards);
  // A team that is being put together runs too.
  const teams = boards.boards
    .filter(
      (board) =>
        board.exists &&
        board.endedAt === undefined &&
        board.over === undefined &&
        !jobs.jobs.some(
          ({ open, endedAt }) =>
            !("task" in open) && open.board === board.startedAt && endedAt === undefined,
        ),
    )
    .map((board) => board.startedAt)
    .join();
  return useMemo(
    () =>
      runningNow({
        tray,
        onBoard: (task) => boards.hasTask(task),
        numbers: jobs.sum.numbers,
        sum: wordsOf(jobs.sum),
        hasRightSide,
        teams: teams === "" ? [] : teams.split(",").map(Number),
        cardsHidden: cards - (cardShown ? 1 : 0),
        cardShown,
        scheduled,
        broken,
      }),
    [tray, boards, jobs, hasRightSide, teams, cards, cardShown, scheduled, broken],
  );
}

/** While everybody waits for you nobody works: then only what they are is said, not that 0 of them work. */
function wordsOf(sum: JobsSum): SumWords {
  const words = sumWords(sum);
  const { needsYou, working, stopping, waiting } = sum.numbers;
  if (needsYou === 0 || working + stopping + waiting > 0) return words;
  return { ...words, forms: words.kinds === "" ? [] : [words.kinds] };
}

/** A sign-in that waits, as the row says it at a moment. */
export function signInWords(view: PendingLoginView, escCancels: boolean): (now: number) => string {
  if (view.flow === "browser") return () => "waiting for you in the browser"; // for how long stands above the message box
  if (view.flow !== "key") return () => "waiting for you"; // the card says where, and for how long
  // Without the key that stops it: Esc does.
  return (now) =>
    formatPendingLoginStatus(view, Math.max(now, view.startedAtMs), escCancels).replace(
      / · [^·]*$/u,
      "",
    );
}
