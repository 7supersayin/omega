import { stripVTControlCharacters } from "node:util";
import { redactSecretsInText } from "@omega/core";

/**
 * What a browser that was found but did not start is reported with. Playwright puts its whole launch log into the error,
 * twice: the command line with its forty switches, process ids, temporary folders. A model and a person need the first
 * line, and what the browser itself said.
 */

/** A line that the browser wrote itself: `[pid=71298][err] <text>`. */
const SAID = /^\[pid=[^\]]*\]\[(?:err|out)\]\s*(\S.*)$/u;
/** Chromium's own prefix: `[71298:71298:1224/051020.123456:FATAL:zygote_host_impl_linux.cc(128)] `. */
const CHROMIUM_PREFIX = /^\[[\d:/.]*:(?:FATAL|ERROR|WARNING|INFO):[^\]]*\]\s*/u;
/** The program's own path, which the system puts before what it says about it: `/opt/chrome/chrome: `. */
const OWN_PATH = /^\/[^:]*: /u;
const MISSING_LIBRARY = "error while loading shared libraries: ";
/** Why Chromium has no sandbox for the root user. Playwright's text about a refused sandbox does not say it. */
const AS_ROOT = "Running as root without --no-sandbox is not supported.";

/**
 * The line that says why, the surest first: a missing library, a fatal error, a crash, else the last thing it said. The
 * line is whole, however long it is: who shows it knows the keys in use, and finds one only when it is whole.
 */
function reasonOf(log: string): string | undefined {
  const said = stripVTControlCharacters(log)
    .split("\n")
    .flatMap((line) => SAID.exec(line.trim())?.[1] ?? []);
  const line =
    said.find((text) => text.includes(MISSING_LIBRARY)) ??
    said.find((text) => text.includes(":FATAL:")) ??
    said.find((text) => text.startsWith("Received signal ")) ??
    said.at(-1);
  if (line === undefined) return undefined;
  const text = line.replace(CHROMIUM_PREFIX, "").replace(OWN_PATH, "");
  // One line of a private key does not look like a key without the lines around it, nor a value without its name.
  const known = redactSecretsInText(said.join("\n")).split("\n");
  const alone = redactSecretsInText(text);
  return known.some((whole) => whole.endsWith(alone))
    ? text
    : "what it said is left out, because it holds a secret";
}

/** The message of a failed launch without the launch log. A message that holds no log stays as it is. */
export function launchFailureText(message: string, engine: string): string {
  const told = message.split("\nCall log:", 1)[0]!.trimEnd();
  const at = told.indexOf("\nBrowser logs:");
  if (at < 0) return told;
  const head = told.slice(0, at);
  const log = told.slice(at + "\nBrowser logs:".length);
  // Playwright replaces the log by a text of its own for a missing X server and a refused sandbox: that is the reason.
  if (!log.includes("<launching> ")) {
    const root = message.includes(AS_ROOT) ? `. The browser did not start: ${AS_ROOT}` : "";
    return `${head}${root}\n${log.trim()}`;
  }
  const reason = reasonOf(log);
  if (reason === undefined)
    return `${head}. The browser ended before it was ready and did not say why.`;
  const repair = reason.startsWith(MISSING_LIBRARY)
    ? ` It is installed, but system libraries it needs are not. Install them with \`npx -y playwright@1.65.1 install-deps ${engine}\` (it needs sudo).`
    : "";
  return `${head}. The browser did not start: ${reason}${/[.!?]$/u.test(reason) ? "" : "."}${repair}`;
}

/** The same error, its class and stack kept, with the launch log taken out of its message. */
export function withoutLaunchLog(error: unknown, engine: string): unknown {
  if (!(error instanceof Error)) return error;
  const text = launchFailureText(error.message, engine);
  if (text !== error.message) error.message = text;
  return error;
}
