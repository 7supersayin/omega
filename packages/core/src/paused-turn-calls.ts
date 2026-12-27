/**
 * What the calls of a tool turn did before the turn paused. A helper (`createAgentTool`, `ask_agent`) that waits for a
 * person saves it beside its pending turn, so the resumed run gives the model what each finished call gave it and never
 * runs that call again. Internal: the runtime keeps the log and reads it back, the helper carries it. A host that
 * resumes a `pendingToolTurn` of its own is not affected.
 *
 * Both hang on the turn object itself, as the journal identity of a `runJson` repair hangs on its input
 * (`runtimeToolJournalKeyedAs`), so neither is part of the public turn a host saves.
 */
import { ownField } from "./own-fields.js";
import type {
  GuardrailOutcome,
  JsonObject,
  JsonValue,
  LearningItem,
  MemoryRecord,
  Message,
  ToolCall,
  ToolResult,
} from "./types.js";

/** What the run noted for its own output while it did one call: `RunOutput.guardrails`, `memoriesWritten` and `learningItems`. */
export interface TurnCallNotes {
  readonly guardrails: GuardrailOutcome[];
  readonly memoriesWritten: MemoryRecord[];
  readonly learningItems: LearningItem[];
}

/** What a finished call gave the run. */
export interface FinishedTurnCall {
  /** The message the model reads. */
  readonly message: Message;
  /** The result the run keeps (`RunOutput.toolResults`), which can hold more than the model read. Secrets are masked, and what a guardrail redacted or withheld is not in it. */
  readonly toolResult: ToolResult;
  /** What the model read of the result, when it is not the content of `toolResult`. */
  readonly modelRead?: JsonValue;
  /** The error text the model read, when it differs from the one the run keeps. */
  readonly modelError?: string;
  /** Set when the content of `toolResult` leaves something out: the key of the call's record in the helper's own journal, which has it whole. */
  readonly journalKey?: string;
  /** Set when another field of `toolResult` leaves something out. No journal has those fields. */
  readonly restLacks?: boolean;
  /** The key under which the run refuses an exact repeat of this write. */
  readonly repeatKey?: string;
  /** What the run had noted of flagged results by then (`runInjectionTaintRecord`), so the resumed run stays as careful. */
  readonly taint?: unknown;
  /** What the call added to the run's output, secrets masked. Absent when it added nothing, and in a log saved before this field. */
  readonly noted?: TurnCallNotes;
  /** The arguments the call ran with, as the model reads them, when a person changed them. `true`: `message` holds them. */
  readonly ran?: JsonObject | true;
  /** A person answered the call in the tool's place: its words follow the turn's results as a message. */
  readonly answered?: boolean;
}

/**
 * A call that paused its run from inside, such as a helper whose own agent waits for a person, in a run without a journal.
 * It holds what the journal record of such a call holds.
 */
export interface WaitingTurnCall {
  /** The state of its `ToolSuspension`. */
  readonly state: JsonObject;
  readonly tool: string;
  readonly callId: string;
  readonly argumentsDigest: string;
  /** The arguments a person changed when they approved the call. */
  readonly changedArguments?: JsonObject;
  /** `HelperCall.startedAt`. */
  readonly startedAt?: string;
}

/**
 * What is known of a call that belongs to a resumed turn; nothing is known of a call that had not begun.
 * - `FinishedTurnCall`: what the call gave. The model gets it again and nothing runs.
 * - `WaitingTurnCall`: it waits inside its own call and goes on from there.
 * - `"begun"`: it began and nothing says how it ended. Only a journal record of it can go on; without one it is not run again.
 * - `"asks"`: it needs an approval and may have had it. A journal tells: a record of it goes on, and without one it had
 *   not begun, so its approval is asked. Without a journal it is not run again.
 * - `"open"`: it had not finished, but it may wait inside its own call. A journal record goes on; without one it runs.
 * - `"agent"`: a call of another agent in a turn saved without a log, by a run without a journal. Nothing says how far that
 *   agent got, so it is not started again: it could do an approved step twice. The model and the person are told.
 */
export type EarlierTurnCall =
  FinishedTurnCall | WaitingTurnCall | "begun" | "asks" | "open" | "agent";

/**
 * One call of a helper by its parent run, also when the parent tries it again (`toolRetry`, a wrapper that calls `next`
 * twice). The runtime puts it on the tool context of a call that can wait.
 */
export const HELPER_CALL = Symbol("omega.helper-call");
export interface HelperCall {
  /** The journal keys of the steps that this call's own runs began. */
  readonly began: Set<string>;
  /** When the parent run first made the call, by the parent's own journal. */
  readonly startedAt?: string;
}

const helperHooks = new WeakMap<object, HelperCall>();
const savingHooks = new WeakSet<object>();

/** Tells a run, by its `onToolApprovalPending` hook, that its log is saved with the turn, so a call of it can wait there. */
export function savedTurnHook<T extends object>(hook: T): T {
  savingHooks.add(hook);
  return hook;
}

/** Tells the helper's run, by its `onToolApprovalPending` hook, which call of the helper it belongs to. */
export function helperCallHook<T extends object>(hook: T, context: object): T {
  savedTurnHook(hook);
  const call = (context as { readonly [HELPER_CALL]?: HelperCall })[HELPER_CALL];
  if (call !== undefined) helperHooks.set(hook, call);
  return hook;
}

const waitingAsks = new WeakSet<object>();

/** Marks the request of an ask whose own call can wait, so the asked agent's calls can wait with it. */
export function askThatCanWait<T extends object>(request: T): T {
  waitingAsks.add(request);
  return request;
}

export function askCanWait(request: object): boolean {
  return waitingAsks.has(request);
}

const HELPER_TOOL = Symbol.for("omega.tool.helper");

/** Marks a tool whose call is a run of another agent. */
export function helperTool<T extends object>(tool: T): T {
  Object.defineProperty(tool, HELPER_TOOL, { value: true, enumerable: true });
  return tool;
}

export function isHelperTool(tool: object | undefined): boolean {
  return tool !== undefined && ownField(tool as Record<symbol, unknown>, HELPER_TOOL) === true;
}

/** The calls of one turn that began, by their place in the reply. */
export class TurnCallLog {
  private readonly calls: Map<number, EarlierTurnCall | (() => FinishedTurnCall)>;
  private readonly notes = new Map<number, TurnCallNotes>();

  /** Set for a helper's first run, whose records every delegation under the same journal `runId` shares. */
  private readonly helperCall: HelperCall | undefined;

  /** Whether whoever started the run saves this log with the turn: a call can then wait in it without a journal. */
  readonly keepsWaits: boolean;

  /** A resumed turn starts from what its log already held: a run that pauses again may not reach every call. */
  constructor(
    earlier: ReadonlyMap<number, EarlierTurnCall> = new Map(),
    run?: { readonly hook: object; readonly namesSession: boolean },
  ) {
    this.calls = new Map(earlier);
    this.helperCall = run === undefined || run.namesSession ? undefined : helperHooks.get(run.hook);
    this.keepsWaits = run !== undefined && savingHooks.has(run.hook);
  }

  /** This call paused the run from inside. Throws when JSON cannot hold its state, as a journal does. */
  waits(index: number, call: WaitingTurnCall): void {
    this.calls.set(index, JSON.parse(JSON.stringify(call)) as WaitingTurnCall);
  }

  /** The tool of this call is about to run. */
  began(index: number, journalKey?: string): void {
    this.calls.set(index, "begun");
    if (journalKey !== undefined) this.helperCall?.began.add(journalKey);
  }

  /** Where the run notes what this call adds to its output. */
  noted(index: number): TurnCallNotes {
    const noted = this.notes.get(index) ?? {
      guardrails: [],
      memoriesWritten: [],
      learningItems: [],
    };
    this.notes.set(index, noted);
    return noted;
  }

  /** Whether another delegation of the helper left this journal record: its step is not this delegation's. */
  isOfAnotherDelegation(journalKey: string): boolean {
    return this.helperCall !== undefined && !this.helperCall.began.has(journalKey);
  }

  /** `call` is read when the log is saved: a run that never waits, or whose host keeps no log, does nothing for it. */
  finished(index: number, call: () => FinishedTurnCall): void {
    this.calls.set(index, call);
  }

  /** The log as JSON. A result that cannot be saved (JSON cannot hold it) leaves its call "begun". */
  save(): JsonObject[] {
    return [...this.calls].map(([index, call]) => {
      if (call === "open" || call === "asks") return { index, [call]: true };
      if (call === "begun" || call === "agent") return { index };
      if (typeof call === "object" && isWaiting(call))
        return { index, waiting: call as unknown as JsonObject };
      try {
        const finished = typeof call === "function" ? call() : call;
        return { index, finished: JSON.parse(JSON.stringify(finished)) as JsonObject };
      } catch {
        return { index };
      }
    });
  }
}

function isWaiting(call: FinishedTurnCall | WaitingTurnCall): call is WaitingTurnCall {
  return Object.hasOwn(call, "state");
}

/** What `known` says of a call that waits inside itself, and undefined for any other call. */
export function waitingTurnCall(known: EarlierTurnCall | undefined): WaitingTurnCall | undefined {
  return typeof known === "object" && isWaiting(known) ? known : undefined;
}

/** What `known` says of a finished call, and undefined for any other call. */
export function finishedEarlier(known: EarlierTurnCall | undefined): FinishedTurnCall | undefined {
  return typeof known === "object" && !isWaiting(known) ? known : undefined;
}

const logs = new WeakMap<object, TurnCallLog>();

/** Hangs the turn's log on the turn the runtime hands to `onToolApprovalPending`. */
export function logTurnCalls<T extends object>(turn: T, log: TurnCallLog | undefined): T {
  if (log !== undefined) logs.set(turn, log);
  return turn;
}

/** The calls of a turn that `onToolApprovalPending` received. Read it once the run has stopped: calls beside the waiting one finish first. */
export function savedTurnCalls(turn: object): JsonObject[] | undefined {
  return logs.get(turn)?.save();
}

/** The fields that say which memory or learning item it is and whose, not what it says. */
const ITEM_FIELDS: Record<
  Exclude<keyof MemoryRecord | keyof LearningItem, "content" | "tags" | "metadata">,
  true
> = {
  id: true,
  agentId: true,
  scope: true,
  kind: true,
  status: true,
  ownerId: true,
  orgId: true,
  workspaceId: true,
  sessionId: true,
  importance: true,
  confidence: true,
  evidenceCount: true,
  createdAt: true,
  updatedAt: true,
};

/**
 * A memory or a learning item without what it says, marked. A field its store added is left out, for it can hold the
 * text too, and so is one that JSON cannot hold. Its store has it whole under the same id.
 */
export function withoutText<T extends MemoryRecord | LearningItem>(item: T): T {
  const kept: JsonObject = {};
  for (const field of Object.keys(ITEM_FIELDS)) {
    try {
      const value = JSON.stringify(ownField(item as unknown, field)) as string | undefined;
      if (value !== undefined) kept[field] = JSON.parse(value) as JsonValue;
    } catch {
      /* this field alone is left out */
    }
  }
  return {
    ...kept,
    content: "[redacted]",
    tags: [],
    metadata: { secretsMasked: true },
  } as unknown as T;
}

/**
 * A saved call without what its model did not read: the artifacts and media of its result, which is marked as missing
 * something, and the text of the memories and learning items it wrote.
 */
export function withoutArtifacts(call: JsonObject): JsonObject {
  const finished = finishedTurnCall(ownField(call, "finished"));
  if (finished === undefined) return call;
  const { noted } = finished;
  const { artifacts, media, ...toolResult } = finished.toolResult;
  if (artifacts === undefined && media === undefined && noted === undefined) return call;
  const metadata = { ...toolResult.metadata, secretsMasked: true };
  return JSON.parse(
    JSON.stringify({
      ...call,
      finished: {
        ...finished,
        ...(artifacts === undefined && media === undefined
          ? {}
          : { restLacks: true, toolResult: { ...toolResult, metadata } }),
        ...(noted === undefined
          ? {}
          : {
              noted: {
                guardrails: noted.guardrails,
                memoriesWritten: noted.memoriesWritten.map(withoutText),
                learningItems: noted.learningItems.map(withoutText),
              },
            }),
      },
    }),
  ) as JsonObject;
}

export interface ResumedTurn {
  /** Undefined: the turn was saved without a log, as every earlier version saved it. */
  readonly calls: ReadonlyMap<number, EarlierTurnCall> | undefined;
  readonly firstRunHadNoSession: boolean;
  /** `HelperCall.startedAt` of the call that goes on. */
  readonly startedAt: string | undefined;
}

const resumedTurns = new WeakMap<object, ResumedTurn>();

/**
 * Hangs saved calls on the turn a helper resumes. `firstRunHadNoSession`: the helper's first run named no session, so
 * the helper's own journal holds that run's records under its other ids alone (`runtimeToolJournalTenancy`).
 */
export function resumeTurnCalls<T extends object>(
  turn: T,
  saved: unknown,
  firstRunHadNoSession: boolean,
  context?: object,
): T {
  const startedAt = (context as { readonly [HELPER_CALL]?: HelperCall } | undefined)?.[HELPER_CALL]
    ?.startedAt;
  resumedTurns.set(turn, { calls: readTurnCalls(saved), firstRunHadNoSession, startedAt });
  return turn;
}

function readTurnCalls(saved: unknown): ReadonlyMap<number, EarlierTurnCall> | undefined {
  if (!Array.isArray(saved)) return undefined;
  const calls = new Map<number, EarlierTurnCall>();
  for (const entry of saved as unknown[]) {
    if (entry === null || typeof entry !== "object") return undefined;
    const index = ownField(entry as JsonObject, "index");
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return undefined;
    calls.set(
      index,
      finishedTurnCall(ownField(entry as JsonObject, "finished")) ??
        savedWait(ownField(entry as JsonObject, "waiting")) ??
        (["open", "asks"] as const).find(
          (known) => ownField(entry as JsonObject, known) === true,
        ) ??
        "begun",
    );
  }
  return calls;
}

function savedWait(value: JsonValue | undefined): WaitingTurnCall | undefined {
  const held = (field: JsonValue | undefined): JsonObject | undefined =>
    field !== null && typeof field === "object" && !Array.isArray(field) ? field : undefined;
  const wait = held(value);
  if (wait === undefined) return undefined;
  const state = held(ownField(wait, "state")),
    changed = ownField(wait, "changedArguments"),
    changedArguments = held(changed);
  const tool = ownField(wait, "tool"),
    callId = ownField(wait, "callId"),
    argumentsDigest = ownField(wait, "argumentsDigest"),
    startedAt = ownField(wait, "startedAt");
  if (
    state === undefined ||
    typeof tool !== "string" ||
    typeof callId !== "string" ||
    typeof argumentsDigest !== "string" ||
    (changed !== undefined && changedArguments === undefined)
  )
    return undefined;
  return {
    state,
    tool,
    callId,
    argumentsDigest,
    ...(changedArguments === undefined ? {} : { changedArguments }),
    ...(typeof startedAt === "string" ? { startedAt } : {}),
  };
}

function finishedTurnCall(value: JsonValue | undefined): FinishedTurnCall | undefined {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const message = ownField(value, "message"),
    toolResult = ownField(value, "toolResult");
  const modelRead = ownField(value, "modelRead"),
    modelError = ownField(value, "modelError"),
    journalKey = ownField(value, "journalKey"),
    repeatKey = ownField(value, "repeatKey"),
    taint = ownField(value, "taint"),
    noted = turnCallNotes(ownField(value, "noted")),
    ran = ownField(value, "ran");
  if (
    message === undefined ||
    message === null ||
    typeof message !== "object" ||
    Array.isArray(message) ||
    ownField(message, "role") !== "tool" ||
    toolResult === undefined ||
    toolResult === null ||
    typeof toolResult !== "object" ||
    Array.isArray(toolResult) ||
    typeof ownField(toolResult, "ok") !== "boolean"
  )
    return undefined;
  return {
    message: message as unknown as Message,
    toolResult: toolResult as unknown as ToolResult,
    ...(modelRead === undefined ? {} : { modelRead }),
    ...(typeof modelError === "string" ? { modelError } : {}),
    ...(typeof journalKey === "string" ? { journalKey } : {}),
    ...(ownField(value, "restLacks") === true ? { restLacks: true } : {}),
    ...(typeof repeatKey === "string" ? { repeatKey } : {}),
    ...(taint === undefined ? {} : { taint }),
    ...(noted === undefined ? {} : { noted }),
    ...(ran === true || (typeof ran === "object" && ran !== null && !Array.isArray(ran))
      ? { ran }
      : {}),
    ...(ownField(value, "answered") === true ? { answered: true } : {}),
  };
}

function turnCallNotes(value: JsonValue | undefined): TurnCallNotes | undefined {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const list = (field: keyof TurnCallNotes): unknown[] => {
    const items = ownField(value, field);
    return Array.isArray(items)
      ? items.filter((item) => item !== null && typeof item === "object" && !Array.isArray(item))
      : [];
  };
  return {
    guardrails: list("guardrails") as GuardrailOutcome[],
    memoriesWritten: list("memoriesWritten") as MemoryRecord[],
    learningItems: list("learningItems") as LearningItem[],
  };
}

/** The arguments in the message of a call that a person changed (`editedCallMessage`): they can be a whole file, and stand there once. */
export function changedArgumentsIn({ content }: Message): JsonObject | undefined {
  const text =
    typeof content === "string" ? content : content[0]?.type === "text" ? content[0].text : "";
  if (!text.startsWith('{"approval":"edited"')) return undefined;
  try {
    const changed = ownField(JSON.parse(text) as JsonObject, "arguments");
    return typeof changed === "object" && changed !== null && !Array.isArray(changed)
      ? changed
      : undefined;
  } catch {
    return undefined;
  }
}

/** How the turn was saved that a helper resumes; undefined for any other turn. */
export function resumedHelperTurn(turn: object | undefined): ResumedTurn | undefined {
  return turn === undefined ? undefined : resumedTurns.get(turn);
}

/**
 * What is known of the calls of a turn that a helper resumes, or undefined for any other turn.
 *
 * Without a log the order of the reply is all there is: a call that needs an approval runs alone and in order, and
 * only such a call waits for a person. So the last call that needs one, and every call after it, had not finished; any
 * call before it may have, and one that needs an approval itself may be the one that waits. `needsApproval` is the run's own policy.
 * `ofAgent`: whether a call was another agent's in a run without a journal. `goesOn`: whether a call that waits inside
 * itself still has the arguments it waited with.
 */
export function earlierTurnCalls(
  turn: object | undefined,
  calls: readonly ToolCall[],
  needsApproval: (call: ToolCall) => boolean,
  ofAgent: (call: ToolCall) => boolean,
  goesOn: (call: ToolCall, wait: WaitingTurnCall) => boolean,
): ReadonlyMap<number, EarlierTurnCall> | undefined {
  const resumed = turn === undefined ? undefined : resumedTurns.get(turn);
  if (resumed === undefined) return undefined;
  if (resumed.calls === undefined) {
    const asks = calls.map(needsApproval),
      open = asks.includes(true) ? asks.lastIndexOf(true) : calls.length - 1;
    return new Map(
      asks.map((asked, index) => [
        index,
        index >= open ? "open" : ofAgent(calls[index]!) ? "agent" : asked ? "asks" : "begun",
      ]),
    );
  }
  return new Map(
    [...resumed.calls].flatMap(([index, known]): [number, EarlierTurnCall][] => {
      const call = calls[index];
      if (call === undefined) return [];
      const wait = waitingTurnCall(known),
        finished = finishedEarlier(known);
      const other =
        wait === undefined
          ? finished !== undefined &&
            (finished.message.toolCallId !== call.id || finished.toolResult.name !== call.name)
          : wait.callId !== call.id || wait.tool !== call.name || !goesOn(call, wait);
      return [[index, other ? "begun" : known]];
    }),
  );
}

/** The answer to an `"agent"` call. Its person reads on stderr that a yes to a step of that agent has to be asked again. */
export function unknownAgentCall(call: ToolCall): ReturnType<typeof unknownTurnCall> {
  globalThis.process?.stderr?.write(
    `Omega: ${call.name} was not started again. This run has waited since an earlier version, which did not save how far the agent behind it got. If you had approved a step of that agent and it is still needed, you have to be asked for it again.\n`,
  );
  return unknownTurnCall(
    call,
    "the agent behind it may already have done some of its steps before this run waited for an approval, and which ones was not saved. Check what it changed before you repeat anything, then call it again only for what is still missing.",
  );
}

/** The answer to a call that may have run before the pause and whose outcome nobody kept: it is not run again. */
export function unknownTurnCall(
  call: ToolCall,
  why = "it may already have run before this run waited for an approval, and its result was not kept. Check what it changed, then call it again if it is still needed.",
): {
  readonly message: Message;
  readonly toolResult: ToolResult;
  readonly trace: JsonObject;
} {
  const error = `${call.name} was not run again: ${why}`;
  return {
    message: {
      role: "tool",
      name: call.name,
      toolCallId: call.id,
      content: JSON.stringify({ ok: false, error }),
    },
    toolResult: {
      id: call.id,
      name: call.name,
      ok: false,
      content: null,
      error,
      metadata: { earlierOutcomeUnknown: true },
    },
    trace: { name: call.name, callId: call.id, ok: false, earlierOutcomeUnknown: true, error },
  };
}
