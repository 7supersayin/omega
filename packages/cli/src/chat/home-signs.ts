/**
 * Canonical home-folder path resolver for `~`, `~/`, `$HOME`, `${HOME}`, `"$HOME/..."`, and `~<own-user>`.
 * Shared across path containment, secret checks, script inspection, rules, and read-only command parsing
 * so every check sees the same resolved path.
 */
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { regExpExec, regExpTest } from "../own-fields.js";

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Current account home folder, honoring an explicit `env` when supplied, otherwise `os.homedir()`. */
export function ownHomeDir(env?: NodeJS.ProcessEnv): string | undefined {
  if (env !== undefined && env !== process.env) {
    const raw = (
      process.platform === "win32"
        ? (env["USERPROFILE"] ?? env["HOME"])
        : (env["HOME"] ?? env["USERPROFILE"])
    )?.trim();
    if (raw !== undefined && raw !== "") return raw;
  }
  const home = homedir();
  return home !== "" ? home : undefined;
}

/** Login username and passwd home directory (what POSIX `~<user>` expands to). */
export function ownUserHome(): { readonly username: string; readonly homedir: string } | undefined {
  try {
    const info = userInfo();
    return info.username !== "" && info.homedir !== ""
      ? { username: info.username, homedir: info.homedir }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Matches a token starting with a shell home reference (`~`, `~/`, `~user`, `$HOME`, `${HOME}`). */
export const HOME_TOKEN_PREFIX =
  /^(?:~(?:[A-Za-z_][A-Za-z0-9._-]*)?(?=$|[\\/])|\$HOME(?=$|[\\/])|\$\{HOME\}(?=$|[\\/]))/u;

/**
 * Expand a leading home sign (`~`, `~/`, `$HOME`, `${HOME}`, or `~<own-user>`) in a single path token.
 * Returns `undefined` if `token` does not begin with a resolvable home sign for the current account
 * (for example, `~another/file` returns `undefined`).
 */
export function expandHomeToken(token: string, env?: NodeJS.ProcessEnv): string | undefined {
  const home = ownHomeDir(env);
  if (token === "~" || token === "$HOME" || token === "${HOME}") return home;
  for (const prefix of ["~/", "~\\", "$HOME/", "$HOME\\", "${HOME}/", "${HOME}\\"]) {
    if (token.startsWith(prefix)) {
      if (home === undefined) return undefined;
      return path.resolve(home, token.slice(prefix.length));
    }
  }
  const match = regExpExec(/^~([A-Za-z_][A-Za-z0-9._-]*)(?:[\\/](.*))?$/su, token);
  if (match !== null) {
    const user = ownUserHome();
    if (user !== undefined && match[1] === user.username) {
      const rest = match[2] ?? "";
      return rest === "" ? user.homedir : path.resolve(user.homedir, rest);
    }
  }
  return undefined;
}

/** Expand a leading home sign in `written`, leaving every other path unchanged. */
export function expandHomeInPath(written: string, env?: NodeJS.ProcessEnv): string {
  return expandHomeToken(written, env) ?? written;
}

const stripTrailingSlashes = (place: string): string => {
  const slashed = place.replaceAll("\\", "/");
  return slashed === "/" ? "/" : slashed.replace(/\/+$/u, "");
};

/**
 * Expand a leading home sign while preserving forward-slash form for glob/rule matchers.
 * Leaves `~another/...` and unrelated paths untouched.
 */
export function expandHomeSlashed(written: string, env?: NodeJS.ProcessEnv): string {
  const home = ownHomeDir(env);
  if (home !== undefined) {
    const base = stripTrailingSlashes(home);
    if (written === "~" || written === "$HOME" || written === "${HOME}") return base;
    for (const prefix of ["~/", "$HOME/", "${HOME}/"]) {
      if (written.startsWith(prefix)) return `${base}/${written.slice(prefix.length)}`;
    }
  }
  const match = regExpExec(/^~([A-Za-z_][A-Za-z0-9._-]*)(?:\/(.*))?$/su, written);
  if (match !== null) {
    const user = ownUserHome();
    if (user !== undefined && match[1] === user.username) {
      const base = stripTrailingSlashes(user.homedir);
      return match[2] === undefined ? base : `${base}/${match[2]}`;
    }
  }
  return written;
}

/** All normalized forward-slash prefixes denoting this account's home directory in a command or path string. */
export function homePathPrefixes(env?: NodeJS.ProcessEnv): readonly string[] {
  const out = new Set<string>(["~/", "$HOME/", "${HOME}/"]);
  const home = ownHomeDir(env);
  if (home !== undefined) out.add(`${stripTrailingSlashes(home)}/`);
  const user = ownUserHome();
  if (user !== undefined) {
    out.add(`~${user.username}/`);
    out.add(`${stripTrailingSlashes(user.homedir)}/`);
  }
  return [...out];
}

/**
 * Expand unquoted and double-quoted home signs (`~`, `$HOME`, `${HOME}`, `~<own-user>`) in a shell command line
 * so script and rule analyzers see the same paths the shell resolves.
 * Single-quoted literals, `~another`, `$HOMES`, and mid-word `~` are left untouched.
 */
export function expandHomeInCommand(command: string, env?: NodeJS.ProcessEnv): string {
  const home = ownHomeDir(env);
  const user = ownUserHome();
  if (home === undefined && user === undefined) return command;
  let out = "";
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote === "'") {
      out += ch;
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      out += ch + command[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "'" && quote === undefined) {
      quote = "'";
      out += ch;
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? undefined : '"';
      out += ch;
      continue;
    }
    const prev = i === 0 ? "" : command[i - 1]!;
    const atBoundary = prev === "" || regExpTest(/[\s"'=(;|&:]/u, prev);
    if (home !== undefined && (quote === '"' || atBoundary)) {
      const envMatch = regExpExec(
        /^(?:\$HOME|\$\{HOME\})(?=[\s"')\\/;|&:]|$)/u,
        command.slice(i, i + 9),
      );
      if (envMatch !== null) {
        out += home;
        i += envMatch[0].length - 1;
        continue;
      }
    }
    if (quote === undefined && atBoundary && ch === "~") {
      const rest = command.slice(i);
      if (home !== undefined && regExpTest(/^~(?=[\s"')\\/;|&:]|$)/u, rest.slice(0, 2))) {
        out += home;
        continue;
      }
      if (user !== undefined) {
        const prefix = `~${user.username}`;
        if (
          rest.startsWith(prefix) &&
          (rest.length === prefix.length || regExpTest(/[\s"')\\/;|&:]/u, rest[prefix.length]!))
        ) {
          out += user.homedir;
          i += prefix.length - 1;
          continue;
        }
      }
    }
    out += ch;
  }
  return out;
}

/** Certain POSIX home expansion context for read-only command parsing (`plain-command-line.ts`). */
export interface CertainHomeSigns {
  /** What the shell puts in place of `~` and `$HOME`; undefined when not a certain plain POSIX path. */
  readonly home: string | undefined;
  /** Current username when `~<username>` expands to the exact same `home`. */
  readonly ownUser: string | undefined;
}

export function certainHomeSigns(): CertainHomeSigns {
  const home = homedir();
  const isCertain = process.env["HOME"] === home && regExpTest(/^(?:\/[\w.-]+)+$/u, home);
  if (!isCertain) return { home: undefined, ownUser: undefined };
  const user = ownUserHome();
  const ownUser =
    user !== undefined &&
    user.homedir === home &&
    regExpTest(/^[A-Za-z_][A-Za-z0-9._-]*$/u, user.username)
      ? user.username
      : undefined;
  return { home, ownUser };
}

const HOME_SIGN = /^(?:~|\$HOME|\$\{HOME\})(?=[/\s;|&]|$)/u;
const HOME_IN_QUOTES = /^\$(?:HOME|\{HOME\})(?=[/\s"]|$)/u;

/**
 * The home folder where a sign for it stands at `at` in `line`, and the length of that sign.
 * Returns `undefined` when `signs` is uncertain or no valid home sign stands at `at`.
 */
export function homeSignAt(
  signs: CertainHomeSigns | undefined,
  line: string,
  at: number,
  inQuotes: boolean,
): { readonly text: string; readonly length: number } | undefined {
  if (signs?.home === undefined) return undefined;
  const found = regExpExec(inQuotes ? HOME_IN_QUOTES : HOME_SIGN, line.slice(at, at + 9));
  if (found !== null) return { text: signs.home, length: found[0].length };
  if (!inQuotes && signs.ownUser !== undefined && line[at] === "~") {
    const prefix = `~${signs.ownUser}`;
    const after = line[at + prefix.length] ?? "";
    if (line.startsWith(prefix, at) && (after === "" || regExpTest(/[/\s;|&]/u, after))) {
      return { text: signs.home, length: prefix.length };
    }
  }
  return undefined;
}

/** Regex fragment matching this account's home spellings (`~`, `~<own-user>`, `$HOME`, `${HOME}`). */
export function ownHomePatternFragment(): string {
  const user = ownUserHome();
  const ownUserPart =
    user !== undefined && regExpTest(/^[A-Za-z_][A-Za-z0-9._-]*$/u, user.username)
      ? `~${escapeRegExp(user.username)}|`
      : "";
  return `(?:${ownUserPart}~|\\$\\{?HOME\\}?)`;
}
