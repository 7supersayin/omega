/**
 * Searches and public pages at the approval gate are one kind. A plain yes holds for the question that runs, the answer
 * for the chat until it ends. The answer for the chat also covers an address that Omega made up, as long as nothing of the
 * person's was read; a plain yes to such an address is for that page. Neither covers an address in the person's own network,
 * or one that could carry something of theirs away (card-facts.ts).
 * As soon as helpers work, or a second page is asked for, the card can speak for the whole message: after a no nothing else is
 * opened for it, and nobody is asked again. After a plain yes the next page asks again.
 */
import { webFetchRequestUrl, type JsonObject, type ToolCall } from "@omega/core";
import { ownField } from "../own-fields.js";
import {
  AFTER_READING_IT,
  HOLDS_READ,
  isSurelyOwnAddress,
  ownNetworkHost,
  siteOfAddress,
  type AboutAddress,
  type CardFacts,
  type WebConcern,
} from "./card-facts.js";
import { redactApprovalVisibleText } from "./sensitive-text-redaction.js";
import type { SessionToolApprovals, Standing } from "./session-tool-approvals.js";
import { staysHere, wholeAddress } from "./browser-approval-posture.js";
import type { CardYes } from "./types.js";

/** The tools whose calls the answer about the web covers. */
export const WEB_CALLS: ReadonlySet<string> = new Set([
  "web_search",
  "web_fetch",
  "web_fetch_many",
  "video_transcript",
]);

export interface WebAnswer {
  /** It is a page of Omega's own browser, and asks as one of web_fetch does. */
  readonly inBrowser?: true;
  /** An earlier answer covers the call. */
  readonly covered: boolean;
  /** Why no answer that lasts covers this very address: it is asked about for itself. */
  readonly objection?: string | undefined;
  /** The lines of the card in place of the tool's arguments. */
  readonly shows: string;
  readonly card: CardYes;
  /** Keeps the answer for the chat; undefined when the card does not offer it. */
  readonly keep?: () => void;
  /** Keeps a plain yes for the question that runs. */
  readonly keepForQuestion?: () => void;
  /** The call goes ahead: its pages count as opened. */
  readonly opens: () => void;
  /** The answer for the whole message leaves the call out. It comes before all that would let it run without a question. */
  readonly ended: () => Unasked | undefined;
  /** Why the call is refused in place of one more card; undefined where a card may come. `found`: what the gate itself found. */
  readonly unasked: (found?: WebConcern) => Unasked | undefined;
  /**
   * The card is needed. The function takes how it ended: `kept` the answer for the chat, `once` a plain yes, `no`, or the words in
   * place of an answer; without one nobody answered.
   */
  readonly asks: (
    found?: WebConcern,
  ) => (end?: "kept" | "once" | "no" | { readonly words: string }) => void;
  /** What a no to the card does, for its line there. */
  readonly no: (found?: WebConcern) => string;
}

/** Why nobody is asked: for the person, and for the model. */
export interface Unasked {
  readonly person: string;
  readonly model: string;
}

/** The call as the rule for one message sees it. */
interface Asked {
  readonly shows: string;
  /** Why the answer for the chat does not cover it, and what that is about. */
  readonly objection?: string | undefined;
  readonly about?: AboutAddress | undefined;
  readonly isSearch?: boolean;
  /** The whole addresses of its pages. */
  readonly addresses?: readonly string[];
}

/** Undefined for every other tool, and for arguments that name no address or search. */
export function answerToWeb(
  tool: string,
  args: JsonObject,
  answers: SessionToolApprovals,
  standing: Standing,
  callId?: string,
  /** The page is one of Omega's own browser. */
  inBrowser = false,
): WebAnswer | undefined {
  const { facts } = answers;
  if (tool === "web_search") {
    const query = ownField(args, "query");
    if (typeof query !== "string" || query.trim() === "") return undefined;
    return answer(
      answers,
      standing,
      query,
      { title: "search the web", about: "search" },
      facts.objectionToSearch(query),
      () => undefined,
      undefined,
      { concern: "read", isGuess: true, isTyped: false },
    );
  }
  const pages = pagesOf(tool, args);
  if (pages === undefined) return undefined;
  const shows = pages
    .map(({ url, words }) => (words === undefined ? url : `${url}   with ${words}`))
    .join("\n");
  const title = pages.length === 1 ? "read a web page" : `read ${pages.length} web pages`;
  const about = pages.length === 1 ? "address" : "addresses";
  const own = pages
    .map(({ address }) => ownNetworkHost(address))
    .find((host) => host !== undefined);
  if (own !== undefined) {
    const always = `this address is ${whereOwnHostIs(own)}`;
    const addresses = pages.map(({ address }) => address);
    const asked = { shows, objection: always, about: aboutAll(facts, pages), addresses };
    const no = (found?: WebConcern): string => whatNoDoes(facts, asked, false, false, found).says;
    return {
      covered: false,
      objection: always,
      shows,
      card: { title, about, always, no: no() },
      no,
      opens: () => undefined,
      ended: () => endedFor(facts, asked),
      unasked: (found) => unaskedFor(facts, asked, found),
      asks: (found) => asksFor(facts, asked, false, false, found),
    };
  }
  const addresses = pages.map(({ address }) => address);
  const first = (why: "objectionToPage" | "alwaysAsksAbout"): string | undefined =>
    pages
      .map(({ address, apart }, at) => facts[why](address, apart === true, addresses.slice(0, at)))
      .find((one) => one !== undefined) ??
    (inBrowser && pages.some(({ address }) => runsForStrangers(address, facts))
      ? AFTER_READING_IT
      : undefined);
  const opens = (): void => {
    facts.allowMorePages();
    for (const address of addresses) facts.noteOpened(address);
  };
  const answered = answer(
    answers,
    standing,
    shows,
    { title, about },
    first("alwaysAsksAbout"),
    opens,
    first("objectionToPage"),
    aboutAll(facts, pages),
    callId !== undefined && facts.replyOf(callId).filter(({ name }) => name === tool).length > 1,
    addresses,
  );
  return inBrowser ? { ...answered, inBrowser } : answered;
}

/** On these sites a page brings programs of whoever wrote it, and in a browser they run and can read its address. */
const runsForStrangers = (address: string, facts: CardFacts): boolean =>
  new URL(address).hostname === "docs.rs" &&
  facts.about(address, false).isGuess &&
  !facts.isKnownToBrowser(address);

/** One call for many pages is about what weighs most; it counts as typed when each of them was. */
function aboutAll(facts: CardFacts, pages: readonly Page[]): AboutAddress {
  const all = pages.map(({ address, apart }) => facts.about(address, apart === true));
  const order: readonly WebConcern[] = ["address", "own", "read", "many"];
  return {
    concern: order.find((one) => all.some(({ concern }) => concern === one)) ?? "many",
    isGuess: all.some(({ isGuess }) => isGuess),
    isTyped: all.every(({ isTyped }) => isTyped),
    ...(all.some(({ holdsSecret }) => holdsSecret === true) ? { holdsSecret: true } : {}),
  };
}

function answer(
  answers: SessionToolApprovals,
  standing: Standing,
  shows: string,
  card: CardYes,
  objection: string | undefined,
  opens: () => void,
  /** Omega made the address up: why a plain yes for the question does not cover it. */
  madeUp?: string | undefined,
  about?: AboutAddress | undefined,
  /** The same reply asks for more pages. */
  isOneOfMany = false,
  addresses: readonly string[] = [],
): WebAnswer {
  const { facts } = answers;
  const isNamed = madeUp === undefined && objection === undefined;
  const asked = { shows, objection, about, isSearch: card.about === "search", addresses };
  const isForAll = facts.hasHelpers || facts.askedAboutWeb || (madeUp !== undefined && isOneOfMany);
  // The answer for the chat does not cover it, but one card for a team can still speak for the pages behind it. Given once, it is not offered again.
  const isFirstOfTeam =
    objection !== undefined &&
    facts.hasHelpers &&
    about?.concern === "read" &&
    !about.isTyped &&
    facts.webAnswer !== "all";
  const offersAll = (found?: WebConcern): boolean =>
    found === undefined && (objection === undefined || isFirstOfTeam);
  // A card about one address speaks for the pages alone, unless it asks whether to go on at all.
  const isForWeb =
    isForAll && (objection === undefined || isFirstOfTeam || about?.concern === "many");
  const no = (found?: WebConcern): string =>
    whatNoDoes(facts, asked, offersAll(found), isForWeb, found).says;
  const rest = {
    objection,
    opens,
    no,
    ended: () => endedFor(facts, asked),
    unasked: (found?: WebConcern) => unaskedFor(facts, asked, found),
    asks: (found?: WebConcern) => asksFor(facts, asked, offersAll(found), isForWeb, found),
  };
  // Omega made the page up after it had read something of the person's. One yes can speak for all of them in this message, but for no
  // address that could take along what was read, and not for helpers, whose pages have a card of their own. In a chat that was opened
  // again nobody can tell, nor what a picture holds, and where Omega remembers something of the person's they were told that it asks: there
  // each page has its card.
  const isFromFiles = objection === AFTER_READING_IT && facts.hasReadOnlyFiles;
  const holdsRead = isFromFiles && facts.holdsRead(addresses);
  if (isFromFiles && !facts.hasHelpers && facts.knowsWhatWasRead && !holdsRead) {
    const sites = addresses.map(siteOfAddress);
    if (!isLeftOut(facts.webAnswer, asked) && answers.allowsMadeUpForMessage(standing, sites))
      return {
        covered: true,
        shows,
        card,
        ...rest,
        opens: () => {
          answers.madeUpOpened(sites);
          opens();
        },
      };
    return {
      covered: false,
      shows,
      card: { ...card, because: objection, no: no(), ...FOR_THIS_MESSAGE },
      keep: answers.madeUpOnCard(standing, sites),
      ...rest,
    };
  }
  if (objection !== undefined && !isFirstOfTeam)
    return {
      covered: false,
      shows,
      card: { ...card, because: holdsRead ? HOLDS_READ : objection, no: no() },
      ...rest,
    };
  if (
    objection === undefined &&
    !isLeftOut(facts.webAnswer, asked) &&
    (madeUp === undefined ? answers.allowsPages(standing) : answers.allowsMadeUpPages(standing))
  )
    return { covered: true, shows, card, ...rest };
  return {
    covered: false,
    shows,
    card: {
      ...card,
      // Words that look like a key or a password go out with the call: that is more than reading.
      ...(isNamed
        ? {
            once: "yes, for this question",
            ...(redactApprovalVisibleText(shows) === shows ? { onlyReads: true as const } : {}),
          }
        : { because: (objection ?? madeUp)! }),
      again: `don't ask again for searches and public pages ${UNTIL_CLOSED}`,
      brief: "searches and public pages",
      ...(isForAll ? forAll(facts, card, isNamed) : {}),
      no: no(),
      note: facts.hasRead
        ? "Omega then opens pages that you, a search or another page named. It has read something of yours, so it still asks about addresses it made up, except on a few sites such as nodejs.org."
        : "Omega then opens any public page. What you type in this chat can stand in its address. It still asks if an address seems to hold a key. Once it has read something of yours, it asks about addresses it made up, except on a few sites such as nodejs.org.",
      noteFirst: true,
    },
    keep: answers.pagesOnCard(standing, true),
    ...(isNamed ? { keepForQuestion: answers.pagesOnCard(standing, false) } : {}),
    ...rest,
  };
}

/** The third answer on such a card. */
const FOR_THIS_MESSAGE = {
  again: "don't ask again for pages it makes up, for this message",
  brief: "pages it makes up",
  forMessage: true,
  note: "Omega then opens the pages it makes up until your next message. When it sees a name, a number or a code in the address that it has read, it still asks.",
} as const satisfies Partial<CardYes>;

/** The person has said no for this message: that counts more than an earlier yes. */
const isLeftOut = (last: CardFacts["webAnswer"], { isSearch }: Asked): boolean =>
  last === "no" || (last === "no page" && isSearch !== true);

/** The card for the whole message. The plain yes is for this page alone, as on every other card; the no speaks for the message ({@link whatNoDoes}). */
function forAll(facts: CardFacts, { about }: CardYes, isNamed: boolean): Partial<CardYes> {
  return {
    title: "search and read public pages for this",
    coversMessage: true,
    ...(facts.hasHelpers ? { who: "Omega and its agents" } : {}),
    brief: facts.hasRead ? "searches and the pages they find" : "every public page",
    ...(isNamed ? {} : { once: about === "addresses" ? "yes, these pages" : "yes, this page" }),
  };
}

const NOTHING_ELSE = "no, nothing else for this message";
type NoAnswer = Exclude<
  Parameters<ReturnType<CardFacts["webCardOpens"]>>[0],
  "all" | "once" | { readonly words: string }
>;

/**
 * What a no to a card about the web holds for, until the person's next message, and the words of its line there. While helpers work,
 * a no to an address that is asked about for itself is about such addresses: the others go on with what a search found. After a page
 * and private data were read (`found` is "read") every one of their calls asks for the same reason, so it ends them all.
 */
function whatNoDoes(
  facts: CardFacts,
  { about, isSearch }: Asked,
  offersAll: boolean,
  isForAll: boolean,
  found?: WebConcern,
): { readonly says: string; readonly answer: NoAnswer } {
  const concern = found ?? about?.concern;
  const isSameForAll = facts.hasHelpers && found === "read";
  if (
    facts.hasHelpers &&
    !isSameForAll &&
    !offersAll &&
    concern !== undefined &&
    concern !== "many"
  )
    return { says: "no, no address like this for this message", answer: { noTo: concern } };
  return isForAll || isSameForAll || isSearch === true
    ? { says: NOTHING_ELSE, answer: "no" }
    : { says: "no, no other page for this message", answer: "no page" };
}

/** `offersAll`: the answer for the chat stands on the card. */
function asksFor(
  facts: CardFacts,
  asked: Asked,
  offersAll: boolean,
  isForAll = false,
  found?: WebConcern,
): ReturnType<WebAnswer["asks"]> {
  const concern = found ?? asked.about?.concern;
  const isLimit = !offersAll && concern === "many";
  const answered = facts.webCardOpens(
    offersAll || !(isLimit || asked.about?.isTyped === true),
    asked.addresses,
  );
  const { answer } = whatNoDoes(facts, asked, offersAll, isForAll, found);
  return (end) => {
    if (end === undefined) return;
    answered(end === "kept" ? "all" : end === "no" ? answer : end);
  };
}

/**
 * Each address that the answer for the chat leaves out asks. Only one that a helper made up with a key or a password in it is refused
 * at once.
 */
function unaskedFor(facts: CardFacts, asked: Asked, found?: WebConcern): Unasked | undefined {
  const { shows, objection, about, isSearch } = asked;
  const { webAnswer } = facts;
  const refused = (person: string, model: string, end = ""): Unasked =>
    leftOut(shows, person, model, end);
  if (webAnswer === "no")
    return refused(
      "you said no to the web for this message",
      "The person said no to the web for this message",
    );
  if (webAnswer === "no page" && isSearch !== true)
    return refused(
      "you said no to a page for this message",
      "The person said no to opening a page for this message",
    );
  const concern = found ?? (objection === undefined ? undefined : about?.concern);
  if (facts.hasHelpers && concern !== undefined && facts.saidNoTo(concern))
    return refused(
      "you said no to an address like this for this message",
      "The person said no to an address like this for this message",
      "; a public page that the person, a search or another page named can be opened",
    );
  // What they answered about the pages that Omega wanted is no answer about one that they typed themselves.
  if (about?.isTyped === true) return undefined;
  // Nobody needs such a page, and a tired yes would give the key away.
  if (
    facts.hasHelpers &&
    about?.isGuess === true &&
    (about.holdsSecret === true || found === "address")
  )
    return refused(
      "an agent made up this address, and it holds something that looks like a key or a password",
      "Nobody named this address, and it holds something that looks like a key or a password",
      "; a page that the person, a search or another page named can be opened",
    );
  return undefined;
}

/** The model has to say why a page is missing: nobody was asked about it, so the person cannot know. */
const leftOut = (shows: string, person: string, model: string, end = ""): Unasked => ({
  person: `Omega did not run it: ${person}.`,
  model: `Not opened: ${redactApprovalVisibleText(shows).replaceAll("\n", ", ").slice(0, 1_000)}. ${model}. Nobody was asked again. Do not try other addresses in its place${end}. Go on with what is there, and say in one sentence of your answer what could not be read${person.startsWith("you ") ? ", that you left it out because of their answer to the question about the web, and that they only need to ask for it again" : ""}.`,
});

const endedFor = (facts: CardFacts, asked: Asked): Unasked | undefined =>
  facts.webIsOver ? unaskedFor(facts, asked) : undefined;

/**
 * Omega's own browser goes to the web too. Whether it asks is decided elsewhere (browser-approval-posture.ts); here only the answer of
 * the person is kept: after a no it opens nothing else of the web for the message, or nothing like what the no was about while helpers
 * work. A file, a page in their own network and what they typed themselves open as before, but never the page that the no was about.
 */
export function browserLeftOut(tool: string, args: unknown, facts: CardFacts): Unasked | undefined {
  if (tool !== "browser_open") return undefined;
  const url = ownField((args ?? {}) as JsonObject, "url");
  if (typeof url !== "string" || !URL.canParse(url)) return undefined;
  const { protocol, href } = new URL(url);
  if (protocol === "file:" || protocol === "about:") return undefined;
  const thisPage = facts.saidNoToPage(href)
    ? leftOut(
        href,
        "you did not allow this page for this message",
        "The person did not allow this page for this message",
      )
    : undefined;
  if (isSurelyOwnAddress(href)) return thisPage;
  const about = facts.about(href, false);
  if (about.isTyped) return thisPage;
  const isOver = facts.webAnswer === "no" || facts.webAnswer === "no page";
  const objection = facts.objectionToPage(href, false);
  return isOver || (facts.hasHelpers && objection !== undefined && facts.saidNoTo(about.concern))
    ? unaskedFor(facts, { shows: href, about, objection })
    : thisPage;
}

/**
 * Once something of the person's stands in the chat, read or remembered, the browser asks about an address as web_fetch does, for as long
 * as the chat goes on, when Omega made the address up and something could go along in it: a number, a code, a search on a site that nobody
 * named, words of what was read. Not when a search, a page, a file or a command brought it. Files, this computer and the person's own network never ask for that.
 */
export function browserAsksLikeFetch(address: string, facts: CardFacts): boolean {
  if (!facts.hasRead) return false;
  const url = wholeAddress(address);
  if (!URL.canParse(url)) return true;
  const { protocol, href } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") return false;
  if (staysHere(href) || isSurelyOwnAddress(href)) return false;
  return (
    !facts.about(href, false).isTyped &&
    (facts.objectionToPage(href, false) !== undefined || runsForStrangers(href, facts)) &&
    !facts.isKnownToBrowser(href)
  );
}

/** Sends the calls that the answer for the message can leave out to the gate: a search in a trusted folder does not go there by itself. */
export const webIsOverRequirement =
  (facts: () => CardFacts) =>
  (
    _tool: unknown,
    { name, arguments: args }: Pick<ToolCall, "name" | "arguments">,
  ): string | undefined =>
    (WEB_CALLS.has(name) && facts().webIsOver) || browserLeftOut(name, args, facts()) !== undefined
      ? "the person has answered the question about the web for this message"
      : undefined;

interface Page {
  readonly url: string;
  /** Words that go along with the address. */
  readonly words?: string;
  /** The whole address that is opened, with those words behind it. */
  readonly address: string;
  /** The words cannot be put behind the address. */
  readonly apart?: true;
}

function pagesOf(tool: string, args: JsonObject): readonly Page[] | undefined {
  if (tool === "web_fetch" || tool === "video_transcript") {
    const page = pageOf(args);
    return page === undefined ? undefined : [page];
  }
  if (tool !== "web_fetch_many") return undefined;
  const requests = ownField(args, "requests");
  if (!Array.isArray(requests) || requests.length === 0) return undefined;
  const pages = requests.map((one) =>
    typeof one === "object" && one !== null && !Array.isArray(one)
      ? pageOf(one as JsonObject)
      : undefined,
  );
  return pages.every((page): page is Page => page !== undefined) ? pages : undefined;
}

function pageOf(args: JsonObject): Page | undefined {
  const url = ownField(args, "url");
  if (typeof url !== "string" || url.trim() === "") return undefined;
  const query = ownField(args, "query");
  const empty =
    query === undefined ||
    query === null ||
    (typeof query === "object" && Object.keys(query).length === 0);
  if (empty) return { url: url.trim(), address: url.trim() };
  try {
    return {
      url: url.trim(),
      words: JSON.stringify(query),
      address: webFetchRequestUrl(url.trim(), query),
    };
  } catch {
    return { url: url.trim(), words: JSON.stringify(query), address: url.trim(), apart: true };
  }
}
import { UNTIL_CLOSED } from "./kept-families.js";
import { whereOwnHostIs } from "./yes-kinds.js";
