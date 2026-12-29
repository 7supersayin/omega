/**
 * Whose word a record of a memory file is for the chats that read it. What a command of Omega saves while it runs inside Omega, started by a model or by a
 * script or a test of the project, gets a mark ({@link PUT_BY_A_TOOL}), whichever command and whichever file it is, and no chat uses it. What a person
 * types is theirs: in a terminal, and as `!omega memory …` in a chat, which takes the mark off itself (typed-memory-line.ts). Where Omega cannot tell who
 * started a command, as on Windows, what it saves in the memory of a folder is marked too, and only the chats that read that file beside their own leave it out.
 *
 * The mark goes in with the write itself (openMemoryFile), so nothing stands in the file without it. A record that was there before keeps its own state as
 * long as it says the same for the same people. What a person has said is theirs in every copy, whichever came first: when Omega tidies the memory it keeps
 * one of two records that say the same.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import type { FileMemoryStore, MemoryBlock, MemoryRecord } from "@omega/core";
import { isQuarantinedMemoryRecord } from "@omega/memory";
import { insideOmega, isTheirHook } from "../connect/inside-omega.js";
import { ownField, regExpTest } from "../own-fields.js";
import {
  markOf,
  PUT_BY_A_TOOL,
  WHO_UNKNOWN,
  WITHOUT_OMEGA,
  withoutMark,
} from "./chat-user-memory.js";
import { canTellWhoStarted } from "./tool-call-ancestry.js";

/** Set for `omega memory …` that a person typed in a chat, with `!` in front, to a number for this one line. It says which line saved something, not who. */
export const TYPED_IN_CHAT = "OMEGA_TYPED_IN_CHAT";

/** Said behind a command that saved something which chats do not use. */
export const NOT_FOR_CHATS =
  "Chats do not use these facts, because they were brought in from inside Omega. Run the same command in a terminal of your own, and they do.";
const NOT_YOURS =
  "Chats do not use these facts, because Omega cannot tell that the memory in this folder is yours. /remember saves one for them.";
const CANNOT_TELL =
  "Chats do not use these facts, because Omega cannot tell who saved them. Type the same command in a chat, with ! in front, and they do.";
export function notForChats(env: NodeJS.ProcessEnv = process.env): string {
  if (!canTellWhoStarted()) return CANNOT_TELL;
  if (savesInsideOmega(env)) return NOT_FOR_CHATS;
  return isTheirHook(env) === undefined ? CANNOT_TELL : NOT_YOURS;
}

/** Whether what this command saves is no word of a person. */
export const savesInsideOmega = (env: NodeJS.ProcessEnv = process.env): boolean =>
  insideOmega({ env }) || isTheirHook(env) === false;

type Mark = true | string;
/** The mark of what the line with this number saves. */
export const markOfLine = (number: string): string =>
  `line-${createHash("sha256").update(number).digest("hex")}`;

/** The mark for what this command saves in `file`; undefined when it is a person's. */
export function markOfCommand(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly is: Mark; readonly isTyped?: true } | undefined {
  const name = path.basename(file);
  if (!savesInsideOmega(env)) {
    const canTell = canTellWhoStarted() && isTheirHook(env) !== undefined;
    return canTell || !isReadByChats(file) || name !== "memory.json"
      ? undefined
      : { is: WHO_UNKNOWN };
  }
  const number = ownField(env, TYPED_IN_CHAT) ?? "";
  // The chat looks in the folder where the line ran.
  const isHere = path.dirname(path.resolve(file)) === path.join(process.cwd(), ".omega");
  return regExpTest(/^[0-9a-f]{64}$/u, number) && isReadByChats(file) && isHere
    ? { is: markOfLine(number), isTyped: true }
    : { is: true };
}

type Kept = MemoryRecord | MemoryBlock;
/** What a file holds, as the store has it while it writes. */
export interface Draft {
  readonly records: Map<string, MemoryRecord>;
  readonly blocks: Map<string, MemoryBlock>;
}

const fieldOf = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? ownField(value, key) : undefined;

/** The tag that `omega memory rest-cycle` gives to a record it looked at again. */
const LOOKED_AT_AGAIN = "replayed";

/**
 * What a record says, to whom, and as whose word. How much it matters, its times, and what Omega notes about it when it tidies the memory (its kind, and
 * that it was looked at again) are no part of that.
 */
function saying(one: Kept): string {
  const names = ["content", "scope", "label", "namespace", "ownerId", "orgId"] as const;
  const places = ["workspaceId", "agentId", "agentIds", "sessionId"] as const;
  const metadata = fieldOf(one, "metadata");
  return JSON.stringify([
    ...[...names, ...places].map((name) => fieldOf(one, name) ?? null),
    fieldOf(fieldOf(metadata, "provenance"), "source") ?? null,
    fieldOf(metadata, "expiresAt") ?? null,
    isQuarantinedMemoryRecord(one as unknown as MemoryRecord),
  ]);
}

export function withMark<T extends Kept>(one: T, mark: unknown): T {
  if (markOf(one) === mark) return one;
  const others = Object.entries(ownField(one, "metadata") ?? {}).filter(
    ([name]) => name !== PUT_BY_A_TOOL,
  );
  const metadata = Object.fromEntries(
    mark === undefined ? others : [...others, [PUT_BY_A_TOOL, mark]],
  );
  return { ...one, metadata };
}

/** Whether `one` says nothing that `stood` did not say: the same words to the same people, and no tag more. */
function isSaidBy(stood: Kept, one: Kept): boolean {
  const [had, has] = [fieldOf(stood, "tags"), fieldOf(one, "tags")];
  const hasNoMore = (Array.isArray(has) ? has : []).every(
    (tag) => tag === LOOKED_AT_AGAIN || (Array.isArray(had) && had.includes(tag)),
  );
  return hasNoMore && saying(stood) === saying(one);
}

/** What chats use of `stood`, to ask whether a record says the same. */
function usedIn<T extends Kept>(stood: Iterable<T>): (one: T) => boolean {
  let used: Map<string, T[]> | undefined;
  return (one) => {
    if (used === undefined) {
      used = new Map();
      for (const each of stood)
        if (markOf(each) === undefined)
          used.set(saying(each), [...(used.get(saying(each)) ?? []), each]);
    }
    return (used.get(saying(one)) ?? []).some((each) => isSaidBy(each, one));
  };
}

/** Whether a fact that somebody saved with `omega memory put`, or brought in, is for all who work in the folder. */
const isForTheFolder = (one: Kept): boolean =>
  fieldOf(one, "scope") === "workspace" &&
  fieldOf(fieldOf(fieldOf(one, "metadata"), "provenance"), "source") === "user";

/** The words in what Omega notes about a record. When it makes one out of others, their ids are among them. */
const notedIn = (one: Kept): readonly string[] =>
  JSON.stringify(fieldOf(one, "metadata") ?? null).match(/[\w.:-]+/gu) ?? [];

/**
 * Those of `now` that are the person's own, in a write that is theirs, where `before` stood in the file and `counts` says which of that is theirs. Not what
 * Omega made out of facts that do not count. `isBrought`: the command brings facts in, and does not only tidy what is there.
 */
export function savedByThePerson(
  now: Iterable<MemoryRecord>,
  before: ReadonlyMap<string, MemoryRecord>,
  counts: (record: MemoryRecord) => boolean,
  isBrought: boolean,
): readonly MemoryRecord[] {
  let others: ReadonlySet<string> | undefined;
  const isMadeOfOthers = (names: readonly string[]): boolean => {
    others ??= new Set([...before.values()].filter((one) => !counts(one)).map(({ id }) => id));
    return names.some((name) => others!.has(name));
  };
  return [...now].filter((one) => {
    const stood = before.get(one.id);
    if (stood === one || markOf(one) !== undefined) return false;
    if (stood !== undefined) return counts(stood);
    const names = notedIn(one);
    return !isMadeOfOthers(names) && (isBrought || names.some((name) => before.has(name)));
  });
}

function markIn<T extends Kept>(
  now: Map<string, T>,
  before: ReadonlyMap<string, T>,
  mine: MarkOfCommand,
): number {
  const isUsed = usedIn(before.values());
  const unused = new Set(
    [...before].flatMap(([id, one]) => (markOf(one) === undefined ? [] : [id])),
  );
  /** Whether Omega made it out of a record that has a mark, when it tidied the memory. */
  const isMadeOfUnused = (one: T): boolean =>
    unused.size > 0 && notedIn(one).some((id) => id !== fieldOf(one, "id") && unused.has(id));
  const markFor = (one: T, stood: T | undefined): unknown => {
    const has = markOf(one);
    if (mine.isTyped === true) {
      if (has !== undefined && has !== mine.is) return has;
      return isUsed(one) ? undefined : isMadeOfUnused(one) ? true : mine.is;
    }
    if (stood !== undefined && isSaidBy(stood, one)) return markOf(stood);
    if (isUsed(one)) return undefined;
    return mine.is === WHO_UNKNOWN ? (has ?? mine.is) : mine.is;
  };
  let marked = 0;
  for (const [id, one] of now) {
    const stood = before.get(id);
    if (stood === one) continue;
    const mark = markFor(one, stood);
    const isNew = stood === undefined || !isSaidBy(stood, one);
    const isOfUse = mine.isTyped === true || (mark === WHO_UNKNOWN && !isForTheFolder(one));
    if (mark !== undefined && isNew && !isOfUse) marked += 1;
    now.set(id, withMark(one, mark));
  }
  return marked;
}

type MarkOfCommand = NonNullable<ReturnType<typeof markOfCommand>>;
/**
 * Runs one write of a command on `draft`, and says how much no chat uses of what it brought. Who started the command is asked only when it brought
 * something: on some systems another program has to say it.
 */
export function writeOfCommand(
  draft: Draft,
  ask: () => MarkOfCommand | undefined,
  write: () => void,
): number {
  const [records, blocks] = [new Map(draft.records), new Map(draft.blocks)];
  write();
  const isNew = (now: ReadonlyMap<string, Kept>, before: ReadonlyMap<string, Kept>): boolean =>
    [...now].some(([id, one]) => before.get(id) !== one);
  if (!isNew(draft.records, records) && !isNew(draft.blocks, blocks)) return 0;
  const mark = ask();
  if (mark !== undefined)
    return markIn(draft.records, records, mark) + markIn(draft.blocks, blocks, mark);
  claimForThePerson(draft, records);
  return 0;
}

/** `saved`, which a person put with the words of `given`: where they stood already and no chat used them, they are theirs now, or this line's. */
export async function saidByThePerson(
  store: Pick<FileMemoryStore, "update">,
  given: object,
  saved: MemoryRecord,
  ask: () => MarkOfCommand | undefined,
): Promise<MemoryRecord> {
  const has = markOf(saved);
  if (has === undefined) return saved;
  const mark = ask();
  if (mark === undefined ? markOf(given) !== undefined : mark.isTyped !== true || has === mark.is)
    return saved;
  const { metadata } = withMark(withoutMark(saved), mark?.is);
  return (await store.update(saved.id, { metadata: metadata! })) ?? saved;
}

/** What a person just wrote is theirs, also where the same words stood already and no chat used them. */
export function claimForThePerson(draft: Draft, before: ReadonlyMap<string, MemoryRecord>): void {
  const marked = [...draft.records].filter(([, one]) => markOf(one) !== undefined);
  if (marked.length === 0) return;
  const said = [...draft.records].filter(
    ([id, one]) => before.get(id) !== one && markOf(one) === undefined,
  );
  const words = new Set(said.map(([, one]) => saying(one)));
  for (const [id, one] of marked)
    if (words.has(saying(one))) draft.records.set(id, withMark(one, undefined));
}

/** A memory file in clear text, of which Omega cannot tell who wrote it: the same with this mark on all it holds, and how many facts chats leave out. */
export function writtenBySomebody(
  raw: string,
  mark: typeof WITHOUT_OMEGA | typeof WHO_UNKNOWN,
): {
  readonly text: string;
  readonly facts: number;
} {
  const file = JSON.parse(raw) as { readonly records?: unknown; readonly blocks?: unknown };
  const marked = (kept: unknown): unknown =>
    Array.isArray(kept) ? kept.map((one: Kept) => withMark(one, markOf(one) ?? mark)) : kept;
  const text = JSON.stringify({
    ...file,
    records: marked(file.records),
    blocks: marked(file.blocks),
  });
  const records = Array.isArray(file.records) ? (file.records as readonly Kept[]) : [];
  const facts = mark === WHO_UNKNOWN ? records.filter(isForTheFolder) : records;
  return { text, facts: facts.length };
}

/** Whether `filePath` is the memory of a folder, or that of its chats: only there somebody can expect that chats use what is saved. */
export const isReadByChats = (filePath: string): boolean =>
  path.basename(path.dirname(filePath)) === ".omega" &&
  ["memory.json", "chat-memory.json"].includes(path.basename(filePath));
