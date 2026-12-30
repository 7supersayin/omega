/**
 * What the run of one helper tells the screen while it works: the steps that really run, what it asks another helper
 * and what it hears back. Observation only: a watcher that throws, or none at all, changes nothing about the helper.
 *
 * Arguments and results are taken apart here, while they are still what the model and the tool gave. The screen gets
 * plain texts only, so that cleaning a text is the last thing that happens to it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { ToolCall, ToolResult } from "@omega/core";
import { salientToolDetail } from "../chat/tui/tool-format.js";
import { ownField } from "../own-fields.js";
import type { SocietyMemberWorktree } from "./contract.js";
import type { SocietyWorktreeNews } from "./society-worktrees.js";

/** Whose run it is: the team (core's node id), the helper and its part, with the task to tell two of the same name apart. */
export interface WatchedHelper {
  /** The run of an elastic team: the helpers of all such teams have the same ids. */
  readonly runId?: string;
  readonly teamId?: string;
  readonly memberId: string;
  readonly partId?: string;
  readonly task: string;
  /** The background task in whose run it works, by its id; that task itself has it too. */
  readonly lane?: string;
}

export interface StepWords {
  /** `reading`, `running`. */
  readonly doing: string;
  /** `read`, `ran`. */
  readonly did: string;
  /** What it is about, bare: a command, a file, a word. */
  readonly subject: string;
}

interface Step {
  readonly at: number;
  readonly of: WatchedHelper;
  readonly id: string;
  readonly words: StepWords;
  /** The file it changes. */
  readonly file?: string;
}

interface Ask {
  readonly at: number;
  readonly of: WatchedHelper;
  readonly id: string;
  /** The helper that is asked, by its id. */
  readonly to: string;
  readonly question: string;
  /** What the one who asks says it knows already. */
  readonly context: string;
}

/** The "run" of a plan: its tasks are background tasks and teams. */
export const PLAN_RUN = "background";

/** One part of a run, told before anybody has begun it. */
export interface NamedPart {
  /** The id of the part: by it the agent that gets it is known. */
  readonly id: string;
  /** The first line of what it asks for, whole: the screen makes a name of it once the text was cleaned. */
  readonly name: string;
  /** The file it is about, where the part names one. */
  readonly file?: string;
}

/** What a run says of itself when it tells its tasks. */
export interface ToldRun {
  readonly names?: readonly NamedPart[];
  /** Two or three words for the whole, chosen by the model. */
  readonly job?: string;
  /** What the whole is for. */
  readonly about?: string;
}

/** The background tasks that belong together: those of one script, of one plan, or of a swarm beside the chat. */
export interface LaneGroup {
  /** `osr-...` for a script, {@link PLAN_JOB} for a plan. */
  readonly id: string;
  readonly kind: "workflow" | "plan" | "swarm";
  readonly name?: string;
}

/** A message has one plan at the most: its background tasks and its teams belong to it. */
export const PLAN_JOB = "plan";

export type TeamWatchEvent =
  /** A team is being put together: which way, and the limits that way sets, so the screen never has to know one by itself. */
  | {
      readonly kind: "forming";
      readonly at: number;
      /** This announcement, for the end of it. */
      readonly way?: string;
      /** The run it is for, where that is known before it begins; without it the next run that nobody announced. */
      readonly runId?: string;
      /** Whether the helpers of this way can ask each other. */
      readonly talk: boolean;
      /** How long one helper may take. */
      readonly helperLimitMs?: number;
      /** How long all of them together may take, from `at` on. */
      readonly teamLimitMs?: number;
      /** The background task that puts it together, by its id; without it the message does. */
      readonly lane?: string;
      /** It does one task of a plan. */
      readonly planned?: true;
      /** Which one, by its id in the plan. */
      readonly node?: string;
      /** How many of them may work at the same time. */
      readonly atOnce?: number;
      /** It goes on beside the chat when its message is over: the id of the background task that holds it. */
      readonly beside?: string;
    }
  /** The person let only the first agents of a team start, of `asked` in all (chat/swarm-question.ts). */
  | { readonly kind: "first-only"; readonly at: number; readonly asked: number }
  /** The person said no to agents, or to more of them. */
  | { readonly kind: "said-no"; readonly at: number }
  /** The work announced as `way` is over: a team that has not begun by now never will, and its limits are nobody's. */
  | { readonly kind: "forming-over"; readonly at: number; readonly way: string }
  /** A run has cut its job into this many tasks; a new cut takes the place of the one before. {@link PLAN_RUN} for a plan. */
  | ({
      readonly kind: "tasks";
      readonly at: number;
      readonly runId: string;
      readonly tasks: number;
      readonly lane?: string;
      /** As in `forming`. */
      readonly beside?: string;
    } & ToldRun)
  /** A background task begins, or begins again. It goes on when the message that started it has ended. */
  | {
      readonly kind: "lane";
      readonly at: number;
      readonly id: string;
      readonly role: string;
      readonly task: string;
      /** Who started it: `you` with a command, or Omega for your message. */
      readonly by: "you" | "omega";
      /** Without it the task stands for itself. */
      readonly group?: LaneGroup;
      /** What its agent is called; without it by its task. */
      readonly name?: string;
      /** The step of its workflow or plan that it does. */
      readonly node?: string;
      /** The background task in whose run it works, when it is none itself. */
      readonly within?: string;
    }
  /** The background tasks of a chat make their first request one after the other: now it is the turn of this one. */
  | { readonly kind: "lane-turn"; readonly at: number; readonly id: string }
  /** `text` is its result, or why it failed. */
  | {
      readonly kind: "lane-end";
      readonly at: number;
      readonly id: string;
      /** `stopped`: the person asked for it. `closed`: Omega was closed while it worked. */
      readonly how: "done" | "failed" | "stopped" | "closed";
      readonly text: string;
    }
  /** A step has really begun: it was allowed and runs now. */
  | ({ readonly kind: "step" } & Step)
  | ({ readonly kind: "step-end"; readonly ok: boolean; readonly output: string } & Step)
  | ({ readonly kind: "ask" } & Ask)
  /** `reply` is the answer, or why there is none. */
  | ({ readonly kind: "ask-end"; readonly ok: boolean; readonly reply: string } & Ask)
  /** All that a helper wrote as its result. */
  | {
      readonly kind: "result";
      readonly at: number;
      readonly of: WatchedHelper;
      readonly text: string;
    }
  /**
   * Where its request to the model is: `in line`, held back because the provider wants fewer; `sent`, and no word has come back yet; `answers`, words come in, told every few seconds;
   * `over`. Never kept: afterwards nobody asks.
   */
  | {
      readonly kind: "asks";
      readonly at: number;
      readonly of: WatchedHelper;
      readonly is: "in line" | "sent" | "answers" | "over";
    }
  /** The helper failed on a recoverable error and automatically starts another try with what it already found. */
  | {
      readonly kind: "retry";
      readonly at: number;
      readonly of: WatchedHelper;
      readonly attempt: number;
    }
  /** The git worktree that the agent writes in: when it is made, and each time something becomes of the work in it. */
  | {
      readonly kind: "worktree";
      readonly at: number;
      readonly of: WatchedHelper;
      readonly branch: string;
      /** Only while there is a checkout there. */
      readonly path?: string;
      readonly is: SocietyMemberWorktree["state"];
    }
  /** What the provider reported for one request; without `of` it was one of Omega itself. */
  | {
      readonly kind: "usage";
      readonly at: number;
      readonly of?: WatchedHelper;
      readonly model: string;
      /** Undefined when the provider did not say. */
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly cachedTokens: number;
      /** Undefined when there is no price for it. */
      readonly usd?: number;
      /** A sign-in pays for it. */
      readonly planPays?: true;
    }
  /**
   * A workflow or a plan, with its steps by name: all of them when it begins, later only those that changed. `id` is the
   * background task of a saved workflow, the run of a script, or {@link PLAN_JOB}.
   */
  | {
      readonly kind: "job";
      readonly at: number;
      readonly id: string;
      /** Only when it begins, or begins again. */
      readonly what?: "workflow" | "plan";
      readonly name?: string;
      /** `4 steps, one after the other`. */
      readonly about?: string;
      /** Where a script says that it is. */
      readonly stage?: string;
      readonly steps: readonly ToldStep[];
      readonly end?: { readonly how: "done" | "failed" | "stopped"; readonly text: string };
    }
  /**
   * The same answer asked for more than one swarm, and this one waits for the one before it: nothing of it was sent. Never
   * kept: when the chat is opened again there is nothing of it to show.
   */
  | {
      readonly kind: "in-line";
      readonly at: number;
      /** The call that asks for it. */
      readonly id: string;
      /** Two or three words for the whole, when the model gave them. */
      readonly name?: string;
      readonly about: string;
      /** How many parts it names; 0 when Omega still has to cut the job up. */
      readonly tasks: number;
    }
  /** It does not wait any more: its turn has come, or it will never begin. */
  | {
      readonly kind: "in-line-over";
      readonly at: number;
      readonly id: string;
      readonly begins: boolean;
    };

/** How a step of a workflow or a plan stands. */
export type JobStepIs = "waiting" | "working" | "needs you" | "done" | "failed" | "stopped";

export interface ToldStep {
  readonly id: string;
  /** Only when the job begins. */
  readonly name?: string;
  /** An agent will do it. */
  readonly byAgent?: true;
  readonly is: JobStepIs;
  /** What came out of it, or why it failed. */
  readonly found?: string;
  /** What it asks the person, and the command that answers it. */
  readonly asks?: { readonly text: string; readonly command: string };
}

export type TeamWatch = (event: TeamWatchEvent) => void;

const running = new AsyncLocalStorage<{
  readonly of: WatchedHelper;
  readonly ends?: AbortSignal | undefined;
  readonly asks?: (() => void) | undefined;
}>();

/**
 * Runs a helper: what is asked and what is counted on the way is known to be its own. `ends` is the signal that ends its
 * run. A helper that a background task starts belongs to that task.
 */
export function asHelper<T>(
  of: WatchedHelper,
  run: () => T,
  ends?: AbortSignal,
  /** Called when it asks its model. */
  asks?: () => void,
): T {
  const lane = of.lane ?? currentHelper()?.lane;
  return running.run({ of: lane === undefined ? of : { ...of, lane }, ends, asks }, run);
}

/**
 * From here on the code that runs belongs to `of`, until its own async function ends: for a run that somebody else starts
 * right behind a hook. Its open questions still end with their own signal and not with this one.
 */
export function enterHelper(of: WatchedHelper): void {
  running.enterWith({ of });
}

/** The provider of the chat says here that a request goes out: whoever waits for this helper to be ready hears it. */
export function helperAsksModel(): void {
  running.getStore()?.asks?.();
}

/** The helper the code works for now, for words on the screen only: it decides nothing. */
export function currentHelper(): WatchedHelper | undefined {
  return running.getStore()?.of;
}

/** `owner` for a question to the person: it ends with the run of the helper that asks too, and nobody can answer it afterwards. */
export function untilHelperEnds(owner: AbortSignal | undefined): AbortSignal | undefined {
  const ends = running.getStore()?.ends;
  if (ends === undefined || ends === owner) return owner;
  return owner === undefined ? ends : AbortSignal.any([owner, ends]);
}

/** Whose request it was: an answer to another helper is made in the run of the one who asks, and belongs to the one who answers. */
export function helperOfRequest(agentId: string): WatchedHelper | undefined {
  const helper = currentHelper();
  const answers = /^worker-(.+)$/u.exec(agentId)?.[1];
  return helper === undefined || answers === undefined || answers === helper.memberId
    ? helper
    : {
        memberId: answers,
        task: "",
        ...(helper.teamId !== undefined ? { teamId: helper.teamId } : {}),
        ...(helper.lane !== undefined ? { lane: helper.lane } : {}),
      };
}

/** What a step is called while it runs and afterwards. A tool that is not named here is "using X" and "used X". */
const STEP_VERBS: ReadonlyMap<string, readonly [doing: string, did: string]> = new Map(
  (
    [
      [
        ["file_read", "read_file", "cat"],
        ["reading", "read"],
      ],
      [
        ["file_write", "write_file", "create_file"],
        ["writing", "wrote"],
      ],
      [
        ["file_edit", "edit_file", "str_replace", "apply_patch", "patch"],
        ["changing", "changed"],
      ],
      [
        ["file_delete", "delete_file", "rm"],
        ["deleting", "deleted"],
      ],
      [["file_move"], ["moving", "moved"]],
      [
        ["file_list", "list_files", "ls"],
        ["listing", "listed"],
      ],
      [
        ["file_search", "find_files", "glob", "grep", "search_files", "ripgrep"],
        ["searching", "searched"],
      ],
      [
        ["terminal_exec", "shell", "bash", "run_command", "exec"],
        ["running", "ran"],
      ],
      [["web_search"], ["searching the web for", "searched the web for"]],
      [
        ["web_fetch", "web_scrape", "fetch_url"],
        ["opening", "opened"],
      ],
      [["recall"], ["looking up", "looked up"]],
      [["delegate_to_society"], ["starting a team for", "started a team for"]],
      [
        ["wide_research"],
        [
          "answering many things from what the model knows",
          "answered many things from what the model knows, nothing was looked up",
        ],
      ],
    ] as const
  ).flatMap(([names, verbs]) => names.map((name) => [name, verbs] as const)),
);
const CHANGES_FILES: ReadonlySet<string> = new Set(["writing", "changing", "deleting", "moving"]);
/** The tools with which one helper speaks to another: messages, not steps. */
const TALK_TOOLS: ReadonlySet<string> = new Set(["ask_member", "delegate_to_member"]);

export function stepWords(tool: string, args: unknown): StepWords {
  // Whole: it is cut where its text is cleaned, so that no piece of a saved key is left behind a cut.
  const subject = salientToolDetail(args, Number.POSITIVE_INFINITY);
  const verbs = STEP_VERBS.get(tool.trim().toLowerCase());
  if (verbs === undefined) {
    const name = tool.replace(/[_-]+/gu, " ").trim();
    return { doing: `using ${name}`, did: `used ${name}`, subject };
  }
  return {
    doing: verbs[0],
    did: verbs[1],
    subject: subject === "." && verbs[0] === "listing" ? "this folder" : subject,
  };
}

function objectOf(value: unknown): object {
  if (typeof value === "string") {
    try {
      return objectOf(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return typeof value === "object" && value !== null ? value : {};
}

function textOf(value: unknown, key: string): string {
  const text = ownField(objectOf(value) as Record<string, unknown>, key);
  return typeof text === "string" ? text.trim() : "";
}

/** Where a tool puts the text a person would want to read. */
const TEXT_FIELDS = ["content", "stdout", "output", "text"] as const;

function outputOf(result: ToolResult): string {
  if (!result.ok && result.error !== undefined) return result.error;
  if (typeof result.content === "string") return result.content;
  const text = TEXT_FIELDS.map((field) => textOf(result.content, field)).find((one) => one !== "");
  if (text !== undefined)
    return [text, textOf(result.content, "stderr")].filter((one) => one !== "").join("\n");
  return JSON.stringify(result.content, null, 2) ?? "";
}

/** Hands over all that a helper wrote as its result: core tells the screen the first 200 characters only. */
export function tellResult(watch: TeamWatch | undefined, of: WatchedHelper, text: string): void {
  try {
    watch?.({ kind: "result", at: Date.now(), of, text });
  } catch {
    /* the result itself is not touched */
  }
}

/** Tells the screen that a helper is starting an automatic retry attempt (e.g. try 2). */
export function tellRetry(watch: TeamWatch | undefined, of: WatchedHelper, attempt: number): void {
  tell(watch, { kind: "retry", at: Date.now(), of, attempt });
}

/** Tells the screen something; the work goes on when it cannot hear. */
function tell(watch: TeamWatch | undefined, event: TeamWatchEvent): void {
  try {
    watch?.(event);
  } catch {
    /* the screen misses it */
  }
}

/** From here on the background task `id` works; before that it only waited for its turn. */
export function tellTurn(watch: TeamWatch | undefined, id: string): void {
  tell(watch, { kind: "lane-turn", at: Date.now(), id });
}

/** Says that a team is being put together. What it returns is called when that work is over, whether a team came of it or not. */
export function announceTeam(
  watch: TeamWatch | undefined,
  forming: Extract<TeamWatchEvent, { readonly kind: "forming" }>,
): () => void {
  const way = randomUUID();
  tell(watch, { ...forming, way });
  return () => tell(watch, { kind: "forming-over", at: Date.now(), way });
}

/** How many parts the task of a run was cut into, where that is known before all of them have begun. */
export function tellTasks(
  watch: TeamWatch | undefined,
  runId: string,
  tasks: number,
  told: ToldRun = {},
): void {
  tell(watch, { kind: "tasks", at: Date.now(), runId, tasks, ...told });
}

/** States in which somebody can go to the checkout, or has to. */
const HAS_CHECKOUT: ReadonlySet<SocietyMemberWorktree["state"]> = new Set([
  "working",
  "conflict",
  "kept",
]);

/** What has become of the worktree of a part, for the agent that has the part. */
export function tellWorktree(
  watch: TeamWatch | undefined,
  { partId, memberId, teamId, worktree }: SocietyWorktreeNews,
): void {
  if (watch === undefined || memberId === undefined) return;
  const { branch, worktreePath, state } = worktree;
  tell(watch, {
    kind: "worktree",
    at: Date.now(),
    of: { ...(teamId === undefined ? {} : { teamId }), memberId, partId, task: "" },
    branch,
    ...(HAS_CHECKOUT.has(state) && existsSync(worktreePath) ? { path: worktreePath } : {}),
    is: state,
  });
}

/** The hooks a helper's run is given so that a watcher hears of its steps. */
export interface MemberStepHooks {
  readonly onToolExecutionStarted?: (call: ToolCall) => void;
  readonly onToolExecutionSettled?: (
    result: ToolResult,
    context: { readonly call: ToolCall },
  ) => void;
}

export function memberStepHooks(watch: TeamWatch | undefined, of: WatchedHelper): MemberStepHooks {
  if (watch === undefined) return {};
  const tell = (make: () => TeamWatchEvent): void => {
    try {
      watch(make());
    } catch {
      /* the helper goes on */
    }
  };
  const ask = ({ id, arguments: args }: ToolCall): Ask => ({
    at: Date.now(),
    of,
    id,
    to: textOf(args, "memberId"),
    question: textOf(args, "question") || textOf(args, "task"),
    context: textOf(args, "context"),
  });
  const step = ({ id, name, arguments: args }: ToolCall): Step => {
    const words = stepWords(name, args);
    return {
      at: Date.now(),
      of,
      id,
      words,
      ...(CHANGES_FILES.has(words.doing) && words.subject !== "" ? { file: words.subject } : {}),
    };
  };
  return {
    onToolExecutionStarted: (call) =>
      tell(() =>
        TALK_TOOLS.has(call.name) ? { kind: "ask", ...ask(call) } : { kind: "step", ...step(call) },
      ),
    onToolExecutionSettled: (result, { call }) =>
      tell(() =>
        TALK_TOOLS.has(call.name)
          ? {
              kind: "ask-end",
              ...ask(call),
              ok: result.ok,
              reply: result.ok
                ? textOf(result.content, "reply") || outputOf(result)
                : outputOf(result),
            }
          : { kind: "step-end", ...step(call), ok: result.ok, output: outputOf(result) },
      ),
  };
}
