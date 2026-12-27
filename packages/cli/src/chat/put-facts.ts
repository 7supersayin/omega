/**
 * The facts that a person saved with `omega memory put`, for the chats of the same folder. That command has a file of its own, `.omega/memory.json`,
 * which other commands and programs read too. So each fact stays there, once, and a chat reads it beside its own file: it is a fact like those of
 * `/remember`, by the same rules. What a `/forget` takes goes out of the file that holds it, and an undo puts it back there.
 *
 * Nothing else is written to that file, and it is not made when it is not there. One that came with somebody else's project is not read before the
 * folder is trusted, just as the chat's own.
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
import { supersededMemoryIds } from "@omega/memory/machinery";
import { knownSecretValues } from "../connect/known-secret-values.js";
import { ownField } from "../own-fields.js";
import { memoryFileHold, ProjectMemoryFile, ReadOnlyMemoryFile } from "../project-memory-store.js";
import { CHAT_AGENT_ID } from "./agent-runtime.js";
import { noteFactsBeside, type FactsBeside } from "./chat-user-memory.js";
import { isFixedMember } from "./fixed-member.js";
import { asRemembered, folderMemoryFile, isPutFact } from "./put-fact.js";
import { hasFlag } from "./utils.js";

/** Word for word the tag of a fact of `/remember` (memory-operator.ts, which reads this file). */
const FACT_TAG = "user-fact";
/** How many rows a search gives when the query does not say (`@omega/memory`). */
const ROWS = 8;

/** The folder a chat works in, and the name its facts have there. */
export interface PutFactsPlace {
  readonly workspaceRoot: string;
  readonly project: string;
  readonly env: NodeJS.ProcessEnv;
}

function open(file: string, env: NodeJS.ProcessEnv): ProjectMemoryFile | ReadOnlyMemoryFile {
  // As given: what is read is screened below, and what is written was in this file before. A look leaves no trace beside it.
  const options = { writeGate: false, readLog: false } as const;
  const hold = memoryFileHold(file, env);
  return hold === undefined || hold === "came-with-project" || hold === "folder-not-trusted"
    ? new ProjectMemoryFile(file, env, options)
    : new ReadOnlyMemoryFile(file, options);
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
  /** The facts as they were read last, and of which state of the file and with which known keys: a message asks for them several times. */
  let last:
    | {
        readonly of: string;
        readonly keys: readonly string[];
        readonly facts: readonly MemoryRecord[];
      }
    | undefined;
  return {
    all: async () => {
      const of = stateOf(path);
      if (of === undefined) return [];
      const keys = await knownSecretValues(env);
      const isRead =
        last?.of === of &&
        last.keys.length === keys.length &&
        last.keys.every((key, at) => key === keys[at]);
      if (!isRead) {
        const listed = await file()
          .list("workspace")
          .catch(() => undefined);
        if (listed === undefined) return []; // for now: a folder can be trusted while the chat is open
        const facts = listed
          .filter((record) => isPutFact(record, project))
          .flatMap((record) => {
            const fact = asRemembered(record, keys);
            if (fact === undefined) return [];
            seen.set(record.id, record);
            return [
              { ...fact, agentId: CHAT_AGENT_ID, tags: [...new Set([...fact.tags, FACT_TAG])] },
            ];
          });
        last = { of, keys: [...keys], facts };
      }
      return last!.facts.map((fact) => ({ ...fact }));
    },
    has: (id) => seen.has(id),
    file,
    putBack: (id) => {
      const record = seen.get(id);
      if (record === undefined) return undefined;
      return file().put(without(record, ["id", "createdAt", "updatedAt"]));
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
    const wanted = new Map(
      facts
        .filter(({ id, content }) => !replaced.has(id) && !same.has(folded(content)))
        .map((fact) => [fact.id, fact] as const),
    );
    // Whom the chat asks for is no matter of this file: these facts name nobody.
    const asked = without(query, ["ownerId", "sessionId", "agentId", "orgId"]);
    const found = await beside
      .file()
      .search({ ...asked, scopes: ["workspace"] })
      .catch(() => []);
    const more = found.flatMap((hit) => {
      const record = wanted.get(hit.record.id);
      return record === undefined ? [] : [{ ...hit, record }];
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
