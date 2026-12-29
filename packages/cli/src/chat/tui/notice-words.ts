/**
 * What a row beside the talk is about: a notice gets one word in front of its sentence, and what broke off gets one of seven words, the
 * reason, what is safe and the ways on. Only the drawing goes through this file; what is stored or printed for a script stays as it is.
 */
import { regExpExec, regExpTest } from "../../own-fields.js";
import type { SaidFailure } from "./plain-screen.js";
import type { TuiMessage } from "./types.js";

/** The seven ways in which something ends that should not have. */
export type TroubleWord =
  "Not sent" | "Stopped" | "Cut off" | "Not run" | "Not saved" | "Not opened" | "Not started";

export interface Trouble {
  readonly word: TroubleWord;
  readonly what: string;
  readonly safe: readonly string[];
  readonly ways: readonly string[];
  /** The keys that help, without a full stop. */
  readonly keys: readonly string[];
  readonly more: readonly string[];
}

/** What broke off, as the chat says it by itself: `keys` is empty when it went on in the end. */
export interface SaidTrouble {
  readonly head: TroubleWord;
  readonly what: string;
  readonly safe: string;
  readonly keys: readonly string[];
}

/** Says that nothing is lost. */
const IS_SAFE =
  /^(?:Your (?:\d+ )?(?:waiting )?messages? |The chat is kept|Nothing (?:was|is) (?:changed|sent|lost)|What (?:you read|was done) |Everything )/u;
/** Says more about what happened. */
const IS_REASON = /^(?:Nothing is listening at |It says: )/u;
/** The end of a sentence before the next one. */
const BETWEEN_SENTENCES = /(?<=[a-z)”"][.!?]) (?=[A-Z“])/u;
/** `Your message is back in the box, Enter sends it again.`: two things for two rows. */
const KEPT_AND_KEY = /^(Your (?:message is|\d+ messages are) back in the box), (Enter .+)$/u;

const isBack = (line: string): boolean =>
  / back in the (?:input )?box\b/u.test(line) ||
  /^Your (?:\d+ )?messages? (?:is|are) (?:kept|still in the box)/u.test(line);

/** One sentence alone in its row has no full stop. */
const asHead = (what: string): string => what.replace(/(?<!\.)\.$/u, "");

/** The headline of a failure that nobody could name. */
const NO_REASON = "Message failed.";

function wordOf(
  { id, text }: Pick<TuiMessage, "id" | "text">,
  { what, now }: SaidFailure,
): TroubleWord {
  if (/^✗ Not sent\b/u.test(text)) return "Not sent";
  if (
    /^sys-start-(?:fix-|err)/u.test(id) ||
    /^(?:Startup failed|The chat did not start)/u.test(text)
  )
    return "Not started";
  if (/^Message stopped/u.test(text)) return "Stopped";
  if (now.some(isBack)) return "Not sent";
  if (
    /before it was finished|in the middle of (?:its|the|an) answer|was cut\b|cut off/iu.test(what)
  )
    return "Cut off";
  return "Stopped";
}

/** What went wrong, in the form of {@link import("./components/surface/TroubleBlock.js").TroubleBlock}. */
export function troubleOf(message: Pick<TuiMessage, "id" | "text">, failure: SaidFailure): Trouble {
  const word = wordOf(message, failure);
  const lines = failure.now.flatMap((line) => {
    const both = regExpExec(KEPT_AND_KEY, line);
    return both === null ? line.split(BETWEEN_SENTENCES) : [`${both[1]}.`, both[2]!];
  });
  const what = failure.what.replace(
    /^(?:The chat did not start: |Not sent, because |Message (?:stopped|failed): )(.)/u,
    (_, first: string) => first.toUpperCase(),
  );
  const [head = what, ...rest] = what.split(BETWEEN_SENTENCES);
  const all = [...rest, ...lines];
  return {
    word,
    what: head === NO_REASON ? "This message broke off, and Omega does not know why" : asHead(head),
    safe: [
      ...all.filter((line) => IS_REASON.test(line)),
      ...all.filter((line) => regExpTest(IS_SAFE, line)),
    ],
    ways: all.filter(
      (line) => !IS_REASON.test(line) && !regExpTest(IS_SAFE, line) && !line.startsWith("Enter "),
    ),
    keys: all.filter((line) => line.startsWith("Enter ")).map(asHead),
    more: failure.more,
  };
}

/** A command that broke off, after it had begun: its name stands in the head, its reason below. */
export function brokenCommand({ id }: Pick<TuiMessage, "id">, shown: string): Trouble | undefined {
  if (!/^(?:cmd|sh)-err-/u.test(id)) return undefined;
  const [first = "", ...rest] = shown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (first === "") return undefined;
  return { word: "Stopped", what: asHead(first), safe: [], ways: rest, keys: [], more: [] };
}

export interface NoticeWord {
  readonly word: string;
  /** It asks for a look: something was left out, or does not work. */
  readonly isWarning?: boolean;
}

/** By how the id of a notice begins; the first one counts. */
const ABOUT: readonly (readonly [RegExp, string])[] = [
  [/^(?:model-switch-compact|autocompact)-/u, "Context"],
  [
    /^(?:model-switch|auto-model|failover|payer|deprecated|effort-route|oldest-stay)-|^sys-(?:payer|price-of-newest|limit-model|stored-choice)/u,
    "Model",
  ],
  [/^(?:mcp|mcp-reauth|mcp-reauth-progress|connect|connect-busy|elicit)-|^sys-mcp-/u, "Tools"],
  [/^sched(?:uled)?-|^sys-schedules-/u, "Scheduled"],
  [/^goal-/u, "Goal"],
  [/^(?:mem|mem-search|memory|local-memory|forget|dream-ready)-/u, "Memory"],
  [/^(?:limit|limit-over|sentinel-budget)-/u, "Money"],
  [/^approval-rule-/u, "Rules"],
  [/^(?:task-permission|managed-mode)-/u, "Level"],
  [/^(?:sys-config|managed-settings)-/u, "Settings"],
  [/^(?:sys-network-none|free-search-)/u, "Network"],
  [/^skills-loaded-/u, "Skills"],
  [/^sys-chat-saves-/u, "Chat"],
];
const WARNS =
  /^(?:sys-config-|sys-network-none|sys-schedules-|limit-over-|mcp-reauth-|sched-(?:refused|unsaved|cut-off)-)|-(?:failed|err|unread|refused)-/u;

/** The word before a notice; undefined where its sentence says all. */
export function noticeWord(id: string): NoticeWord | undefined {
  const word = ABOUT.find(([begins]) => begins.test(id))?.[1];
  if (word === undefined) return undefined;
  return WARNS.test(id) ? { word, isWarning: true } : { word };
}

/** Many rows of a notice are a page of their own and get no word in front. */
export const MOST_NOTICE_LINES = 3;

/** The first line of a command's answer, where it names the page: `Your saved chats`. */
export function titleOf(lines: readonly string[]): string | undefined {
  const first = lines.find((line) => line.trim() !== "")?.trim() ?? "";
  if (first === "" || first.length > 60 || / {2,}|: \S|[.!?]$|^[✓✗✘⚠!•·-] ?|^\//u.test(first))
    return undefined;
  return first.replace(/:$/u, "");
}

/** Every row at the left edge that all of them share; the first one often has lost its blanks. */
export function atTheEdge(lines: readonly string[]): readonly string[] {
  const indent = (line: string): number => line.length - line.trimStart().length;
  const others = lines.slice(1).filter((line) => line.trim() !== "");
  const shared = Math.min(...others.map(indent));
  if (others.length === 0) return lines.map((line) => line.trimStart());
  return shared === 0
    ? lines
    : lines.map((line, index) => (index === 0 ? line.trimStart() : line.slice(shared)));
}

export interface Printed {
  readonly lines: readonly string[];
  readonly ended?: { readonly how: string; readonly hasFailed: boolean; readonly more: string };
}

/** The output of a command that the person typed, without the frame that the chat in lines draws round it. */
export function printedOf(text: string): Printed {
  const all = text.split("\n");
  const from = all.findIndex((line) => /^\s*┌─ /u.test(line));
  const to = all.findIndex((line) => /^\s*└─\s*$/u.test(line));
  if (from < 0 || to < from || all.slice(from + 1, to).some((line) => !/^\s*│/u.test(line)))
    return { lines: all };
  const rows = all.slice(from + 1, to).map((line) => line.replace(/^\s*│ ?/u, ""));
  const last = /^↳ (.+)$/u.exec(rows.at(-1) ?? "")?.[1];
  const more = all
    .slice(to + 1)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
  return {
    lines: [
      ...all.slice(0, from).filter((line) => line.trim() !== ""),
      ...(last === undefined ? rows : rows.slice(0, -1)),
    ],
    ...(last === undefined && more === ""
      ? {}
      : { ended: { how: last ?? "", hasFailed: /^exit [1-9]/u.test(last ?? ""), more } }),
  };
}
