import path from "node:path";
import { printableName } from "../consent-text.js";
import { readPlainTextSync } from "../plain-file.js";
import {
  pickChatConfig,
  projectChatConfigPath,
  projectChatProfileChoice,
  projectChatSettingsForTrust,
  readJsonFileSafely,
} from "./config.js";
import { filesNotRead, QUESTION_FILE_BYTES } from "./directory-trust-unread.js";
import {
  NOT_SHOWN,
  shownProfile,
  shownSetting,
  shownWorktreeFile,
} from "./directory-trust-values.js";
import { projectPermissionProfiles, projectPermissionProfilesPath } from "./permission-profiles.js";
import { WORKTREE_SETUP_CONFIG_PATH, WORKTREE_SETUP_MAX_BYTES } from "./worktree-setup.js";

/** What a folder's own files set for what chat may do there, by name, and what trusting the folder does with it. */
export interface ProjectPermissionSettings {
  readonly items: readonly string[];
  readonly note: string;
  /** Everything the settings hold, also what an item cuts: a yes covers only this. */
  readonly holds: string;
}

/**
 * Settings that wait for trust and are not named here: labels, because of which nothing runs, is read or is allowed, and
 * the setup note, which the inventory lists with the instruction files.
 */
const NOT_NAMED: ReadonlySet<string> = new Set([
  "setup.projectInstructions",
  "setup.completedAt",
  "setup.projectId",
  "setup.mcpPolicy",
  "setup.subagentPolicy",
  "setup.realtimePolicy",
  "setup.notificationPolicy",
  "setup.smokePreference",
]);

/** What a question says when what the files set cannot be told at all: never that they set nothing. */
const UNKNOWN: ProjectPermissionSettings = {
  items: ["Omega could not read what the files of this folder set; they may set more"],
  note: "what Omega could not read counts once it can",
  holds: "unknown",
};

/**
 * What the folder's files set that chat uses only once the folder is trusted: its permission mode and profiles, every
 * other setting that waits for trust (`projectChatSettingsForTrust`, `NOT_NAMED`), and the profile it chooses. Each
 * trust question names them. `undefined` when the folder has none.
 */
export function projectPermissionSettings(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): ProjectPermissionSettings | undefined {
  try {
    return settingsOf(workspaceRoot, env);
  } catch {
    return UNKNOWN; // the files are the folder's: whatever is in them, the question comes
  }
}

function settingsOf(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): ProjectPermissionSettings | undefined {
  const items: string[] = [];
  const notes: string[] = [];
  const config = projectChatConfigPath(workspaceRoot);
  const mode = pickChatConfig(readJsonFileSafely(config, QUESTION_FILE_BYTES)).permissionMode;
  if (mode !== undefined) {
    items.push(`permissionMode ${mode} (${nameBelow(workspaceRoot, config)})`);
    notes.push("once you trust this folder, chat here starts in that mode");
  }
  const profiles = projectPermissionProfilesPath(workspaceRoot);
  const profilesText = textOf(profiles);
  if (profilesText !== undefined) {
    const count = projectPermissionProfiles(workspaceRoot, QUESTION_FILE_BYTES).length;
    items.push(
      `${nameBelow(workspaceRoot, profiles)} (${count} ${count === 1 ? "profile" : "profiles"})`,
    );
    notes.push("its permission profiles then replace yours of the same name");
  }
  const others = projectChatSettingsForTrust(workspaceRoot, QUESTION_FILE_BYTES).filter(
    ({ path: name }) => name !== "permissionMode" && !NOT_NAMED.has(name),
  );
  for (const { path: name, value } of others)
    items.push(`${name} ${shownSetting(name, value)} (${nameBelow(workspaceRoot, config)})`);
  if (others.length > 0) notes.push("its other settings then count in chat here");
  const profile = projectChatProfileChoice(workspaceRoot, QUESTION_FILE_BYTES);
  if (profile !== undefined) {
    items.push(
      `profile ${shownProfile(profile.name, env)} (${nameBelow(workspaceRoot, profile.file)})`,
    );
    notes.push("chat here then uses your profile of that name, with its keys, spending and memory");
  }
  const worktrees = newWorktrees(workspaceRoot);
  if (worktrees !== undefined) {
    items.push(worktrees.text);
    notes.push("Omega then sets up each worktree that it makes here as its file says");
  }
  if (items.some((item) => item.includes(NOT_SHOWN))) notes.push("read the file for the rest");
  const notRead = filesNotRead(workspaceRoot);
  items.push(...notRead);
  if (notRead.length > 0) notes.push("what Omega could not read counts once it can");
  if (items.length === 0) return undefined;
  const files = [textOf(config), textOf(path.join(workspaceRoot, ".omega", "config.json"))];
  const holds = [...files, profilesText, worktrees?.whole].map((text) => text ?? null);
  return { items, note: notes.join("; "), holds: JSON.stringify([...holds, notRead]) };
}

/** Whether the folder's settings are others than the ones a trust question showed: a yes covers only those. */
export function permissionSettingsChanged(
  shown: ProjectPermissionSettings | undefined,
  workspaceRoot: string,
): boolean {
  return shown?.holds !== projectPermissionSettings(workspaceRoot)?.holds;
}

/** What `.omega/worktree.json` does in each worktree made in a trusted folder: its `setup` command, and the files it brings. */
function newWorktrees(
  workspaceRoot: string,
): { readonly text: string; readonly whole: string } | undefined {
  const file = path.join(workspaceRoot, WORKTREE_SETUP_CONFIG_PATH);
  const whole = textOf(file, WORKTREE_SETUP_MAX_BYTES);
  if (whole === undefined) return undefined;
  const read = readJsonFileSafely(file, WORKTREE_SETUP_MAX_BYTES);
  const text = ["new worktrees", shownWorktreeFile(read), `(${WORKTREE_SETUP_CONFIG_PATH})`]
    .filter((part) => part !== "")
    .join(" ");
  return { text, whole };
}

/** The text of a file; undefined when it is not there or cannot be read ({@link filesNotRead} says so then). */
function textOf(file: string, most = QUESTION_FILE_BYTES): string | undefined {
  try {
    return readPlainTextSync(file, most);
  } catch {
    return undefined;
  }
}

const nameBelow = (folder: string, file: string): string =>
  path.relative(path.resolve(folder), file).split(path.sep).join("/");
