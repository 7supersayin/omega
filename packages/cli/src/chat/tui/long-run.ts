/**
 * A long run of steps in the full-screen chat, such as a team of agents leaves behind.
 *
 * The full screen keeps only the messages near its window drawn, and a run is one message. With every step open a run of some hundred steps
 * was therefore drawn as a whole and stayed in memory. So an open long run is drawn in pieces, and only those near the window are kept.
 *
 * Only the drawing knows of the pieces. In the chat the run stays one message: /copy, /undo, the reader of the chat and the saved chat see it
 * as before. The first piece has the id of the run, so whoever closes the steps while reading a later piece stands at the line of the run.
 */
import type { TuiMessage } from "./types.js";

/** A run with more steps than this is a long one: closed it is one line, open it is drawn in pieces. */
const SHORT_RUN_STEPS = 24;
const STEPS_IN_A_PIECE = 8;

export const isLongRun = ({ toolGroup }: TuiMessage): boolean =>
  toolGroup !== undefined && toolGroup.length > SHORT_RUN_STEPS;

/** The same run gives the same pieces again, so nothing that stands on the screen is drawn anew. */
const known = new WeakMap<TuiMessage, readonly TuiMessage[]>();

function piecesOf(run: TuiMessage): readonly TuiMessage[] {
  if (!isLongRun(run)) return [run];
  const steps = run.toolGroup!;
  const pieces =
    known.get(run) ??
    Array.from({ length: Math.ceil(steps.length / STEPS_IN_A_PIECE) }, (_, piece) => {
      const from = piece * STEPS_IN_A_PIECE;
      return {
        ...run,
        id: from === 0 ? run.id : `${run.id}/${from}`,
        toolGroup: steps.slice(from, from + STEPS_IN_A_PIECE),
      };
    });
  known.set(run, pieces);
  return pieces;
}

/** The messages with every long run in pieces; the same list when there is none. */
export function inPieces(messages: readonly TuiMessage[]): readonly TuiMessage[] {
  return messages.some(isLongRun) ? messages.flatMap(piecesOf) : messages;
}
