/** What a chat says of a permission mode that the managed settings of this computer choose for it. */
import type { LoadedManagedSettings } from "./managed-settings.js";
import type { ChatPermissionMode } from "./operator-state.js";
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
