/**
 * Gets the chat ready for its first message while nobody waits.
 *
 * Before a message goes out, Omega asks itself some questions about its words: does it ask for helpers, is it a short
 * question, does it name a file, and so on. Hundreds of patterns answer them, and the engine makes the program of each
 * pattern when it is used first. At the first message that all happened between Enter and the request, and held the
 * screen as well. Here the same functions read two everyday sentences right after the chat has opened: nothing is sent,
 * saved or shown, and the results are thrown away. On Linux the last piece starts the short probe of the sandbox that the
 * first message started before.
 */
import { societyFanOutPlan } from "../../society/engagement-gate.js";
import { answerChecksFor } from "../answer-checks.js";
import { answerContractTaskShape } from "../answer-contract-audit.js";
import { helpersRequested } from "../approval-orchestration.js";
import { detectAttachmentRefs } from "../image-input.js";
import { shellCommandTypedInChatNotice } from "../input-workflow.js";
import { decideOrganismWorkflowChoice } from "../organism-workflow-choice.js";
import { classifyChatTaskEffort } from "../task-effort-routing.js";
import { isTrivialChatPrompt } from "../trivial-turn.js";
import { isTuiCapabilityInquiry } from "../tui-self-awareness.js";
import { createBrowserCompletionGuard } from "./browser-completion-guard.js";
import { wantsAnotherModel } from "./model-wish.js";
import { createImplementationProgressGuard } from "./turn-progress-guard.js";

const EVERYDAY = [
  "What does this project do, and how do I run its tests?",
  "Please fix the bug in src/app.ts, then run the tests again.",
];

type Piece = () => unknown;

const ABOUT_WORDS: readonly ((text: string) => unknown)[] = [
  (text) => helpersRequested(text),
  (text) => decideOrganismWorkflowChoice({ text, autoRoute: false, modelDecides: true }),
  (text) => [classifyChatTaskEffort(text), isTrivialChatPrompt(text)],
  (text) => wantsAnotherModel(text),
  (text) => createImplementationProgressGuard(text, { completionAudit: "proportional" }),
  (text) => [createBrowserCompletionGuard(text), shellCommandTypedInChatNotice(text)],
  (text) => [
    answerChecksFor({ task: text, benchmark: false, configured: undefined, env: {} }),
    answerContractTaskShape(text),
  ],
  (text) => isTuiCapabilityInquiry(text),
  (text) => societyFanOutPlan({ text, requestText: text }),
  (text) => detectAttachmentRefs(text, () => false),
];

/**
 * One question about one sentence is a piece. The engine makes a quick program of a pattern at its first use and the fast one
 * at a later use, so everything is asked twice.
 */
export const wordPieces = (): Piece[] =>
  [1, 2].flatMap(() => ABOUT_WORDS.flatMap((about) => EVERYDAY.map((text) => () => about(text))));

export interface ReadyForFirstMessage {
  /** A message is on its way, or the chat is gone: what is left would only be in the way. */
  readonly isOver: () => boolean;
  /** What only the chat itself can get ready, after the words. */
  readonly more?: readonly Piece[];
  readonly pauseMs?: number;
}

/** One piece at a time with a pause behind it, so that a key pressed meanwhile is drawn at once. */
export function getReadyForFirstMessage({
  isOver,
  more = [],
  pauseMs = 8,
}: ReadyForFirstMessage): void {
  const pieces = [...wordPieces(), ...more];
  const next = (): void => {
    const piece = pieces.shift();
    if (piece === undefined || isOver()) return;
    try {
      piece();
    } catch {
      // The message itself does it again, and says what is wrong.
    }
    setTimeout(next, pauseMs).unref?.();
  };
  setTimeout(next, pauseMs).unref?.();
}
