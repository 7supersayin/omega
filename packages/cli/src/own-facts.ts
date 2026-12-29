/**
 * Which facts in a folder's `.omega/memory.json` this person saved themselves, where the memory is not surely theirs: somebody else's Omega made it, or a
 * command of a model did, before they saved anything there. Its key can be known to others, so it says nothing. The facts are noted here instead, in the
 * Omega home, and the chats use these from such a memory and nothing else (chat/put-facts.ts). The memory file stays as it is.
 *
 * The list has a key of its own in its first line and then two keyed hashes for each fact, of its id and of what it says: no words of it. A fact that is
 * erased goes out of the list too. Without the list, or with one that cannot be read, no fact counts; it is never an error. A moved folder keeps its
 * facts, for no path is part of them; another Omega home does not know them.
 */
import { createHmac, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { FileMemoryStore, MemoryRecord } from "@omega/core";
import { withFileLock } from "./chat/directory-trust-lock.js";
import { connectBaseHomeDir } from "./connect/store.js";
import { noteFirstStart } from "./first-start.js";
import { ownField, regExpTest } from "./own-fields.js";
import { replaceFileSync } from "./replace-file.js";

const OWN_FACTS_FILE = "memory-facts";
/** With so many facts in the list (under a megabyte) no more are taken in, and what saves one says that chats do not use it. */
const MOST_FACTS = 10_000;

interface FactList {
  readonly key: string;
  /** The hash of what a fact says, by the hash of its id. */
  readonly facts: Map<string, string>;
}

const listPath = (env: NodeJS.ProcessEnv): string =>
  path.join(connectBaseHomeDir(env), OWN_FACTS_FILE);

/** Changes with every write of the list; empty while there is none. */
export function stateOfOwnFacts(env: NodeJS.ProcessEnv): string {
  try {
    const { ino, size, mtimeNs } = statSync(listPath(env), { bigint: true });
    return `${ino} ${size} ${mtimeNs}`;
  } catch {
    return "";
  }
}

/** Throws for a file that is no such list: it stays as it is. */
function parse(text: string): FactList {
  const [first = "", ...lines] = text.split("\n");
  if (!regExpTest(/^key [0-9a-f]{64}$/u, first)) throw new Error("no list of facts");
  const facts = lines
    .filter((line) => regExpTest(/^[0-9a-f]{32} [0-9a-f]{32}$/u, line))
    .map((line) => [line.slice(0, 32), line.slice(33)] as const);
  return { key: first.slice(4), facts: new Map(facts) };
}

let lastRead: { readonly of: string; readonly list: FactList | undefined } | undefined;
function readList(env: NodeJS.ProcessEnv): FactList | undefined {
  const of = `${listPath(env)}\0${stateOfOwnFacts(env)}`;
  if (lastRead?.of === of) return lastRead.list;
  let list: FactList | undefined;
  try {
    list = parse(readFileSync(listPath(env), "utf8"));
  } catch {
    // None, or none that can be read.
  }
  lastRead = { of, list };
  return list;
}

const fieldOf = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? ownField(value, key) : undefined;

/** Everything of a fact that decides what a chat reads, and which of the person's other facts it replaces. Not what changes when Omega tidies the memory. */
function wordsOf(record: MemoryRecord): string {
  const places = ["scope", "workspaceId", "ownerId", "orgId", "agentId", "sessionId"] as const;
  const metadata = fieldOf(record, "metadata");
  return JSON.stringify([
    record.id,
    record.content,
    record.createdAt,
    ...places.map((name) => ownField(record, name) ?? null),
    fieldOf(fieldOf(metadata, "provenance"), "source") ?? null,
    fieldOf(metadata, "expiresAt") ?? null,
    fieldOf(metadata, "supersedes") ?? null,
  ]);
}

const hash = (key: string, what: string, text: string): string =>
  createHmac("sha256", Buffer.from(key, "hex"))
    .update(`${what} of a saved fact\0${text}`)
    .digest("hex")
    .slice(0, 32);

/** Whether this person saved exactly this fact themselves. */
export function isOwnFact(record: MemoryRecord, env: NodeJS.ProcessEnv): boolean {
  const list = readList(env);
  if (list === undefined || list.facts.size === 0) return false;
  return (
    list.facts.get(hash(list.key, "id", record.id)) === hash(list.key, "fact", wordsOf(record))
  );
}

/** Changes the list under its lock. False when it could not be changed. */
function change(env: NodeJS.ProcessEnv, by: (list: FactList) => void): boolean {
  const file = listPath(env);
  try {
    const isNew = !existsSync(file);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    withFileLock(`${file}.lock`, () => {
      const list = existsSync(file)
        ? parse(readFileSync(file, "utf8"))
        : { key: randomBytes(32).toString("hex"), facts: new Map<string, string>() };
      by(list);
      if (list.facts.size === 0) {
        rmSync(file, { force: true });
        return;
      }
      const temporary = `${file}.tmp-${process.pid.toString(36)}`;
      const lines = [...list.facts].map(([id, fact]) => `${id} ${fact}`);
      writeFileSync(temporary, `${[`key ${list.key}`, ...lines].join("\n")}\n`, { mode: 0o600 });
      chmodSync(temporary, 0o600);
      replaceFileSync(temporary, file);
    });
    if (isNew) noteFirstStart(env); // this may be what made the home
    return true;
  } catch {
    return false; // then they do not count
  }
}

/** Notes that this person saved these facts. How many of them could not be noted. */
export function noteOwnFacts(records: readonly MemoryRecord[], env: NodeJS.ProcessEnv): number {
  if (records.length === 0) return 0;
  let left = 0;
  const isDone = change(env, ({ key, facts }) => {
    for (const record of records) {
      const id = hash(key, "id", record.id);
      if (facts.size < MOST_FACTS || facts.has(id))
        facts.set(id, hash(key, "fact", wordsOf(record)));
      else left += 1;
    }
  });
  return isDone ? left : records.length;
}

/** Takes the facts with these ids out of the list: they are erased. */
function dropOwnFacts(ids: readonly string[], env: NodeJS.ProcessEnv): void {
  const list = ids.length === 0 ? undefined : readList(env);
  if (list === undefined || !ids.some((id) => list.facts.has(hash(list.key, "id", id)))) return;
  change(env, ({ key, facts }) => {
    for (const id of ids) facts.delete(hash(key, "id", id));
  });
}

type Flush = (write: () => void, ...more: unknown[]) => Promise<unknown>;

/** `flush` of `store`, with which a fact goes out of the list when it goes out of the file. */
export function erasingOwnFacts(
  store: FileMemoryStore,
  flush: Flush,
  env: NodeJS.ProcessEnv,
): Flush {
  return async (write, ...more) => {
    const draft = store as unknown as { readonly records: ReadonlyMap<string, unknown> };
    let gone: readonly string[] = [];
    const writing = (): void => {
      const before = [...draft.records.keys()];
      write();
      gone = before.filter((id) => !draft.records.has(id));
    };
    const done = await flush.call(store, writing, ...more);
    dropOwnFacts(gone, env);
    return done;
  };
}

/** `store` with that. */
export function withOwnFactsErased<S extends FileMemoryStore>(store: S, env: NodeJS.ProcessEnv): S {
  const value = erasingOwnFacts(store, Reflect.get(store, "flush") as Flush, env);
  return Object.defineProperty(store, "flush", { configurable: true, value });
}
