import { execFileSync } from "../../own-programs.js";

/**
 * Whether the message box stays at the bottom while the chat scrolls above it (the full-screen chat), when a chat opens. That is the
 * normal way. `--fullscreen` and `--no-fullscreen` say it for one start, `/message-box` for every one. The first screen and the chat that
 * takes its place ask here, so both open the same way.
 */
export interface MessageBoxChoices {
  readonly messageBox?: unknown;
  readonly motion?: unknown;
  readonly theme?: unknown;
  readonly skin?: unknown;
}

/** Below this many rows the chat itself would have almost none. */
const FEWEST_ROWS = 12;
/** Terminals without a second screen, or without a wheel on it. */
const TOO_SIMPLE = /^(?:dumb|unknown|linux|emacs|eterm|cons\d|vt\d|ansi|sun)/iu;
const FLAGS: readonly string[] = ["--fullscreen", "--no-fullscreen"];
const TMUX_ANSWERS_WITHIN_MS = 300;

const isSet = (value: string | undefined): boolean =>
  value !== undefined && value !== "" && value !== "0" && value !== "false";

/**
 * iTerm2 can draw the windows of tmux as its own (`tmux -CC`). There neither the second screen nor the mouse works as it should. This runs
 * before anybody was asked about the folder, so it never starts a `tmux` that lies in the project (own-programs.ts).
 */
function drawsTmuxItself(env: NodeJS.ProcessEnv): boolean {
  if (!isSet(env.TMUX)) return false;
  try {
    const answer = execFileSync("tmux", ["display-message", "-p", "#{client_control_mode}"], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: TMUX_ANSWERS_WITHIN_MS,
    });
    return answer.trim() === "1";
  } catch {
    return false;
  }
}

export function messageBoxAtBottom(
  args: readonly string[],
  saved: MessageBoxChoices | undefined,
  terminal: { readonly isTTY?: boolean; readonly rows?: number },
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const flag = args.filter((arg) => FLAGS.includes(arg)).at(-1);
  if (flag !== undefined) return flag === "--fullscreen";
  // `/access on`: a screen reader and a magnifier follow what the terminal prints.
  const isCalm = saved?.motion === "off" && saved.theme === "plain" && saved.skin === "mono";
  if (
    isCalm ||
    saved?.messageBox === "end" ||
    terminal.isTTY !== true ||
    env.TERM === "dumb" ||
    isSet(env.CI) || // nothing is drawn there before the end
    (terminal.rows ?? 24) < FEWEST_ROWS
  )
    return false;
  if (saved?.messageBox === "bottom") return true;
  // Nobody has chosen: only where it is known to work, and where a person reads.
  return (
    platform !== "win32" &&
    env.TERM !== undefined &&
    !TOO_SIMPLE.test(env.TERM) &&
    !isSet(env.INSIDE_EMACS) &&
    !args.includes("--plain") &&
    !drawsTmuxItself(env)
  );
}
