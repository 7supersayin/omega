/**
 * Agents of a team that write.
 *
 * A part of `delegate_to_society` that names `files` writes them (in the long form: the role `implement`, `fix` or `package`
 * and the paths in `scope`), and one such part makes the team a writing one. All its agents work at the same time in ONE copy of the open folder (`society/member-copies.ts` makes it), and what they made comes into
 * the person's folder in one go at the end. One copy, and not one for each: a copy of a project with 3,000 files takes most
 * of a second, so two hundred of them would be minutes before the last agent begins.
 *
 * - Nobody writes a file of somebody else, so nothing is lost and nothing has to be merged. Parts that name the same file are sent back before anything starts. A file that nobody has named belongs to the
 *   first agent that writes it. The file tools refuse a file of another part, and say whose it is.
 * - The agents have no tool that runs a command: a command could write anywhere, and would run what nobody has seen yet. The
 *   chat runs the tests when all parts are together.
 * - The person is asked as before, once instead of file by file. Where edits ask, one card with every file stands before the
 *   person's folder; where they do not ask, there is none. What a rule forbids or asks about is decided for each file while
 *   it is written, as in the chat.
 * - An agent that ends without its file, or with an error, is sent once more. If the file is missing then, the part is named.
 * - The numbers in the answer come from the disk, not from what the agents say.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, statSync } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import type { JsonObject, JsonValue, ToolDefinition } from "@omega/core";
import { ownField, regExpTest } from "../own-fields.js";
import { execFile } from "../own-programs.js";
import {
  type SocietyMemberCopiesCardFacts,
  type SocietyMemberCopiesRun,
  societyMemberCopiesNotApplied,
  startSocietyMemberCopies,
} from "../society/member-copies.js";
import type {
  FixedSocietyMemberRunner,
  FixedSocietyMemberRunnerInput,
  SocietyMemberCopyTools,
  SocietyMemberToolEvent,
} from "../society/tool-member-runner.js";
import { textTooLongToShow, writeApprovalPreviewWithCount } from "./approval-edit-preview.js";
import { NO_GIT_FETCH, NO_GIT_PROGRAMS } from "./git-programs.js";
import { isReadBeforeYes } from "./read-before-yes.js";
import { stringifyTerminalSafeJson } from "./terminal-text-sanitizer.js";
import type { ChatConfirmRequest } from "./types.js";
import { countLines } from "./utils.js";

/** What the chat gives a team that writes. */
export interface TeamWriting {
  /** The chat's file tools and how a sandbox around the copy is made. */
  readonly copyTools: SocietyMemberCopyTools;
  /** What an edit does in this chat now: it is refused (plan mode), asks the person, or runs. */
  readonly edits: () => "refused" | "asked" | "allowed";
  /** Shows the card with all files. Absent: nobody can answer. */
  readonly confirm?: (request: ChatConfirmRequest) => Promise<boolean>;
  /** One line for the person. */
  readonly say?: (line: string) => void;
  /** Called with the names before files come into the folder, and what it gives back afterwards: `/undo` takes them back. */
  readonly keepForUndo?: (files: readonly string[]) => () => void;
}

/** What the model is told about parts that write. It stands in the description of `delegate_to_society`. */
export const PARTS_THAT_WRITE =
  "A part that names `files` writes them, at the same time as all the others; a part without `files` only reads. " +
  "Cut the work so that no file stands in two parts, one file for each part where that is possible. What all of them have to know stands in `task`: " +
  "also the names that each file offers to the others. Their files come into the folder together at the end. They run no commands: then it is your turn to " +
  "connect the parts, run the tests and repair. ";

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The schema of the call with the short form of a part that writes: its goal and its files. */
export function schemaWithFiles(
  schema: ToolDefinition["inputSchema"],
): ToolDefinition["inputSchema"] {
  const properties = ownField(schema, "properties");
  const children = isObject(properties) ? ownField(properties, "children") : undefined;
  const items = isObject(children) ? ownField(children, "items") : undefined;
  const fields = isObject(items) ? ownField(items, "properties") : undefined;
  if (!isObject(properties) || !isObject(children) || !isObject(items) || !isObject(fields))
    return schema;
  const files = {
    type: "array",
    minItems: 1,
    items: { type: "string", minLength: 1 },
    description:
      "The paths of the files that this agent writes, and no other one. With `goal` it is all that such a part needs. Without it the agent only reads.",
  };
  return {
    ...schema,
    properties: {
      ...properties,
      children: {
        ...children,
        items: { ...items, properties: { ...fields, files }, required: ["goal"] },
      },
    },
  };
}

/** The call with every part that names `files` in the long form that the plan needs. The other parts stay as they are. */
export function withNamedFiles(input: JsonObject): JsonObject {
  const children = ownField(input, "children");
  if (!Array.isArray(children)) return input;
  const taken = new Set(children.map((part) => (isObject(part) ? text(ownField(part, "id")) : "")));
  const freeId = (place: number): string => {
    let id = `part-${place + 1}`;
    while (taken.has(id)) id += "-b";
    taken.add(id);
    return id;
  };
  return {
    ...input,
    children: children.map((part, place): JsonValue => {
      if (!isObject(part)) return part;
      const { files, ...rest } = part;
      const paths = list(files).filter(
        (file): file is string => typeof file === "string" && file.trim() !== "",
      );
      if (paths.length === 0) return rest;
      const waits = list(ownField(part, "dependsOn")).length > 0;
      return {
        ...rest,
        id: text(ownField(part, "id")) || freeId(place),
        role: MAY_WRITE.test(text(ownField(part, "role"))) ? ownField(part, "role")! : "implement",
        independent: !waits,
        scope: paths,
        successCriterion: `exactly ${JSON.stringify(paths[0])}`,
      };
    }),
  };
}

const WRITING_ROLE = /^(?:implement|fix|package)$/u;
/** In a team that writes, an agent that tests may write its test files too. */
const MAY_WRITE = /^(?:implement|fix|package|test)$/u;
const ONLY_READS: ReadonlySet<string> = new Set([
  "file_list",
  "file_read",
  "file_search",
  "grep",
  "find_files",
]);
const CHANGES: ReadonlySet<string> = new Set([
  "file_write",
  "edit_file",
  "file_delete",
  "file_move",
]);
/** The most the open folder may hold for a copy of it. */
const FOLDER_LIMITS = { maxFiles: 100_000, maxBytes: 1024 ** 3 } as const;
/** As many paths stand in the answer to the model, and on the card. */
const PATHS_SHOWN = 400;
const STOPPED = "it was not begun, or was stopped";
/** Up to so many new files stand on the card with their text (as in several-new-files.ts). */
const FILES_WITH_TEXT = 12;
const LINES_WITH_TEXT = 300;

interface Part {
  readonly id: string;
  readonly goal: string;
  readonly role: string;
  /** The files and folders this part alone changes, from the open folder, with `/`. */
  readonly files: readonly string[];
}

/** `src/map`, `index.html`, `Makefile`; not `Zenbook`, which is a path only where the folder has it. */
const LOOKS_LIKE_A_PATH =
  /[/\\]|\.[a-z][a-z0-9]{0,11}$|^\.\w|^(?:make|docker|gem|rake|proc|brew|just)file$|^(?:licen[cs]e|readme|changelog|codeowners)$/iu;

const count = (n: number, one: string): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;
const firstOf = (names: readonly string[], most = 12): string =>
  names.length <= most
    ? names.join(", ")
    : `${names.slice(0, most).join(", ")} and ${names.length - most} more`;

/**
 * An entry of `scope` as a path from the open folder, or undefined where it is no path: "the map module". `src/map/**` is
 * the folder `src/map`; a path that leaves the folder is none.
 */
export function fileOfScope(entry: string, folder: string): string | undefined {
  const bare = entry
    .trim()
    .replace(/^["'`]|["'`]$/gu, "")
    .replace(/(?:\/\*{1,2})+$/u, "");
  if (bare === "" || /\s|[*?]|:\/\//u.test(bare)) return undefined;
  const relative = path.relative(folder, path.resolve(folder, bare)).split(path.sep).join("/");
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith("../") ||
    path.isAbsolute(relative)
  )
    return undefined;
  return regExpTest(LOOKS_LIKE_A_PATH, bare) || existsSync(path.join(folder, relative))
    ? relative
    : undefined;
}

function childrenOf(input: unknown): readonly object[] {
  const children =
    input !== null && typeof input === "object" ? ownField(input, "children") : undefined;
  return list(children).filter((child) => child !== null && typeof child === "object");
}

function partsOf(input: unknown, folder: string): readonly Part[] {
  return childrenOf(input).map((child) => ({
    id: text(ownField(child, "id")),
    goal: text(ownField(child, "goal")),
    role: text(ownField(child, "role")),
    files: [
      ...new Set(
        list(ownField(child, "scope")).flatMap((entry) =>
          typeof entry === "string" ? (fileOfScope(entry, folder) ?? []) : [],
        ),
      ),
    ],
  }));
}

const isWriter = ({ role }: Part): boolean => WRITING_ROLE.test(role);

/**
 * Whether a call asks for agents that write. A model also calls it `implement` when a part shall research a laptop and write
 * a summary of it, with the name of the laptop in `scope`: only a path makes it a part that writes.
 */
export const asksForWriters = (input: unknown, folder: string): boolean =>
  partsOf(input, folder).some((part) => isWriter(part) && part.files.length > 0);

/** What is said beside the answer of agents who were called writers and named no file: they could only read. */
export function withoutFiles(input: unknown, answer: JsonValue): JsonValue {
  const isCalledWriter = childrenOf(input).some((child) =>
    WRITING_ROLE.test(text(ownField(child, "role"))),
  );
  if (!isCalledWriter || answer === null || typeof answer !== "object" || Array.isArray(answer))
    return answer;
  return {
    ...answer,
    files: {
      madeByAgents: 0,
      why: "These agents could only read. A part that writes names them in `files`.",
    },
  };
}

/** Who writes which file. */
class Owners {
  private readonly owner = new Map<string, Part>();
  /** Every folder above a file that somebody owns, with those who own something in it. */
  private readonly inside = new Map<string, Set<Part>>();

  constructor(parts: readonly Part[]) {
    for (const part of parts) for (const file of part.files) this.give(file, part);
  }

  /** Two names of one file on a disk that does not tell capitals apart. */
  private static key(file: string): string {
    return file.normalize("NFC").toLowerCase();
  }

  private give(file: string, part: Part): void {
    const key = Owners.key(file);
    if (!this.owner.has(key)) this.owner.set(key, part);
    for (let at = path.posix.dirname(key); at !== "." && at !== "/"; at = path.posix.dirname(at)) {
      const known = this.inside.get(at) ?? new Set();
      this.inside.set(at, known.add(part));
    }
  }

  /** Another part that owns this path, a folder above it or something in it. */
  other(file: string, part: Part): Part | undefined {
    const key = Owners.key(file);
    for (let at = key; at !== "." && at !== "/"; at = path.posix.dirname(at)) {
      const found = this.owner.get(at);
      if (found !== undefined) return found === part ? undefined : found;
    }
    return [...(this.inside.get(key) ?? [])].find((one) => one !== part);
  }

  /** The path is this part's from now on; the part it belongs to already, if that is another one. */
  take(file: string, part: Part): Part | undefined {
    const other = this.other(file, part);
    if (other === undefined) this.give(file, part);
    return other;
  }
}

/** Why the parts cannot work side by side, in words for the model that cut them; undefined when they can. */
export function whyPartsCollide(parts: readonly Part[]): string | undefined {
  const writers = parts.filter(isWriter);
  const without = writers.filter((part) => part.files.length === 0).map((part) => part.id);
  const problems: string[] = [];
  if (without.length > 0) {
    problems.push(
      `${without.length === 1 ? "This part writes but names" : "These parts write but name"} none of their \`files\`: ${firstOf(without)}. Name each path, such as "src/map.js".`,
    );
  }
  const owners = new Owners([]);
  const shared = writers.flatMap((part) =>
    part.files.flatMap((file) => {
      const other = owners.take(file, part);
      return other === undefined ? [] : [`${file} (${other.id} and ${part.id})`];
    }),
  );
  if (shared.length > 0) {
    problems.push(
      `${shared.length === 1 ? "One path belongs" : `${shared.length} paths belong`} to two parts: ${firstOf(shared)}. Give each file to one part; what connects them is your own work afterwards.`,
    );
  }
  return problems.length === 0 ? undefined : problems.join(" ");
}

/** Set while an agent writes into the copy whose files the person is asked about at the end. */
const askedAtTheEnd = new AsyncLocalStorage<true>();

/** The chat's level as the approval gate reads it: an edit in the copy does not ask by itself. Every rule still holds. */
export const levelInTheCopy = <Level extends string>(level: Level): Level | "auto-edit" =>
  level === "default" && askedAtTheEnd.getStore() === true ? "auto-edit" : level;

/** A team that writes, from the copy to the files in the person's folder. */
export interface WritingTeam {
  /** The call as the team gets it. */
  readonly input: JsonObject;
  /** For the runner of the agents. */
  readonly copyTools: SocietyMemberCopyTools;
  /** Puts an agent into the copy, and sends one that ends without its file once more. */
  readonly inTheCopy: (runner: FixedSocietyMemberRunner) => FixedSocietyMemberRunner;
  /** Whether the screen may hear of a step now. A file in the copy is no changed file of the person until it is in their folder. */
  readonly tells: (event: SocietyMemberToolEvent) => boolean;
  /** Brings the files in, tells of each that came, and gives the answer with what really happened. */
  readonly settle: (
    answer: JsonValue,
    stopped: boolean,
    tell?: (event: SocietyMemberToolEvent) => void,
  ) => Promise<JsonValue>;
}

/** No agent was started, and why. */
export interface NotStarted {
  readonly refused: JsonObject;
}

const notStarted = (why: string): NotStarted => ({
  refused: { ok: false, agentsStarted: 0, error: `No agent was started. ${why}` },
});

/** Makes the copy for a team that writes; undefined when no part of this call writes. */
export async function startWritingTeam(
  given: JsonObject,
  writing: TeamWriting | undefined,
): Promise<WritingTeam | NotStarted | undefined> {
  if (!asksForWriters(given, writing?.copyTools.workspaceRoot ?? process.cwd())) return undefined;
  if (writing === undefined) {
    return notStarted(
      "Agents that write cannot be started from here. Write the files yourself, or start parts that only read (without `files`).",
    );
  }
  const edits = writing.edits();
  if (edits === "refused") {
    return notStarted(
      "The person has set that nothing is changed now. Plan the work, or start parts that only read (without `files`).",
    );
  }
  if (edits === "asked" && writing.confirm === undefined) {
    return notStarted("Files need a yes of the person here, and nobody can answer.");
  }
  const { copyTools } = writing;
  const folder = copyTools.workspaceRoot;
  const parts = partsOf(given, folder);
  const collision = whyPartsCollide(parts);
  if (collision !== undefined) return notStarted(collision);
  let copies: SocietyMemberCopiesRun;
  try {
    copies = await startSocietyMemberCopies({
      workspaceRoot: folder,
      limits: FOLDER_LIMITS,
      linkedNames: await foldersGitIgnores(folder, parts),
    });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return notStarted(
      `The agents write into a copy of the folder first, and it could not be made: ${why}. Nothing has changed. Write the files yourself, or work in a smaller folder.`,
    );
  }
  const byId = new Map(parts.map((part) => [part.id, part]));
  const owners = new Owners(parts.filter(isWriter));
  const again = new Set<string>();
  /** The parts that are over: why one failed, or undefined when it is done. */
  const ended = new Map<string, string | undefined>();
  const wish = text(ownField(given, "task"));
  /** What all of them have to know stands once in the call, and each agent reads it. */
  const workOf = (part: Part): string =>
    wish === "" ? part.goal : `For all parts:\n${wish}\n\nYour part:\n${part.goal}`;
  const held: { readonly file: string; readonly event: SocietyMemberToolEvent }[] = [];

  const toolsOf = (part: Part): readonly ToolDefinition[] =>
    copyTools.tools
      .filter(
        ({ name }) => ONLY_READS.has(name) || (MAY_WRITE.test(part.role) && CHANGES.has(name)),
      )
      .map(
        (tool): ToolDefinition => ({
          ...tool,
          execute: async (args, context) =>
            tool.execute(inItsOwnFiles(tool.name, args, part, owners, copies), context),
        }),
      );

  const doItsPart = async (
    part: Part,
    runner: FixedSocietyMemberRunner,
    input: FixedSocietyMemberRunnerInput,
  ): Promise<string> => {
    const context = { ...input.context, workDirectory: copies.stagingRoot };
    const run = (objective: string): Promise<string> => {
      const work = (): Promise<string> => runner({ ...input, objective, context });
      return edits === "asked" ? askedAtTheEnd.run(true, work) : work();
    };
    if (!isWriter(part)) return run(workOf(part));
    const files = async (): Promise<readonly string[]> => missingIn(copies.stagingRoot, part.files);
    const notThereBefore = new Set(await files());
    const missing = async (): Promise<readonly string[]> =>
      (await files()).filter((file) => notThereBefore.has(file));
    let why: string;
    try {
      const answer = await run(workOf(part));
      const lacking = await missing();
      if (lacking.length === 0) return answer;
      why = `You ended without writing ${firstOf(lacking)}.`;
    } catch (error) {
      if (input.signal?.aborted === true) throw error;
      why = "Your first try ended with an error.";
    }
    again.add(part.id);
    const answer = await run(
      `${workOf(part)}\n\n${why} This is the second and last try: write your files now, with your file tools.`,
    );
    const lacking = await missing();
    if (lacking.length > 0) {
      throw new Error(`the agent did not write ${firstOf(lacking)}, in two tries`);
    }
    return answer;
  };

  return {
    input: {
      ...given,
      children: childrenOf(given).map((child) => withItsFileAsProof(child, folder)) as JsonValue[],
    },
    copyTools: {
      ...copyTools,
      forPart: ({ id }) => {
        const part = byId.get(id);
        if (part === undefined) return undefined;
        return MAY_WRITE.test(part.role)
          ? { tools: toolsOf(part), role: WRITER, note: noteForWriter(part) }
          : { tools: toolsOf(part), role: READER_BESIDE_WRITERS, note: PATHS_FROM_THE_TOP };
      },
    },
    inTheCopy: (runner) => async (input) => {
      const part = byId.get(input.subtaskId);
      if (part === undefined) return runner(input);
      try {
        const answer = await doItsPart(part, runner, input);
        ended.set(part.id, undefined);
        return answer;
      } catch (error) {
        ended.set(
          part.id,
          input.signal?.aborted === true
            ? STOPPED
            : (error instanceof Error ? error.message : String(error)).slice(0, 300),
        );
        throw error;
      }
    },
    tells: ({ result, ...event }) => {
      if (result.ok !== true || !CHANGES.has(result.name)) return true;
      const file = text(ownField(result.content, "path")) || text(ownField(result.content, "to"));
      held.push({
        file: path.posix.normalize(file.split(path.sep).join("/")),
        event: { ...event, result },
      });
      return false;
    },
    settle: async (answer, stopped, tell) => {
      let noteForUndo: (() => void) | undefined;
      const confirm = edits === "allowed" ? async () => true : writing.confirm;
      const outcome = await copies
        .settle({
          reports: [],
          card: (facts) => {
            const { added, changed, removed } = facts.diff;
            noteForUndo = writing.keepForUndo?.([...added, ...changed, ...removed].map(bareName));
            return cardForAllFiles(facts, copies);
          },
          ...(stopped || confirm === undefined ? {} : { confirm }),
        })
        .catch(async (error: unknown) => copies.abandon(error));
      if (outcome.applied.length > 0) noteForUndo?.();
      const arrived = new Set(outcome.applied);
      for (const { file, event } of held) if (arrived.has(file)) tell?.(event);
      const { added, changed, removed } = outcome.diff;
      const made = added.length + changed.length + removed.length;
      const isRefused = !stopped && outcome.asked && !outcome.approved;
      const place = path.relative(folder, copies.stagingRoot).split(path.sep).join("/");
      if (stopped && made > 0) {
        writing.say?.(
          `Stopped. ${count(made, "file")} of the agents ${made === 1 ? "is" : "are"} not in your folder; ${made === 1 ? "it is" : "they are"} kept in ${place}.`,
        );
      } else if (isRefused) {
        writing.say?.(`Your folder is as it was. The files of the agents are kept in ${place}.`);
      }
      const notIn = societyMemberCopiesNotApplied(outcome);
      const undone = parts.flatMap(({ id }) => {
        const why = ended.has(id) ? ended.get(id) : STOPPED;
        return why === undefined ? [] : [{ part: id, why }];
      });
      const undoneIds = new Set(undone.map(({ part }) => part));
      const madeFiles = new Owners([
        { id: "", goal: "", role: "", files: [...added, ...changed, ...removed].map(bareName) },
      ]);
      const nobody: Part = { id: "", goal: "", role: "", files: [] };
      const withoutChange = parts
        .filter((part) => isWriter(part) && !undoneIds.has(part.id))
        .filter(({ files }) => files.every((file) => madeFiles.other(file, nobody) === undefined))
        .map(({ id }) => id);
      const inFolder = outcome.applied.length;
      const said =
        answer !== null && typeof answer === "object" && !Array.isArray(answer) ? answer : {};
      // Without the receipts of the engine: for two hundred parts they are a hundred kilobytes that say what stands in `files`.
      return {
        ok: inFolder > 0 && undone.length === 0 && notIn.length === 0,
        files: {
          madeByAgents: made,
          inTheFolder: inFolder,
          ...(added.length > 0 ? { new: shown(added) } : {}),
          ...(changed.length > 0 ? { changed: shown(changed) } : {}),
          ...(removed.length > 0 ? { deleted: shown(removed) } : {}),
          ...(notIn.length > 0
            ? {
                notBroughtIn: notIn
                  .slice(0, PATHS_SHOWN)
                  .map(({ path: file, reason }) => ({ file, why: reason })),
              }
            : {}),
          ...(outcome.kept !== undefined ? { keptIn: place } : {}),
        },
        parts: {
          asked: parts.length,
          done: parts.length - undone.length,
          ...(undone.length > 0 ? { notDone: undone.map((one) => ({ ...one })) } : {}),
          ...(withoutChange.length > 0 ? { changedNothing: withoutChange } : {}),
          ...(again.size > 0 ? { neededASecondTry: [...again] } : {}),
        },
        next: whatNext({ stopped, isRefused, made, inFolder, undone: undone.length }),
        ...(typeof said["message"] === "string" ? { error: said["message"] } : {}),
        ...(typeof said["mergedArtifact"] === "string"
          ? { mergedArtifact: said["mergedArtifact"] }
          : {}),
        ...(typeof said["runId"] === "string" ? { runId: said["runId"] } : {}),
      };
    },
  };
}

const shown = (files: readonly string[]): JsonValue =>
  files.length <= PATHS_SHOWN
    ? [...files]
    : [...files.slice(0, PATHS_SHOWN), `and ${files.length - PATHS_SHOWN} more`];

function whatNext(at: {
  readonly stopped: boolean;
  readonly isRefused: boolean;
  readonly made: number;
  readonly inFolder: number;
  readonly undone: number;
}): string {
  if (at.stopped) return "The person stopped the agents. No file was brought into the folder.";
  if (at.isRefused) {
    return "The person said no to the files. None was brought into the folder. Do not write them in another way; ask what should be different.";
  }
  if (at.made === 0) return "The agents changed no file. Say so.";
  if (at.inFolder === 0) return "No file was brought into the folder. Say so, and why.";
  return [
    "The files are in the folder now, and nobody has run them yet. The rest is your work: look at how the parts fit together, connect them, run the project's tests and repair what fails.",
    ...(at.undone > 0 ? ["Do the parts in `notDone` yourself, or name them to the person."] : []),
    "Say numbers only as they stand here.",
  ].join(" ");
}

/**
 * The check of a part that writes is the file itself. A literal text that the model expected in the output of a tool says
 * nothing about it, so it becomes a part of the work, and the agent names its file in its answer.
 */
function withItsFileAsProof(child: object, folder: string): object {
  if (!WRITING_ROLE.test(text(ownField(child, "role")))) return child;
  const file = list(ownField(child, "scope")).find(
    (entry) => typeof entry === "string" && fileOfScope(entry, folder) !== undefined,
  );
  return { ...child, successCriterion: `exactly ${JSON.stringify(text(file))}` };
}

/** The arguments of a file tool with paths from the top of the copy; throws where the file belongs to another part. */
function inItsOwnFiles(
  tool: string,
  args: JsonObject,
  part: Part,
  owners: Owners,
  copies: SocietyMemberCopiesRun,
): JsonObject {
  const next: Record<string, JsonValue> = { ...args };
  for (const name of ["path", "from", "to"]) {
    const value = ownField(args, name);
    if (typeof value !== "string") continue;
    const file = asInTheCopy(value, copies);
    next[name] = file;
    const onlyReads = ONLY_READS.has(tool) || (name === "from" && ownField(args, "copy") === true);
    if (onlyReads) continue;
    const relative = path.posix.normalize(file.split(path.sep).join("/")).replace(/\/$/u, "");
    const other = owners.take(relative, part);
    if (other !== undefined) {
      throw new Error(
        `${file} belongs to another agent (${other.id}). Leave it as it is, and say in your answer what your part needs from it.`,
      );
    }
  }
  return next;
}

/** A path in the person's folder or in the copy as the same path from the top of the copy. */
function asInTheCopy(value: string, copies: SocietyMemberCopiesRun): string {
  if (!path.isAbsolute(value)) return value;
  for (const root of [copies.stagingRoot, copies.workspaceRoot]) {
    const inside = path.relative(root, value);
    if (inside === "") return ".";
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) return inside;
  }
  return value;
}

async function missingIn(root: string, files: readonly string[]): Promise<readonly string[]> {
  const looks = files.map(async (file) =>
    lstat(path.join(root, file)).then(
      () => [],
      () => [file],
    ),
  );
  return (await Promise.all(looks)).flat();
}

/**
 * The names of folders that git ignores in the open folder, such as `dist` or `.venv`: they are not the work, and with them
 * a copy is many times larger. The copy links them, as it links `node_modules`. A name that git keeps anywhere else in the
 * folder is none of them, nor one that a part names among its files.
 */
export async function foldersGitIgnores(
  folder: string,
  parts: readonly Pick<Part, "files">[] = [],
): Promise<readonly string[]> {
  const git = async (...args: string[]): Promise<string[]> =>
    new Promise((resolve) => {
      execFile(
        "git",
        [...NO_GIT_PROGRAMS, "-C", folder, "ls-files", "-z", "--exclude-standard", ...args],
        { timeout: 20_000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...NO_GIT_FETCH } },
        (error, stdout) => {
          resolve(
            error === null
              ? String(stdout)
                  .split("\0")
                  .filter((line) => line !== "")
              : [],
          );
        },
      );
    });
  const ignored = (await git("--others", "--ignored", "--directory")).filter((name) =>
    name.endsWith("/"),
  );
  if (ignored.length === 0) return [];
  const kept = new Set([".omega", ".git", "node_modules"]);
  for (const file of await git("--cached", "--others"))
    for (const name of file.split("/")) kept.add(name);
  for (const part of parts)
    for (const file of part.files) for (const name of file.split("/")) kept.add(name);
  return [...new Set(ignored.map((name) => path.posix.basename(name)))].filter(
    (name) => !kept.has(name),
  );
}

const WRITER =
  "You are one of several agents who build something together, all at the same time. You write one part of it; the others write theirs. " +
  "Do your part completely, and nothing else. When you are done, say in a few lines which files you wrote and what they offer to the others.";
const READER_BESIDE_WRITERS =
  "You are one of several agents who work on something together. Your part is to read and to judge, not to change anything. " +
  "Return a short answer with what you found and where.";
const PATHS_FROM_THE_TOP =
  "You work in a copy of the person's folder. Give paths from its top, such as src/main.js.";

const noteForWriter = (part: Part): string =>
  [
    PATHS_FROM_THE_TOP,
    ...(part.files.length > 0
      ? [
          `Your files are ${firstOf(part.files, 40)}. No other agent writes them, and you write none of theirs. Files of the others appear while you work: do not wait for them.`,
        ]
      : []),
    "Write whole files that work, with your file tools; text in your answer reaches nobody's folder. You cannot run commands: the tests run when all parts are together.",
  ].join(" ");

/** The one question for all files. */
function cardForAllFiles(
  { diff, blocked, leftOut }: SocietyMemberCopiesCardFacts,
  copies: SocietyMemberCopiesRun,
): ChatConfirmRequest {
  const { added, changed, removed } = diff;
  const total = added.length + changed.length + removed.length;
  const place = path.basename(copies.workspaceRoot);
  const kinds = [
    ...(added.length > 0 ? [count(added.length, "new file")] : []),
    ...(changed.length > 0 ? [count(changed.length, "changed file")] : []),
  ];
  const title = [
    ...(kinds.length > 0 ? [`put ${kinds.join(" and ")} into ${place}`] : []),
    ...(removed.length > 0 ? [`delete ${count(removed.length, "file")} in ${place}`] : []),
  ].join(" and ");
  const after = (file: string): string | undefined => textIn(copies.stagingRoot, bareName(file));
  const before = (file: string): string | undefined => textIn(copies.workspaceRoot, bareName(file));
  const files = [...added, ...changed].map((name) => ({
    name,
    was: before(name),
    is: after(name),
  }));
  const isShort =
    total <= FILES_WITH_TEXT &&
    files.every(({ is }) => is !== undefined) &&
    files.reduce((sum, { is }) => sum + countLines(is ?? ""), 0) <= LINES_WITH_TEXT &&
    textTooLongToShow("", undefined, files.map(({ is }) => is).join("\n")) === undefined;
  /** A file that was there before, and one that programs or Omega load by themselves, stands on the card with its text, however many there are. */
  const isShownWhole = ({ name, was, is }: (typeof files)[number]): boolean =>
    is !== undefined &&
    textTooLongToShow("", undefined, is) === undefined &&
    (isShort ||
      was !== undefined ||
      bareName(name) !== name ||
      isReadBeforeYes(path.join(copies.stagingRoot, name)));
  const whole = files.filter(isShownWhole);
  const names = [
    ...files
      .filter((file) => !whole.includes(file))
      .map(
        ({ name, is }) =>
          `+${name} (${added.includes(name) ? "new" : "changed"}${is === undefined ? "" : `, ${count(countLines(is), "line")}`})`,
      ),
    ...removed.map((name) => `-${name} (deleted)`),
  ];
  const lacking = [...blocked, ...leftOut].map((one) => safeName(one.path));
  const detail = [
    ...whole.map(
      ({ name, was, is }) =>
        `@@ ${name} · ${added.includes(name) ? "new" : "changed"} @@\n${withoutHead(writeApprovalPreviewWithCount(name, was, is ?? "", Number.POSITIVE_INFINITY).text)}`,
    ),
    ...names.slice(0, PATHS_SHOWN),
    ...(names.length > PATHS_SHOWN ? [` and ${names.length - PATHS_SHOWN} more`] : []),
    ...(names.length > removed.length
      ? [` To read them first: ${path.relative(copies.workspaceRoot, copies.stagingRoot)}`]
      : []),
    ...(lacking.length > 0
      ? [` Not among them, because they cannot be brought in: ${firstOf(lacking)}`]
      : []),
  ].join("\n");
  return {
    command: title,
    risk: "high",
    factor: "file_edit",
    kind: "file_edit",
    tool: "the files of the agents",
    detail,
    grants: [],
    // The mark never stands on the yes: other agents wrote these files, and may have read the web for them.
    workspaceContained: false,
    yes: {
      title,
      about: "files",
      once: total === 1 ? "yes" : `yes, all ${total.toLocaleString("en-US")}`,
      files: isShort ? files.map(({ name, is }) => ({ name, lines: countLines(is ?? "") })) : [],
    },
  };
}

const withoutHead = (preview: string): string => preview.replace(/^@@ new file · .*\n?/u, "");

/** The text of a file of a usual size, or undefined for another one. */
function textIn(root: string, name: string): string | undefined {
  const file = path.join(root, name);
  try {
    if (statSync(file).size > 1_000_000) return undefined;
    const whole = readFileSync(file, "utf8");
    return whole.includes("\0") ? undefined : whole;
  } catch {
    return undefined;
  }
}

/** The name in a list of changes without what stands behind it. */
const bareName = (name: string): string =>
  name.replace(/ \((?:executable|symbolic link to .*)\)$/u, "");

const safeName = (name: string): string =>
  /[\p{Cc}\p{Cf}]/u.test(name) ? stringifyTerminalSafeJson(name) : name;
