/**
 * What a folder brings that Omega cannot read when it asks whether you trust the folder: a file or folder of another
 * user, a link that leads nowhere or back to itself, a pipe, a device, a folder in the place of a file, or a file too
 * large. It may set more than the question can say, now or once it can be read, so the question names it.
 */
import path from "node:path";
import { printableName } from "../consent-text.js";
import { namesIn, whyNotListed, whyNotRead } from "../plain-file.js";
import { WORKTREE_SETUP_CONFIG_PATH, WORKTREE_SETUP_MAX_BYTES } from "./worktree-setup.js";

/** The largest file that a question reads, so that it comes at once. A chat reads larger ones, too. */
export const QUESTION_FILE_BYTES = 8 * 1024 * 1024;
/** Most files of one folder that are looked at. */
const FOLDER_FILES = 10_000;

/** The files that a question reads itself, and those that wait for the answer. */
const FILES: readonly string[] = [
  ".omega/chat.config.json",
  ".omega/config.json",
  ".omega/permission-profiles.json",
  ".omega/worktree.json",
  ".omega/hooks.json",
  ".omega/approval-rules.json",
  ".omega/models.json",
  ".omega/models.yaml",
  ".omega/models.yml",
  ".omega/forged-tools.json",
  ".omega/scheduled-tasks.json",
  ".omega/skills.json",
  ".omega/learning-skills.json",
  ".omega/learning-runbooks.json",
  ".omega/instructions.md",
  ".omega/team-policy.md",
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.local.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursorrules",
  ".cursor/rules.md",
  ".github/copilot-instructions.md",
];

/** The file that a name in a folder stands for; undefined for a name that does not count there. */
type FileOf = (name: string) => string | undefined;
/** The folders whose files a question lists. */
const FOLDERS: readonly (readonly [folder: string, fileOf: FileOf])[] = [
  [".omega/agents", named(".json")],
  [".omega/slash-commands", named(".json")],
  [".omega/workflows", named(".workflow.json")],
  [".omega/rules", named(".md")],
  [".cursor/rules", named(".md", ".mdc")],
  [".omega/skills", skill],
  [".claude/skills", skill],
  [".agents/skills", skill],
];
function named(...ends: readonly string[]): FileOf {
  return (name) => (ends.some((end) => name.toLowerCase().endsWith(end)) ? name : undefined);
}
function skill(name: string): string | undefined {
  return name.startsWith(".") ? undefined : `${name}/SKILL.md`;
}

/** One line for each file or folder in `workspaceRoot` that is there and cannot be read; for many of one folder, one line. */
export function filesNotRead(workspaceRoot: string): readonly string[] {
  const root = path.resolve(workspaceRoot);
  const lines: string[] = [];
  const say = (name: string, why: string, more = 0): void => {
    const others = more === 0 ? "; it" : ` and ${more} more there; they`;
    lines.push(`Omega could not read ${printableName(name)} (${why})${others} may set more`);
  };
  const omega = path.join(root, ".omega");
  const closed = whyNotListed(omega);
  if (closed !== undefined) say(".omega", closed);
  const whyNot = (name: string): string | undefined =>
    whyNotRead(
      path.join(root, name),
      name === WORKTREE_SETUP_CONFIG_PATH ? WORKTREE_SETUP_MAX_BYTES : QUESTION_FILE_BYTES,
    );
  const isClosed = (name: string): boolean => closed !== undefined && name.startsWith(".omega/");
  for (const name of FILES) {
    const why = isClosed(name) ? undefined : whyNot(name);
    if (why !== undefined) say(name, why);
  }
  for (const [name, fileOf] of FOLDERS) {
    if (isClosed(name)) continue;
    const folder = path.join(root, name);
    const names = namesIn(folder, FOLDER_FILES + 1);
    const isFull = names.length > FOLDER_FILES;
    const why = isFull ? `it has more than ${FOLDER_FILES} files` : whyNotListed(folder);
    if (why !== undefined) {
      say(name, why);
      continue;
    }
    const bad = names.flatMap((one) => {
      const file = fileOf(one);
      const reason = file === undefined ? undefined : whyNot(`${name}/${file}`);
      return reason === undefined ? [] : [{ file: `${name}/${file}`, reason }];
    });
    if (bad[0] !== undefined) say(bad[0].file, bad[0].reason, bad.length - 1);
  }
  return lines;
}
