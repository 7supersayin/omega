/**
 * What a person typed and nobody has sent, when the chat ends before it has a conversation that could keep it: on the first screen, at
 * a question of the start, while no model is connected. The shell says it, and at the next start in the same folder it stands in the
 * message box. It never sends itself.
 *
 * The first screen has this file from its first picture on, so it loads nothing of `@omega/core`. What a key looks like is known there
 * (`typed-keys.ts`), and comes with the chat's own code: whoever leaves waits for it. Where it does not come, words with anything in
 * them that could be one are not written anywhere.
 */
import { randomUUID } from "node:crypto";
import {
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { regExpMatchAll, regExpTest } from "../../own-fields.js";
import { keysHidden } from "../hidden-keys.js";
import { ensurePrivateOmegaDir } from "../omega-dir.js";
import { plainNameText } from "../terminal-text-sanitizer.js";
import { draftsFolder, digestOf } from "./draft-files.js";
import { createReadingClock, type ReadingClock } from "./reading-clock.js";

export interface UnsentWords {
  /** The open folder. */
  readonly folder: string;
  /** Messages in the order in which they were typed; what stands in the box is the last one. */
  readonly texts: readonly string[];
  /**
   * The chat has a conversation, and `--continue` brings them back. What its own files do not have yet, among them, it gets as the
   * text of its message box.
   */
  readonly toChat?: { readonly texts: readonly string[]; readonly keep: (text: string) => void };
  /** The message that has no answer yet. After a crash nothing else has it. */
  readonly unanswered?: string | undefined;
  /** They are kept for the folder now: what else holds them lets go. */
  readonly onKept?: () => void;
}

interface Place {
  read?: () => UnsentWords | undefined;
  /** The text as it may be kept, without its keys; undefined when nothing else is left. Absent until the chat's code is there. */
  short?: (text: string) => string | undefined;
  hasLeft?: boolean;
  /** `omega chat --user <id>`: they stand in the box of this person alone. */
  person?: string | undefined;
  cleared?: { readonly text: string; readonly at: number };
}

/** So soon after it, an end of the program by Ctrl+C belongs to the Ctrl+C that emptied the box: the first press is for the box, the next leave. */
const SAME_LEAVING_MS = 3_000;
/** Ctrl+C took `text` out of the box. The chat can take the place of the first screen before the next press. */
export const wasCleared = (text: string): void => {
  place().cleared = { text, at: performance.now() };
};
/** What the first Ctrl+C took out of the box, when the program ends right behind it. */
export const clearedJustNow = (): string => {
  const { cleared } = place();
  return cleared !== undefined && performance.now() - cleared.at < SAME_LEAVING_MS
    ? cleared.text
    : "";
};

/** So long the words of the last start stand in the box before an Enter sends them: a key that is held down has repeated by then, also where that begins late. */
const STAND_MS = 2_000;
/** And so long no other Enter came before it. */
const LONE_ENTER_MS = 1_000;
/** Words of the last start, and how long they stand in the box, in time in which the program read the keys. */
export interface KeptInBox {
  readonly text: string;
  readonly stands: ReadingClock;
}
export function keptInBox(text: string): KeptInBox {
  const stands = createReadingClock(STAND_MS);
  stands.restart();
  return { text, stands };
}
/** The box still has the words of the last start. Several Enters in one read can have put empty lines behind them. */
export const hasKeptWords = (kept: KeptInBox | undefined, draft: string): boolean =>
  kept !== undefined && draft.trim() === kept.text.trim();
/**
 * An Enter that was meant for the shell or for a question sends nothing that nobody has read yet: neither one that is still held down,
 * nor several of them. `sinceEnter`: reading time since the Enter before this one, when no other key came between.
 */
export const isTooEarly = (
  kept: KeptInBox | undefined,
  draft: string,
  sinceEnter: number | undefined,
): boolean =>
  kept !== undefined &&
  hasKeptWords(kept, draft) &&
  (kept.stands.elapsed() < STAND_MS || (sinceEnter ?? LONE_ENTER_MS) < LONE_ENTER_MS);

/** One for the program: the first screen and the chat behind it are loaded in portions of their own. */
const PLACE = Symbol.for("omega.chat.unsent-words");
const place = (): Place => {
  const all = globalThis as { [PLACE]?: Place };
  return (all[PLACE] ??= {});
};

/** Who has the message box now says what stands in it, and what waits. */
export function wordsAreIn(read: () => UnsentWords | undefined): void {
  const here = place();
  here.read = read;
  here.hasLeft = false;
}

/** From now on it is known what a key looks like (`kept-words.ts`). */
export function knowKeys(short: (text: string) => string | undefined): void {
  place().short = short;
}

/** The chat is one of this person (`--user`). The first screen has no such chat. */
export function wordsBelongTo(person: string | undefined): void {
  place().person = person;
}

/** Forgets all of it, for tests. */
export function forgetUnsentWords(): void {
  Reflect.deleteProperty(globalThis, PLACE);
}

/** Names in the environment that can say so of a password. More is suspected here than is one. */
const SAYS_SECRET = /secret|pass|token|key|credential|authorization|cookie/iu;
const SHORTEST_SECRET = 8;
const isFromEnvironment = (text: string): boolean =>
  Object.entries(process.env).some(
    ([name, value]) =>
      value !== undefined &&
      value.length >= SHORTEST_SECRET &&
      text.includes(value) &&
      regExpTest(SAYS_SECRET, name),
  );
/** Longer than a word, and with a digit in it. A slash and a dot end such a piece, so an ordinary path has none. */
const PIECE = /[A-Za-z0-9_+=~-]{16,}/gu;
/** A value in base64 can have slashes. It is longer than most paths, and has small and capital letters and a digit. */
const VALUE = /[A-Za-z0-9+/]{40,}/gu;
const hasLongRun = (text: string): boolean =>
  regExpMatchAll(text, PIECE).some(({ 0: piece }) => regExpTest(/\d/u, piece)) ||
  regExpMatchAll(text, VALUE).some(({ 0: value }) =>
    [/\d/u, /[a-z]/u, /[A-Z]/u].every((kind) => regExpTest(kind, value)),
  );
/** A password has no look of its own: what stands before it says so, or that it is an address with somebody's name. */
const SAID_BEFORE =
  /pass(?:wor[dt]|wd|phrase|code)|pwd|secret|token|credential|bearer|api[-_ ]?key|(?:^|\s)-{1,2}(?:p|u)|:[^\s:@/]+@/iu;
/** What the message box draws hidden (`hidden-keys.ts`), a whole key file, what the environment holds, and whatever looks like one from afar. */
const couldHoldKey = (text: string): boolean =>
  keysHidden(text) !== undefined ||
  text.includes("-----BEGIN ") ||
  isFromEnvironment(text) ||
  hasLongRun(text) ||
  regExpTest(SAID_BEFORE, text);

function unsent(withUnanswered = false): UnsentWords | undefined {
  try {
    const words = place().read?.();
    const all = [withUnanswered ? words?.unanswered : undefined, ...(words?.texts ?? [])];
    const texts = all.map((text) => (text ?? "").trim()).filter((text) => text !== "");
    return words === undefined || texts.length === 0 ? undefined : { ...words, texts };
  } catch {
    return undefined; // the end of the program goes on
  }
}

/** Something waits, and it is not known yet whether a key is in it. Most of them have a look that only the chat's code knows. */
export const waitsForKeys = (): boolean =>
  place().short === undefined && place().hasLeft !== true && unsent() !== undefined;

const MOST_BYTES = 1_048_576;
/** Nobody looks for these files: what no start has taken by then goes, at any other start. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1_000;
const START = "unsent";
const NOBODY = "nobody";

/** `unsent.<folder>.<person>.`: the words of one person in one folder. Digests, so no name becomes a part of a path. */
function startOfName(folder: string, person?: string): string {
  let real = path.resolve(folder);
  try {
    real = realpathSync(real);
  } catch {
    // the name as it was given
  }
  const whose = person === undefined ? NOBODY : digestOf(`person:${person}`).slice(0, 16);
  return `${START}.${digestOf(`folder:${real}`)}.${whose}.`;
}

/** The files here, the oldest first. Their names hold the time. */
function filesOf(
  env: NodeJS.ProcessEnv,
): readonly { readonly name: string; readonly at: number }[] {
  let names: readonly string[];
  try {
    names = readdirSync(draftsFolder(env));
  } catch {
    return []; // there is none yet
  }
  return names
    .filter((name) => name.startsWith(`${START}.`))
    .map((name) => ({ name, at: Number(name.split(".")[3]) }))
    .sort((one, other) => one.at - other.at || (one.name < other.name ? -1 : 1));
}

/** The files with the words that wait for a start in `folder`: of these people (undefined: a chat without `--user`), or of everybody. */
export function unsentWordsFiles(
  folder: string,
  env: NodeJS.ProcessEnv = process.env,
  people?: readonly (string | undefined)[],
): readonly string[] {
  const starts = people?.map((one) => startOfName(folder, one)) ?? [
    startOfName(folder).slice(0, -`${NOBODY}.`.length),
  ];
  return filesOf(env)
    .filter(({ name }) => name.endsWith(".json") && starts.some((start) => name.startsWith(start)))
    .map(({ name }) => path.join(draftsFolder(env), name));
}

function readKept(file: string): readonly string[] {
  try {
    const { texts } = JSON.parse(readFileSync(file, "utf8")) as { readonly texts?: unknown };
    return Array.isArray(texts) ? texts.filter((text) => typeof text === "string") : [];
  } catch {
    return [];
  }
}

/** One file for each leaving: two windows can end in the same moment. */
function keep(folder: string, texts: readonly string[], env: NodeJS.ProcessEnv): boolean {
  const name = `${startOfName(folder, place().person)}${Date.now()}.${randomUUID().slice(0, 8)}`;
  const unfinished = path.join(draftsFolder(env), `${name}.tmp`);
  try {
    const body = JSON.stringify({ texts });
    if (Buffer.byteLength(body, "utf8") > MOST_BYTES) return false;
    ensurePrivateOmegaDir(draftsFolder(env));
    writeFileSync(unfinished, `${body}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(unfinished, path.join(draftsFolder(env), `${name}.json`));
    return true;
  } catch {
    remove(unfinished);
    return false;
  }
}

function remove(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // it has a name that nobody reads, or the next start tries again
  }
}

/** The words that wait for a start in `folder`, for its message box. They are gone from the disk then: no second window gets them. */
export function takeUnsentWords(
  folder: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const start = startOfName(folder, place().person);
  const texts = new Set<string>();
  for (const { name, at } of filesOf(env)) {
    const file = path.join(draftsFolder(env), name);
    if (!(at > Date.now() - KEPT_MS)) {
      remove(file);
      continue;
    }
    if (!name.startsWith(start) || !name.endsWith(".json")) continue;
    const mine = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      renameSync(file, mine);
    } catch {
      continue; // another window has it
    }
    for (const text of readKept(mine)) texts.add(text);
    remove(mine);
  }
  return texts.size === 0 ? undefined : [...texts].join("\n");
}

/** So much of a message stands in the shell. */
const SHOWN = 100;
const MOST_SHOWN = 5;
function row(text: string): string {
  const [first = "", ...more] = text.split("\n");
  const plain = plainNameText(first.trim());
  const isCut = more.some((line) => line.trim() !== "") || plain.length > SHOWN;
  return `  ${plain.slice(0, SHOWN).trimEnd()}${isCut ? "…" : ""}\n`;
}

const count = (number: number): string =>
  number === 1 ? "1 message was not sent." : `${number} messages were not sent.`;

function said(texts: readonly string[], where: string, what = count(texts.length)): string {
  if (texts.length === 0) return "";
  const rest = texts.length - MOST_SHOWN;
  return `${what} ${where}\n${texts.slice(0, MOST_SHOWN).map(row).join("")}${rest > 0 ? `  and ${rest} more\n` : ""}`;
}

/**
 * The chat ends: keeps what was not sent, once, and returns what the shell says about it. The caller writes it when the terminal is the
 * shell's again. `isCrash`: the chat could save nothing.
 */
export function leaveUnsentWords(
  env: NodeJS.ProcessEnv = process.env,
  { isCrash = false }: { readonly isCrash?: boolean } = {},
): string {
  const here = place();
  if (here.hasLeft === true) return "";
  const words = unsent(isCrash);
  if (words === undefined) return "";
  const { folder, texts, toChat, onKept } = words;
  here.hasLeft = true;
  const { short } = here;
  const inShort = (some: readonly string[]): readonly string[] =>
    some.flatMap((text) => {
      const kept = short === undefined ? (couldHoldKey(text) ? undefined : text) : short(text);
      return kept === undefined ? [] : [kept];
    });
  const known = inShort(texts);
  const unclear = texts.length - known.length;
  const it = known.length === 1 ? "It stands" : "They stand";
  let kept: string;
  if (toChat !== undefined && !isCrash) {
    toChat.keep(inShort(toChat.texts.filter((text) => text.trim() !== "")).join("\n"));
    kept = said(known, `The chat keeps ${known.length === 1 ? "it" : "them"}.`);
  } else if (known.length > 0 && keep(folder, known, env)) {
    onKept?.();
    const where = `${it} in the message box when you start here again.`;
    kept = isCrash
      ? said(
          known,
          where,
          known.length === 1 ? "1 message is kept." : `${known.length} messages are kept.`,
        )
      : said(known, where);
  } else kept = said(known, "Omega could not keep it.");
  return `${kept}${unclear === 0 ? "" : `${count(unclear)} A key could be in ${unclear === 1 ? "it, so it is" : "them, so they are"} not kept.\n`}`;
}
