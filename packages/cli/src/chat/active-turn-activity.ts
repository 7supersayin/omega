import type { ChatActiveTurnQueueSnapshot } from "./active-turn-command-queue.js";
import {
  createChatActivityIndicator,
  describeChatActivity,
  type ChatActivityPhase
} from "./activity-indicator.js";
import type { ChatCommandIo } from "./types.js";

export interface ChatActiveTurnActivityInput {
  readonly io: ChatCommandIo;
  readonly enabled: boolean;
  readonly turn: number;
  readonly model: string;
  readonly maxAttempts: number;
  readonly getQueueSnapshot: () => ChatActiveTurnQueueSnapshot;
  readonly interruptHint: string;
  readonly maxWidth?: number;
  /** A one-shot launch: no queue or typed-input hints (activity-indicator.ts). */
  readonly oneShot?: boolean;
}

export interface ChatActiveTurnActivityUpdate {
  readonly phase: ChatActivityPhase;
  readonly attempt?: number;
  readonly toolName?: string;
  readonly toolIndex?: number;
  readonly toolCount?: number;
  readonly detail?: string;
  /** Tool phase only: a progress chip shown as the activity label (see describeChatActivity). */
  readonly progress?: string;
  /** Retrying phase only: read at each paint and shown as the label, for a wait that counts down. */
  readonly wait?: () => string;
}

export interface ChatActiveTurnActivity {
  /** Whether the line is on the screen at all. */
  readonly shown?: boolean;
  readonly refresh: (snapshot?: ChatActiveTurnQueueSnapshot) => void;
  readonly set: (next: ChatActiveTurnActivityUpdate) => void;
  readonly start: () => void;
  readonly stop: () => void;
}

export function createChatActiveTurnActivity(input: ChatActiveTurnActivityInput): ChatActiveTurnActivity {
  let currentPhase: ChatActivityPhase = "waiting";
  let currentAttempt = 1;
  let currentToolName: string | undefined;
  let currentToolIndex: number | undefined;
  let currentToolCount: number | undefined;
  let currentDetail: string | undefined;
  let currentProgress: string | undefined;
  let currentWait: (() => string) | undefined;

  const describeCurrent = (snapshot?: ChatActiveTurnQueueSnapshot) => {
    const queue = queueActivityCounts(snapshot ?? input.getQueueSnapshot());
    return describeChatActivity({
      phase: currentPhase,
      turn: input.turn,
      model: input.model,
      attempt: currentAttempt,
      maxAttempts: input.maxAttempts,
      ...(currentToolName !== undefined ? { toolName: currentToolName } : {}),
      ...(currentToolIndex !== undefined ? { toolIndex: currentToolIndex } : {}),
      ...(currentToolCount !== undefined ? { toolCount: currentToolCount } : {}),
      ...(currentDetail !== undefined ? { detail: currentDetail } : {}),
      ...(currentProgress !== undefined ? { progress: currentProgress } : {}),
      ...queue,
      interruptHint: input.interruptHint,
      ...(input.oneShot === true ? { oneShot: true } : {})
    });
  };

  const initial = describeCurrent();
  const indicator = createChatActivityIndicator({
    io: input.io,
    enabled: input.enabled,
    label: initial.label,
    state: initial.state,
    hint: initial.hint,
    labelNow: () => {
      if (currentWait !== undefined) return currentWait();
      const waitingFor = currentPhase === "waiting" || currentPhase === "thinking" ? localModelWait(input.model) ?? answerCheckWait() ?? lateAnswerWords(input.model) : undefined;
      return waitingFor === undefined ? undefined : `turn ${input.turn} ${waitingFor}`;
    },
    ...(input.maxWidth !== undefined ? { maxWidth: input.maxWidth } : {})
  });

  const refresh = (snapshot?: ChatActiveTurnQueueSnapshot): void => {
    const next = describeCurrent(snapshot);
    indicator.setLabel(next.label, currentWait === undefined ? next.hint : input.interruptHint, next.state);
    indicator.start();
  };

  return {
    shown: input.enabled,
    refresh,
    set(next): void {
      currentPhase = next.phase;
      currentAttempt = next.attempt ?? currentAttempt;
      currentToolName = next.toolName;
      currentToolIndex = next.toolIndex;
      currentToolCount = next.toolCount;
      currentDetail = next.detail;
      currentProgress = next.progress;
      currentWait = next.wait;
      refresh();
    },
    start(): void {
      indicator.start();
    },
    stop(): void {
      indicator.stop();
    }
  };
}

export function queueActivityCounts(snapshot: ChatActiveTurnQueueSnapshot): {
  readonly queuedInputs: number;
  readonly queuedCommands: number;
} {
  return {
    queuedInputs: snapshot.totals.nextTurnInputs,
    queuedCommands: snapshot.totals.afterTurnCommands + snapshot.totals.loopCommands
  };
}
import { localModelWait } from "../connect/local-model-wait.js";
import { answerCheckWait } from "./answer-check-wait.js";
import { modelSigns, unansweredRequest } from "./held-request.js"; import { ownWait } from "./own-wait.js";

/** What the first word of the answer waits for, once that is long; the line itself says since when the turn runs. */
function lateAnswerWords(model: string, now = Date.now()): string | undefined {
  const own = ownWait();
  if (own !== undefined) return now - own.since >= LATE_ANSWER_MS ? own.text : undefined;
  const wait = unansweredRequest(), sign = modelSigns();
  if (sign !== undefined) {
    const silentMs = now - Math.max(sign.askedAt, sign.lastAt ?? 0);
    if (silentMs >= LONG_THOUGHT_ADVICE_MS) return "A long thought can take minutes. Esc stops.";
    if (sign.thinks === true) return `${model} is thinking`;
    if (now - sign.askedAt >= LATE_ANSWER_MS) return `Waiting for ${model}`;
    return undefined;
  }
  if (wait !== undefined && now - wait.since >= LATE_ANSWER_MS) {
    if (wait.kind === "failed") return wait.text;
    if (now - wait.since >= LONG_THOUGHT_ADVICE_MS) return "A long thought can take minutes. Esc stops.";
    return `Waiting for ${model}`;
  }
  return undefined;
}
const LATE_ANSWER_MS = 5_000;
const LONG_THOUGHT_ADVICE_MS = 180_000;
