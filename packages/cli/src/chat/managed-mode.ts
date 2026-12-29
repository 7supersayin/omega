/** Which permission mode is in force under the managed settings of this computer, and what a chat says of the one they choose. */
import {
  checkManagedModePolicy,
  loadManagedSettings,
  type LoadedManagedSettings,
  type ManagedSettings,
} from "./managed-settings.js";
import { CHAT_PERMISSION_CYCLE, type ChatPermissionMode } from "./operator-state.js";
import { printableLine } from "./terminal-text-sanitizer.js";

/** Modes in which more happens without a question than in the usual one, and what that is. */
const LOOSER: Partial<Record<ChatPermissionMode, string>> = {
  "auto-edit": "edits of files in the project are approved without a question",
  "full-access": "every tool call is approved without a question",
};

/** The same on the screen of a chat: what the company chose, and nothing of settings and files (`omega doctor` names those). */
const ON_SCREEN: Partial<Record<ChatPermissionMode, string>> = {
  "auto-edit": "Your company set that Omega edits files without asking here.",
  "full-access": "Your company set that Omega acts without asking here.",
};
/** Only for the level that the company set: the chat can also start in the one of the person's last chat. */
export const looserDefaultModeOnScreen = (
  company: LoadedManagedSettings["settings"],
  mode: ChatPermissionMode,
): string | undefined => (company.modes?.defaultMode === mode ? ON_SCREEN[mode] : undefined);

/**
 * What a chat says when it starts in `mode` because the managed settings make it the default. Nobody at this computer
 * chose it, so a mode that lets more happen than the usual one is named with the file it comes from.
 */
export function looserDefaultModeLine(
  managed: LoadedManagedSettings,
  mode: ChatPermissionMode,
): string | undefined {
  const effect = LOOSER[mode];
  const source = managed.sources?.find(({ settings }) => settings.modes?.defaultMode !== undefined);
  const file = printableLine(source?.file ?? managed.sourcePath ?? "of this computer");
  return effect === undefined
    ? undefined
    : `this chat starts in ${mode} mode, so ${effect}. modes.defaultMode in the managed settings file ${file} says so.`;
}

/** The mode a chat works in when `asked` was chosen: a mode that the managed settings do not allow is never in force. */
export function modeInForce(
  settings: ManagedSettings,
  asked: ChatPermissionMode,
): ChatPermissionMode {
  if (checkManagedModePolicy(settings, asked).allowed) return asked;
  return checkManagedModePolicy(settings, "default").allowed ? "default" : "plan";
}

/** The next mode for Shift+Tab. One that is not allowed is stepped over; with nothing else to step to, the mode stays. */
export function nextPermittedMode(
  settings: ManagedSettings,
  current: ChatPermissionMode,
): ChatPermissionMode {
  const at = CHAT_PERMISSION_CYCLE.indexOf(current); // -1 for full access: it is not in the cycle, so the first mode comes next
  const order = [...CHAT_PERMISSION_CYCLE.slice(at + 1), ...CHAT_PERMISSION_CYCLE.slice(0, at + 1)];
  return (
    order.find((mode) => checkManagedModePolicy(settings, mode).allowed) ??
    modeInForce(settings, current)
  );
}

/** Why the managed settings do not allow `mode` now, or undefined when it may be chosen. */
export function modeRefusal(env: NodeJS.ProcessEnv, mode: ChatPermissionMode): string | undefined {
  const check = checkManagedModePolicy(loadManagedSettings(env).settings, mode);
  return check.allowed ? undefined : check.reason;
}
