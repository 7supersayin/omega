/** The saved plans of one user, for `omega memory erase --user` (plan-file.ts, plan-user.ts). */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { chatPlanFileDir, chatPlanFilePath } from "./plan-file.js";
import {
  chatUserFileName,
  planUserOf,
  savedChats,
  UNFINISHED_FILE,
  USER_UNCLEAR,
  usersOfPlan,
} from "./plan-user.js";

export interface PlansOfUser {
  /** The user's plans: those in the user's folder, and those an earlier release left of a session that only this user has. */
  readonly files: readonly string[];
  /** Plans of an earlier release that can be this user's: nothing says who made them, and no chat uses them. */
  readonly unclear: readonly string[];
}

/** The project whose chats are saved in `storePath`: the one whose `.omega` it lies in, else the current folder. */
export function projectOfChats(storePath: string): string {
  const folder = path.dirname(path.resolve(storePath));
  return path.basename(folder) === ".omega" ? path.dirname(folder) : process.cwd();
}

/** The plans in a folder, and what a write that was cut off left of one. */
export const plansIn = (folder: string): string[] => {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.replace(UNFINISHED_FILE, "").endsWith(".md"))
      .map(({ name }) => path.join(folder, name));
  } catch {
    return [];
  }
};

function markOf(file: string): string | undefined {
  try {
    return planUserOf(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** Ask before the user's saved chats are erased: only they say whose a plan of an earlier release is. */
export function plansOfUser(
  userId: string,
  workspaceRoot: string,
  sessionStorePath: string,
): PlansOfUser {
  const files = plansIn(path.dirname(chatPlanFilePath("any", workspaceRoot, userId)));
  const unclear: string[] = [];
  const chats = savedChats(workspaceRoot, sessionStorePath);
  const anyUser = chats === undefined || chats.some(({ user }) => user !== undefined);
  for (const file of plansIn(chatPlanFileDir(workspaceRoot))) {
    const mark = markOf(file);
    if (mark !== undefined) {
      if (mark === chatUserFileName(userId)) files.push(file);
      else if (mark === USER_UNCLEAR) unclear.push(file);
      continue;
    }
    const users = usersOfPlan(chats ?? [], file);
    if (users.size === 1 && users.has(userId)) files.push(file);
    else if (users.size === 0 ? anyUser : users.has(userId) || users.has(null)) unclear.push(file);
  }
  return { files, unclear };
}

/** Deletes `files`. The answer has those that are still there. */
export function erasePlans(files: readonly string[]): readonly string[] {
  return files.filter((file) => {
    try {
      rmSync(file, { force: true });
      return false;
    } catch {
      return true;
    }
  });
}
