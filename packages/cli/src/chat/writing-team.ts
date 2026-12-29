/**
 * Agents of a team that write.
 *
 * A part of `delegate_to_society` that names `files` writes them (in the long form: the role `implement`, `fix` or `package`
 * and the paths in `scope`), and one such part makes the team a writing one. In a git repository each agent that writes works in a worktree of its own (`society/society-worktrees.ts`), and what they made is joined in a copy of the open folder.
 * Elsewhere all of them work in that ONE copy (`society/member-copies.ts` makes it): a copy of a project with 3,000 files takes
 * most of a second, so one for each of two hundred would be minutes. What they made comes into the person's folder in one go.
 *
 * - Each writing agent may change only the files or folders assigned to its part, so nothing is lost and nothing has to be merged. Parts that name the same file are sent back before anything starts. The file tools refuse any file belonging to another part or not assigned to this part.
 * - In one copy the agents have no tool that runs a command: it could write anywhere in it. In a worktree of its own an agent runs
 *   commands, asked about as those of the chat are. The chat runs the tests when all parts are together.
 * - The person is asked as before, once instead of file by file. Where edits ask when the agents are done, one card with every
 *   file stands before the person's folder; where they do not ask, there is none. What a rule forbids or asks about is decided
 *   for each file while it is written, as in the chat, by the name it has in the person's folder (in-the-copy.ts).
 * - Files that are not taken are kept, and can be shown once more without a new agent (kept-files.ts).
 * - An agent that ends without its file, or with an error, is sent once more, unless that cannot help: Omega or a rule has
 *   refused its file, or the provider its sign-in. If the file is missing then, the part is named, with the reason.
 * - The numbers in the answer come from the disk, not from what the agents say.
 */
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { lstat, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  isOneKeyFailoverForbidden,
  type JsonObject,
  type JsonValue,
  type LocalSandbox,
  type SocietyAddedMember,
  type SocietyAddMembersOptions,
  type SocietyAddMembersResult,
  type SocietyTreeControl,
  type ToolApprovalRequest,
  type ToolDefinition,
} from "@omega/core";
import { ownField, regExpTest } from "../own-fields.js";
import { execFile } from "../own-programs.js";
import {
  type SocietyMemberCopiesCardFacts,
  type SocietyMemberCopiesRun,
  societyMemberCopiesNotApplied,
  startSocietyMemberCopies,
} from "../society/member-copies.js";
import type { SocietyBoard, SocietyBoardMessage } from "../society/society-board.js";
import type {
  SocietyWorktreeLane,
  SocietyWorktreeNews,
  SocietyWorktreePart,
  SocietyWorktrees,
} from "../society/society-worktrees.js";
import type {
  FixedSocietyMemberRunner,
  FixedSocietyMemberRunnerInput,
  SocietyMemberCopyTools,
  SocietyMemberToolEvent,
} from "../society/tool-member-runner.js";
import type { ActiveWritingClaims } from "./active-writing-claims.js";
import { editModeBeside, writingScopeBeside } from "./beside-scope.js";
import { textTooLongToShow, writeApprovalPreviewWithCount } from "./approval-edit-preview.js";
import { leaveNothingEmpty, noteCopies } from "./copies-noted.js";
import { NO_GIT_FETCH, NO_GIT_PROGRAMS } from "./git-programs.js";
import {
  asTheChat,
  type CopyOfFolder,
  fromTheTop,
  inTheCopy,
  leadsToTheSame,
  neverByAgents,
  plainName,
  realNameIn,
} from "./in-the-copy.js";
import {
  BRING_THEM_IN,
  filesMade,
  keptRunIn,
  noteBegin,
  noteKept,
  noteMade,
  noteOpenAgain,
  noteTaken,
  startOfKept,
} from "./files-for-later.js";
import { goesOnFrom } from "./goes-on.js";
import { placeOnDisk } from "./looking-commands.js";
import { ensureOmegaDirGitignore } from "./omega-dir-gitignore.js";
import { isReadBeforeYes } from "./read-before-yes.js";
import { protectedFileRefusal } from "./refused-anyway.js";
import type { SwarmWorktreeChoice } from "./swarm-worktree-policy.js";
import { type TeamFolder, TeamPlaces, whatTheyDo } from "./team-folder.js";
import { stringifyTerminalSafeJson } from "./terminal-text-sanitizer.js";
import { isInVain, NOT_WRITTEN } from "./tui/team-words.js";
import type { ChatConfirmRequest } from "./types.js";
import { countLines } from "./utils.js";
import {
  PARTS_THAT_WRITE_GUIDANCE,
  POST_SWARM_INTEGRATION_GUIDANCE,
  siblingMapForWriter,
  WRITER_QUALITY_NOTE,
  WRITER_ROLE_GUIDANCE,
} from "./writing-team-guidance.js";

/** What the chat gives a team that writes. */
export interface TeamWriting {
  /** The chat's file tools and how a sandbox around the copy is made. */
  readonly copyTools: SocietyMemberCopyTools;
  /** The folders that agents write in when the open folder is the home folder. */
  readonly places?: TeamPlaces;
  /** What an edit does in this chat now: it is refused (plan mode), asks the person, or runs. */
  readonly edits: () => "refused" | "asked" | "allowed";
  /** Shows the card with all files. Absent: nobody can answer. */
  readonly confirm?: (request: ChatConfirmRequest) => Promise<boolean>;
  /** One line for the person. */
  readonly say?: (line: string) => void;
  /** Called with the names before files come into the folder, and what it gives back afterwards: `/undo` takes them back. */
  readonly keepForUndo?: (files: readonly string[]) => () => void;
  /** Per-chat active writing-file claims and settlement mutex for beside writing swarms. */
  readonly claims?: ActiveWritingClaims;
  /** Whether each agent that writes works in a git worktree of its own, asked once for each team. `auto` unless given. */
  readonly worktrees?: () => SwarmWorktreeChoice;
}

/** What the model is told about parts that write. It stands in the description of `delegate_to_society`. */
export const PARTS_THAT_WRITE = PARTS_THAT_WRITE_GUIDANCE;

/** What the model is told about `bringIn`. */
export const BRING_IN =
  "Alone, without anything else: the name of a run whose finished files are kept and not in the folder. The person sees these files again and can take them. No agent starts.";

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
      bringIn: { type: "string", minLength: 1, description: BRING_IN },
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
      const paths = list(files).flatMap((file) =>
        typeof file === "string" && file.trim() !== "" ? [asGivenPath(file)] : [],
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

/** What stands in `files` is a path, whatever it looks like: `My notes.md`, `Jenkinsfile`. `./` in front says so in `scope`. */
const asGivenPath = (file: string): string => {
  const bare = file.trim();
  return path.isAbsolute(bare) || /^\.{1,2}[/\\]/u.test(bare) ? bare : `./${bare}`;
};

/** A part that has only a goal, whole as the plan needs it. */
export function withPlainParts(input: JsonObject): JsonObject {
  const children = ownField(input, "children");
  if (!Array.isArray(children)) return input;
  const taken = new Set(children.map((part) => (isObject(part) ? text(ownField(part, "id")) : "")));
  return {
    ...input,
    children: children.map((part, place): JsonValue => {
      if (!isObject(part) || text(ownField(part, "goal")) === "") return part;
      let id = text(ownField(part, "id"));
      for (let more = ""; id === ""; more += "-b")
        if (!taken.has(`part-${place + 1}${more}`)) id = `part-${place + 1}${more}`;
      taken.add(id);
      return {
        role: "explore",
        independent: list(ownField(part, "dependsOn")).length === 0,
        scope: [id],
        successCriterion: "answered",
        ...part,
        id,
      };
    }),
  };
}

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
const COMMANDS: ReadonlySet<string> = new Set(["shell", "terminal_exec"]);
/** The most the open folder may hold for a copy of it. */
const FOLDER_LIMITS = { maxFiles: 100_000, maxBytes: 1024 ** 3 } as const;
/** As many paths stand in the answer to the model, and on the card. */
const PATHS_SHOWN = 400;
const STOPPED = "it was stopped, or had not begun";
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
  const isGiven = /^\.[/\\]/u.test(bare);
  if (bare === "" || /[*?\0]|:\/\//u.test(bare) || (!isGiven && /\s/u.test(bare))) return undefined;
  const relative = path.relative(folder, path.resolve(folder, bare)).split(path.sep).join("/");
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith("../") ||
    path.isAbsolute(relative)
  )
    return undefined;
  return isGiven || regExpTest(LOOKS_LIKE_A_PATH, bare) || existsSync(path.join(folder, relative))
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

const isWriter = ({ role }: Part): boolean => MAY_WRITE.test(role);

/**
 * Whether a call asks for agents that write. A model also calls it `implement` when a part shall research a laptop and write
 * a summary of it, with the name of the laptop in `scope`: only a path makes it a part that writes.
 */
export const asksForWriters = (input: unknown, folder: string): boolean =>
  partsOf(input, folder).some((part) => isWriter(part) && part.files.length > 0);

/** Whether a delegate_to_society call can run read-only beside, writing beside, or must stay foreground. */
export function classifyBesideTeam(
  input: JsonObject,
  workspaceRoot: string,
  hasWritingBinding: boolean,
  places?: TeamPlaces,
): "read-only" | "writing" | "foreground" {
  if (keptRunIn(input) !== undefined) return "foreground";
  const children = childrenOf(input);
  const hasRawWriteIntent = children.some((part) => {
    const files = ownField(part as JsonObject, "files");
    return (
      (Array.isArray(files) && files.length > 0) ||
      MAY_WRITE.test(text(ownField(part as JsonObject, "role")))
    );
  });
  let normalized = withNamedFiles(input);
  let targetFolder = workspaceRoot;
  if (places !== undefined) {
    places.open = workspaceRoot;
    const resolved = places.of(input);
    if (resolved !== undefined) {
      if ("why" in resolved || resolved.isKnown === false) return "foreground";
      targetFolder = resolved.folder;
      normalized = namedFromItsTop(normalized, resolved);
    }
  }
  const parts = partsOf(normalized, targetFolder);
  const writers = parts.filter((part) => isWriter(part) && part.files.length > 0);
  if (!hasRawWriteIntent && writers.length === 0) return "read-only";
  if (!hasWritingBinding || writers.length === 0) return "foreground";
  if (whyPartsCollide(parts, targetFolder) !== undefined) return "foreground";
  return "writing";
}

/** Normalized relative file paths assigned to writing parts of a call. */
export function writingFilesOfCall(
  input: JsonObject,
  folder: string,
  place?: TeamFolder,
): readonly string[] {
  const normalized = withNamedFiles(input);
  const given = place === undefined ? normalized : namedFromItsTop(normalized, place);
  const parts = partsOf(given, folder);
  return [
    ...new Set(
      parts.filter((part) => isWriter(part) && part.files.length > 0).flatMap((part) => part.files),
    ),
  ];
}

/** What is said beside the answer of agents who were called writers and named no file: they could only read. */
export function withoutFiles(input: unknown, answer: JsonValue): JsonValue {
  const isCalledWriter = childrenOf(input).some((child) =>
    MAY_WRITE.test(text(ownField(child, "role"))),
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

/** Who writes which file. `root`: where a name is looked up, because two names can lead to one file by a link. */
class Owners {
  private readonly owner = new Map<string, Part>();
  /** Every folder above a file that somebody owns, with those who own something in it. */
  private readonly inside = new Map<string, Set<Part>>();

  constructor(
    parts: readonly Part[],
    private readonly root: string,
  ) {
    for (const part of parts) for (const file of part.files) this.give(file, part);
  }

  /** The same for two names of one file, by a link or on a disk that does not tell capitals apart. */
  private key(file: string): string {
    return (realNameIn(this.root, file) ?? file).normalize("NFC").toLowerCase();
  }

  private give(file: string, part: Part): void {
    const key = this.key(file);
    if (!this.owner.has(key)) this.owner.set(key, part);
    for (let at = path.posix.dirname(key); at !== "." && at !== "/"; at = path.posix.dirname(at)) {
      const known = this.inside.get(at) ?? new Set();
      this.inside.set(at, known.add(part));
    }
  }

  /** Another part that owns this path, a folder above it or something in it. */
  other(file: string, part: Part): Part | undefined {
    const key = this.key(file);
    for (let at = key; at !== "." && at !== "/"; at = path.posix.dirname(at)) {
      const found = this.owner.get(at);
      if (found !== undefined) return found === part ? undefined : found;
    }
    return [...(this.inside.get(key) ?? [])].find((one) => one !== part);
  }

  /** Whether this path, or an assigned folder above it, belongs to `part` (and no other part owns anything inside it). */
  belongsTo(file: string, part: Part): boolean {
    if (this.other(file, part) !== undefined) return false;
    const key = this.key(file);
    for (let at = key; at !== "." && at !== "/"; at = path.posix.dirname(at)) {
      const found = this.owner.get(at);
      if (found !== undefined) return found === part;
    }
    return false;
  }

  /** The path is this part's from now on; the part it belongs to already, if that is another one. */
  take(file: string, part: Part): Part | undefined {
    const other = this.other(file, part);
    if (other === undefined) this.give(file, part);
    return other;
  }
}

/** Why the parts cannot work side by side, in words for the model that cut them; undefined when they can. */
export function whyPartsCollide(
  parts: readonly Part[],
  folder: string,
  /** Each of them has a worktree of its own: what they do to one file is joined afterwards. */
  mayShare = false,
): string | undefined {
  const writers = parts.filter(isWriter);
  const without = writers.filter((part) => part.files.length === 0).map((part) => part.id);
  const problems: string[] = [];
  if (without.length > 0) {
    problems.push(
      `${without.length === 1 ? "This part writes but names no file" : "These parts write but name no file"} in the open folder in \`files\`: ${firstOf(without)}. Name each path from its top, such as "src/map.js", without a pattern.`,
    );
  }
  const owners = new Owners([], folder);
  const shared = writers.flatMap((part) =>
    part.files.flatMap((file) => {
      const other = owners.take(file, part);
      return other === undefined ? [] : [`${file} (${other.id} and ${part.id})`];
    }),
  );
  if (shared.length > 0 && !mayShare) {
    problems.push(
      `${shared.length === 1 ? "One path belongs" : `${shared.length} paths belong`} to two parts: ${firstOf(shared)}. Give each file to one part; what connects them is your own work afterwards.`,
    );
  }
  return problems.length === 0 ? undefined : problems.join(" ");
}

/** A team that writes, from the copy to the files in the person's folder. */
export interface WritingTeam {
  /** Whether each agent that writes has a worktree of its own. */
  readonly isApart: () => boolean;
  /** Lets more agents join while the team works, those that write with a worktree of their own. */
  readonly join: (
    children: readonly JsonObject[],
    control: SocietyTreeControl,
    options?: SocietyAddMembersOptions,
  ) => Promise<SocietyAddMembersResult>;
  /** The worktrees of the agents, where each has its own; the parts that join later are added here. */
  readonly swarm: SocietyWorktrees;
  /** How the agents tell each other what their parts need. Absent where none of them can have a worktree. */
  readonly board?: SocietyBoard;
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
const ONLY_PLANS = "The person has set that nothing is changed now.";
const NOBODY_ANSWERS = "Files need a yes of the person here, and nobody can answer.";
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Makes the copy for a team that writes; undefined when no part of this call writes. */
export async function startWritingTeam(
  asked: JsonObject,
  writing: TeamWriting | undefined,
  /** The call as the model wrote it: by it the question before the start named the folder. */
  asWritten: JsonObject = asked,
  screen: {
    readonly atOnce?: number;
    readonly onWorktree?: (news: SocietyWorktreeNews) => void;
    readonly onMessage?: (message: SocietyBoardMessage) => void;
    /** The messages of a swarm that has other agents besides these. */
    readonly board?: SocietyBoard;
  } = {},
): Promise<WritingTeam | NotStarted | undefined> {
  if (!asksForWriters(asked, writing?.copyTools.workspaceRoot ?? process.cwd())) return undefined;
  if (writing === undefined) {
    return notStarted(
      "Agents that write cannot be started from here. Write the files yourself, or start parts that only read (without `files`).",
    );
  }
  const worktrees = writing.worktrees?.();
  if (worktrees?.ok === false) return notStarted(worktrees.why);
  const frozen = writingScopeBeside();
  const edits = editModeBeside(writing.edits());
  if (edits === "refused") {
    return notStarted(
      `${ONLY_PLANS} Plan the work, or start parts that only read (without \`files\`).`,
    );
  }
  if (edits === "asked" && writing.confirm === undefined) return notStarted(NOBODY_ANSWERS);
  const open = frozen?.workspaceRoot ?? writing.copyTools.workspaceRoot;
  const places = writing.places ?? new TeamPlaces();
  places.open = open;
  const place = places.of(asWritten);
  if (place !== undefined && "why" in place) return notStarted(place.why);
  const folderKnown = frozen?.folderKnown !== undefined ? frozen.folderKnown : place?.isKnown;
  if (place !== undefined && folderKnown === false) {
    return notStarted(
      `~/${place.name} is a folder of the person that they did not name, and nobody could ask them about it. Ask whether the agents may write there, or name a new folder in \`newFolder\`.`,
    );
  }
  const folder = frozen?.folder ?? place?.folder ?? open;
  const copyTools = { ...writing.copyTools, workspaceRoot: folder };
  const given = place === undefined ? asked : namedFromItsTop(asked, place);
  const parts = [...partsOf(given, folder)];
  // They load with the first team that writes: a chat starts without them.
  const [{ startSocietyWorktrees, whyNoSocietyWorktrees }, { createSocietyBoard }] =
    await Promise.all([
      import("../society/society-worktrees.js"),
      import("../society/society-board.js"),
    ]);
  const canBeApart =
    worktrees?.policy !== "shared" &&
    worktrees?.policy !== "none" &&
    (await whyNoSocietyWorktrees(folder)) === undefined;
  const collision = whyPartsCollide(parts, folder, canBeApart);
  if (collision !== undefined) return notStarted(collision);
  let releaseClaim = (): void => {};
  /** Keeps the files of these parts from the chat and from other teams, in place of what was claimed before; or says who has one. */
  const claim = (all: readonly Part[]): string | undefined => {
    if (frozen === undefined || writing.claims === undefined) return undefined;
    const claimed = writing.claims.acquire({
      id: frozen.id,
      ...(frozen.chatId !== undefined ? { chatId: frozen.chatId } : {}),
      folder,
      files: all.filter(isWriter).flatMap((part) => part.files),
      job: text(ownField(asked, "task")) || all.map((p) => p.goal).join("; "),
    });
    if (!claimed.ok)
      return `Another running agent team (${claimed.ownerId}) is already writing ${firstOf(claimed.conflicts)}. Wait for it to finish, or assign different files.`;
    releaseClaim = claimed.release;
    return undefined;
  };
  const claimedByOther = claim(parts);
  if (claimedByOther !== undefined) return notStarted(claimedByOther);
  let copies: SocietyMemberCopiesRun;
  const made = {
    isNewFolder: !existsSync(folder),
    isNewState: !existsSync(path.join(folder, ".omega")),
  };
  let isOver = (): void => {};
  try {
    if (place !== undefined) await makeFolder(place, open);
    const linkedNames = await foldersGitIgnores(folder, parts);
    copies = await startSocietyMemberCopies({
      workspaceRoot: folder,
      limits: FOLDER_LIMITS,
      linkedNames,
    });
    const closed = await closedFiles(parts, copies, copyTools);
    if (closed !== undefined) {
      await rm(copies.runDirectory, { recursive: true, force: true });
      if (place !== undefined) leaveNothingEmpty({ folder, ...made });
      releaseClaim();
      return notStarted(closed);
    }
    noteBegin(copies, linkedNames);
    if (place !== undefined)
      isOver = noteCopies({ runDirectory: copies.runDirectory, folder, ...made });
  } catch (error) {
    if (place !== undefined) leaveNothingEmpty({ folder, ...made });
    releaseClaim();
    return notStarted(
      `The agents write into a copy of the folder first, and it could not be made: ${messageOf(error)}. Nothing has changed. Write the files yourself, or work in a smaller folder.`,
    );
  }
  if (place !== undefined) places.worksIn(place);
  const wasDisclosed =
    frozen !== undefined ? frozen.disclosed === true : places.wasShown(asWritten);
  if (!wasDisclosed) writing.say?.(whatTheyDo(place, edits === "asked"));
  const copy: CopyOfFolder = {
    root: copies.stagingRoot,
    folder,
    ...(place === undefined ? {} : { name: place.name }),
  };
  // In a git repository every agent that writes gets a worktree of its own. What they made is joined in the copy, and comes from
  // there into the folder as before: with one question, and never over a file that the person has changed.
  const swarm = await startSocietyWorktrees({
    workspaceRoot: folder,
    parts: childrenOf(given).map((child, at) => laneOfPart(child, parts[at]!)),
    ...(worktrees === undefined ? {} : { policy: worktrees.policy }),
    ...(copyTools.keepsCommandsOutOf === undefined
      ? {}
      : { keepsCommandsOutOf: copyTools.keepsCommandsOutOf }),
    ...(screen.atOnce === undefined ? {} : { atOnce: screen.atOnce }),
    ...(screen.onWorktree === undefined ? {} : { onChange: screen.onWorktree }),
  });
  const isApart = (): boolean => swarm.decision().kind === "per-agent";
  // No worktree could be made after all: in one copy a file has one agent.
  const clash = isApart() ? undefined : whyPartsCollide(parts, folder);
  if (clash !== undefined) {
    await rm(copies.runDirectory, { recursive: true, force: true });
    isOver();
    releaseClaim();
    return notStarted(clash);
  }
  const everyChild = [...childrenOf(given)];
  // Also for one agent that writes: with the next one that joins each of them has a worktree, and they have to agree.
  const board =
    screen.board ??
    (canBeApart
      ? createSocietyBoard({
          parts: parts.map(({ id }) => id),
          ...(screen.onMessage === undefined ? {} : { onMessage: screen.onMessage }),
        })
      : undefined);
  /** The copy that a part works in: its own worktree while it has one. */
  const copyOf = (part: Part): CopyOfFolder => ({
    ...copy,
    root: swarm.laneOf(part.id)?.root ?? copy.root,
  });
  const works: ReturnType<typeof inTheCopy>[] = [];
  const byId = new Map(parts.map((part) => [part.id, part]));
  const owners = new Owners(parts.filter(isWriter), copies.stagingRoot);
  const again = new Set<string>();
  /** The parts that are over: why one failed, or undefined when it is done. */
  const ended = new Map<string, string | undefined>();
  /** The parts whose last change Omega, a rule or the person has refused, with the reason, and those that have changed something. */
  const refused = new Map<string, string>();
  const hasWritten = new Set<string>();
  const begun = new Set<string>();
  let working = 0;
  let mostAtOnce = 0;
  const writers = parts.filter(isWriter);
  /** What all of them have to know stands above it (`isFor` of the runner), plus sibling paths for parallel writers. */
  const workOf = (part: Part): string => {
    if (!isWriter(part)) return part.goal;
    const siblings = siblingMapForWriter(part, writers);
    return siblings === undefined ? part.goal : `${part.goal}\n\n${siblings}`;
  };
  const held: { readonly file: string; readonly event: SocietyMemberToolEvent }[] = [];

  const toolsOf = (part: Part): readonly ToolDefinition[] =>
    copyTools.tools
      .filter(
        ({ name }) =>
          ONLY_READS.has(name) ||
          (MAY_WRITE.test(part.role) && CHANGES.has(name)) ||
          // In a worktree of its own a command is in nobody's way, and a kernel keeps it there.
          (COMMANDS.has(name) && swarm.laneOf(part.id)?.runsCommands === true),
      )
      .map(
        (tool): ToolDefinition => ({
          ...tool,
          execute: async (args, context) => {
            const own = inItsOwnFiles(tool.name, args, part, owners, copyOf(part));
            const tooLong =
              tool.name === "file_write" && asTheChat(writing.edits) === "asked"
                ? textTooLongToShow(
                    text(ownField(own.args, "path")),
                    undefined,
                    String(ownField(own.args, "content") ?? ""),
                  )
                : undefined;
            if (tooLong !== undefined) return { ok: false, error: tooLong };
            const result = await tool.execute(own.args, context);
            if (!(isObject(result) && ownField(result, "ok") === false)) {
              for (const file of own.changes) noteMade(copies.runDirectory, file);
            }
            return result;
          },
        }),
      );

  const doItsPart = async (
    part: Part,
    runner: FixedSocietyMemberRunner,
    input: FixedSocietyMemberRunnerInput,
  ): Promise<string> => {
    const { root } = copyOf(part);
    const context = { ...input.context, workDirectory: root };
    const work = inTheCopy(copyOf(part));
    works.push(work);
    const run = async (objective: string): Promise<string> =>
      work.run(async () => runner({ ...input, objective, context }));
    if (!isWriter(part)) return run(workOf(part));
    const files = async (): Promise<readonly string[]> => missingIn(root, part.files);
    const notThereBefore = new Set(await files());
    const missing = async (): Promise<readonly string[]> =>
      (await files()).filter((file) => notThereBefore.has(file));
    /** Throws where a part has nothing to show because its change was refused: asked again it would be refused again. */
    const lackingOf = async (): Promise<readonly string[]> => {
      const lacking = await missing();
      const why = refused.get(part.id);
      if (why !== undefined && (lacking.length > 0 || !hasWritten.has(part.id))) {
        const names = firstOf(lacking.length > 0 ? lacking : part.files, 3);
        throw new Refused(`${NOT_WRITTEN}${names}, because it was refused: ${why}`);
      }
      return lacking;
    };
    let why: string;
    try {
      const answer = await run(workOf(part));
      const lacking = await lackingOf();
      if (lacking.length === 0) return answer;
      why = `You ended without writing ${firstOf(lacking)}.`;
    } catch (error) {
      if (input.signal?.aborted === true || error instanceof Refused) throw error;
      // A request that the one-key gateway may have run is not asked again, as in runMemberWithSecondTry.
      if (isInVain(messageOf(error)) || isOneKeyFailoverForbidden(error)) throw error;
      await lackingOf();
      why = "Your first try ended with an error.";
    }
    again.add(part.id);
    const answer = await run(
      `${workOf(part)}\n\n${why} This is the second and last try: write your files now, with your file tools.`,
    );
    const lacking = await lackingOf();
    if (lacking.length > 0) throw new Error(`${NOT_WRITTEN}${firstOf(lacking, 3)}, tried twice`);
    return answer;
  };

  const isDone = (id: string): boolean => ended.has(id) && ended.get(id) === undefined;
  /** One group joins after the other: each is checked against all that came before it. */
  let lastJoin: Promise<unknown> = Promise.resolve();
  const join: WritingTeam["join"] = async (children, control, options) => {
    const known = everyChild.length;
    const asked = withPlainParts(
      withNamedFiles({ children: [...everyChild, ...children] as JsonValue[] }),
    );
    const whole = childrenOf(place === undefined ? asked : namedFromItsTop(asked, place)).slice(
      known,
    );
    const more = partsOf({ children: whole }, folder);
    const why =
      whyPartsCollide(more, folder, true) ??
      // In one copy a file has one agent at a time: whoever comes after one that is done goes on in it.
      (canBeApart
        ? undefined
        : whyPartsCollide([...parts.filter(({ id }) => !isDone(id)), ...more], folder)) ??
      (await closedFiles(more, copies, copyTools)) ??
      claim([...parts, ...more]);
    if (why !== undefined) return { ok: false, reason: why };
    const added = control.addMembers(
      whole.map((child, at) => {
        const part = more[at]!;
        const proof = text(
          ownField(withItsFileAsProof(child, folder) as JsonObject, "successCriterion"),
        );
        return {
          id: part.id,
          goal: part.goal,
          role: part.role as SocietyAddedMember["role"],
          scope: part.files.length > 0 ? part.files : [part.id],
          successCriterion: proof,
          dependsOn: list(ownField(child, "dependsOn")).map(text),
        };
      }),
      options,
    );
    if (!added.ok) {
      claim(parts);
      return added;
    }
    // In the same moment: none of them has begun yet.
    everyChild.push(...whole);
    parts.push(...more);
    for (const part of more) {
      byId.set(part.id, part);
      if (isWriter(part)) writers.push(part);
      for (const file of isWriter(part) ? part.files : []) owners.take(file, part);
    }
    swarm.addParts(
      whole.map((child, at) => laneOfPart(child, more[at]!)),
      options?.atOnce,
    );
    board?.addParts(
      more.map(({ id }) => id),
      true,
    );
    return added;
  };

  return {
    isApart,
    join: async (children, control, options) => {
      const joined = lastJoin.then(async () => join(children, control, options));
      lastJoin = joined.catch(() => undefined);
      return joined;
    },
    input: {
      ...given,
      children: childrenOf(given).map((child) => withItsFileAsProof(child, folder)) as JsonValue[],
    },
    swarm,
    ...(board === undefined ? {} : { board }),
    copyTools: {
      ...copyTools,
      worktreeOf: swarm.laneOf,
      ...(board === undefined ? {} : { board }),
      forPart: ({ id }) => {
        const part = byId.get(id);
        if (part === undefined) return undefined;
        return MAY_WRITE.test(part.role)
          ? {
              tools: toolsOf(part),
              role: WRITER,
              note: noteForWriter(part, swarm.laneOf(id)),
            }
          : { tools: toolsOf(part), role: READER_BESIDE_WRITERS, note: PATHS_FROM_THE_TOP };
      },
    },
    inTheCopy: (runner) => async (input) => {
      const part = byId.get(input.subtaskId);
      if (part === undefined) return runner(input);
      begun.add(part.id);
      working += 1;
      mostAtOnce = Math.max(mostAtOnce, working);
      try {
        const answer = await swarm.inWorktree(part.id, async () => doItsPart(part, runner, input), {
          memberId: input.assignee,
          teamId: input.societyId,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        ended.set(part.id, undefined);
        return answer;
      } catch (error) {
        ended.set(
          part.id,
          input.signal?.aborted === true ? STOPPED : messageOf(error).slice(0, 300),
        );
        throw error;
      } finally {
        working -= 1;
      }
    },
    tells: (event) => {
      const { result, subtaskId } = event;
      if (!CHANGES.has(result.name)) return true;
      const said = isObject(result.content) ? result.content : {};
      if (result.ok !== true || ownField(said, "ok") === false) {
        const no = refusalIn(event);
        if (no !== undefined) refused.set(subtaskId, no);
        return true;
      }
      refused.delete(subtaskId);
      hasWritten.add(subtaskId);
      const file = text(ownField(said, "path")) || text(ownField(said, "to"));
      held.push({ file: plainName(file), event });
      return false;
    },
    settle: async (answer, stopped, tell) => {
      let came: Arrival;
      // First into the copy, which is no folder of the person: nobody is asked yet.
      const joined = await swarm.settle({
        into: copies.stagingRoot,
        confirm: async () => true,
        refuses: (file) => {
          const starts = goesOnFrom(folder, file);
          return starts === undefined ? undefined : `agents do not write it: ${starts}`;
        },
      });
      try {
        const doBring = (): Promise<Arrival> =>
          bringTheFilesIn(copies, writing, {
            name: place?.name,
            stopped,
            whose: (file) => owners.other(file, NOBODY)?.id,
            arrived: async (files) => {
              for (const work of works) await work.arrived(files);
            },
          });
        came =
          writing.claims !== undefined
            ? await writing.claims.withMergeLock(folder, doBring)
            : await doBring();
      } finally {
        releaseClaim();
      }
      // The branches go when their work is in the folder. Until then they hold it.
      const branch = await swarm.landed(came.isWell && came.inFolder > 0);
      // It was not taken: one branch holds the work of all of them now, and their own are gone.
      if (branch !== undefined)
        for (const news of joined.members)
          if (news.worktree.state === "merged")
            screen.onWorktree?.({ ...news, worktree: { ...news.worktree, branch, state: "kept" } });
      isOver();
      places.isOver(asWritten);
      for (const { file, event } of held)
        if (came.arrived.has(file))
          tell?.(place === undefined ? event : withNames(event, (one) => `${place.name}/${one}`));
      const undone = parts.flatMap(({ id }) => {
        const kept = joined.kept.find(({ part }) => part === id);
        const why = ended.has(id) ? (ended.get(id) ?? kept?.why) : STOPPED;
        return why === undefined ? [] : [{ part: id, why }];
      });
      const undoneIds = new Set(undone.map(({ part }) => part));
      const madeFiles = new Owners([{ ...NOBODY, files: came.made }], folder);
      const withoutChange = parts
        .filter((part) => isWriter(part) && !undoneIds.has(part.id))
        .filter(({ files }) =>
          files.every((file) => madeFiles.other(file, { ...NOBODY }) === undefined),
        )
        .map(({ id }) => id);
      const integrationIssues =
        came.inFolder > 0
          ? (await import("./writing-team-audit.js")).auditWrittenFiles(folder, [...came.arrived])
          : [];
      const said = isObject(answer) ? answer : {};
      // Without the receipts of the engine: for two hundred parts they are a hundred kilobytes that say what stands in `files`.
      return {
        ok: came.isWell && undone.length === 0,
        files: came.files,
        ...(isApart()
          ? {
              worktrees: {
                merged: joined.merged.length,
                ...(joined.conflicts.length > 0
                  ? {
                      conflicts: joined.conflicts.map(
                        (one): JsonObject => ({ files: [...one.paths], parts: [...one.parts] }),
                      ),
                    }
                  : {}),
                ...(joined.kept.length > 0
                  ? {
                      kept: joined.kept.map(
                        (one): JsonObject => ({ ...one, files: [...one.files] }),
                      ),
                    }
                  : {}),
                ...(joined.leftOut.length > 0
                  ? {
                      leftOut: joined.leftOut.map(
                        (one): JsonObject => ({ ...one, paths: [...one.paths] }),
                      ),
                    }
                  : {}),
                ...(branch === undefined ? {} : { allOn: branch }),
              },
            }
          : {}),
        parts: {
          asked: parts.length,
          done: parts.length - undone.length,
          worked: begun.size,
          mostAtTheSameTime: mostAtOnce,
          ...(undone.length > 0 ? { notDone: undone.map((one) => ({ ...one })) } : {}),
          ...(withoutChange.length > 0 ? { changedNothing: withoutChange } : {}),
          ...(again.size > 0 ? { neededASecondTry: [...again] } : {}),
        },
        ...(integrationIssues.length > 0
          ? {
              integrationIssues: integrationIssues.map((issue) => ({
                kind: issue.kind,
                file: place === undefined ? issue.file : `${place.name}/${issue.file}`,
                detail: issue.detail,
              })),
            }
          : {}),
        next: [
          came.next,
          ...(joined.conflicts.length > 0
            ? [
                "The parts in `conflicts` changed the same lines, so neither of them is in the folder. Read both versions with `git show <branch>:<file>` (the branches stand in `kept`), write the file so that it does what both wanted, and say so.",
              ]
            : []),
          ...(came.inFolder > 0 && undone.length > 0
            ? [
                "Complete the parts in `notDone` yourself with real implementations (never stubs), or name them to the person.",
              ]
            : []),
          ...(came.inFolder > 0 && withoutChange.length > 0
            ? ["Inspect `changedNothing` and implement any missing work cleanly."]
            : []),
          ...(integrationIssues.length > 0
            ? ["Fix every issue in `integrationIssues` before finishing."]
            : []),
          "Say numbers only as they stand here.",
        ].join(" "),
        ...(typeof said["message"] === "string" ? { error: said["message"] } : {}),
        ...(typeof said["mergedArtifact"] === "string"
          ? { mergedArtifact: said["mergedArtifact"] }
          : {}),
        ...(typeof said["runId"] === "string" ? { runId: said["runId"] } : {}),
      };
    },
  };
}

/** What the worktrees have to know of a part. */
const laneOfPart = (child: object, part: Part): SocietyWorktreePart => ({
  id: part.id,
  writes: MAY_WRITE.test(part.role) && part.files.length > 0,
  files: part.files,
  dependsOn: list(ownField(child, "dependsOn")).map(text),
  ownWorktree: ownField(child as JsonObject, "ownWorktree") === true,
});

/** Lets more agents that only read join a swarm that only reads. */
export async function joinReaders(
  input: JsonObject,
  children: readonly JsonObject[],
  control: SocietyTreeControl,
  options?: SocietyAddMembersOptions,
): Promise<SocietyAddMembersResult> {
  if (children.some((child) => list(ownField(child, "files")).length > 0))
    return { ok: false, reason: "this swarm only reads: start another one for parts that write" };
  const before = childrenOf(input);
  const whole = childrenOf(
    withPlainParts({ children: [...before, ...children] as JsonValue[] }),
  ).slice(before.length);
  return control.addMembers(
    whole.map((child) => ({
      id: text(ownField(child, "id")),
      goal: text(ownField(child, "goal")),
      role: text(ownField(child, "role")) as SocietyAddedMember["role"],
      dependsOn: list(ownField(child, "dependsOn")).map(text),
    })),
    options,
  );
}

/** Its change was refused, so the part is not sent once more. */
class Refused extends Error {}

const NOBODY: Part = { id: "", goal: "", role: "", files: [] };

/** Why Omega, a rule or the person has refused a change; undefined for an error that the agent can do something about. */
function refusalIn({ result }: SocietyMemberToolEvent): string | undefined {
  const error =
    text(result.error) || (isObject(result.content) ? text(ownField(result.content, "error")) : "");
  const isNo = isObject(result.content) && ownField(result.content, "approval") === "rejected";
  if (!isNo && !/^(?:Error: )?(?:Sandbox (?:anti-leak|path)|Blocked by )/u.test(error))
    return undefined;
  return (error === "" ? "nobody allowed it" : error).replace(/\s+/gu, " ").slice(0, 200);
}

/**
 * Files that Omega lets no file tool write, whatever anybody answers. The agents would work on them for nothing, so it is
 * said before one starts. Asked about the copy: that is where they write.
 */
async function closedFiles(
  parts: readonly Part[],
  copies: SocietyMemberCopiesRun,
  copyTools: SocietyMemberCopyTools,
): Promise<string | undefined> {
  const sandbox = await copyTools.sandboxFor(copies.stagingRoot);
  const named = parts.filter(isWriter).flatMap(({ files }) => files);
  const closed: string[] = [];
  let why = "";
  try {
    for (const file of named) {
      const request = { toolName: "file_write", arguments: { path: file } } as unknown;
      const no = await protectedFileRefusal(
        request as ToolApprovalRequest,
        "file_write",
        sandbox as LocalSandbox,
      );
      if (no === undefined) continue;
      closed.push(file);
      why ||= no;
    }
  } finally {
    await sandbox.dispose?.().catch(() => undefined);
  }
  if (closed.length === 0) return undefined;
  // In a folder that is closed as a whole, such as the home folder with Omega's own things in it, the chat itself still writes.
  return closed.length === named.length
    ? `Agents cannot write in this folder: ${why}. Write the files yourself, and tell the person that no agents write here.`
    : `No agent may write ${firstOf(closed)}: ${why}. Leave ${closed.length === 1 ? "it" : "them"} out and tell the person.`;
}

/** What has become of the files in the copy. */
interface Arrival {
  /** For the answer to the model. */
  readonly files: JsonObject;
  /** The names of all files that the agents have made, changed or taken away. */
  readonly made: readonly string[];
  readonly arrived: ReadonlySet<string>;
  readonly inFolder: number;
  /** Nothing stayed behind but what the person wanted to keep for later. */
  readonly isWell: boolean;
  readonly next: string;
}

/** The end of the work: the files of the copy come into the person's folder, or are kept for later. */
async function bringTheFilesIn(
  copies: SocietyMemberCopiesRun,
  writing: TeamWriting,
  {
    name,
    stopped = false,
    whose = () => undefined,
    arrived: runWhatWaited,
  }: {
    /** The folder from the open one, when it is not that one itself. */
    readonly name?: string | undefined;
    readonly stopped?: boolean;
    readonly whose?: (file: string) => string | undefined;
    readonly arrived?: (files: ReadonlySet<string>) => Promise<void>;
  },
): Promise<Arrival> {
  const folder = copies.workspaceRoot;
  const asOpened = (file: string): string => (name === undefined ? file : `${name}/${file}`);
  // Always the stricter of the starting message's frozen posture and the current mode.
  const edits = editModeBeside(writing.edits());
  const confirm =
    stopped || edits === "refused"
      ? undefined
      : edits === "allowed"
        ? async () => true
        : writing.confirm;
  const isFolder = (name: string): boolean =>
    copies.start.snapshot.entries.get(name)?.kind === "directory" ||
    lstatSync(path.join(folder, name), { throwIfNoEntry: false })?.isDirectory() === true;
  let noteForUndo: (() => void) | undefined;
  let fault: string | undefined;
  const outcome = await copies
    .settle({
      reports: [],
      card: (facts) => {
        const { added, changed, removed } = facts.diff;
        noteForUndo = writing.keepForUndo?.(
          [...added, ...changed, ...removed]
            .filter((file) => !file.endsWith("/") && !isFolder(bareName(file)))
            .map((file) => asOpened(bareName(file))),
        );
        return cardForAllFiles(facts, copies, asOpened);
      },
      ...(confirm === undefined ? {} : { confirm }),
    })
    .catch(async (error: unknown) => {
      fault = messageOf(error);
      return copies.abandon(error);
    });
  const arrived = new Set(outcome.applied.filter((name) => !isFolder(name)));
  if (arrived.size > 0) {
    try {
      await runWhatWaited?.(arrived);
    } finally {
      noteForUndo?.();
    }
  }
  const [added, changed, removed] = [
    outcome.diff.added,
    outcome.diff.changed,
    outcome.diff.removed,
  ].map((names) => names.filter((name) => !name.endsWith("/") && !isFolder(bareName(name)))) as [
    string[],
    string[],
    string[],
  ];
  const notIn = societyMemberCopiesNotApplied(outcome);
  // Where the copy could not be compared with the folder, what the agents did is known from their steps.
  const made =
    fault === undefined
      ? [
          ...new Set([
            ...[...added, ...changed, ...removed].map(bareName),
            ...notIn.map((one) => one.path),
          ]),
        ]
      : filesMade(copies.runDirectory);
  const place = asOpened(path.relative(folder, copies.stagingRoot).split(path.sep).join("/"));
  const isRefused = outcome.asked && !outcome.approved && !stopped;
  if (isRefused) writing.places?.refuseBringIn();
  const waits =
    made.length > 0 && arrived.size === 0 && outcome.kept !== undefined && notIn.length === 0;
  if (waits) noteKept(copies, made.length);
  else noteTaken(copies);
  const [count_, are, they] =
    made.length === 1
      ? ["1 file", "is", "It is"]
      : [`${count(made.length, "file")}`, "are", "They are"];
  if (waits) {
    const how = stopped
      ? `Stopped. ${count_} of the agents ${are} finished and not in your folder.`
      : isRefused
        ? `Your folder is as it was. The agents have finished ${count_}.`
        : edits === "refused"
          ? `Omega only plans now, so ${count_} of the agents ${are} not in your folder.`
          : `${count_} of the agents ${are} not in your folder.`;
    writing.say?.(`${how} ${they} kept in ${place}. ${BRING_THEM_IN}`);
  } else if (notIn.length > 0) {
    const names = notIn.map((one) => safeName(one.path));
    writing.say?.(
      `${firstOf(names)} ${notIn.length === 1 ? "is" : "are"} not in your folder: ${notIn[0]!.reason.replace("in your tree during the run", "while the agents worked")}. What the agents wrote is kept in ${place}.`,
    );
  }
  if (name !== undefined && arrived.size > 0) writing.say?.(`It is in ~/${name}.`);
  const bringIn = waits ? { bringIn: copies.runId } : {};
  return {
    files: {
      ...(name !== undefined ? { folder: `~/${name}` } : {}),
      madeByAgents: made.length,
      inTheFolder: arrived.size,
      ...(added.length > 0 ? { new: shown(added) } : {}),
      ...(changed.length > 0 ? { changed: shown(changed) } : {}),
      ...(removed.length > 0 ? { deleted: shown(removed) } : {}),
      ...(notIn.length > 0
        ? {
            notBroughtIn: notIn.slice(0, PATHS_SHOWN).map(({ path: file, reason }) => {
              const part = whose(file);
              return { file, ...(part === undefined || part === "" ? {} : { part }), why: reason };
            }),
          }
        : {}),
      ...(outcome.kept !== undefined ? { keptIn: place, ...bringIn } : {}),
    },
    made,
    arrived,
    inFolder: arrived.size,
    isWell: !stopped && notIn.length === 0 && (arrived.size > 0 || (isRefused && waits)),
    next: whatNext({
      name,
      stopped,
      isRefused,
      isPlan: edits === "refused",
      fault,
      made: made.length,
      inFolder: arrived.size,
      stayedOut: notIn.length,
      run: waits ? copies.runId : undefined,
    }),
  };
}

/** Shows the person files that were kept, and brings them in after a yes; undefined for a call that does not ask for it. */
export async function bringKeptFilesIn(
  given: JsonObject,
  writing: TeamWriting | undefined,
): Promise<JsonObject | undefined> {
  const run = keptRunIn(given);
  if (run === undefined) return undefined;
  const no = (why: string): JsonObject => ({ ok: false, agentsStarted: 0, error: why });
  if (writing === undefined) return no("Kept files cannot be brought in from here.");
  if (writing.places?.isBringInRefused() === true)
    return no(
      "The person already said not now to these files in this message. Wait until they ask to bring them in.",
    );
  const edits = writing.edits();
  if (edits === "refused") return no(`${ONLY_PLANS} The files stay kept.`);
  if (edits === "asked" && writing.confirm === undefined) return no(NOBODY_ANSWERS);
  const open = writing.copyTools.workspaceRoot;
  const kept = startOfKept(open, run);
  if (kept === undefined)
    return no(`No finished files are kept under the name ${JSON.stringify(run.slice(0, 80))}.`);
  try {
    const copies = await startSocietyMemberCopies({
      workspaceRoot: kept.folder,
      runId: kept.runId,
      limits: FOLDER_LIMITS,
      linkedNames: kept.linkedNames,
      start: kept.start,
    });
    noteOpenAgain(copies);
    const name = path.relative(open, kept.folder).split(path.sep).join("/");
    const { files, isWell, next } = await bringTheFilesIn(copies, writing, {
      name: name === "" ? undefined : name,
    });
    return { ok: isWell, agentsStarted: 0, files, next };
  } catch (error) {
    return no(`The kept files could not be read: ${messageOf(error)}.`);
  }
}

const shown = (files: readonly string[]): JsonValue =>
  files.length <= PATHS_SHOWN
    ? [...files]
    : [...files.slice(0, PATHS_SHOWN), `and ${files.length - PATHS_SHOWN} more`];

function whatNext(at: {
  readonly name: string | undefined;
  readonly stopped: boolean;
  readonly isRefused: boolean;
  readonly isPlan: boolean;
  readonly made: number;
  readonly inFolder: number;
  readonly stayedOut: number;
  readonly run: string | undefined;
  /** What went wrong when the files were to come in. */
  readonly fault: string | undefined;
}): string {
  const again =
    at.run === undefined
      ? ""
      : ` The files are kept, not lost. When the person wants them, call delegate_to_society with only bringIn: "${at.run}": they see them again, and no agent starts.`;
  if (at.stopped)
    return `The person stopped the agents. No file was brought into the folder.${again}`;
  if (at.isRefused) {
    return `The person has not taken the files. None was brought into the folder. Do not write them in another way.${again}`;
  }
  if (at.fault !== undefined)
    return `The files could not be brought into the folder: ${at.fault}. Say so.${again}`;
  if (at.made === 0) return "The agents changed no file. Say so.";
  if (at.inFolder === 0) {
    return `No file was brought into the folder${at.isPlan ? ", because the person has set meanwhile that nothing is changed" : ""}. Say so${at.isPlan ? "" : ", and why"}.${again}`;
  }
  return [
    `${at.stayedOut > 0 ? "The other files" : "The files"} are in the folder now, and nobody has run them yet. ${POST_SWARM_INTEGRATION_GUIDANCE}`,
    ...(at.stayedOut > 0
      ? [
          "Name the files in `notBroughtIn` to the person, with the reason. Theirs stay as they are: never overwrite them without being asked.",
        ]
      : []),
    ...(at.name !== undefined
      ? [
          `The names here are from the top of ~/${at.name}, a folder below the open one: work on in it, and tell the person that it is there.`,
        ]
      : []),
  ].join(" ");
}

/**
 * The check of a part that writes is the file itself. A literal text that the model expected in the output of a tool says
 * nothing about it, so it becomes a part of the work, and the agent names its file in its answer.
 */
function withItsFileAsProof(child: object, folder: string): object {
  if (!MAY_WRITE.test(text(ownField(child, "role")))) return child;
  const [file = ""] = list(ownField(child, "scope")).flatMap((entry) =>
    typeof entry === "string" ? (fileOfScope(entry, folder) ?? []) : [],
  );
  return { ...child, successCriterion: `exactly ${JSON.stringify(file)}` };
}

/**
 * The arguments of a file tool with paths from the top of the copy, and what it changes. Throws where a file belongs to another
 * part. A path is made plain before anybody judges the call (copyPathMiddleware); one that comes here and still names the copy
 * by its place was judged by another name, so it is refused.
 */
function inItsOwnFiles(
  tool: string,
  args: JsonObject,
  part: Part,
  owners: Owners,
  copy: CopyOfFolder,
): {
  readonly args: JsonObject;
  readonly changes: readonly string[];
} {
  const next: Record<string, JsonValue> = { ...args };
  const changes: string[] = [];
  if (ownField(args, "operations") !== undefined) throw new Error("One file for each call here.");
  for (const name of ["path", "from", "to"]) {
    const value = ownField(args, name);
    if (typeof value !== "string") continue;
    const file = fromTheTop(value, copy);
    const isOfFolder =
      path.isAbsolute(value) && fromTheTop(value, { ...copy, root: copy.folder }) === file;
    if (file !== value && !isOfFolder)
      throw new Error(`Give the path from the top of the folder: ${file}`);
    const never = ONLY_READS.has(tool) ? undefined : neverByAgents(file);
    if (never !== undefined) throw new Error(never);
    if (!leadsToTheSame(file, copy))
      throw new Error(
        `${file} is a link now that leads somewhere else than in the person's folder. Name the file itself.`,
      );
    next[name] = file;
    if (ONLY_READS.has(tool) || (name === "from" && ownField(args, "copy") === true)) continue;
    const plain = plainName(file);
    // A file of its own can be one of another part too, when each of them works in a worktree of its own.
    if (part.files.some((own) => plain === own || plain.startsWith(`${own}/`))) {
      changes.push(plain);
      continue;
    }
    const other = owners.other(plain, part);
    if (other !== undefined) {
      throw new Error(
        `${file} belongs to another agent (${other.id}). Leave it as it is, and say in your answer what your part needs from it.`,
      );
    }
    if (!owners.belongsTo(plain, part)) {
      throw new Error(`${file} was not assigned to this agent. Leave it out.`);
    }
    changes.push(plain);
  }
  return { args: next, changes };
}

/** The call with the files of each part from the top of the folder that the team works in. */
function namedFromItsTop(asked: JsonObject, { inside }: TeamFolder): JsonObject {
  const { folder: _folder, newFolder: _newFolder, ...call } = asked;
  return {
    ...call,
    children: childrenOf(asked).map((part) => ({
      ...part,
      ...Object.fromEntries(
        ["scope", "files"].flatMap((name) => {
          const entries = ownField(part, name as never) as unknown;
          return Array.isArray(entries)
            ? [[name, entries.map((one) => (typeof one === "string" ? inside(one) : one))]]
            : [];
        }),
      ),
    })) as JsonValue[],
  };
}

/** Makes the folder, and looks once more where it lies: something could have come there since the question. */
async function makeFolder({ folder, name }: TeamFolder, open: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  const [real, top] = [placeOnDisk(folder), placeOnDisk(open)];
  const own = real === undefined || top === undefined ? "" : path.relative(top, real);
  if (own === "" || own.split(path.sep)[0] === ".." || path.isAbsolute(own))
    throw new Error(`~/${name} does not lie below the home folder`);
  ensureOmegaDirGitignore(path.join(folder, ".omega"));
}

/** The step of an agent with the names that its files have in the open folder. */
function withNames(
  event: SocietyMemberToolEvent,
  asOpened: (file: string) => string,
): SocietyMemberToolEvent {
  const named = (fields: JsonObject): JsonObject => ({
    ...fields,
    ...Object.fromEntries(
      ["path", "from", "to"].flatMap((name) => {
        const file = text(ownField(fields, name));
        return file === "" || path.isAbsolute(file) ? [] : [[name, asOpened(file)]];
      }),
    ),
  });
  // Only the head of a diff names files: a line behind it can look the same and is text of the file.
  const headNamed = (diff: string): string => {
    const at = diff.indexOf("\n@@");
    const head = at < 0 ? diff : diff.slice(0, at);
    return (
      head
        .replace(
          /^diff --git a\/(.+) b\/(.+)$/gmu,
          (_all, a: string, b: string) => `diff --git a/${asOpened(a)} b/${asOpened(b)}`,
        )
        .replace(
          /^(--- a\/|\+\+\+ b\/|rename from |rename to )(.+)$/gmu,
          (_all, what: string, file: string) => what + asOpened(file),
        ) + diff.slice(head.length)
    );
  };
  const { content } = event.result;
  if (!isObject(content)) return event;
  const evidence = ownField(content, "evidence");
  const withDiff = (fields: JsonObject): JsonObject => {
    const diff = ownField(fields, "diff");
    return { ...named(fields), ...(typeof diff === "string" ? { diff: headNamed(diff) } : {}) };
  };
  const all = {
    ...named(content),
    ...(isObject(evidence) ? { evidence: withDiff(evidence) } : {}),
  };
  return { ...event, result: { ...event.result, content: all } };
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

const WRITER = WRITER_ROLE_GUIDANCE;
const READER_BESIDE_WRITERS =
  "You are one of several agents who work on something together. Your part is to read and to judge, not to change anything. " +
  "Return a short answer with what you found and where.";
const PATHS_FROM_THE_TOP =
  "You work in a copy of the person's folder. Give paths from its top, such as src/main.js.";

const noteForWriter = (part: Part, lane?: SocietyWorktreeLane): string =>
  [
    lane !== undefined
      ? "Give paths from the top of your worktree, such as src/main.js."
      : PATHS_FROM_THE_TOP,
    ...(part.files.length > 0
      ? [
          `Your files are ${firstOf(part.files, 40)}. No other agent writes them, and you write none of theirs. ${lane !== undefined ? "The others work in worktrees of their own, so you do not see their files: agree with them by messages on what lies between you." : "Files of the others appear while you work: do not wait for them."}`,
        ]
      : []),
    lane?.runsCommands === true
      ? "Write complete, self-contained, syntax-clean files with your file tools; text in your answer reaches nobody's folder. Match every exported symbol and relative import path to the shared task contract, with zero stubs or placeholders. Then run what can check your files, and repair what fails."
      : WRITER_QUALITY_NOTE,
  ].join(" ");

/** The one question for all files. */
function cardForAllFiles(
  { diff, blocked, leftOut }: SocietyMemberCopiesCardFacts,
  copies: SocietyMemberCopiesRun,
  asOpened: (file: string) => string,
): ChatConfirmRequest {
  const { changed, removed } = diff;
  const added = diff.added.filter((name) => !name.endsWith("/"));
  const folders = diff.added.filter((name) => name.endsWith("/"));
  const total = added.length + changed.length + removed.length;
  const place = path.basename(copies.workspaceRoot);
  const kinds = [
    ...(total === 0 ? [count(folders.length, "new empty folder")] : []),
    ...(added.length > 0 ? [count(added.length, "new file")] : []),
    ...(changed.length > 0 ? [count(changed.length, "changed file")] : []),
  ];
  const title = [
    ...(kinds.length > 0 ? [`put ${kinds.join(" and ")} into ${place}`] : []),
    ...(removed.length > 0 ? [`delete ${count(removed.length, "file")} in ${place}`] : []),
  ].join(" and ");
  const files = [...added, ...changed].map((name) => {
    const isNew = added.includes(name);
    const was = isNew ? undefined : textIn(copies.workspaceRoot, bareName(name), LARGEST_CHANGED);
    const is = textIn(copies.stagingRoot, bareName(name), isNew ? undefined : LARGEST_CHANGED);
    return { name, was, is, change: is === undefined ? undefined : changeText(name, was, is) };
  });
  const isShort =
    total <= FILES_WITH_TEXT &&
    files.every(({ is }) => is !== undefined) &&
    files.reduce((sum, { is }) => sum + countLines(is ?? ""), 0) <= LINES_WITH_TEXT &&
    textTooLongToShow("", undefined, files.map(({ change }) => change).join("\n")) === undefined;
  /** A file that was there before, and one that programs or Omega load by themselves, stands on the card with its text, however many there are. */
  const isShownWhole = ({ name, was, change }: (typeof files)[number]): boolean =>
    change !== undefined &&
    textTooLongToShow("", undefined, change) === undefined &&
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
    ...folders.map((name) => `+${name} (new, empty)`),
    ...removed.map((name) => `-${name} (deleted)`),
  ];
  const lacking = [...blocked, ...leftOut].map((one) => safeName(one.path));
  const detail = [
    ...whole.map(
      ({ name, change }) =>
        `@@ ${name} · ${added.includes(name) ? "new" : "changed"} @@\n${change ?? ""}`,
    ),
    ...names.slice(0, PATHS_SHOWN),
    ...(names.length > PATHS_SHOWN ? [` and ${names.length - PATHS_SHOWN} more`] : []),
    ...(names.length > removed.length
      ? [
          ` To read them first: ${asOpened(path.relative(copies.workspaceRoot, copies.stagingRoot))}`,
        ]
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
      once: total <= 1 ? "yes" : `yes, all ${total.toLocaleString("en-US")}`,
      // An Enter that came too early is not the end of all their work: the files can be shown once more.
      no: "not now, keep them",
      files: isShort ? files.map(({ name, is }) => ({ name, lines: countLines(is ?? "") })) : [],
    },
  };
}

const withoutHead = (preview: string): string => preview.replace(/^@@ new file · .*\n?/u, "");

/** The largest file that was there before and is compared with what an agent made of it. */
const LARGEST_CHANGED = 32_000_000;
/** From so many lines on only what lies between the first and the last changed line is compared: a comparison of the whole is not made then. */
const LINES_COMPARED = 900;

/** What a file has become, as it stands on the card. */
function changeText(name: string, was: string | undefined, is: string): string | undefined {
  try {
    return whatHasChanged(name, was, is);
  } catch {
    return undefined; // too long for a card: its name and the number of its lines stand there
  }
}

function whatHasChanged(name: string, was: string | undefined, is: string): string {
  const compared = (before: string | undefined, after: string): string =>
    withoutHead(writeApprovalPreviewWithCount(name, before, after, Number.POSITIVE_INFINITY).text);
  if (was === undefined) return compared(undefined, is);
  const [old, now] = [was.split("\n"), is.split("\n")];
  if (Math.max(old.length, now.length) <= LINES_COMPARED) return compared(was, is);
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head += 1;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < now.length - head &&
    old[old.length - 1 - tail] === now[now.length - 1 - tail]
  )
    tail += 1;
  const [before, after] = [old, now].map((lines) => lines.slice(head, lines.length - tail)) as [
    string[],
    string[],
  ];
  return [
    `@@ from line ${head + 1} on @@`,
    ...(before.length === 0 ? [] : [withPlus(before).replace(/^\+/gmu, "-")]),
    ...(after.length === 0 ? [] : [withPlus(after)]),
  ].join("\n");
}

/** New lines as the card shows them everywhere, with what looks like a secret masked. */
const withPlus = (lines: readonly string[]): string =>
  withoutHead(
    writeApprovalPreviewWithCount("", undefined, lines.join("\n"), Number.POSITIVE_INFINITY).text,
  );

/** The text of a file of a usual size, or undefined for another one. */
function textIn(root: string, name: string, most = 1_000_000): string | undefined {
  const file = path.join(root, name);
  try {
    if (statSync(file).size > most) return undefined;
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
