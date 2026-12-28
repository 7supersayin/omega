/**
 * `/cost`, `/context` and `/status` for a person: what was used, what the model reads next, and what to do about it. A row
 * that nobody can act on is left out. A script (`--json`, `-p`, a pipe) and `/verbose` keep every row of cost-surface.ts and
 * status-formatters.ts, byte for byte.
 */
import { homedir } from "node:os";
import { sep } from "node:path";
import { wordToCopy } from "../copy-line.js";
import { nameOnScreen } from "./terminal-text-sanitizer.js";
import { contextLeft, contextShare } from "./context-left.js";
import { connectedAddresses } from "./custom-providers/connected-address.js";
import type { ChatCostSnapshot } from "./cost-surface.js";
import { accountName, makerName } from "./ended-access.js";
import { goOnCommand } from "./go-on-command.js";
import { modelSaid } from "./model-name.js";
import { effectiveChatEffort } from "./operator-effort.js";
import { LEVEL_NAMES } from "./plain-mode-words.js";
import type { ChatProjectInstructionStatus } from "./project-instructions.js";
import type { ChatRequestKind, ChatRequestLedgerRow } from "./request-ledger.js";
import { formatChatModelLabel, requestedModelName } from "./session-model-label.js";
import {
  CONTEXT_TRANSCRIPT_TURNS,
  renderContextMemoryBlockLines,
  type ChatContextMemoryBlocks,
  type ChatContextSnapshot,
  type ChatSessionStatus,
} from "./status-formatters.js";
import type { TurnOutcomes } from "./turn-outcomes.js";
import { withVoiceNote } from "./voice-words.js";

const count = (value: number): string => value.toLocaleString("en-US");
const some = (value: number, one: string, many = `${one}s`): string =>
  `${count(value)} ${value === 1 ? one : many}`;
const block = (rows: readonly string[]): string =>
  `\n${rows.map((row) => `  ${row}`).join("\n")}\n`;

interface Used {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly usd: number;
  readonly priced: boolean;
  readonly unpricedTurns?: number;
  readonly unpricedReasons?: readonly string[];
  readonly voiceNotCounted?: boolean;
}

/** `12,340 tokens in · 2,114 out · about $0.0139`, or why there is no price. */
function used(cost: Used): string {
  if (cost.inputTokens === 0 && cost.outputTokens === 0 && !cost.priced) {
    return "no tokens counted yet";
  }
  const reasons = (cost.unpricedReasons ?? []).join("; ");
  const without = cost.unpricedTurns ?? 0;
  const price = cost.priced
    ? `${withVoiceNote(dollars(cost.usd), cost)}${without > 0 ? `, and ${some(without, "message")} without a price` : ""}`
    : reasons.length > 0
      ? reasons
      : "price unknown for this model";
  return `${tokens(cost)} · ${price}`;
}

const tokens = (cost: { readonly inputTokens: number; readonly outputTokens: number }): string =>
  `${count(cost.inputTokens)} tokens in · ${count(cost.outputTokens)} out`;

/** As exact as the script's row: cents from $1, four places below it, and never `$0.0000` for something that cost money. */
function dollars(usd: number): string {
  if (usd === 0) return "$0";
  if (usd > 0 && usd < 0.00005) return "less than $0.0001";
  return `about $${usd.toFixed(usd >= 1 ? 2 : 4)}`;
}

/** `5 sent · 4 answered · 1 stopped`: only what there is. */
function messages(outcomes: TurnOutcomes): string {
  const { submitted, completed, interrupted, failed } = outcomes;
  const parts: readonly (readonly [number, string])[] = [
    [completed, "answered"],
    [interrupted, "stopped"],
    [failed, "failed"],
  ];
  return [
    `${count(submitted)} sent`,
    ...parts.filter(([number]) => number > 0).map(([number, word]) => `${count(number)} ${word}`),
  ].join(" · ");
}

/** What a request of the last message was for. */
const WORK: Readonly<Record<ChatRequestKind, string>> = {
  lead: "for the answer",
  failover: "after another model did not answer",
  recovery: "to try again",
  compaction: "to sum up older messages",
  "orchestration tool": "for helpers",
  helper: "for checks",
};

interface Requests {
  readonly kind: ChatRequestKind;
  readonly model: string;
  readonly rows: ChatRequestLedgerRow[];
}

/** The requests of the last message, those of one model and one purpose together. */
function lastMessage(requests: readonly ChatRequestLedgerRow[]): readonly string[] {
  const groups = new Map<string, Requests>();
  for (const row of requests) {
    const key = `${row.kind}\n${row.model}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { kind: row.kind, model: row.model, rows: [row] });
    else group.rows.push(row);
  }
  const lines = [...groups.values()].map(({ kind, model, rows }) => {
    const unfinished = rows.filter((row) => row.completed === false).length;
    const what = `${some(rows.length, "request")} to ${model} ${WORK[kind]}`;
    return [
      what,
      summed(rows),
      ...(unfinished > 0 ? [`${count(unfinished)} not finished`] : []),
    ].join(" · ");
  });
  if (lines.length === 0) return [];
  if (lines.length === 1) return [`last message: ${lines[0]}`];
  return [`last message: ${some(requests.length, "request")}`, ...lines.map((line) => `  ${line}`)];
}

function summed(rows: readonly ChatRequestLedgerRow[]): string {
  const total = (read: (row: ChatRequestLedgerRow) => number | undefined): number =>
    rows.reduce((sum, row) => sum + (read(row) ?? 0), 0);
  const line = tokens({
    inputTokens: total((row) => row.inputTokens),
    outputTokens: total((row) => row.outputTokens),
  });
  // A sum with a request of unknown price in it would read as the whole price.
  return rows.every((row) => row.costUsd !== undefined)
    ? `${line} · ${dollars(total((row) => row.costUsd))}`
    : line;
}

/** Whose part of the chat's tokens a row counts. The chat's own part is what the other rows leave. */
function childName(id: string): string {
  if (id === "btw") return "/btw questions";
  return id.startsWith("bg-") ? `background task ${id}` : id === "other" ? "other work" : id;
}

export function costForPerson(cost: ChatCostSnapshot): string {
  const saved = cost.cacheSavingsUsd ?? 0;
  const children = (cost.children ?? []).filter(
    (child) => child.id !== "foreground" && (child.inputTokens > 0 || child.outputTokens > 0),
  );
  return block([
    `this chat: ${used(cost)}`,
    ...children.map((child) => `  ${childName(child.id)}: ${used(child)}`),
    ...(cost.outcomes !== undefined && cost.outcomes.submitted > 0
      ? [`your messages: ${messages(cost.outcomes)}`]
      : []),
    ...lastMessage(cost.requests ?? []),
    ...(saved > 0
      ? [`saved: ${dollars(saved)}, because the provider kept what it had read before`]
      : []),
    ...(cost.priced ? ["The price is an estimate. What counts is the bill of your provider."] : []),
  ]);
}

/** `left`: how much is left in the words of the row at the bottom, where there is one; else it is counted here. Empty: nobody knows how large the window is. */
export function contextForPerson(
  snapshot: ChatContextSnapshot,
  memoryBlocks?: ChatContextMemoryBlocks,
  project?: ChatProjectInstructionStatus,
  left?: string,
): string {
  const { budget, pinnedContexts } = snapshot;
  const isUnknown = left === "";
  const model = nameOnScreen(snapshot.model);
  const window = isUnknown ? undefined : snapshot.contextWindow?.tokens;
  const parts: readonly (readonly [string, number])[] = [
    ["this chat", budget.estimatedHistoryTokens],
    ["what Omega can use", budget.estimatedToolSchemaTokens ?? 0],
    ["instructions", budget.estimatedSystemPromptTokens ?? 0],
  ];
  const largestFirst = [...parts].sort(([, one], [, other]) => other - one);
  const together = parts.reduce((sum, [, tokens]) => sum + tokens, 0);
  const room = isUnknown
    ? `Nothing says how much ${model} can read at once. If you know it, this sets it:\n    omega models edit ${wordToCopy(model, "MODEL")} --context 200k`
    : (left ?? (window === undefined ? undefined : contextLeft(together, window)));
  const files = ownInstructionFiles(project);
  const summary = summaryOf(snapshot);
  const hasBlocks = memoryBlocks?.error !== undefined || (memoryBlocks?.blocks?.length ?? 0) > 0;
  return block([
    ...(room === undefined ? [] : [room]),
    `counted roughly: ${largestFirst.map(([name, tokens]) => `${name} ${window === undefined ? `${count(tokens)} tokens` : share(tokens, window)}`).join(" · ")}`,
    ...(summary === undefined ? [] : [summary]),
    ...(files === undefined ? [] : [files]),
    ...(snapshot.historyMessages > KEPT_BY_COMPACT
      ? ["/compact shortens the chat: a summary takes the place of older messages."]
      : []),
    ...(pinnedContexts.length === 0
      ? []
      : [
          "In view with every message:",
          ...pinnedContexts.map(
            (pin) =>
              `  ${pin.path}${pin.mode === "read-only" ? " (only to read)" : ""} · /drop ${pin.path} takes it out`,
          ),
        ]),
    ...(memoryBlocks !== undefined && hasBlocks
      ? renderContextMemoryBlockLines(memoryBlocks).map((line) => line.slice(2))
      : []),
  ]);
}

function share(tokens: number, window: number): string {
  const percent = contextShare(tokens, window);
  return percent === 0 && tokens > 0 ? "under 1%" : `${percent}%`;
}

/** The last messages stay as they are, so in a shorter chat `/compact` has nothing to do. */
const KEPT_BY_COMPACT = 4;

/** The project's own files are the part of the instructions that a person can shorten. */
function ownInstructionFiles(
  project: ChatProjectInstructionStatus | undefined,
): string | undefined {
  const files = (project?.sources ?? [])
    .filter((source) => source.included && source.kind === "file")
    .map((source) => source.title);
  if (files.length === 0) return undefined;
  return files.length > 2
    ? `instructions of your own: ${some(files.length, "file")}, /instructions shows them`
    : `instructions of your own: ${files.join(" and ")}`;
}

function summaryOf(snapshot: ChatContextSnapshot): string | undefined {
  const turns = snapshot[CONTEXT_TRANSCRIPT_TURNS];
  if (turns === undefined || turns.summaries === 0) return undefined;
  const earlier =
    turns.uncountedSummaries === 0 ? some(turns.summarized, "earlier message") : "earlier messages";
  return `${some(turns.live, "message")} as written, and a summary of ${earlier} · /history shows it`;
}

/** What only `/status` for a person says beside the facts that a script gets too. */
export interface StatusForPerson {
  readonly version: string;
  readonly branch?: string | undefined;
  readonly isTrusted: boolean;
  /** How much context is left, in the words of the row at the bottom. */
  readonly context?: string | undefined;
  readonly backgroundTasks: number;
  readonly hasTeam?: boolean;
  /** The model has effort levels. Absent: nobody asked, and the level is named. */
  readonly hasEffort?: boolean;
  readonly effortLabel?: string | undefined;
  /** Whose account answers, whether it is a sign-in/key/proxy, and connected-account summary. */
  readonly account?:
    | {
        readonly vendor?: string | undefined;
        readonly authMode?: string | undefined;
        /** Safe host (never credentials or query) when routed through a custom proxy or base URL. */
        readonly routeHost?: string | undefined;
        /** True when the active provider is a user-configured custom proxy/service. */
        readonly isCustomProxy?: boolean | undefined;
        /** Total connected accounts/proxies available to switch between (excluding echo). */
        readonly connectedCount?: number | undefined;
        /** Connected custom proxies counted within connectedCount. */
        readonly connectedProxies?: number | undefined;
      }
    | undefined;
}

const NAMES_WIDTH = 16;
const named = (name: string, value: string): string => `${name.padEnd(NAMES_WIDTH)}${value}`;

/** What a person asks for, one thing a row. `/verbose` and a script show all of it (`formatStatusSurface`). */
export function statusForPerson(status: ChatSessionStatus): string {
  const { forPerson, operator, profile, sandbox, trajectDb } = status;
  const goOn = goOnCommand();
  const isUnconfined =
    sandbox !== undefined &&
    operator.permissionMode !== "plan" &&
    sandbox.shell.writeConfinement !== "enforced";
  const context = forPerson?.context ?? "";
  const running = [
    ...(forPerson?.hasTeam === true ? ["a team of agents, /team shows it"] : []),
    ...((forPerson?.backgroundTasks ?? 0) > 0
      ? [
          `${some(forPerson!.backgroundTasks, "background task")}, /tasks shows ${forPerson!.backgroundTasks === 1 ? "it" : "them"}`,
        ]
      : []),
  ];
  return block([
    ...modelRows(status),
    named("Omega", `${LEVEL_NAMES[operator.permissionMode ?? "default"]} · /mode changes that`),
    ...(isUnconfined ? [named("Commands", "can change files outside this folder")] : []),
    named(
      "Folder",
      [
        nameOnScreen(fromHome(status.workspaceRoot)),
        ...(forPerson?.branch === undefined ? [] : [`branch ${nameOnScreen(forPerson.branch)}`]),
        ...(forPerson?.isTrusted === false ? ["not trusted, /trust changes that"] : []),
      ].join(", "),
    ),
    ...(context === "" ? [] : [named("Context left", context.replace(/ of context left$/u, ""))]),
    ...(trajectDb === undefined ? [] : [named("Memory", memoryWords(trajectDb))]),
    ...(running.length === 0 ? [] : [named("Running", running.join(" · "))]),
    named("Cost", costWords(status)),
    ...(forPerson === undefined
      ? []
      : [
          named(
            "Version",
            `Omega ${forPerson.version}${profile === undefined || profile.name === "default" ? "" : `, profile ${profile.name}`}`,
          ),
        ]),
    named("Continue later", goOn.command),
    ...(goOn.note === "" ? [] : [goOn.note]),
  ]);
}

function modelRows(status: ChatSessionStatus): readonly string[] {
  const { forPerson, model, operator, provider } = status;
  // The offline stand-in is no model, and the row at the bottom does not call it one.
  if (provider === "echo")
    return [named("Model", "none connected, a stand-in answers · /login connects one")];
  const typed = formatChatModelLabel(model, requestedModelName(model, status.requestedModel));
  const name = typed === model ? modelSaid(model) : typed;
  const effort = forPerson?.hasEffort === false ? "" : `, ${forPerson?.effortLabel ?? effectiveChatEffort(operator)} effort`;
  return [
    named("Model", `${name}${effort}`),
    named("Account", accountWords(forPerson?.account, provider)),
  ];
}

/** How the person is connected. The key itself, and the variable that holds it, are never said. */
function accountWords(account: StatusForPerson["account"], provider: string): string {
  const vendor = account?.vendor ?? provider;
  const host = account?.routeHost ? nameOnScreen(account.routeHost) : undefined;
  const server = connectedAddresses(vendor).at(-1);
  const serverHost =
    server !== undefined && URL.canParse(server) ? nameOnScreen(new URL(server).host) : undefined;
  let base: string;
  if (account?.isCustomProxy === true) {
    const proxyHost = host ?? serverHost;
    base = proxyHost ? `${makerName(vendor)}, custom proxy at ${proxyHost}` : `${makerName(vendor)}, custom proxy`;
  } else if (serverHost !== undefined) {
    base = `${serverHost}, a server that you added`;
  } else if (account?.authMode === "oauth") {
    base = `signed in to ${accountName(vendor)}`;
  } else if (account?.authMode === "apiKey") {
    base = `${makerName(vendor)}, with an API key`;
  } else {
    base = makerName(vendor);
  }
  if (account?.isCustomProxy !== true && serverHost === undefined && host !== undefined) {
    base = `${base} (via ${host})`;
  }
  const total = account?.connectedCount ?? 0;
  if (total <= 1) return base;
  const proxies = account?.connectedProxies ?? 0;
  const summary =
    proxies >= total
      ? some(total, "connected proxy", "connected proxies")
      : proxies > 0
        ? `${some(total, "connected account")} (${some(proxies, "proxy", "proxies")})`
        : some(total, "connected account");
  return `${base} · ${summary} · /model switches`;
}

function memoryWords({
  connected,
  recallEnabled,
  totalTrajectories,
}: NonNullable<ChatSessionStatus["trajectDb"]>): string {
  if (!recallEnabled) return "off · /trajectdb recall on turns it on";
  const place = connected ? "on your TrajectDB server" : "on this computer";
  return totalTrajectories === 0
    ? "on, nothing saved yet"
    : `on, ${some(totalTrajectories, "earlier message")} saved ${place}`;
}

const fromHome = (folder: string): string => {
  const home = homedir();
  return folder === home
    ? "~"
    : folder.startsWith(home + sep)
      ? `~${folder.slice(home.length)}`
      : folder;
};

function costWords({ cost, monthlyQuota: month }: ChatSessionStatus): string {
  return [
    money(cost),
    ...(month === undefined
      ? []
      : [`$${month.remainingUsd.toFixed(2)} of $${month.ceilingUsd.toFixed(2)} left this month`]),
  ].join(" · ");
}

/** `about $0.0139 · 48,210 tokens in, 1,920 out`: what a person asks for first. */
function money(cost: Used): string {
  if (cost.inputTokens === 0 && cost.outputTokens === 0 && !cost.priced) return "nothing used yet";
  const [read, written, ...price] = used(cost).split(" · ");
  return `${price.join(" · ")} · ${read}, ${written}`;
}
