/**
 * A line `!omega memory …` that a person typed in a chat. The command runs inside Omega, so what it saves is marked as used by no chat, as from any other
 * command there. The chat knows who typed the line. It gives the command a number that it made for this one line, the command writes that into its mark
 * (who-saved-a-fact.ts), and when the line has ended well the chat takes the mark off what has exactly this number. What something else saves at the same
 * time has another mark or none, and a command that names a number of its own gains nothing.
 */
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { FileMemoryStore, type MemoryRecord } from "@omega/core";
import { isOwnFact, noteOwnFacts } from "../own-facts.js";
import { memoryKeyFile, noteOwnMemoryKey } from "../own-memory-keys.js";
import { foreignMemoryHold } from "../project-data-gate.js";
import { memoryFileHold, ProjectMemoryFile } from "../project-memory-store.js";
import {
  needsPlaintextMemoryMigration,
  upgradeFolderMemoryBeside,
} from "../user-data-migration.js";
import { markOf } from "./chat-user-memory.js";
import { chatsKnow, saidOfChats } from "./put-fact.js";
import {
  claimForThePerson,
  markOfLine,
  savedByThePerson,
  TYPED_IN_CHAT,
  withMark,
  type Draft,
} from "./who-saved-a-fact.js";

const NOT_TAKEN = "Chats do not use what this line saved. /remember saves a fact for them.";

interface TypedLine {
  /** Where it runs. */
  readonly folder: string;
  /** What stands behind `omega`. */
  readonly words: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly say: (line: string) => void;
}
interface Ended {
  readonly exitCode: number;
  readonly timedOut?: boolean | undefined;
  readonly cancelled?: boolean | undefined;
  readonly signal?: unknown;
}
/** The lines that bring facts in. Any other makes something out of what is there. */
const BRINGS: ReadonlySet<string | undefined> = new Set(["put", "import", "ingest", "snapshot"]);

/** Changes with every write of the file. */
function stateOf(file: string): string {
  const stats = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stats === undefined ? "" : `${stats.ino} ${stats.size} ${stats.mtimeNs}`;
}

export async function runTypedMemoryLine<T extends Ended>(
  line: TypedLine,
  run: (more: Readonly<Record<string, string>>) => Promise<T>,
): Promise<T> {
  const { folder, env, say } = line;
  const number = randomBytes(32).toString("hex");
  const files = ["memory.json", "chat-memory.json"].map((name) =>
    path.join(folder, ".omega", name),
  );
  // Clear text that the person has there from before is upgraded by the chat: a command inside Omega could not tell whose it is.
  await upgradeFolderMemoryBeside(files[1]!, env, say).catch(() => undefined);
  const before = files.map((file) => ({
    file,
    state: stateOf(file),
    isNew: !existsSync(file) && memoryKeyFile(file) === undefined,
  }));
  let isDone = false;
  try {
    const result = await run({ [TYPED_IN_CHAT]: number });
    const isStopped = result.timedOut === true || result.cancelled === true;
    isDone = result.exitCode === 0 && !isStopped && (result.signal ?? undefined) === undefined;
    return result;
  } finally {
    for (const { file, state, isNew } of before) {
      if (stateOf(file) === state) continue;
      const saved = await takeOver(file, markOfLine(number), {
        ...{ env, isDone, isNew },
        isBrought: BRINGS.has(line.words[1]),
      });
      if (saved === "not-taken") say(NOT_TAKEN);
      else if (line.words[1] === "put" && file === files[0] && saved.length === 1) {
        const said = saidOfChats(await chatsKnow(saved[0]!, folder, env));
        if (said !== undefined) say(said);
      }
    }
  }
}

/** Thrown inside a write, so that nothing is written. */
class NothingToWrite extends Error {}

/** Makes what has `mark` in `file` the person's, under the lock of the store and from the file as it is then. Gives these records. */
async function takeOver(
  file: string,
  mark: string,
  how: {
    readonly env: NodeJS.ProcessEnv;
    readonly isDone: boolean;
    readonly isNew: boolean;
    readonly isBrought: boolean;
  },
): Promise<readonly MemoryRecord[] | "not-taken"> {
  const { env } = how;
  if (needsPlaintextMemoryMigration(file, env)) return []; // the command only read it
  const taken: MemoryRecord[] = [];
  let found = 0;
  try {
    const isTheirs = memoryFileHold(file, env) === undefined;
    const store = isTheirs ? new ProjectMemoryFile(file, env, {}, true) : new FileMemoryStore(file);
    const draft = store as unknown as Draft;
    await (Reflect.get(store, "flush") as (write: () => void) => Promise<unknown>).call(
      store,
      () => {
        const stood = new Map(draft.records);
        const all = [...draft.records.values(), ...draft.blocks.values()];
        found = all.filter((one) => markOf(one) === mark).length;
        if (found === 0 || !how.isDone) throw new NothingToWrite();
        // The line may not write into the Omega home. A memory that this line made, and that holds nothing else, is the person's own.
        const key = how.isNew && found === all.length ? memoryKeyFile(file) : undefined;
        if (key !== undefined) noteOwnMemoryKey(key, env);
        for (const [id, one] of draft.records)
          if (markOf(one) === mark) {
            const own = withMark(one, undefined);
            draft.records.set(id, own);
            taken.push(own);
          }
        for (const [id, one] of draft.blocks)
          if (markOf(one) === mark) draft.blocks.set(id, withMark(one, undefined));
        claimForThePerson(draft, stood);
        if (path.basename(file) !== "memory.json") return;
        if (foreignMemoryHold(file, env, true) === undefined) return;
        const saved = new Set(taken.map(({ id }) => id));
        const others = new Map([...stood].filter(([id]) => !saved.has(id)));
        const counts = (one: MemoryRecord): boolean => isOwnFact(one, env);
        noteOwnFacts(savedByThePerson(taken, others, counts, how.isBrought), env);
      },
    );
  } catch (error) {
    return error instanceof NothingToWrite && found === 0 ? [] : "not-taken";
  }
  return taken;
}
