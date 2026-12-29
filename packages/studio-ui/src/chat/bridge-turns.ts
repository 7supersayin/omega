// The earlier turns of a LangGraph chat: one concern. A run holds the checkpoints of its own turn only, while the chat shows
// the whole conversation, so "Rerun from here" and "Edit" on an earlier message need the run of that message's turn: the runs
// of the conversation that lead to the shown one, read one after the other, newest first. A thread can hold branches (a
// rerun, an edit): only the runs on the shown run's own way back count, and a message that a branch wrote again under the
// same id is that branch's alone.

import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioRunView, StudioThreadRun } from "@omega/studio-protocol/client";
import { useOptionalConnection } from "../connection/ConnectionProvider.js";
import { own } from "../deployment/stop-words.js";
import { bridgeRunMessages } from "./langchain-messages.js";

/** How many turns back the chat looks: each is one read. An older message is changed from its own turn (the list of chats opens it). */
export const EARLIER_TURNS = 20;

/**
 * The runs before `runId` in its conversation, newest first: a rerun, an edit or a copy follows the run it was made from; any
 * other run went on from the thread as the run before it left it.
 */
export function turnsBefore(
  runs: readonly StudioThreadRun[] | undefined,
  runId: string | undefined,
  limit = EARLIER_TURNS,
): readonly string[] {
  const at = new Map((runs ?? []).map((run, index) => [run.id, index]));
  const before: string[] = [];
  for (
    let index = runId === undefined ? undefined : at.get(runId);
    index !== undefined && before.length < limit;
  ) {
    const { parentRunId } = runs![index]!;
    const previous = parentRunId === undefined ? index - 1 : at.get(parentRunId);
    // A run stands after the ones it follows: anything else is not a way back.
    if (previous === undefined || previous < 0 || previous >= index) break;
    before.push(runs![previous]!.id);
    index = previous;
  }
  return before;
}

/** The views of `ids`, in that order, as they arrive; one that cannot be read is left out. */
export function useTurns(ids: readonly string[]): readonly StudioRunView[] {
  const connection = useOptionalConnection()?.connection;
  const read = useRef(new Map<string, StudioRunView>());
  const [arrived, setArrived] = useState(0);
  const key = ids.join(" ");
  useEffect(() => {
    if (connection === undefined) return;
    let live = true;
    const missing = key.split(" ").filter((id) => id !== "" && !read.current.has(id));
    void (async () => {
      for (const id of missing) {
        if (!live) return;
        try {
          read.current.set(id, await connection.call((api) => api.getRun(id)));
        } catch {
          continue;
        }
        if (live) setArrived((count) => count + 1);
      }
    })();
    return () => {
      live = false;
    };
  }, [connection, key]);
  return useMemo(() => key.split(" ").flatMap((id) => read.current.get(id) ?? []), [key, arrived]);
}

/** A point of the shown run or of an earlier turn, with the run that holds it. */
export interface TurnPoint<T> {
  readonly runId: string;
  readonly point: T;
}

/**
 * The points of the shown run's messages, each from the newest turn that has one. An earlier turn's point counts only where
 * that turn itself holds the message as it is shown: an edit keeps the id and changes the words.
 */
export function pointsOf<T>(
  current: StudioRunView | undefined,
  earlier: readonly StudioRunView[],
  read: (view: StudioRunView, shown: readonly unknown[]) => ReadonlyMap<number, T>,
): ReadonlyMap<number, TurnPoint<T>> {
  const found = new Map<number, TurnPoint<T>>();
  const shown = bridgeRunMessages(current);
  if (current === undefined || shown === undefined) return found;
  const words = (message: unknown) => JSON.stringify(own(message, "content"));
  for (const view of [current, ...earlier]) {
    const held = view === current ? shown : (bridgeRunMessages(view) ?? []);
    for (const [at, point] of read(view, shown)) {
      if (
        !found.has(at) &&
        (view === current || (held[at] !== undefined && words(held[at]) === words(shown[at])))
      )
        found.set(at, { runId: view.id, point });
    }
  }
  return found;
}
