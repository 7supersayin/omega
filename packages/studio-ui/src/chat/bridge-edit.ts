// "Edit" on an earlier message of a LangGraph chat: one concern, pure. Whether the entry applies an edited fork and goes on from
// it (`bridgeStateEditContinue`, the fork panel's gate), which checkpoint each person's message is the last message of (the
// root checkpoint before the next node ran), the node that wrote it, and the fork request that writes the message again with
// its own id (add_messages replaces by id, so a new id would append) and the edited content, and runs the graph on from there.
// Every read is the value's own (Object.hasOwn).

import { StudioClientError, type StudioCheckpoint, type StudioInfo, type StudioRunView } from "@omega/studio-protocol/client";
import { refusedOnAttempt } from "../connection/caller-may.js";
import { stopRefusalOf } from "../deployment/stop-state.js";
import { stateEditRequest, type StateEditForkRequest } from "../fork/state-edit-fork.js";
import { checkpointWriter, INPUT_NODE } from "../run/checkpoint-writer.js";
import { own } from "../deployment/stop-words.js";
import type { Json } from "../state/json-patch.js";
import { messagesEndAt, replayable, sameMessage } from "./bridge-rerun.js";
import { bridgeRunMessages, messagesIn, plainUserMessage } from "./langchain-messages.js";

/** The state channel an edited message is written to. */
export const EDIT_CHANNEL = "messages";

/** Where an edit of one message writes: the checkpoint it is the last message of, the node that wrote that checkpoint, the message. */
export interface EditPoint {
  readonly checkpointId: string;
  /** The node that wrote the checkpoint; undefined when the run's data cannot say which of several steps wrote it. */
  readonly asNode: string | undefined;
  readonly message: unknown;
}

const bridgeOf = (checkpoint: StudioCheckpoint | undefined): unknown => own(checkpoint?.state, "bridge");
const sdkIdOf = (checkpoint: StudioCheckpoint | undefined): unknown => own(own(bridgeOf(checkpoint), "sdkCheckpoint"), "checkpointId");

/**
 * Whether an edit at this point could not go on: a step after it is a graph of its own (the point says so), or the run asked a
 * question there with LangGraph's `interrupt()`. The wait stands right after the point; once it is answered the same point, by
 * LangGraph's own id, stands in the run again. A breakpoint's pause is no question.
 */
function refusesEdit(view: StudioRunView, checkpoint: StudioCheckpoint): boolean {
  if (own(own(bridgeOf(checkpoint), "messages"), "edit") === false) return true;
  return view.checkpoints.some((wait, at) => wait.phase === "waiting" && own(own(bridgeOf(wait), "pause"), "kind") !== "breakpoint"
    && sdkIdOf(view.checkpoints[at - 1]) === sdkIdOf(checkpoint));
}

/**
 * The shown run's person's messages by position, each with its edit point: the earliest replayable root checkpoint whose
 * state's messages end with it (and, where the checkpoint holds them, are exactly the ones shown up to it). A message with none is left out, and so is one whose
 * content is not plain text (an edit sends text only, so it would drop an image or another block).
 */
export function editPoints(view: StudioRunView | undefined, entryId: string, shown = bridgeRunMessages(view)): ReadonlyMap<number, EditPoint> {
  const found = new Map<number, EditPoint>();
  if (view === undefined || shown === undefined || typeof view.threadId !== "string") return found;
  for (const [index, checkpoint] of view.checkpoints.entries()) {
    if (checkpoint.phase === "finished" || !replayable(checkpoint, entryId, view.threadId)) continue;
    const at = messagesEndAt(checkpoint, shown);
    // Only a message with its own string id: add_messages replaces by id, and appends one without.
    if (at === undefined || found.has(at) || !plainUserMessage(shown[at]) || typeof own(shown[at], "id") !== "string") continue;
    if (refusesEdit(view, checkpoint)) continue;
    if (messagesIn(own(checkpoint.state, "values"))?.every((message, index) => sameMessage(message, shown[index])) === false) continue;
    found.set(at, { checkpointId: checkpoint.id, asNode: checkpointWriter(view, index, EDIT_CHANNEL), message: shown[at] });
  }
  return found;
}

/**
 * The fork request that sends `text` in place of the message: the message itself, with its id kept. The input step is not named:
 * the bridge takes the graph's own nodes only, and at a turn's input LangGraph knows by itself that the input wrote it.
 */
export function editedForkRequest(point: EditPoint, text: string): StateEditForkRequest {
  const message = typeof point.message === "object" && point.message !== null ? point.message as Record<string, Json> : {};
  const { asNode, ...request } = stateEditRequest(point.checkpointId, [{ channel: EDIT_CHANNEL, update: [{ ...message, content: text }] }], point.asNode ?? "", "");
  return asNode === undefined || asNode === INPUT_NODE ? request : { ...request, asNode };
}

/**
 * A refused edit, in words: a 403 in the role's (caller-may.ts), a busy thread and a vanished checkpoint in the page's own, a
 * stopped deployment's refusal as the stop words (noted, so the notice shows); any other the server's.
 */
export function editRefusal(error: unknown, info?: StudioInfo): string {
  const role = refusedOnAttempt(error, "run", info);
  if (role !== undefined) return role;
  const stop = stopRefusalOf(error);
  if (stop !== undefined) return stop;
  if (error instanceof StudioClientError) {
    if (error.code === "thread_busy") return "The agent is busy; edit when it finishes.";
    if (error.code === "checkpoint_not_found") return "That point is no longer on this thread.";
    return error.message;
  }
  return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
}
