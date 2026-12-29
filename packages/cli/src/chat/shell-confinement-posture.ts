import { classifyHardenedCommandRisk, classifyOmegaCommandRisk, rateAskedLine, rateConfinedLine, type LocalSandbox } from "@omega/core";
import { ownField } from "../own-fields.js";

/** The part of a sandbox confinement report this posture reads: chat's shell and its Linux mount namespace, when reported. */
export interface ShellMountNamespaceReport {
  readonly shell: {
    readonly writeConfinement?: "enforced" | "unenforced";
    readonly mountNamespace?: { readonly enforced: boolean };
  };
}

/** The part of a sandbox's report that says what holds its commands. */
export interface HeldShell {
  readonly writeConfinement?: "enforced" | "unenforced";
  readonly writableRoots: readonly string[];
  readonly mountNamespace?: { readonly enforced: boolean };
}

/** The word with which core's own sandbox says only this part of its report. */
const ONLY_WHAT_HOLDS = Symbol.for("omega.sandbox.only-what-holds");

/**
 * What holds the commands of this sandbox now, for a question before one of them. Core's own sandbox says it without looking up
 * all the paths that its whole report lists: a command gets them looked up when it starts, and the person waits only once.
 * Any other sandbox gives its whole report. Undefined without one; throws when it cannot be read.
 */
export function heldShell(sandbox: LocalSandbox): HeldShell | undefined {
  const describe = (sandbox as { readonly describeConfinement?: unknown }).describeConfinement;
  if (typeof describe !== "function") return undefined;
  const { shell } = describe.call(sandbox, ONLY_WHAT_HOLDS) as { readonly shell?: HeldShell | null };
  if (shell === undefined || shell === null) throw new TypeError("the report of this sandbox says nothing about its shell");
  return shell;
}

/**
 * Whether chat asks before every command: a report says that chat's shell runs WITHOUT its Linux mount namespace. No mount
 * namespace report (Windows, macOS, or confinement switched off) is false, and so is a namespace without Landlock beside
 * it: there a command is asked about for what it does. {@link chatShellConfined} is the other question, whether a kernel
 * holds the shell, and the two can both be false.
 */
export function confinementReportUnconfined(report: ShellMountNamespaceReport): boolean {
  const mount = report.shell.mountNamespace;
  return mount !== undefined && !mount.enforced;
}

/**
 * Whether the sandbox reports that chat's shell runs WITHOUT its Linux mount namespace (user namespaces unavailable,
 * tools missing, or the plan failed), so home credential stores stay readable to a command and chat asks before every
 * one. Off Linux, or with confinement switched off, there is no report and this is false. A report that cannot be read
 * counts as unconfined (fail closed).
 */
export function chatShellUnconfined(sandbox: LocalSandbox): boolean {
  try {
    const shell = heldShell(sandbox);
    return shell !== undefined && confinementReportUnconfined({ shell });
  } catch {
    return true;
  }
}

/**
 * Whether the sandbox reports that a kernel sandbox confines what chat's shell writes, and that its mount
 * namespace is not missing. Windows never does. A sandbox without a report, or with one that cannot be read, does not say so.
 */
export function chatShellConfined(sandbox: LocalSandbox): boolean {
  try {
    const shell = heldShell(sandbox);
    return shell?.writeConfinement === "enforced" && !confinementReportUnconfined({ shell });
  } catch {
    return false;
  }
}

/**
 * Whether a confinement report says that the sandbox starts no command at all: `required` where the host lacks a part of the
 * confinement, or a network rule that the host cannot keep.
 */
export function confinementReportRefusesCommands(
  report: ShellMountNamespaceReport & { readonly shell: { readonly requested?: string }; readonly network?: { readonly enforcement: string } }
): boolean {
  return ownField(report, "network")?.enforcement === "refused" || (report.shell.requested === "required" && confinementReportUnconfined(report));
}

/** {@link confinementReportRefusesCommands} for a sandbox; false where it has no report that can be read. */
export function chatShellRefusesCommands(sandbox: LocalSandbox): boolean {
  try {
    return confinementReportRefusesCommands(sandbox.describeConfinement());
  } catch {
    return false;
  }
}

/** Rates a command line a person can be asked about, for the place it runs in: a kernel sandbox when `isConfined`. */
export function rateLineWhereItRuns<T>(isConfined: boolean, rate: () => T): T {
  return rateAskedLine(() => (isConfined ? rateConfinedLine(rate) : rate()));
}

/**
 * Whether a line is asked about only because it makes a program start or load something it does not show: without that question each spelling of it is low, and `escalate`, the gate's safety net, finds nothing either.
 */
export function askedOnlyForStartedNames(lines: readonly (string | undefined)[], stdin: string | undefined, escalate: () => unknown): boolean {
  return lines.every((command) => command === undefined
    || (classifyOmegaCommandRisk(command).level === "low" && classifyHardenedCommandRisk({ command, ...(stdin !== undefined ? { stdin } : {}) }).level === "low"))
    && escalate() === undefined;
}

/**
 * `sandbox` for one decision: it describes its confinement once, for all who ask about it. On Linux each description looks for
 * every host socket and every credential store, about 17 ms, and one command was judged by five of them. A command never
 * runs under this description: its own places are looked up when it starts.
 */
export function describedOnce(sandbox: LocalSandbox): LocalSandbox {
  if (typeof sandbox !== "object" || sandbox === null || typeof sandbox.describeConfinement !== "function") return sandbox;
  let report: ReturnType<LocalSandbox["describeConfinement"]> | undefined;
  const describeConfinement = (): ReturnType<LocalSandbox["describeConfinement"]> => (report ??= sandbox.describeConfinement());
  return new Proxy(sandbox, { get: (target, name) => (name === "describeConfinement" ? describeConfinement : Reflect.get(target, name)) });
}

/**
 * Whether a kernel keeps the commands of `sandbox` out of all these places: nothing that a command does there can change them. A text guard is
 * not enough: a program writes where it wants. On Linux it takes the mount namespace too, for Landlock alone leaves the `.git` of the
 * sandbox's own folder open to writes. False without a report, or with one that cannot be read: whoever asks gives no commands then.
 */
export function commandsAreKeptOutOf(sandbox: LocalSandbox, places: readonly string[], platform: NodeJS.Platform = process.platform): boolean {
  try {
    const shell = heldShell(sandbox);
    if (shell?.writeConfinement !== "enforced") return false;
    if (platform === "linux" ? shell.mountNamespace?.enforced !== true : shell.mountNamespace?.enforced === false) return false;
    const roots = shell.writableRoots.map((root) => realpathSync(root));
    // A place that is not there cannot be judged.
    return places.map((place) => realpathSync(place)).every((place) => roots.every((root) => !holds(root, place)));
  } catch {
    return false;
  }
}

const holds = (root: string, place: string): boolean => {
  const inside = path.relative(root, place);
  return inside === "" || (inside !== ".." && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside));
};

import { realpathSync } from "node:fs"; // last, so the documented line numbers above stay
import path from "node:path";
