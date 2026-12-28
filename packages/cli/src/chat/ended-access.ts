import { readFileSync } from "node:fs";
import path from "node:path";
import { modelErrorHttpStatus } from "@omega/core";
import type { ProviderCredential } from "../connect/provider-credential.js";
import { ownServerHost } from "../connect/own-server-host.js";
import type { EndedMark } from "../connect/store.js";
import { vendorForBackend } from "../connect/vendor-metadata.js";
import { signInAllowedCandidates } from "../sign-in-policy.js";
import { atMoment, namedWaitMs, untilMoment, usedUpMs } from "./asked-wait.js";
import type { WaitChoice } from "./limit-wait.js";
import type { PaidBy, WaitingWork } from "./waiting-work.js";
import {
  accountFailureKind,
  type ProviderUsageStatus,
  providerReasonExcerpt,
  providerUsageStatusFromError,
  withoutQuotedText,
} from "./auth-error-hint.js";
import { loadCustomProviders } from "./custom-providers/with-overlay.js";
import { type KeyHomes, keyHomes } from "./key-homes.js";
import { managedModelRefusal } from "./managed-settings.js";
import { chatProviderCatalogEntryForBackend } from "./provider-catalog.js";
import { type AskedModel, refusedModelAdvice } from "./refused-model-advice.js";
import { rulesRefusedErrorIn } from "./rules-in-use.js";
import { payingCredential, savedPayer } from "./saved-payer.js";
import { signedOutErrorIn } from "./tui/signed-out.js";

/**
 * Why a provider no longer answers a sign-in, a key, a plan or an account, so that sending the message again cannot help.
 * A network fault, a busy provider and a refused model are none of these.
 */
const ACCESS_ENDS = [
  "revoked",
  "expired",
  "refused",
  "plan used up",
  "limit used up",
  "not in the plan",
  "no credit",
  "no access",
] as const;
/** `no answer` is no end: the provider is busy or away (own-server.ts), and nothing remembers it. */
export type AccessEnd = (typeof ACCESS_ENDS)[number] | "no answer";

/** What ended, in one plain sentence. */
export interface EndedAccess {
  readonly vendor: string;
  readonly why: AccessEnd;
  readonly sentence: string;
  /** The same in a few words, for the status line. */
  readonly short: string;
  /** What the saved entry remembers; undefined for an end that passes by itself at a time nobody named. */
  readonly mark?: EndedMark;
  /** When a used-up plan or limit works again, if the provider named it. */
  readonly until?: number;
  /** What the person can have done meanwhile, so that the same message can go out again: the words of that line. */
  readonly again?: string;
  /** The page of the provider where the person does that. */
  readonly page?: string;
}

type Sent = Pick<
  ProviderCredential,
  "vendor" | "source" | "authMode" | "elsewhere" | "renewalCutOff"
>;

const isGone = (why: AccessEnd | undefined): boolean =>
  why === "revoked" || why === "expired" || why === "refused";

/** What the provider's reply says ended, if anything did. `usage`: what its error says of the limit, on the clock of this computer. */
export function accessEnd(reply: string, usage?: ProviderUsageStatus): AccessEnd | undefined {
  const said = withoutQuotedText(reply);
  if (/\bfailed: (?:(?:408|5\d\d)\b|\d{3}\s*<)/u.test(said)) return undefined; // a server in trouble, or a page in its place
  if (/\busage_not_included\b/u.test(said) || isNotInPlan(said)) return "not in the plan";
  switch (accountFailureKind(said, usage)) {
    case "revoked":
    case "auth":
      if (/revoked|invalidated/iu.test(said)) return "revoked";
      return /\bexpired\b/iu.test(said) ? "expired" : "refused";
    case "usage":
      return "plan used up";
    case "limit":
      return "limit used up";
    case "quota":
      return "no credit";
    case "copilot":
      return "no access";
    case "entitlement":
      return /403\s*\[?\s*\{/u.test(said) ? "no access" : undefined; // a proxy on the way answers with a page
    default:
      return undefined;
  }
}

/**
 * What the failure of a request says ended, when it went with `sent` to the provider's own address. Not for a refusal of
 * Omega's own, and not when only the asked model is refused.
 */
export function endedAccess(
  error: unknown,
  sent: Sent | undefined,
  asked: AskedModel,
  now = Date.now(),
): EndedAccess | undefined {
  const { env } = asked;
  if (sent === undefined || sent.elsewhere !== undefined) return undefined;
  if (savedPayer(sent.vendor, env) === "address") return undefined;
  if (signedOutErrorIn(error) !== undefined || rulesRefusedErrorIn(error) !== undefined)
    return undefined;
  const reply = error instanceof Error ? error.message : String(error);
  if (refusedModelAdvice(reply, asked) !== undefined) return undefined;
  const wait = namedWaitMs(error, now);
  const said = accessEnd(reply, providerUsageStatusFromError(error, now));
  // A limit that lasts longer than a retry waits is used up, also when a header alone says how long.
  const lasts = usedUpMs(error, now) > 0 && (said === "no credit" || (said === undefined && modelErrorHttpStatus(error) === 429));
  const why = lasts ? "limit used up" : said;
  if (why === undefined) return undefined;
  if (isGone(why) && sent.renewalCutOff?.() === true) return undefined; // nobody said no to the renewal
  const until =
    wait > 0 && (why === "plan used up" || why === "limit used up") ? now + wait : undefined;
  // The other models of the account still answer, so the saved entry remembers nothing.
  const isOneModel = why === "limit used up" || reply.includes("Plan usage limit reached for this model.");
  const mark: EndedMark = { why, ...(until !== undefined ? { until } : {}) };
  const project = why === "no access" && sent.vendor === "google" ? projectWithoutGemini(reply) : undefined;
  if (project !== undefined)
    return {
      vendor: sent.vendor,
      why,
      sentence: `Google has not switched on its Gemini API for this key yet. Switch it on for project ${project} at ${GEMINI_SWITCH} and wait a few minutes.`,
      short: "Gemini API not switched on",
      again: "It is on now: send my message again",
      page: GEMINI_SWITCH,
    };
  const unverified = sent.vendor === "google" ? unverifiedProject(reply) : undefined;
  if (unverified !== undefined)
    return {
      vendor: sent.vendor,
      why: "no access",
      sentence: `Google checks a project with your phone before its free plan works. Do that at ${unverified} and send it again.`,
      short: "Google wants to check the project",
      again: "I did that: send my message again",
      page: unverified,
    };
  const reason = why === "no access" ? providerReasonExcerpt(reply) : undefined;
  return {
    vendor: sent.vendor,
    why,
    ...(why === "no credit"
      ? {
          again: "I added credit: send my message again",
          ...(Object.hasOwn(CREDIT_PAGES, sent.vendor) ? { page: CREDIT_PAGES[sent.vendor]! } : {}),
        }
      : {}),
    sentence: endedSentence(sent, mark, env, now, reason, why === "plan used up" && isOneModel),
    short: endedInShort(sent, why),
    ...(why === "no credit" || isOneModel || (why === "plan used up" && until === undefined) ? {} : { mark }),
    ...(until === undefined ? {} : { until }),
  };
}

/** What an earlier chat noted about the credential this one starts with, unless its time is over. */
export function endedBefore(
  sent: (Sent & Pick<ProviderCredential, "ended">) | undefined,
  env: NodeJS.ProcessEnv,
  now = Date.now(),
): EndedAccess | undefined {
  const mark = sent?.ended;
  const why = ACCESS_ENDS.find((end) => end === mark?.why);
  if (sent === undefined || mark === undefined || why === undefined) return undefined;
  if (mark.until !== undefined && mark.until <= now) return undefined;
  const sentence = endedSentence(sent, mark, env, now);
  return { vendor: sent.vendor, why, sentence, short: endedInShort(sent, why), mark };
}

/** For the status line, after {@link renewalUnanswered}. */
export const NOT_RENEWED = "the sign-in could not be renewed";

/** What a person is told when the sign-in server did not answer a renewal: that is no end of the sign-in. */
export function renewalUnanswered(error: unknown, sent: Sent | undefined): string | undefined {
  if (sent?.renewalCutOff?.() !== true || sent.elsewhere !== undefined) return undefined;
  if (!isGone(accessEnd(error instanceof Error ? error.message : String(error)))) return undefined;
  const account = accountName(sent.vendor);
  return `Omega could not renew your ${account} sign-in just now, because the sign-in server gave no usable answer. Send your message again in a moment with /retry, or sign in again with /login.`;
}

/** What a person is told when the refused sign-in or key was replaced meanwhile, in another window say. */
export function newerAccessText({ vendor, authMode }: Sent, isSentAgain: boolean): string {
  const [what, that] =
    authMode === "oauth"
      ? [`You signed in to ${accountName(vendor)} again in the meantime.`, "that sign-in"]
      : [`Another ${makerName(vendor)} key was saved in the meantime.`, "that key"];
  return isSentAgain
    ? `${what} Your message is sent with ${that}.`
    : `${what} This chat uses ${that} from your next message on.`;
}

/**
 * A key in the environment or in a `<provider>.key` file goes before a saved one, but not before an account: a key typed here
 * would not be used then.
 */
function firstChoice({ vendor, why }: Pick<EndedAccess, "vendor" | "why">, sent: Sent | undefined): readonly AccessChoice[] {
  if (why === "no answer" || sent === undefined) return [{ kind: "again", label: "Wait and try again" }];
  const account = accountName(vendor);
  if (sent.authMode === "oauth") {
    const label = isGone(why)
      ? `Sign in to ${account} again`
      : `Sign in with another ${account} account`;
    return [{ kind: "sign-in", label, account: true }];
  }
  if (sent.source === "store")
    return [{ kind: "sign-in", label: `Enter another ${makerName(vendor)} key`, account: false, ...(why === "refused" ? { isNext: true as const } : {}) }];
  const another: readonly AccessChoice[] =
    sent.source === "env" && takesTypedKey(vendor)
      ? [{ kind: "sign-in", label: "Enter another key here", account: false }]
      : [];
  return vendor === "anthropic" || isOpenAi(vendor)
    ? [...another, { kind: "sign-in", label: `Sign in to ${account}`, account: true }]
    : another;
}

/** The model list with what the provider ended about a saved sign-in or key on its row. */
export function withEndedAccess<T extends { readonly vendor: string; readonly via?: string }>(
  listed: readonly T[],
  { own, base }: Pick<KeyHomes, "own" | "base">,
): readonly (T & { readonly ended?: string })[] {
  const words = endedInStore([own, base]);
  return listed.map((option) => {
    const ended = option.via === "connect" ? words.get(option.vendor) : undefined;
    return ended === undefined ? option : { ...option, ended };
  });
}

interface SavedEntry {
  readonly authMode?: unknown;
  readonly ended?: Partial<EndedMark>;
  readonly meta?: Readonly<Record<string, string>>;
}

/** The entries of connect.json in `home`; none when it cannot be read: the provider's own row says what is wrong with it. */
function savedIn(home: string): Readonly<Record<string, SavedEntry | undefined>> {
  try {
    return JSON.parse(readFileSync(path.join(home, "connect.json"), "utf8")).credentials ?? {};
  } catch {
    return {};
  }
}

/** What was saved with the entry of `vendor`. */
function savedMeta(vendor: string, env: NodeJS.ProcessEnv): SavedEntry["meta"] {
  const { own, base } = keyHomes(env);
  return (savedIn(own)[vendor] ?? savedIn(base)[vendor])?.meta;
}

/** What the list says about the saved entries that ended, by vendor. The first of `homes` that has an entry counts. */
function endedInStore(homes: readonly string[], now = Date.now()): ReadonlyMap<string, string> {
  const words = new Map<string, string>();
  const seen = new Set<string>();
  for (const home of homes) {
    for (const [vendor, entry] of Object.entries(savedIn(home))) {
      if (seen.has(vendor)) continue;
      seen.add(vendor);
      const why = ACCESS_ENDS.find((end) => end === entry?.ended?.why);
      if (why === undefined || (entry?.ended?.until ?? Number.POSITIVE_INFINITY) <= now) continue;
      words.set(
        vendor,
        isGone(why) ? (entry?.authMode === "oauth" ? "sign-in ended" : "key refused") : why,
      );
    }
  }
  return words;
}

function endedSentence(
  sent: Sent,
  { why, until }: EndedMark,
  env: NodeJS.ProcessEnv,
  now: number,
  reason?: string,
  isForModel = false,
): string {
  const maker = makerName(sent.vendor);
  const account = accountName(sent.vendor);
  const what = credentialWords(sent, env);
  const own = what.replace(`saved ${maker} key`, "saved key");
  const start = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  switch (why) {
    case "revoked":
      return `${start} has ended. ${maker} no longer accepts it.`;
    case "expired":
      return `${start} has expired.`;
    case "plan used up":
      return `Your ${account} plan is used up${isForModel ? " for this model" : ""}${until === undefined ? "" : ` ${untilMoment(until, now)}`}.`;
    case "limit used up":
      return `Your ${maker} limit is used up${until === undefined ? "" : ` ${untilMoment(until, now)}`}.`;
    case "not in the plan":
      if (sent.vendor === "google")
        return "Google gives this key no free use. Set up billing for it at https://aistudio.google.com/billing, or enter another key.";
      return `Your ${account} plan does not cover these requests.`;
    case "no credit":
      return `Your ${maker} account has no quota or credit left.${Object.hasOwn(CREDIT_PAGES, sent.vendor) ? ` Add some at ${CREDIT_PAGES[sent.vendor]} and send it again.` : ""}`;
    case "no access":
      if (sent.vendor === "github-copilot")
        return "GitHub gives this account no access to Copilot.";
      return `${maker} gives ${own} no access${reason === undefined ? "" : `: ${reason.replace(/[.\s]+$/u, "")}`}.`;
    default:
      return `${maker} does not accept ${own}.`;
  }
}

function endedInShort({ vendor, authMode }: Sent, why: AccessEnd): string {
  const [maker, account] = [makerName(vendor), accountName(vendor)];
  switch (why) {
    case "plan used up":
      return `${account} plan used up`;
    case "limit used up":
      return `${maker} limit used up`;
    case "not in the plan":
      return `not in the ${account} plan`;
    case "no credit":
      return `no credit at ${maker}`;
    case "no access":
      return `no access at ${maker}`;
    default:
      return authMode === "oauth" ? `${account} sign-in ended` : `${maker} key refused`;
  }
}

/** `Anthropic`, `GitHub Copilot` or `NVIDIA`: the provider's name without the note in brackets or its service. */
export const makerName = (vendor: string): string =>
  (chatProviderCatalogEntryForBackend(vendor)?.label ?? vendor).replace(/ (?:\(.*\)|NIM)$/u, "");

/** What a person calls the account they sign in with. */
export const accountName = (vendor: string): string =>
  vendor === "anthropic" ? "Claude" : isOpenAi(vendor) ? "ChatGPT" : makerName(vendor);

const isOpenAi = (vendor: string): boolean => vendor === "openai" || vendor === "openai-chatgpt";

function credentialWords(sent: Sent, env: NodeJS.ProcessEnv): string {
  if (sent.authMode === "oauth") return `your ${accountName(sent.vendor)} sign-in`;
  const variable = sent.source === "env" ? keyPlace(sent, env) : undefined;
  return variable === undefined
    ? `your ${sent.source === "env" ? "" : "saved "}${makerName(sent.vendor)} key`
    : `the key in ${variable}`;
}

/** Who pays for a request that goes with `sent`. */
function payerWords(sent: Sent, env: NodeJS.ProcessEnv): { readonly credential: string; readonly paid: string } {
  const { vendor } = sent;
  const credential = credentialWords(sent, env);
  const paid =
    sent.authMode === "oauth"
      ? `paid with your ${accountName(vendor)} ${vendor === "anthropic" || isOpenAi(vendor) ? "plan" : "sign-in"}`
      : `each request charged to ${credential}`;
  return { credential, paid };
}

/** The way on with the connection and the model of this window, for work that another one paid for. */
export function goOnHere(
  vendor: string,
  model: string,
  sent: Sent | undefined,
  env: NodeJS.ProcessEnv,
): string {
  const here = `Go on with ${makerName(vendor)} (${model})`;
  return sent === undefined ? here : `${here}, ${payerWords(sent, env).paid}`;
}

/**
 * The ways on at work of a closed window. `here`: who pays in this one; `goOn`: the line for another payer than the work had.
 * "Not now" is the last one, as in each of these questions: Esc means the last one, and the card opens on it.
 */
export function waitingWorkChoices(
  work: WaitingWork,
  here: PaidBy,
  goOn: string,
  now = Date.now(),
): readonly AccessChoice[] {
  const isSame = here.vendor === work.vendor && here.isOnPlan === work.isOnPlan;
  const label = work.until > now ? `Go on by itself ${atMoment(work.until, now)}` : "Go on";
  return [
    isSame
      ? { kind: "take-up", label, work }
      : { kind: "take-up", label: goOn, work, atOnce: true },
    { kind: "not-now", label: "Not now" },
  ];
}

/** The variable or the file that Omega reads a key from; undefined for a saved one, and where nobody knows it. */
/** The variable or the file that a key comes from. */
export function keyPlace(
  { vendor, source }: Pick<Sent, "vendor" | "source">,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (source === "store") return undefined;
  if (vendor === "gateway") return env.OMEGA_MODEL_API_KEY?.trim() ? "OMEGA_MODEL_API_KEY" : undefined;
  const paying = payingCredential(vendor, env);
  if (source === "key-file") return paying?.keyFile;
  const added = loadCustomProviders(env).find(
    ({ id }) => id.toLowerCase() === vendor.toLowerCase(),
  );
  return paying?.envVar ?? (added?.apiKeyEnv || undefined);
}

/** One way on after an access ended. */
export type AccessChoice =
  | { readonly kind: "not-now"; readonly label: string }
  /** The chat waits until the plan or the limit works again. */
  | WaitChoice
  /** Opens the chat whose work waits, and goes on with it. */
  | {
      readonly kind: "take-up";
      readonly label: string;
      readonly work: WaitingWork;
      /** Another payer than before: it does not wait for a plan that is not used here, and the card does not mark it. */
      readonly atOnce?: true;
    }
  /** The message goes to the same provider again. */
  | {
      readonly kind: "again";
      readonly label: string;
      /** The card does this without a key after a moment: the first time for a message. */
      readonly byItself?: true;
    }
  /** At a used-up cost limit (limit-question.ts): a higher one, or the other list of choices. */
  | { readonly kind: "raise"; readonly label: string; readonly limitUsd: number }
  | { readonly kind: "other"; readonly label: string }
  /** The replies are read aloud although nobody knows what the voice costs. */
  | { readonly kind: "speak"; readonly label: string }
  /** Opens the list of models. The question stays behind it until one is taken. */
  | { readonly kind: "choose-model"; readonly label: string }
  /** Opens a page of the provider in the browser. The question stays. */
  | { readonly kind: "open"; readonly label: string; readonly url: string }
  /** Behind Down, where the message box holds what Enter sends: the words of the service, and the way back to the box. */
  | { readonly kind: "said"; readonly label: string }
  | { readonly kind: "back"; readonly label: string }
  /** `account`: its sign-in; else a key is typed. */
  | { readonly kind: "sign-in"; readonly label: string; readonly account: boolean; /** A key was refused: another one is the next thing. */ readonly isNext?: true }
  /** Opens the ways to connect, as `/login` does: this key can only be changed where it lies. The question stays behind them. */
  | { readonly kind: "connect"; readonly label: string }
  | {
      readonly kind: "go-on";
      readonly label: string;
      readonly vendor: string;
      readonly model: string;
      /** Another model of the same provider, for a default that it refused: the person pays as before. */
      readonly insteadOfDefault?: true;
      /** The same for a model that the provider has ended. The card marks it only when it is known to cost no more. */
      readonly insteadOfEnded?: "no dearer" | "may be dearer";
      /** The provider in use only does not answer just now: the next chat starts as before. */
      readonly forNow?: true;
      /** From now on the chat goes on with it by itself when the provider in use does not answer. */
      readonly always?: true;
    };

/** A provider as the model list shows it. */
interface ListedProvider {
  readonly vendor: string;
  readonly defaultModel: string;
  readonly configured: boolean;
  readonly authMode?: "oauth" | "apiKey";
  readonly waiting?: true;
  readonly sharedKey?: true;
  readonly ended?: string;
}

/** ` Your message is kept.`, or how many are; nothing when none waits. */
export const keptWords = (messages: number): string =>
  messages === 0
    ? ""
    : messages === 1
      ? " Your message is kept."
      : ` Your ${messages} messages are kept.`;

/** ` Your message is back in the box.`, or how many are; nothing when none waited. */
export const backWords = (messages: number): string =>
  messages === 0
    ? ""
    : messages === 1
      ? " Your message is back in the box."
      : ` Your ${messages} messages are back in the box.`;

/**
 * What to do when the {@link accessChoices} leave a person nothing but "Not now", so that there is nothing to ask: the key
 * comes from a place that only they can change. Undefined while there is a choice.
 */
export function onlyWayOn(
  { vendor, why, until }: EndedAccess,
  sent: Sent,
  choices: readonly AccessChoice[],
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (choices.some(({ kind }) => kind !== "not-now")) return undefined;
  const place = keyPlace(sent, env);
  const key =
    place === undefined
      ? `give Omega another ${makerName(vendor)} key`
      : `put another key in ${place}`;
  const first =
    why === "no credit"
      ? `Add credit there, or ${key}`
      : until !== undefined
      ? `Send your message again ${atMoment(until)}, or ${key}`
      : `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
  return `${first} and start Omega again.`;
}

/** A way on, and what it does to the `messages` that wait for the choice. */
export function choiceWords(choice: AccessChoice, messages: number): string {
  const { kind, label } = choice;
  if (messages === 0 || kind === "again" || kind === "open" || kind === "said" || kind === "back" || kind === "wait" || kind === "take-up") return label;
  if (kind === "choose-model" || (kind === "go-on" && choice.insteadOfEnded !== undefined))
    return label;
  const yours = messages === 1 ? "your message" : "your messages";
  if (kind !== "not-now") return `${label}, and send ${yours}`;
  return `${label} (${yours} ${messages === 1 ? "goes" : "go"} back to the input)`;
}

const MOST_OTHERS = 3;

/** The first way on where steps are done already: it goes on from them, and nothing is sent or done a second time. */
export const goOnWords = (label: string): string =>
  label === "Wait and try again" ? "Wait and go on" : label.replace(/: send my message again$/u, ": go on");

/** Sends the last message again in the place of the try that failed, without the receipt of `/retry`. */
export const SEND_AGAIN = "/retry --replace --quiet";

/**
 * The ways on: the same provider again, another one that is already connected, with its model and who pays for it, or not
 * now. Nothing here changes who pays: that is what the person chooses. A provider whose payer is not known, or whose key
 * the person said no to, is left to `/model`.
 */
export function accessChoices(
  ended: EndedAccess,
  sent: Sent | undefined,
  listed: readonly ListedProvider[],
  env: NodeJS.ProcessEnv,
  wait?: WaitChoice,
): readonly AccessChoice[] {
  const others = signInAllowedCandidates(listed, env, ended.vendor)
    .filter((other) => other.configured && !other.waiting && !other.sharedKey && !other.ended)
    .filter(({ vendor }) => !(isOpenAi(vendor) && isOpenAi(ended.vendor)))
    .filter(({ vendor }) => vendor !== ended.vendor && vendorForBackend(vendor) !== undefined)
    .filter((other) => managedModelRefusal(env, other.defaultModel, other.vendor) === undefined)
    .flatMap(({ vendor, defaultModel }) => {
      const paying = payingCredential(vendor, env);
      if (paying === undefined) return [];
      const isAccount = paying.authMode === "oauth";
      const source = paying.source === "env" ? "env" : "store";
      const { credential, paid } = payerWords({ vendor, source, ...(isAccount ? { authMode: "oauth" } : {}) }, env);
      const meta = paying.source === "store" ? savedMeta(vendor, env) : undefined;
      const server = ownServerHost(vendor, isAccount, env, meta);
      const label =
        server === undefined
          ? `Go on with ${makerName(vendor)} (${defaultModel}), ${paid}`
          : `Go on with your server ${server} (${defaultModel}), with ${credential}`;
      const always = `Go on with ${server === undefined ? makerName(vendor) : `your server ${server}`} now and whenever this happens in this chat, ${server === undefined ? paid : `with ${credential}`}`;
      const forNow = ended.why === "no answer" ? ({ forNow: true } as const) : {};
      return [{ kind: "go-on" as const, label, vendor, model: defaultModel, isAccount, always, ...forNow }];
    })
    .sort((left, right) => Number(right.isAccount) - Number(left.isAccount))
    .slice(0, MOST_OTHERS);
  const choices: AccessChoice[] = others.map(({ isAccount: _, always: _always, ...choice }) => choice);
  // By itself a chat goes on with a key only: a sign-in is made for one provider's own program.
  const byItself = ended.why === "no answer" ? others.find(({ isAccount }) => !isAccount) : undefined;
  if (byItself !== undefined) {
    const { vendor, model, always } = byItself;
    choices.push({ kind: "go-on", label: always, vendor, model, always: true, forNow: true });
  }
  if (wait !== undefined) return [wait, ...choices, { kind: "not-now", label: "Stop here" }];
  const first = firstChoice(ended, sent), rest = { kind: "not-now", label: "Not now" } as const;
  // Another key is the last thing somebody needs who has just paid, or has switched something on.
  if (first.length + choices.length === 0 && ended.again === undefined)
    return [CONNECT, rest];
  return ended.again === undefined
    ? [...first, ...choices, rest]
    : [
        { kind: "again", label: ended.again },
        ...(ended.page === undefined ? [] : [{ kind: "open" as const, label: "Open that page in the browser", url: ended.page }]),
        ...choices,
        ...first,
        rest,
      ];
}

const CONNECT: AccessChoice = { kind: "connect", label: "Connect another account or service" };

/**
 * The question after a service at an address of the environment refused its key, or has no credit for it. Another key for it cannot be
 * typed here, so the ways to connect are offered. Undefined for every other failure.
 */
export function refusedAtAddress(
  error: unknown,
  vendor: string,
): { readonly vendor: string; readonly sentence: string; readonly short: string; readonly choices: readonly AccessChoice[] } | undefined {
  if (signedOutErrorIn(error) !== undefined || rulesRefusedErrorIn(error) !== undefined) return undefined;
  const why = accessEnd(error instanceof Error ? error.message : String(error), providerUsageStatusFromError(error));
  if (!isGone(why) && why !== "no credit") return undefined;
  return {
    vendor,
    ...(why === "no credit"
      ? { sentence: "Your account at the service has no credit left.", short: "no credit" }
      : { sentence: "The service does not accept your key.", short: "key refused" }),
    choices: [CONNECT, { kind: "not-now", label: "Not now" }],
  };
}

/** Until when connect.json says that the plan of `vendor` is used up: another window may have found it so again. */
export function notedPlanEnd(vendor: string, env: NodeJS.ProcessEnv): number | undefined {
  const { own, base } = keyHomes(env);
  const ended = (savedIn(own)[vendor] ?? savedIn(base)[vendor])?.ended;
  return ended?.why === "plan used up" && typeof ended.until === "number" ? ended.until : undefined;
}
import { isNotInPlan } from "./usage-limit-error.js";
import { API_KEY_VENDORS } from "../connect/vendor-argument.js";

/** Whether the field for a key takes one of this company: not of a server of the person's own, or of a gateway. */
const takesTypedKey = (vendor: string): boolean => API_KEY_VENDORS.some((id) => id === vendor);

/** Where a person adds credit, each read on the provider's own help page on 26 December 2026. Any other provider gets no address. */
const CREDIT_PAGES: Readonly<Record<string, string>> = {
  openai: "https://platform.openai.com/account/billing",
  anthropic: "https://platform.claude.com/spending/billing",
  google: "https://aistudio.google.com/billing",
  openrouter: "https://openrouter.ai/settings/credits",
  xai: "https://console.x.ai/team/default/billing",
  deepseek: "https://platform.deepseek.com/top_up",
};

/** "Enable the API" on ai.google.dev/gemini-api/docs/oauth, read on 26 December 2026. */
const GEMINI_SWITCH = "https://console.cloud.google.com/flows/enableapi?apiid=generativelanguage.googleapis.com";
/** The number of the Google project whose Gemini API is off. Only the number is taken from the reply, never an address. */
const projectWithoutGemini = (reply: string): string | undefined =>
  /\bhas not been used in project (\d{4,20}) before or it is disabled\b/u.exec(reply)?.[1];
/** Where a project is checked that the free plan refuses until then: aistudio.google.com/docs/verification, read on 26 December 2026. */
const unverifiedProject = (reply: string): string | undefined => {
  const project = /\bProject (\d{4,20}) must be verified before it can use the Gemini API\b/u.exec(reply)?.[1];
  return project === undefined ? undefined : `https://aistudio.google.com/verify?project=${project}`;
};
