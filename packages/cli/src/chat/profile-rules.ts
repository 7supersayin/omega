/**
 * A permission profile of the person's own, after an update that lets its rules hold in more places: a rule about a file, an address or a tool that asks
 * nobody by itself, and one in the form of another tool. Whoever wrote such a rule counts on it, so it holds; but it can ask or refuse where nothing did
 * the day before, so the first chat that uses the profile names those rules once, and says where they are changed.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { programInstalledAtMs } from "../first-start.js";
import { ownField } from "../own-fields.js";
import { KNOWN_TOOLS } from "../telemetry/value-kinds.js";
import { matchesPolicyPattern, readToolRule } from "./managed-settings.js";
import {
  type PermissionProfile,
  projectPermissionProfilesPath,
  userPermissionProfilesPath,
} from "./permission-profiles.js";
import { printableLine } from "./terminal-text-sanitizer.js";
import type { CallRule, RuleOnCall } from "./tool-rule-commands.js";

/** Tools whose rules were asked before each call. A rule that names one of the others whole met no gate there at some level. */
const ALWAYS_ASKED: readonly string[] = [
  "shell",
  "terminal_exec",
  "file_write",
  "edit_file",
  "file_delete",
  "file_move",
];
const COMMANDS = ["shell", "terminal_exec"];

/** On the card for a line that uses what a deny of the person's own profile closes. */
export function closedOnCard({
  by,
  place = "",
  rule,
}: Pick<CallRule, "by" | "place" | "rule">): string {
  const file = printableLine(place).slice(0, 200);
  const does =
    by === "change"
      ? `this can also change files in ${file}`
      : by === "copy"
        ? `this also copies ${file}`
        : `this uses ${file}`;
  return by === "cut"
    ? `this is too long to be checked against your profile (${rule})`
    : `${does}, which your profile keeps closed (${rule})`;
}

/** Whether the rule holds in more places than a pattern for the tool and its command did. */
export function reachesFurther(rule: string): boolean {
  const meant = readToolRule(rule);
  if (meant.kind === "unread") return meant.tools.length > 0;
  // The form of another tool: `Bash(ls:*)`, `Read(./vault/**)`, `WebFetch`.
  if (meant.kind !== "patterns" || meant.patterns.some((one) => one !== rule)) return true;
  const written = rule.trim();
  const [, tool, what] = /^([^\s:]+)(?::(.*))?$/su.exec(written) ?? [];
  if (tool === undefined) return false; // `npm publish*` is a command
  const named = [...KNOWN_TOOLS].filter((one) => matchesPolicyPattern(tool, one));
  // `shop_*` is a tool of a connector; at some level those asked nobody.
  if (named.length === 0 && /^\w+_[\w*?]*$/u.test(tool)) return true;
  // `file_write:prod/*` has a place; `shell:git push*` has a command and holds as it did.
  if (what !== undefined) return named.some((one) => !COMMANDS.includes(one));
  // `vault/*` and `*.env` name a path too, now for each tool that has one.
  return /[/.]/u.test(tool) || named.some((one) => !ALWAYS_ASKED.includes(one));
}

const toldPath = (env: NodeJS.ProcessEnv): string =>
  path.join(path.dirname(userPermissionProfilesPath(env)), "profile-rules.json");

interface Told {
  /** When this program came to the computer. A profile that is younger was written for it. */
  readonly since: number;
  readonly told: readonly string[];
}
function readTold(env: NodeJS.ProcessEnv): Told | undefined {
  try {
    const kept: unknown = JSON.parse(readFileSync(toldPath(env), "utf8"));
    if (kept === null || typeof kept !== "object") return undefined;
    const since = ownField(kept as { readonly since?: unknown }, "since");
    const told = ownField(kept as { readonly told?: unknown }, "told");
    return typeof since === "number" && Array.isArray(told)
      ? { since, told: told.filter((one): one is string => typeof one === "string") }
      : undefined;
  } catch {
    return undefined;
  }
}
function keepTold(env: NodeJS.ProcessEnv, kept: Told): void {
  const file = toldPath(env);
  const temporary = `${file}.${randomUUID()}`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(kept), { mode: 0o600 });
    renameSync(temporary, file);
  } catch {
    rmSync(temporary, { force: true }); // said once more at the next start then
  }
}

/** What stays the same for as long as nobody changes the rules. */
const digestOf = ({ name, source, tools }: PermissionProfile, file: string): string =>
  createHash("sha256")
    .update(
      [
        source === "project" ? file : "",
        name,
        ...(tools?.deny ?? []),
        "\u0001",
        ...(tools?.ask ?? []),
      ].join("\0"),
    )
    .digest("hex")
    .slice(0, 32);

/** `"careful" (~/.omega/permission-profiles.json)`; undefined for a profile that the person cannot change. */
export function ownProfileInWords(
  profile: PermissionProfile | undefined,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const file = fileOf(profile, workspaceRoot, env);
  return file === undefined || profile === undefined
    ? undefined
    : `"${printableLine(profile.name).slice(0, 60)}" (${shownFile(file)})`;
}
const fileOf = (
  profile: PermissionProfile | undefined,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): string | undefined =>
  profile?.source === "user"
    ? userPermissionProfilesPath(env)
    : profile?.source === "project"
      ? projectPermissionProfilesPath(workspaceRoot)
      : undefined;
const shownFile = (file: string): string =>
  printableLine(
    file.startsWith(`${homedir()}${path.sep}`) ? `~${file.slice(homedir().length)}` : file,
  );

/** Why a rule of the profile refuses a call. One that holds there only since the update is named, as is one for a tool that nothing else asks about: nobody has met it at that place. */
export function refusedByProfile(name: string, rule: RuleOnCall, nothingElseAsks: boolean): string {
  const named =
    rule.decision !== "deny"
      ? ""
      : rule.unread === true
        ? `: ${rule.reason}`
        : nothingElseAsks || rule.isNew === true
          ? ` (${printableLine(rule.rule).slice(0, 80)})${rule.because === undefined ? "" : `: ${printableLine(rule.because)}.`}`
          : "";
  return `Blocked by permission profile "${name}"${named}`;
}

const MOST_NAMED = 6;
/**
 * The line for the first chat with a person that uses `profile` after the update; undefined when no rule of it holds further, when it was said before, and for a profile
 * that was written since. The company's own is not the person's to change.
 */
export function rulesThatHoldFurther(
  profile: PermissionProfile | undefined,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const file = fileOf(profile, workspaceRoot, env);
  if (profile === undefined || file === undefined) return undefined;
  const lists = (["deny", "ask"] as const).flatMap((list) =>
    (profile.tools?.[list] ?? []).filter(reachesFurther).map((rule) => ({ list, rule })),
  );
  if (lists.length === 0) return undefined;
  const kept = readTold(env) ?? { since: programInstalledAtMs(), told: [] };
  const digest = digestOf(profile, file);
  if (kept.told.includes(digest)) return undefined;
  const isOlder = changedAt(file) < kept.since;
  keepTold(env, { ...kept, told: [...kept.told, digest].slice(-200) });
  if (!isOlder) return undefined;
  const named = lists
    .slice(0, MOST_NAMED)
    .map(({ list, rule }) => `${list} ${printableLine(rule).slice(0, 80)}`)
    .join(", ");
  const more = lists.length > MOST_NAMED ? `, and ${lists.length - MOST_NAMED} more` : "";
  return `Since the update, rules of your permission profile "${printableLine(profile.name).slice(0, 60)}" hold everywhere they name something, also for a file, an address or a tool that asks nobody by itself: ${named}${more}. To change them: ${shownFile(file)}.`;
}

function changedAt(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
