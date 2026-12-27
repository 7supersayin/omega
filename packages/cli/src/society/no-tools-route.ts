/**
 * The files of a goal, on the routes of `omega society run` whose members have no tools: `fixed` and `tree` (only
 * `--member-copies` gives them some). A file that the goal names goes along with it, as a file named with `@` does in
 * the chat: up to the same number of lines, never a protected one, and with the keys in it masked. A member is given its own
 * part of the goal and not the goal, so the files stand in its message too. A goal whose files cannot go along is not done
 * there, whatever the members wrote about them, and the run says so.
 *
 * All of it is judged by the goal and the disk, never by the words of a model.
 */
import { statSync } from "node:fs";
import path from "node:path";
import {
  LocalSandbox,
  screenToolResultSecrets,
  type ModelProvider,
  type ModelRequest,
} from "@omega/core";
import { ownCopyOf } from "../chat/inner-waits.js";
import { contentToText } from "../chat/utils.js";
import { chatSandboxPolicy } from "../chat/sandbox-policy.js";
import { holdsSecrets } from "../chat/looking-commands.js";
import { societyGoalNeedsWorkspace, workspacePathsNamed } from "./member-output-check.js";

/** As many lines as the chat takes of a file named with `@`. A longer one would go along in part, and the answer would be about a part. */
const MOST_LINES = 400;
/** All files of one goal together: every call of the run carries them. */
const MOST_BYTES = 100_000;
const MOST_NAMED = 3;

interface Ran {
  readonly text: string;
  readonly deliverable: boolean;
  readonly partsMissing?: string;
}

export interface GoalWithFiles {
  /** What the members are given. */
  readonly goal: string;
  /** The files that go along, as they stand in the goal. */
  readonly files?: string;
  /** Which files go along and what is masked in them, in words. */
  readonly along?: string;
  /** The files and folders that the goal needs and that nobody can open, in one phrase. */
  readonly missing?: string;
}

export async function goalWithItsFiles(goal: string, root: string): Promise<GoalWithFiles> {
  const base = path.resolve(root);
  const named = [...new Set(workspacePathsNamed(goal.slice(0, 20_000), base))];
  if (named.length === 0)
    return societyGoalNeedsWorkspace(goal, base)
      ? { goal, missing: "the files of this folder" }
      : { goal };
  const sandbox = new LocalSandbox({ ...chatSandboxPolicy(base), unattended: true });
  const [blocks, along, missing]: [string[], string[], string[]] = [[], [], []];
  let [room, masked] = [MOST_BYTES, 0];
  for (const file of named) {
    const name = path.relative(base, file).split(path.sep).join("/");
    const text = await textOf(sandbox, file, name, room);
    if (text === undefined) missing.push(name);
    else if (text.trim() === "" || !goal.includes(text.trim())) {
      const screened = screenToolResultSecrets({ text });
      const { text: shown } = screened.value as { readonly text: string };
      room -= Buffer.byteLength(text);
      masked += Math.max(screened.spans, screened.redactions);
      blocks.push(`<file path="${name}">\n${shown}\n</file>`);
      along.push(name);
    }
  }
  const keys =
    masked === 1 ? " (1 secret is masked)" : masked > 1 ? ` (${masked} secrets are masked)` : "";
  const go = along.length === 1 ? "goes" : "go";
  const files = `Referenced files:\n${blocks.join("\n\n")}`;
  return {
    goal: blocks.length === 0 ? goal : `${goal}\n\n${files}`,
    ...(along.length === 0
      ? {}
      : { files, along: `${phrase(along, "and")} ${go} along with the goal${keys}` }),
    ...(missing.length === 0 ? {} : { missing: phrase(missing, "or") }),
  };
}

/** `provider` for such a run: a call whose messages do not hold the files of the goal gets them behind its last message. */
export function withFilesInEachCall(
  provider: ModelProvider,
  { files }: GoalWithFiles,
): ModelProvider {
  if (files === undefined) return provider;
  const { generate, stream } = provider;
  const given = (request: ModelRequest): ModelRequest => {
    const { messages } = request;
    if (messages.some(({ content }) => contentToText(content).includes(files))) return request;
    const at = messages.map(({ role }) => role).lastIndexOf("user");
    if (at < 0) return request;
    const { content } = messages[at]!;
    const more = `\n\nThe goal of the whole team names these files. This is their text, and there is no way to open others.\n${files}`;
    const last = {
      ...messages[at]!,
      content:
        typeof content === "string"
          ? `${content}${more}`
          : [...content, { type: "text" as const, text: more.trimStart() }],
    };
    // A request can carry more than its enumerable fields.
    return Object.create(Object.getPrototypeOf(request) as object | null, {
      ...Object.getOwnPropertyDescriptors(request),
      messages: {
        value: messages.map((message, index) => (index === at ? last : message)),
        enumerable: true,
        writable: true,
        configurable: true,
      },
    }) as ModelRequest;
  };
  const copy = ownCopyOf(provider);
  copy.generate = (request) => generate.call(provider, given(request));
  if (stream !== undefined) copy.stream = (request) => stream.call(provider, given(request));
  return copy;
}

/** What stderr says before the first model call. */
export const filesNotice = (
  route: string,
  { along, missing }: GoalWithFiles,
): readonly string[] => [
  ...(along === undefined ? [] : [`${along}: the members of --route ${route} have no tools.`]),
  ...(missing === undefined
    ? []
    : [
        `the members of --route ${route} have no tools, so none of them can open ${missing}. With --route elastic they read the files of this folder.`,
      ]),
];

/** The run did not do what the goal asks for, and says so. A run that already failed keeps its own reason. */
export function withoutItsFiles<T extends Ran>(ran: T, route: string, missing: string): T {
  if (ran.text.trim() === "" || (!ran.deliverable && ran.partsMissing === undefined)) return ran;
  const { partsMissing: _delivered, ...rest } = ran;
  const why = `the members of --route ${route} have no tools, so none of them opened ${missing}`;
  return {
    ...rest,
    text: `${ran.text}\n\n_Not done: ${why}. Run it again with --route elastic, where they read the files of this folder._`,
    deliverable: false,
    stopReason: `${why}; use --route elastic`,
  } as unknown as T;
}

/** The file's text; undefined for a folder, a protected file, one that is no text and one that is too long. */
async function textOf(
  sandbox: LocalSandbox,
  file: string,
  name: string,
  room: number,
): Promise<string | undefined> {
  try {
    if (holdsSecrets(name)) return undefined;
    const found = statSync(file);
    if (!found.isFile() || found.size > room) return undefined;
    const text = await sandbox.readFile(name);
    return text.includes("\0") || text.trimEnd().split("\n").length > MOST_LINES ? undefined : text;
  } catch {
    return undefined;
  }
}

function phrase(names: readonly string[], word: "and" | "or"): string {
  const shown = names.slice(0, MOST_NAMED);
  if (names.length > shown.length)
    return `${shown.join(", ")} and ${names.length - shown.length} more`;
  return shown.length < 2
    ? shown.join("")
    : `${shown.slice(0, -1).join(", ")} ${word} ${shown.at(-1)}`;
}
