/**
 * The permission level that a chat has from its folder and not from the person: the one that the folder's own settings
 * name, or that of a permission profile of the folder. It holds for as long as the person trusts the folder. So the trust
 * is looked at each time the level is read: a "Not now" ends the level before the next step, also when it was said in
 * another window or with a command. A level that the person has set themselves stays.
 */
import { readChatConfigScopes } from "./config.js";
import { directoryTrustAllowsRelaxations } from "./directory-trust.js";
import { launchArgValue } from "./managed-launch-policy.js";
import { checkManagedModePolicy, loadManagedSettings } from "./managed-settings.js";
import {
  type ChatOperatorState,
  type ChatPermissionMode,
  launchRequestsFullAccess,
} from "./operator-state.js";
import { resolvePermissionProfile } from "./permission-profiles.js";
import { LEVEL_NAMES } from "./plain-mode-words.js";

/** The first one asks most. */
const LEVELS: readonly ChatPermissionMode[] = ["plan", "default", "auto-edit", "full-access"];
const isLooser = (one: ChatPermissionMode, other: ChatPermissionMode): boolean =>
  LEVELS.indexOf(one) > LEVELS.indexOf(other);

/** An open window looks this often by itself, so that the level at the bottom is true while nothing runs. */
const LOOK_MS = 2_000;

export interface ChatInFolder {
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
  /** How the chat was started: a level named there is the person's. */
  readonly args: readonly string[];
  /** Says that the level of the folder has ended. The new one stands in the state by then. */
  readonly onEnd: (line: string) => void;
}

type Levels = Pick<ChatOperatorState, "permissionMode" | "permissionProfile">;

/** Whose the level of a chat is, for the places that know it better than a changed value tells. */
interface Owner {
  readonly isOfFolder: () => boolean;
  /** Without a word it is the owner of the permission profile in use. */
  readonly give: (toFolder?: boolean) => void;
}
const owners = new WeakMap<Levels, Owner>();

/** The person chose the level that holds, also when it is the one that the folder had set: it stays theirs. */
export const levelIsOfPerson = (state: Levels): void => owners.get(state)?.give(false);

/** The level that holds came with the permission profile in use: a profile of the folder is the folder's each time it is chosen. */
export const levelIsOfProfile = (state: Levels): void => owners.get(state)?.give();

/** To put a level back after one that held for a task only: what was the folder's is the folder's again, and ends at once when it lost the trust meanwhile. */
export function rememberLevelOwner(state: Levels): () => void {
  const wasOfFolder = owners.get(state)?.isOfFolder() === true;
  return () => owners.get(state)?.give(wasOfFolder);
}

/** From here on the level in `state` is the folder's only while the folder is trusted. Call it when the start has set the level. Returns how to end the look at the end of the chat. */
export function endFolderLevelWithTrust(state: Levels, chat: ChatInFolder): () => void {
  let level = state.permissionMode;
  const isOfItsProfile = (): boolean => isOfProfile(level, state.permissionProfile, chat) === true;
  let isOfFolder =
    !isNamedAtStart(level, chat.args) && isSetByFolder(level, state.permissionProfile, chat);
  let timer: NodeJS.Timeout | undefined;

  const look = (): void => {
    if (!isOfFolder || directoryTrustAllowsRelaxations(chat)) return;
    isOfFolder = false;
    clearInterval(timer);
    const before = level;
    const own = levelWithoutFolder(chat);
    if (!isLooser(before, own)) return;
    level = own;
    setImmediate(() => chat.onEnd(folderLevelEnded(before, own)));
  };
  const watch = (): void => {
    clearInterval(timer);
    if (isOfFolder) timer = setInterval(look, LOOK_MS).unref();
  };
  Object.defineProperty(state, "permissionMode", {
    configurable: true,
    enumerable: true,
    get(): ChatPermissionMode {
      look();
      return level;
    },
    set(next: ChatPermissionMode) {
      // Another level is the person's, unless whoever sets it says more. The same one again changes no owner.
      if (next !== level) isOfFolder = false;
      level = next;
      watch();
    },
  });
  owners.set(state, {
    isOfFolder: () => isOfFolder,
    give(toFolder = isOfItsProfile()) {
      isOfFolder = toFolder;
      watch();
    },
  });
  watch();
  return () => clearInterval(timer);
}

const isNamedAtStart = (level: ChatPermissionMode, args: readonly string[]): boolean =>
  launchArgValue(args, "--mode") === level ||
  (level === "full-access" && launchRequestsFullAccess(args));

function isSetByFolder(
  level: ChatPermissionMode,
  profile: string | undefined,
  chat: ChatInFolder,
): boolean {
  if (!isLooser(level, "default")) return false;
  const { project, user } = readChatConfigScopes(chat.workspaceRoot, chat.env);
  return (
    isOfProfile(level, profile, chat) ??
    (project.permissionMode === level && user.permissionMode !== level)
  );
}

/** Whether the level is that of a profile which stands in the folder; undefined without a profile. */
function isOfProfile(
  level: ChatPermissionMode,
  name: string | undefined,
  { workspaceRoot, env }: ChatInFolder,
): boolean | undefined {
  if (name === undefined) return undefined;
  const found = resolvePermissionProfile(name, workspaceRoot, env);
  return found.ok && found.profile.source === "project" && found.profile.mode === level;
}

/** What a start here would have without the folder: the person's own level, else the company's, as far as the company allows it. */
function levelWithoutFolder({ workspaceRoot, env }: ChatInFolder): ChatPermissionMode {
  const { settings } = loadManagedSettings(env);
  const isAllowed = (mode: ChatPermissionMode): boolean =>
    checkManagedModePolicy(settings, mode).allowed;
  const own =
    readChatConfigScopes(workspaceRoot, env).user.permissionMode ??
    settings.modes?.defaultMode ??
    "default";
  return [own, "default" as const].find(isAllowed) ?? "plan";
}

const folderLevelEnded = (before: ChatPermissionMode, now: ChatPermissionMode): string =>
  `This folder had set that Omega ${LEVEL_NAMES[before]}. You do not trust it any more, so that is over: Omega now ${LEVEL_NAMES[now]}. /mode changes it.`;

/** Said behind a "Not now" to the folder when the person's own level lets Omega do more than read all the same; else empty. */
export const ownLevelStays = (level: ChatPermissionMode | undefined): string =>
  level === undefined || !isLooser(level, "default")
    ? ""
    : ` The level is your own and stays: Omega ${LEVEL_NAMES[level]}. /mode changes it.`;
