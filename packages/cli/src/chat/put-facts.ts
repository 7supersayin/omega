/**
 * The facts that a person saved with `omega memory put`, for the chats of the same folder. That command has a file of its own, `.omega/memory.json`,
 * which other commands and programs read too. So each fact stays there, once, and a chat reads it beside its own file: it is a fact like those of
 * `/remember`, by the same rules. What a `/forget` takes goes out of the file that holds it, and an undo puts it back there.
 *
 * Nothing else is written to that file, and it is not made when it is not there. Of one that somebody else's Omega may have made chats use only what
 * the person saved there themselves (own-facts.ts), also where the folder is trusted: no question about the folder names it. There /memory shows the rest.
 */
import { statSync } from "node:fs";
import type {
  MemoryListOptions,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemorySearchResult,
  MemoryStore,
} from "@omega/core";
import { memoryRecordTtlExpired } from "@omega/core";
import { supersededMemoryIds } from "@omega/memory/machinery";
import { knownSecretValues } from "../connect/known-secret-values.js";
import { ownField } from "../own-fields.js";
import { isOwnFact, noteOwnFacts, stateOfOwnFacts, withOwnFactsErased } from "../own-facts.js";
import { ProjectMemoryFile } from "../project-memory-store.js";
import { needsPlaintextMemoryMigration } from "../user-data-migration.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import {
  chatUserMayUse,
  noteFactsBeside,
  type FactsBeside,
  asReadBeside,
  markOf,
} from "./chat-user-memory.js";
import { isFixedMember } from "./fixed-member.js";
import { asRemembered, folderMemoryFile, isOwnFolderMemory, isPutFact } from "./put-fact.js";
import { hasFlag } from "./utils.js";

/** Word for word the tag of a fact of `/remember` (memory-operator.ts, which reads this file). */
const FACT_TAG = "user-fact";
/** How many rows a search gives when the query does not say (`@omega/memory`). */
const ROWS = 8;
/** Another process notes the key of a new memory a moment after it made the file. */
const ASKED_AGAIN_MS = 2_000;

/**
 * A fact that the person saved in somebody else's memory. Others can write into that file, so each field is one that is noted (own-facts.ts) or is made
 * here: also the time of the last change goes to the model, as text.
 */
function onlyItsWords(record: MemoryRecord): MemoryRecord {
  const { id, content, scope, createdAt } = record;
  const workspaceId = ownField(record, "workspaceId");
  const metadata = ownField(record, "metadata") ?? {};
  const [expiresAt, supersedes] = [
    ownField(metadata, "expiresAt"),
    ownField(metadata, "supersedes"),
  ];
  const given: unknown = ownField(record, "importance");
  const importance = typeof given === "number" && given >= 0 && given <= 1 ? given : 0.5;
  return {
    ...{ id, content, scope, importance, createdAt, updatedAt: createdAt, tags: [] },
    ...(workspaceId === undefined ? {} : { workspaceId }),
    metadata: {
      provenance: { protocol: "omega-memory-provenance/v0", source: "user" },
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(supersedes === undefined ? {} : { supersedes }),
    },
  };
}

/** The folder a chat works in, and the name its facts have there. */
export interface PutFactsPlace {
  readonly workspaceRoot: string;
  readonly project: string;
  readonly env: NodeJS.ProcessEnv;
}

function open(file: string, env: NodeJS.ProcessEnv): ProjectMemoryFile {
  // As given: what is read is screened below, and what is written was in this file before. A look leaves no trace beside it.
  return withOwnFactsErased(
    new ProjectMemoryFile(file, env, { writeGate: false, readLog: false }),
    env,
  );
}

/** `from` without these of its fields. */
const without = <T extends object, K extends keyof T>(from: T, names: readonly K[]): Omit<T, K> =>
  Object.fromEntries(
    Object.entries(from).filter(([name]) => !(names as readonly string[]).includes(name)),
  ) as Omit<T, K>;

/** Changes with every write: the file is written anew and takes the place of the old one. Undefined when there is none, or none that can be looked at. */
function stateOf(file: string): string | undefined {
  try {
    const { ino, size, mtimeNs } = statSync(file, { bigint: true });
    return `${ino} ${size} ${mtimeNs}`;
  } catch {
    return undefined;
  }
}

function putFactsOf({ workspaceRoot, project, env }: PutFactsPlace): FactsBeside {
  const path = folderMemoryFile(workspaceRoot);
  let opened: ReturnType<typeof open> | undefined;
  const file = (): ReturnType<typeof open> => (opened ??= open(path, env));
  /** Every fact that was here since the chat was opened, as it stands in the file. */
  const seen = new Map<string, MemoryRecord>();
  /** Those of them that count because the person saved them in a memory that is not surely theirs. */
  const theirs = new Set<string>();
  /** The facts as they were read last, and of which state of the file and with which known keys: a message asks for them several times. */
  let last:
    | {
        readonly of: string;
        readonly isOwn: boolean;
        readonly keys: readonly string[];
        readonly facts: readonly MemoryRecord[];
        /** All that the file has in this scope. */
        readonly records: number;
      }
    | undefined;
  /** Whether this state of the file is surely the person's. Git is asked for it, so not at every look. */
  let whose: { readonly of: string; readonly at: number; readonly isOwn: boolean } | undefined;
  return {
    all: async () => {
      const inFile = stateOf(path);
      if (inFile === undefined) return [];
      if (whose?.of !== inFile || (!whose.isOwn && Date.now() - whose.at > ASKED_AGAIN_MS))
        whose = { of: inFile, at: Date.now(), isOwn: isOwnFolderMemory(workspaceRoot, env) };
      const { isOwn } = whose;
      const of = isOwn ? inFile : `${inFile} ${stateOfOwnFacts(env)}`;
      const keys = await knownSecretValues(env);
      const isRead =
        last?.of === of &&
        last.isOwn === isOwn &&
        last.keys.length === keys.length &&
        last.keys.every((key, at) => key === keys[at]);
      if (!isRead) {
        // One in clear text is not read: Omega seals it when a chat starts, and knows then whether it wrote it.
        const listed = needsPlaintextMemoryMigration(path, env)
          ? []
          : await file()
              .list("workspace")
              .catch(() => undefined);
        if (listed === undefined) return []; // for now: a folder can be trusted while the chat is open
        const facts = listed
          .filter((record) => isPutFact(record, project))
          .flatMap((record) => {
            const isTheirs = !isOwn && markOf(record) === undefined && isOwnFact(record, env);
            const read = isTheirs ? onlyItsWords(record) : record;
            const fact = asRemembered(asReadBeside(read, isOwn || isTheirs), keys);
            if (fact === undefined) return [];
            // Others can have put other words under the same id since.
            if (isTheirs) theirs.add(record.id);
            else theirs.delete(record.id);
            seen.set(record.id, record);
            return [
              { ...fact, agentId: CHAT_AGENT_ID, tags: [...new Set([...fact.tags, FACT_TAG])] },
            ];
          });
        last = { of, isOwn, keys: [...keys], facts, records: listed.length };
      }
      // Asked each time: the end that a fact was given can come while the chat is open.
      const now = Date.now();
      return last!.facts
        .filter((fact) => chatUserMayUse(fact, undefined))
        .filter(({ metadata }) => !memoryRecordTtlExpired(metadata, now))
        .map((fact) => ({ ...fact }));
    },
    others: () =>
      last === undefined
        ? 0
        : last.records - last.facts.filter((fact) => chatUserMayUse(fact, undefined)).length,
    has: (id) => seen.has(id),
    file,
    putBack: (id) => {
      const record = seen.get(id);
      if (record === undefined) return undefined;
      return file()
        .put(without(record, ["id", "createdAt", "updatedAt"]))
        .then((back) => {
          if (theirs.has(id)) noteOwnFacts([back], env);
          return back;
        });
    },
  };
}

/** The place of a chat that reads its folder's own memory: not one that a flag gives another file or another project, and not a bot, which does not know who writes. */
export function putFactsPlace(
  args: readonly string[],
  place: PutFactsPlace,
  isForThePerson = true,
): PutFactsPlace | undefined {
  const isElsewhere = ["--memory-store", "--session-store", "--project", "--workspace-id"].some(
    (flag) => hasFlag(args, flag),
  );
  return isForThePerson && !isElsewhere ? place : undefined;
}

const folded = (text: string): string => text.replace(/\s+/gu, " ").trim().toLowerCase();

/** `hits` with `more` between them by their score; each keeps its order. */
function together(
  hits: readonly MemorySearchResult[],
  more: readonly MemorySearchResult[],
  rows: number,
): MemorySearchResult[] {
  const all: MemorySearchResult[] = [];
  const left = [...more];
  for (const hit of hits) {
    while (left[0] !== undefined && left[0].score > hit.score) all.push(left.shift()!);
    all.push(hit);
  }
  return [...all, ...left].slice(0, Math.max(rows, hits.length));
}

/** The memory of a chat, with the facts of {@link PutFactsPlace} among its own. Without a place it is `inner` itself. */
export function withPutFacts<S extends MemoryStore>(inner: S, place: PutFactsPlace | undefined): S {
  if (place === undefined) return inner;
  const beside = putFactsOf(place);
  noteFactsBeside(inner, beside);
  const search = async (query: MemoryQuery, ...rest: unknown[]): Promise<MemorySearchResult[]> => {
    const hits = await (
      inner.search as (...given: unknown[]) => Promise<MemorySearchResult[]>
    ).call(inner, query, ...rest);
    const scopes = ownField(query, "scopes");
    if (ownField(query, "workspaceId") !== place.project || scopes?.includes("workspace") === false)
      return hits;
    const facts = await beside.all();
    if (facts.length === 0) return hits;
    // A fact that the chat corrected since is not found any more, as one of its own.
    const replaced = supersededMemoryIds([...(await inner.list("workspace")), ...facts]);
    const same = new Set(hits.map(({ record }) => folded(record.content)));
    const byId = new Map(facts.map((fact) => [fact.id, fact] as const));
    // Whom the chat asks for is no matter of this file: these facts name nobody.
    const asked = without(query, ["ownerId", "sessionId", "agentId", "orgId"]);
    const limit = (ownField(query, "limit") ?? ROWS) + beside.others();
    const found = await beside
      .file()
      .search({ ...asked, scopes: ["workspace"], limit })
      .catch(() => []);
    const more = found.flatMap((hit) => {
      const record = byId.get(hit.record.id);
      const isWanted =
        record !== undefined && !replaced.has(record.id) && !same.has(folded(record.content));
      return isWanted ? [{ ...hit, record }] : [];
    });
    return more.length === 0 ? hits : together(hits, more, ownField(query, "limit") ?? ROWS);
  };
  return new Proxy(inner, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (
        typeof value !== "function" ||
        property === "constructor" ||
        isFixedMember(target, property)
      )
        return value;
      if (property === "search") return search;
      if (property === "list") {
        return async (
          scope?: MemoryScope,
          options?: MemoryListOptions,
        ): Promise<MemoryRecord[]> => {
          const listed = await (options === undefined
            ? target.list(scope)
            : target.list(scope, options));
          const identity = options === undefined ? undefined : ownField(options, "identity");
          const project = identity === undefined ? undefined : ownField(identity, "workspaceId");
          const isAsked =
            (scope === undefined || scope === "workspace") &&
            (project === undefined || project === place.project);
          return isAsked ? [...listed, ...(await beside.all())] : listed;
        };
      }
      if (property === "delete" || property === "isDurable") {
        return (id: string, ...rest: unknown[]): unknown => {
          const store = (beside.has(id) ? beside.file() : target) as unknown as Record<
            string,
            (...given: unknown[]) => unknown
          >;
          return store[property]!(id, ...rest);
        };
      }
      return value.bind(target) as unknown;
    },
  });
}
