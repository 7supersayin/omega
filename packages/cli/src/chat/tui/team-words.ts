/**
 * The plain words of the team board (pure): what a helper does, why it ended, how long, how much. Every text that a
 * helper, a file or a page had a hand in arrives here already cleaned (`teamText`); what somebody else wrote stands in
 * quotation marks, a path without a space stands bare.
 */
import type { StepWords } from "../../society/member-watch.js";
import { isContextWindowFullError } from "../context-window-full.js";
import { answerBody, isUsageLimitError, limitEndIn } from "../usage-limit-error.js";

/** Who works for Omega in this chat, alone or in a team: the word stands here and nowhere else. */
export const AGENT = "agent";

/** `6s`, `1m 40s`, `2h 47m`. */
export function teamClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** `14:02`, or `14:02:21` with seconds, in the person's own time zone. */
export function timeOfDay(at: number, seconds = false): string {
  const date = new Date(at);
  const parts = [date.getHours(), date.getMinutes(), ...(seconds ? [date.getSeconds()] : [])];
  return parts.map((part) => String(part).padStart(2, "0")).join(":");
}

/** `940`, `88k`, `1.4M`. */
export function tokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return tokens < 999_500 ? `${Math.round(tokens / 1000)}k` : `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** `$1.20`, or `$0.004` for less than a cent. */
export function money(usd: number): string {
  return `$${usd > 0 && usd < 0.01 ? usd.toFixed(3) : usd.toFixed(2)}`;
}

/** 1,391. */
export function plainNumber(count: number): string {
  return count.toLocaleString("en-US");
}

export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${plainNumber(count)} ${count === 1 ? one : many}`;
}

/** Foreign words in quotation marks; a path or a name without a space cannot be a sentence and stands bare. */
export function quoted(text: string): string {
  return /^[\p{L}\p{N}\p{M}_./@:-]+$/u.test(text) ? text : `“${text}”`;
}

/** `running “npm test -- cart”`, `reading src/cart.ts`. */
export function doingNow({ doing, subject }: StepWords): string {
  return subject === "" ? doing : `${doing} ${quoted(subject)}`;
}

export type TeamEndKind = "done" | "unconfirmed" | "failed" | "stopped";

export interface TeamEnd {
  readonly kind: TeamEndKind;
  /** Why, in plain words; absent for a result. */
  readonly reason?: string;
}

const MINUTES_PER_MS = 60_000;

/** 180000 → `3m`; 90000 → `1m 30s`; 60000 → `1m`; 45000 → `45s`. */
export function limitWords(ms: number): string {
  return ms >= MINUTES_PER_MS && ms % MINUTES_PER_MS === 0
    ? `${ms / MINUTES_PER_MS}m`
    : teamClock(ms);
}

/** 180000 → `3 minutes`; what is no whole number of minutes as {@link limitWords}. */
function minutesWords(ms: number): string {
  return ms >= MINUTES_PER_MS && ms % MINUTES_PER_MS === 0
    ? countOf(ms / MINUTES_PER_MS, "minute")
    : limitWords(ms);
}

const GAVE_NOTHING = "it gave no result";

/** The model was given more than it can read at once. */
const TOO_MUCH = "too much for this model to read";
/** Omega's own refusal of a request that it had cut as far as it could. */
const REQUEST_TOO_LARGE = /\bModel request to \S+ is too large: /u;
/** The model sent nothing for so long that Omega gave up. */
const STALLED =
  /sent no first byte of its streamed answer|sent nothing for \S+ in the middle of its/iu;
/** A key, not a sign-in: what a provider says about one that is wrong. */
const WRONG_KEY =
  /\b(?:invalid|incorrect|wrong|missing|expired|revoked|no)[ _](?:x-)?api[-_ ]?key\b|\bapi[-_ ]?key (?:is )?(?:not valid|invalid|expired|was not)\b|\binvalid_api_key\b/iu;

/** `your plan is used up, it resets at 14:30`. Only a moment that the provider named itself: a wait would be counted from the wrong moment later on. */
function planUsedUp(summary: string): string {
  const now = Date.now();
  const named =
    limitEndIn(answerBody(summary), now) ??
    Number(/"(?:resets?_at)"\s*:\s*"?(\d{10})\b/u.exec(summary)?.[1] ?? Number.NaN) * 1_000;
  const isRelative = /resets?_in_seconds|retry_after|retryDelay/iu.test(summary);
  if (!Number.isFinite(named) || named <= now || isRelative) return "your plan is used up";
  const day = new Date(named);
  const on =
    day.toDateString() === new Date(now).toDateString()
      ? ""
      : `on ${day.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} `;
  return `your plan is used up, it resets ${on}at ${timeOfDay(named)}`;
}

/** What a fault says, and how a person says it. The first that fits counts. */
const FAULT_WORDS: readonly (readonly [RegExp, string])[] = [
  [
    /\b(?:401|403)\b|credential|authenticat|unauthori[sz]ed/iu,
    "the provider did not accept the sign-in",
  ],
  [
    /\b429\b|rate.?limit|too many requests|overloaded|\b529\b/iu,
    "the provider had too many requests",
  ],
  [/usage limit|quota|insufficient|credits/iu, "the plan or its credits are used up"],
  [
    /tool-call allowance|tool.?call.*(?:budget|limit)|no delegated tool/iu,
    "no steps left for this message, /continue goes on",
  ],
  [/Model provider .* failed: 4\d\d/iu, "the provider refused its request"],
  [/Model provider .* failed: 5\d\d/iu, "the provider had a fault"],
  [/ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|socket/iu, "the provider could not be reached"],
  [/empty (?:result|answer|response|output)|no user-visible content/iu, GAVE_NOTHING],
];

/** The reason of a helper whose work was cut off with that of the whole team, or with its background task. */
export const IT_WAS_STOPPED = "it was stopped";

/** Three endings that core writes outside its list of failure beginnings. A test reads them out of core's source. */
export const TIMED_OUT = "member execution timed out after";
export const LEASE_LOST = "durable lease renewal failed for";
export const ELASTIC_FAILED = "member failed:";
const ELASTIC_LIMIT = "elastic society stopped at its wall-clock deadline";

/**
 * How a part ended, from what core says about it. `ok: false` with a text that begins like none of Omega's own failures
 * is a full result that Omega could not confirm: it is there and can be read, so it is not called failed. A helper that
 * writes such a beginning itself can only make its own row look failed, never done.
 */
export function teamEndOf(
  ok: boolean,
  summary: string,
  failureBeginnings: readonly string[],
  /** It waited for the person's answer when it ended. */
  asked = false,
): TeamEnd {
  if (ok) return { kind: "done" };
  if (summary.startsWith(TIMED_OUT)) {
    const ms = Number(/after (\d+)\s?ms/u.exec(summary)?.[1] ?? Number.NaN);
    const limit = Number.isFinite(ms) ? `limit of ${limitWords(ms)}` : "time limit";
    return {
      kind: "stopped",
      reason: !asked
        ? `Omega's ${limit}, it was working`
        : Number.isFinite(ms)
          ? `nobody answered in its ${minutesWords(ms)}`
          : "nobody answered in its time",
    };
  }
  if (summary.startsWith(LEASE_LOST))
    return { kind: "failed", reason: "Omega lost the record of its task" };
  if (summary.includes(ELASTIC_LIMIT))
    return {
      kind: "stopped",
      reason: `${asked ? "nobody answered before " : ""}Omega's time limit for this team`,
    };
  const begins = [...failureBeginnings, ELASTIC_FAILED].find((beginning) =>
    summary.startsWith(beginning),
  );
  if (begins === undefined)
    return summary.trim() === ""
      ? { kind: "failed", reason: GAVE_NOTHING }
      : { kind: "unconfirmed", reason: "not confirmed" };
  if (/^(?:empty|echo)-artifact:/u.test(begins)) return { kind: "failed", reason: GAVE_NOTHING };
  if (isContextWindowFullError(summary) || REQUEST_TOO_LARGE.test(summary))
    return { kind: "failed", reason: TOO_MUCH };
  // Nobody did anything wrong, and all others end for the same reason: that is a stop, not so many failures.
  if (isUsageLimitError(summary)) return { kind: "stopped", reason: planUsedUp(summary) };
  if (AT_COST_LIMIT.test(summary)) return { kind: "stopped", reason: "the cost limit is reached" };
  if (STALLED.test(summary)) return { kind: "failed", reason: "no answer from the model" };
  if (regExpTest(WRONG_KEY, summary))
    return { kind: "failed", reason: "the provider did not accept the key" };
  const fault = notWritten(summary) ?? FAULT_WORDS.find(([said]) => said.test(summary))?.[1];
  // Work that was cut off did not fail.
  return fault === undefined && /abort|cancel/iu.test(summary)
    ? { kind: "stopped", reason: IT_WAS_STOPPED }
    : { kind: "failed", reason: fault ?? "it ended with an error" };
}

/** Headings, openings and signs that say nothing by themselves. */
const EMPTY_OPENING =
  /^(?:here (?:is|are)\b.*:|(?:my |the )?(?:report|findings|results?|summary|answer)\b[:.]?|final answer:?)$/iu;

/** The first sentence of a result that says something, without its signs. */
export function firstSentence(text: string): string {
  for (const line of text.split("\n")) {
    // A heading, a rule, or a note of Omega in front of its answer (one line in italics).
    if (/^\s*(?:#|```|---|===|_[^_]*_\s*$)/u.test(line)) continue;
    const plain = line
      .replace(/\*\*|__|`/gu, "")
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/u, "")
      .trim();
    if (plain === "" || EMPTY_OPENING.test(plain)) continue;
    // The dot behind a number ("1. the input") ends no sentence.
    const sentence = /^.{12,}?(?:(?<!\d)\.|[!?])(?=\s|$)/u.exec(plain);
    return sentence?.[0] ?? plain;
  }
  return text.replace(/\s+/gu, " ").trim();
}

/** What a part consists of: things that are there afterwards. That something was not tried or run is a finding, and the part is made. */
const DOES =
  "(?:accomplish|apply|build|carry out|change|complete|create|deliver|do|edit|finish|fix|fulfill?|implement|install|modify|perform|produce|repair|update|write(?! to))";
const CANNOT =
  "(?:cannot|can not|can['’]t|could not|couldn['’]t|did not manage to|(?:am|was) (?:unable to|not able to|not allowed to)|have not been able to)";
/** A helper that says of itself that it could not do something; what it could not verify, find or confirm is a finding. */
const COULD_NOT = [
  new RegExp(
    `(?<![\\p{L}\\p{N}])I(?: (?:am|was|have|had)\\b[^.\\n]{0,80}? and)?(?: (?:still|therefore|also|currently))? ${CANNOT} (?:\\p{L}{1,20}ly )?${DOES}(?![\\p{L}\\p{N}])`,
    "u",
  ),
  new RegExp(
    `(?:(?<![\\p{L}\\p{N}])I['’]m (?:unable|not able|not allowed)|^\\W*(?:Sorry,? (?:but )?)?[Uu]nable) to ${DOES}(?![\\p{L}\\p{N}])`,
    "u",
  ),
  // The word stands alone there: "Status: incomplete orders are shown in red" says something else.
  /(?<!\p{L})(?:result|status|verdict|outcome)\s*:\s*(?:blocked|incomplete|not (?:completed?|done|possible|started))(?=\s*(?:[.,;:)!—–]|- |$))/iu,
];
/** In front of it: somebody else speaks ("the story says: as a guest I cannot create a list"). */
const OTHERS_SPEAK =
  /(?<!\bI (?:have )?)\b(?:says?|said|writes?|wrote|asks?|asked|states?|stated|reads|tells?|told|complains?|complained)\b|\b(?:authors?|buyers?|customers?|guests?|reviewers?|stor(?:y|ies)|tickets?|users?|visitors?)\b[^:]{0,40}:|\bas an? [\p{L}\p{N} -]{1,40},?\s*$/iu;
/** Behind it: it did it in another way, or there was nothing left to do. */
const WENT_ON = /, so (?:I|we)\b|\binstead\b|\bany(?:thing| ?more)\b/iu;
/** Words that somebody else said: a quoted sentence, as long as it was. */
const QUOTED = /[“„«"][^“”„«»"\n]*[”“»"]/gu;
function isItsOwn(sentence: string, found: RegExpExecArray | null): boolean {
  return (
    found !== null &&
    !OTHERS_SPEAK.test(sentence.slice(0, found.index)) &&
    !WENT_ON.test(sentence.slice(found.index + found[0].length))
  );
}

/** Of a very long result only the beginning is looked through. */
const LOOKED_THROUGH = 60_000;

/**
 * The sentence in which a helper says that it could not do its part, or not all of it. Its run ended well, and without
 * this its row would say "done" in front of "I cannot complete the requested repair". English only; code is left out.
 */
export function couldNotDo(text: string): string | undefined {
  let isCode = false;
  for (const line of text.slice(0, LOOKED_THROUGH).split("\n")) {
    if (/^\s*(?:```|~~~)/u.test(line)) isCode = !isCode;
    else if (
      !isCode &&
      !/^\s*>/u.test(line) &&
      /\b(?:not|cannot|can['’]t|couldn['’]t|unable|blocked|incomplete)\b/iu.test(line)
    ) {
      const plain = line.replace(/\*\*|__|`/gu, "");
      let at = 0;
      for (const own of plain
        .replace(QUOTED, (quote) => "x".repeat(quote.length))
        .split(/(?<=[.!?;])(?=\s)/u)) {
        if (COULD_NOT.some((said) => isItsOwn(own, said.exec(own))))
          return plain
            .slice(at, at + own.length)
            .replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)?/u, "")
            .trim();
        at += own.length;
      }
    }
  }
  return undefined;
}

/** `**bold**`; not the ** of a path, and not one that stands alone. */
const BOLD = /(?<![\p{L}\p{N}/*])\*\*(?=[^\s*/])([^*\n]*[^\s*/])\*\*(?![\p{L}\p{N}/*])/gu;

/** Words as the chat shows them: without the signs of bold words, headings and code; code between fences is set in. */
export function withoutSigns(text: string): string {
  let isCode = false;
  return text
    .split("\n")
    .flatMap((line) => {
      if (/^\s*(?:```|~~~)/u.test(line)) {
        isCode = !isCode;
        return [];
      }
      return isCode
        ? [`  ${line}`]
        : [
            line
              .replace(/^ {0,3}#{1,6} +/u, "")
              .replace(BOLD, "$1")
              .replace(/(?<!`)`([^`\n]+)`(?!`)/gu, "$1"),
          ];
    })
    .join("\n");
}

export function lineCount(text: string): number {
  return text === "" ? 0 : text.split("\n").filter((line) => line.trim() !== "").length;
}

/** How the error of an agent begins that ended without its file (writing-team.ts): its own words say more than any of the list. */
export const NOT_WRITTEN = "Not written: ";
function notWritten(summary: string): string | undefined {
  const at = summary.indexOf(NOT_WRITTEN);
  return at < 0
    ? undefined
    : `not written: ${summary.slice(at + NOT_WRITTEN.length).split("\n", 1)[0]!}`;
}

/** What a second try of the same work cannot heal: the sign-in, an empty account, a request that the provider does not take. */
export function isInVain(error: string): boolean {
  const [signIn, tooMany, usedUp, , refused] = FAULT_WORDS;
  return (
    !regExpTest(tooMany![0], error) &&
    [signIn!, usedUp!, refused!].some(([said]) => regExpTest(said, error))
  );
}
import { regExpTest } from "../../own-fields.js";

/** How a call is refused at the limit of the chat (hard-budget.ts). Here, so that the lines above keep their numbers. */
const AT_COST_LIMIT = /(?:Cost limit reached|left of the cost limit) \(/u;
