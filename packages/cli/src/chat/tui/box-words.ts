/**
 * The words of the message box beside those of the person: the messages that wait, and what the last row says as long as nothing nearer
 * is to be said. WriteBox.tsx draws them. Every key that is named here does what it says now.
 */
import type { KeptMessage } from "./components/surface/WriteBox.js";
import type { WaitingLine } from "./turn-queue.js";

const oneLine = (words: string): string => words.replace(/\s+/gu, " ").trim();

/** So many messages stand in the box; in a lower window fewer. */
const mostKept = (rows: number): number => (rows >= 24 ? 4 : rows >= 16 ? 2 : 1);

/** Where all of them stand. */
const ALL_OF_THEM = "/queue: all of them";

/** The messages that wait, the oldest first, each with when it goes out. One from an earlier day never goes out alone. */
export function keptMessages(
  waiting: readonly WaitingLine[],
  rows: number,
): readonly KeptMessage[] {
  const first = waiting.findIndex(({ isHeld }) => !isHeld);
  const all = waiting.map(
    ({ line, isHeld }, index): KeptMessage => ({
      when: isHeld ? "from last time" : index === first ? "goes out next" : "then",
      words: oneLine(line),
    }),
  );
  const most = mostKept(rows);
  if (all.length <= most) return all;
  if (most === 1)
    return [{ when: `${all.length} messages wait, next:`, words: all[Math.max(first, 0)]!.words }];
  // The row that says how many more there are has room for one of them.
  const shown = all.slice(0, most - 1);
  return [...shown, { when: `and ${all.length - shown.length} more · ${ALL_OF_THEM}`, words: "" }];
}

export interface BoxNote {
  /** With nothing written. */
  readonly empty?: string | undefined;
  readonly written?: string | undefined;
}

export function boxNote({
  waiting,
  isBusy,
  waitsForCommand = false,
  takesWordsNow,
  rows = Infinity,
}: {
  readonly waiting: readonly WaitingLine[];
  readonly isBusy: boolean;
  /** A command of the person holds the chat; under Down it can be let run beside it. */
  readonly waitsForCommand?: boolean;
  /** The answer that is written takes words in between; a command takes none. */
  readonly takesWordsNow: boolean;
  /** Of the window: where not all of them stand in the box, their last row names the way to the others. */
  readonly rows?: number;
}): BoxNote {
  const last = waiting.at(-1);
  const isNamedAbove = waiting.length > mostKept(rows) && mostKept(rows) > 1;
  const now = isBusy && takesWordsNow ? ["Ctrl+S: send it now"] : [];
  return {
    ...(last === undefined
      ? {}
      : {
          empty: waitsForCommand
            ? "waits for your command · Down lets you go on talking"
            : [
                waiting.length === 1 ? "Up: change it" : "Up: change the last one",
                ...(last.isHeld ? [] : now),
                ...(waiting.length > 1 && !isNamedAbove ? [ALL_OF_THEM] : []),
              ].join(" · "),
        }),
    ...(isBusy ? { written: ["Enter: after this", ...now].join(" · ") } : {}),
  };
}

/** What the box says of the rows below it (agent-rows.ts): who needs you before everything else, and how one gets there. */
export function noteWithRows(
  rows: {
    readonly says: string | undefined;
    /** A row is marked: what Enter does there. The empty box says it in its own words. */
    readonly saysOfMarked: string | undefined;
  },
  note: BoxNote,
): BoxNote {
  const { says, saysOfMarked } = rows;
  if (saysOfMarked !== undefined) return { written: saysOfMarked };
  if (says === undefined) return note;
  if (says.includes("needs you")) return { empty: says, written: says };
  return { ...note, empty: note.empty ?? says };
}
