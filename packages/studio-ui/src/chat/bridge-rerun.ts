// "Rerun from here" on a message of a LangGraph run (LangGraph Studio's chat mode, a replay of the thread from that
// message): one concern, pure. Which checkpoint of the shown run each message replays from, and a refusal in the graph
// view's words. A message maps to the FIRST replayable checkpoint of the run whose state's messages end with it (the
// checkpoint at which it was the newest). A run's checkpoints do not hold their messages: each says where they end (how
// many, and the newest one's id, `state.bridge.messages`), and one that holds its state (a state edit's) is read, matched by
// id when both have one, else by content; a transcript item that folds tool answers into their call is the message that
// opened it. A checkpoint is replayable only as the server's own signal
// says (studio fork/bridge-fork-plan.ts, bridgeReplayCheckpointId): the entry's own SDK checkpoint, of this thread, at the
// root namespace. Every field read is the value's own (Object.hasOwn). Replays only: an edit of a bridge fork is refused.

import { StudioClientError, type StudioCheckpoint, type StudioInfo, type StudioRunView } from "@omega/studio-protocol/client";
import { refusedOnAttempt } from "../connection/caller-may.js";
import { stopRefusalOf } from "../deployment/stop-state.js";
import { own } from "../deployment/stop-words.js";
import { refusalWords } from "../fork/fork-words.js";
import { bridgeRunMessages, messagesIn, userMessage, type LangChainChatItem } from "./langchain-messages.js";
import { INPUT_NODE, wasEdited } from "../run/checkpoint-writer.js";

const SDK_ID = /^[A-Za-z0-9._:-]{1,200}$/;

/** Whether the checkpoint holds a native SDK checkpoint of this entry and thread that a replay can start from. */
export function replayable(checkpoint: StudioCheckpoint, entryId: string, threadId: string): boolean {
  const bridge = own(checkpoint.state, "bridge");
  const sdk = own(bridge, "sdkCheckpoint");
  const id = own(sdk, "checkpointId");
  return threadId !== "" && own(bridge, "entryId") === entryId && own(sdk, "threadId") === threadId && own(sdk, "checkpointNs") === "" && typeof id === "string" && SDK_ID.test(id);
}

export function sameMessage(a: unknown, b: unknown): boolean {
  const idA = own(a, "id");
  const idB = own(b, "id");
  if (typeof idA === "string" && typeof idB === "string") return idA === idB;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The place among the `shown` messages at which this checkpoint's messages end; undefined when it does not say, ends with
 * another message, stands before its turn's input (its messages are the turn before's: the input would run again), or is the
 * point an edit was made at (it still holds the words from before the edit).
 */
export function messagesEndAt(checkpoint: StudioCheckpoint, shown: readonly unknown[]): number | undefined {
  const next = own(checkpoint, "nextNodeIds");
  if (Array.isArray(next) && next.includes(INPUT_NODE) || wasEdited(checkpoint)) return undefined;
  const held = messagesIn(own(checkpoint.state, "values"));
  if (held !== undefined) {
    const at = held.length - 1;
    return at >= 0 && at < shown.length && sameMessage(held[at], shown[at]) ? at : undefined;
  }
  const messages = own(own(checkpoint.state, "bridge"), "messages");
  const count = own(messages, "count");
  const newest = own(messages, "newest");
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > shown.length || typeof newest !== "string") return undefined;
  return own(shown[count - 1], "id") === newest ? count - 1 : undefined;
}

/**
 * The shown run's messages by position, each with the checkpoint it replays from; a message with none is left out, and so
 * is one whose only checkpoint has no next step to run (a turn's closing reply). `shown`: the messages on the screen, when
 * they are a later turn's of the same conversation.
 */
export function replayCheckpoints(view: StudioRunView | undefined, entryId: string, shown = bridgeRunMessages(view)): ReadonlyMap<number, string> {
  const found = new Map<number, string>();
  if (view === undefined || shown === undefined || typeof view.threadId !== "string") return found;
  for (const checkpoint of view.checkpoints) {
    if (checkpoint.phase === "finished" || !replayable(checkpoint, entryId, view.threadId)) continue;
    // A checkpoint with nothing left to run (the end of a turn, after its last reply) would replay nothing: not offered.
    const next = own(checkpoint, "nextNodeIds");
    if (!Array.isArray(next) || next.length === 0) continue;
    const at = messagesEndAt(checkpoint, shown);
    if (at !== undefined && !found.has(at)) found.set(at, checkpoint.id);
  }
  return found;
}

/**
 * The conversation that a run made from a point of `parent` started with, as far as it is known: the messages of that point. The
 * person's message there is left out unless the run is known to repeat it as it was: an edit wrote other words, which no read of
 * the run holds until it has answered. Undefined when `parent` does not say where the point's messages end.
 */
export function messagesAtPoint(parent: StudioRunView | undefined, run: StudioRunView): readonly unknown[] | undefined {
  const messages = bridgeRunMessages(parent), at = run.lineage?.parentCheckpointId;
  const point = parent?.checkpoints.find((checkpoint) => checkpoint.id === at);
  if (messages === undefined || point === undefined) return undefined;
  const next = own(point, "nextNodeIds"), ends = own(own(point.state, "bridge"), "messages"), count = own(ends, "count");
  // Before a turn's input the state ends with the turn before; the input, which is asked again, comes after it.
  if (Array.isArray(next) && next.includes(INPUT_NODE)) return messages.slice(0, typeof count === "number" ? count : 0);
  const last = messagesEndAt(point, messages);
  if (last === undefined) return undefined;
  const repeated = run.checkpoints.some((checkpoint) => checkpoint.id === at && own(own(checkpoint.state, "bridge"), "studioFork") === "replay");
  return messages.slice(0, repeated || !userMessage(messages[last]) ? last + 1 : last);
}

/** Whether the run answers a message that was changed: the point it was made at says so once the run has ended or stopped. */
export function answersChange(run: StudioRunView): boolean {
  return run.checkpoints.some((checkpoint) => checkpoint.id === run.lineage?.parentCheckpointId && wasEdited(checkpoint));
}

/** A transcript item's place in the run's messages (its key starts with it). */
export function messageIndexOf(item: LangChainChatItem): number {
  return Number.parseInt(item.key, 10);
}

export interface RerunRefusal {
  readonly text: string;
  /** Changed code: "Run with the current code" is the way on. */
  readonly drift: boolean;
}

/** A refused rerun, in the words the graph view uses (fork/fork-words.ts, ForkPreview); a 403 in the role's words (caller-may.ts). */
export function rerunRefusal(error: unknown, info?: StudioInfo): RerunRefusal {
  const role = refusedOnAttempt(error, "run", info);
  if (role !== undefined) return { text: role, drift: false };
  if (error instanceof StudioClientError && error.code === "drift_not_acknowledged") {
    const ids = Array.isArray(error.details?.nodeIds) ? error.details.nodeIds.filter((id): id is string => typeof id === "string") : [];
    return { text: ids.length === 0 ? error.message : `${ids.join(", ")} changed since this turn`, drift: true };
  }
  const stop = stopRefusalOf(error);
  if (stop !== undefined) return { text: stop, drift: false };
  if (error instanceof StudioClientError) return { text: refusalWords(error.code, error.message, error.details).text, drift: false };
  return { text: `Something went wrong: ${error instanceof Error ? error.message : String(error)}`, drift: false };
}
