/**
 * tool-call-ancestry — whether this process runs under an Omega tool call (lead ruling on L02-F01b open question 2).
 *
 * `omega permissions trust-directory` refuses to run under one, so a model cannot trust the directory it was told to
 * distrust: not through a shell tool, and not through a pseudo-terminal (`script`) that gives the command the terminal
 * its other check asks for. Three signals, any one refuses (the third: the parent chain cannot be read on Unix):
 *
 * - the environment marker {@link OMEGA_TOOL_CALL_ENV}, which Omega's local tool sandboxes set on every command they run
 *   (chat, its background lanes, `omega web`, `omega code-worker`, the tool forge: {@link omegaToolCallEnv});
 * - a process above this one, pid 1 included, that is Omega (`omega`, or Node running the CLI's entry file or its launcher) or a
 *   process sandbox (`bwrap`, `firejail`, `nsjail`), found by walking the parent chain ({@link processAncestry}). Omega's launcher waiting on the Omega it restarted for a proxy names itself `omega-launcher`, and is neither. Nor is a
 *   program that only starts Omega and waits for it, such as Volta's shim ({@link onlyStartsOmega}).
 *
 * NOT A SECURITY BOUNDARY. This stops a model-initiated or accidental change. Code that already runs with your shell
 * rights, as a trusted session's commands do, can double-fork so Omega is no longer its ancestor, unset the variable,
 * or edit the trust files directly. The trust log is hash-chained and keyed: an edit made without the key breaks the
 * chain and every directory then runs reduced, but the key is a file your account can read, so the log is
 * tamper-evident, not tamper-proof. On Windows no process table is read, so only the marker is checked.
 */
import { execFileSync } from "../own-programs.js";
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";

/** Set on every command an Omega local tool sandbox runs; the value names the surface (`omega chat`, `omega web`, ...). */
export const OMEGA_TOOL_CALL_ENV = "OMEGA_TOOL_CALL";

/**
 * Whether somebody sits at this chat: it has a terminal, and no Omega stands above it. An editor or a terminal that Omega opened hands its marker on to
 * everything that a person starts there. On Windows no process table is read, so there it cannot be told.
 */
function isOpenedByHand({ stdin, stdout, platform, argv }: NodeJS.Process): boolean {
  if (platform === "win32" || !stdin.isTTY || !stdout.isTTY || argv.includes("-p")) return false;
  return processAncestry()?.every(({ command }) => classifyAncestor(command) === undefined) ?? false;
}

/** Whether this chat was started by a tool of Omega. An Omega above it alone does not count: Omega starts itself anew for `/restart`, and that chat is the person's. */
export const isChatInsideOmega = (env: NodeJS.ProcessEnv = process.env): boolean =>
  (env[OMEGA_TOOL_CALL_ENV] ?? "") !== "" && !isOpenedByHand(process);

/** The environment for the chat that takes the place of this one (`/cd`, `/restart`): where this one is the person's, that one is too. */
export function envForNextChat(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if ((env[OMEGA_TOOL_CALL_ENV] ?? "") === "" || isChatInsideOmega(env)) return env;
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== OMEGA_TOOL_CALL_ENV));
}

/** The marker a surface's sandbox policy adds to its `env`; the value is one of {@link OMEGA_TOOL_CALL_SURFACES}. */
export function omegaToolCallEnv(surface: OmegaToolCallSurface): Readonly<Record<string, string>> {
  return { [OMEGA_TOOL_CALL_ENV]: surface };
}

/** One process in a parent chain. */
export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  /** The command line, as `ps -o command=` prints it (arguments joined by spaces). */
  readonly command: string;
  /** It belongs to the process group in front at its terminal, as what somebody types at a prompt does. */
  readonly inFront?: boolean;
}

/** Reads one process from `/proc` (Linux) or `ps` (macOS and other Unix); `undefined` when it cannot be read. */
export function readProcessEntry(pid: number): ProcessEntry | undefined {
  if (existsSync(`/proc/${pid}/stat`)) return readProcEntry(pid);
  try {
    // By its full path, so that no other `ps` is started, and whole lines (`-ww`): a long path would hide what the program is.
    const line = execFileSync("/bin/ps", ["-ww", "-o", "ppid=", "-o", "pgid=", "-o", "tpgid=", "-o", "command=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000, maxBuffer: 1 << 20 }).trim();
    const match = /^(\d+)\s+(\d+)\s+(-?\d+)\s+([\s\S]*)$/.exec(line);
    return match === null ? undefined : { pid, ppid: Number(match[1]), command: match[4] ?? "", inFront: match[2] === match[3] };
  } catch {
    return undefined;
  }
}

/**
 * The name of the file a process runs from, links followed. The system says it, unlike the command line, which a process
 * can change. `undefined` when it cannot be read, as for another account's process on Linux.
 */
export function readProgramFile(pid: number): string | undefined {
  try {
    if (existsSync(`/proc/${pid}/stat`)) return path.basename(readlinkSync(`/proc/${pid}/exe`));
    return execFileSync("/bin/ps", ["-o", "ucomm=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000 }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Version managers whose own program stays above the `omega` it starts. asdf, mise and nvm leave none there. */
const WAITING_STARTERS: ReadonlySet<string> = new Set(["volta-shim"]);
const JAVASCRIPT_RUNTIME = /^(?:node|bun|deno|electron)/;

/**
 * Is this a program named `omega` that only starts Omega and waits for it: Volta's shim, or a company's own `omega`? Omega
 * runs on a JavaScript runtime and names itself `omega`, or `omega <its folder>`. So a compiled program that shows the
 * arguments it was typed with is no Omega. One without arguments looks like Omega, and is known by its file only. A script
 * in Node is a starter when its file is really named `omega`: that name leads to `omega-launch.cjs` or `omega.mjs` where
 * Omega is installed.
 */
export function onlyStartsOmega({ pid, command }: Pick<ProcessEntry, "pid" | "command">, readFile: (pid: number) => string | undefined = readProgramFile): boolean {
  const words = command.trim().split(/\s+/);
  const [first = "", argument] = words;
  const program = path.basename(first);
  if (INTERPRETER.test(program)) {
    const script = interpreterScript(words) ?? "";
    return path.isAbsolute(script) && path.basename(realPath(script) ?? "") === "omega";
  }
  if (program !== "omega") return false;
  const file = readFile(pid);
  if (file === undefined || JAVASCRIPT_RUNTIME.test(file)) return false;
  return WAITING_STARTERS.has(file) || (argument !== undefined && !argument.startsWith("/"));
}

function realPath(file: string): string | undefined {
  try {
    return realpathSync(file);
  } catch {
    return undefined;
  }
}

/** The same without starting a program: from `/proc` alone, so always `undefined` on macOS. */
export function readProcEntry(pid: number): ProcessEntry | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const [, parent, group, , , front] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ppid = Number(parent);
    const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter((part) => part.length > 0).join(" ");
    return Number.isInteger(ppid) ? { pid, ppid, command, inFront: group === front } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the processes above a command say who started it. On Windows none are read. */
export const canTellWhoStarted = (): boolean => process.platform !== "win32";

/** What the variable `name` held when process `pid` started, from `/proc`; `null` where that cannot be read. */
export function valueAtStart(pid: number, name: string): string | undefined | null {
  try {
    const entry = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").find((text) => text.startsWith(`${name}=`));
    return entry?.slice(name.length + 1);
  } catch {
    return null;
  }
}

/**
 * The processes above `pid`, parent first, up to the first one that cannot be read, pid 1 included (in a container
 * Omega can be pid 1). `undefined` when even the parent cannot be read, on a Unix host: the caller cannot tell what
 * started it. `[]` on Windows, which has no process table here.
 *
 * For a command in front at a terminal, those that only started it are left out: nothing but one of them, or Omega's own
 * waiting launcher, stands between them and `pid`. Elsewhere they stay, and the command is refused as it always was: one
 * that a model left behind in the background has no Omega above it any more, and nobody types there.
 */
export function processAncestry(
  pid: number = process.pid,
  read: (pid: number) => ProcessEntry | undefined = readProcessEntry,
  platform: NodeJS.Platform = process.platform,
  readFile: (pid: number) => string | undefined = readProgramFile
): readonly ProcessEntry[] | undefined {
  if (platform === "win32") return [];
  const self = read(pid);
  if (self === undefined) return undefined;
  const chain: ProcessEntry[] = [];
  let next = self.ppid;
  let startedThis = self.inFront === true;
  for (let depth = 0; depth < 64 && next >= 1; depth += 1) {
    const entry = read(next);
    if (entry === undefined) break;
    const isStarter: boolean = startedThis && onlyStartsOmega(entry, readFile);
    startedThis = isStarter || (startedThis && entry.command === "omega-launcher");
    if (!isStarter) chain.push(entry);
    next = entry.ppid;
  }
  return chain;
}

const OMEGA_ENTRY = /(?:^|\/)(?:omega(?:\.m?js)?|omega-launch\.cjs|packages\/cli\/(?:dist|src)\/(?:index|cli-main)\.[cm]?[jt]s|@omega\/cli\/dist\/(?:index|cli-main)\.[cm]?js)$/;
const INTERPRETER = /^(?:node|nodejs|tsx|bun)(?:\d+(?:\.\d+)*)?$/;
const SANDBOX_PROGRAMS: ReadonlySet<string> = new Set(["bwrap", "firejail", "nsjail"]);

/** Interpreter options that take a value (`node --import tsx script.js`), skipped to find the script. */
const OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set(["--import", "-r", "--require", "--loader", "--experimental-loader", "--conditions", "-C", "--env-file"]);

/**
 * What an ancestor is, or `undefined`: `omega` when its program is `omega`, or an interpreter (`node`, `tsx`, `bun`)
 * whose script is the Omega CLI (`omega`, or the CLI's entry file); `sandbox` when its program is a process sandbox.
 * Only the program and the script count, never a later word, so `npm exec omega ...` (whose script is npm) and a
 * prompt that mentions omega do not.
 */
export function classifyAncestor(command: string): "omega" | "sandbox" | undefined {
  const words = command.trim().split(/\s+/);
  const first = words[0] ?? "";
  const program = path.basename(first);
  if (SANDBOX_PROGRAMS.has(program)) return "sandbox";
  if (program === "omega" || OMEGA_ENTRY.test(first)) return "omega";
  if (!INTERPRETER.test(program)) return undefined;
  const script = interpreterScript(words);
  return script !== undefined && OMEGA_ENTRY.test(script) ? "omega" : undefined;
}

/**
 * The script an interpreter's command line runs: its first word that is neither an option nor an option's value. A bare
 * number after another `--option` is that option's value (`node --max-old-space-size 4096 <script>`).
 */
function interpreterScript(words: readonly string[]): string | undefined {
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index] ?? "";
    if (OPTIONS_WITH_VALUE.has(word)) {
      index += 1;
      continue;
    }
    const previous = words[index - 1] ?? "";
    if (/^\d+$/.test(word) && previous.startsWith("--") && !previous.includes("=")) continue;
    if (!word.startsWith("-")) return word;
  }
  return undefined;
}

/**
 * How a refusal names an ancestor: the base name of its program, and of an interpreter's script, never an argument
 * (`node index.js`, `omega`, `bwrap`). A command line can carry a credential (`omega code-worker chat --api-key <key>`,
 * `bwrap --setenv NAME VALUE`), and the refusal is printed where a model reads it, as a tool's result.
 */
export function ancestorLabel(command: string): string {
  const words = command.trim().split(/\s+/);
  const program = path.basename(words[0] ?? "");
  const script = INTERPRETER.test(program) ? interpreterScript(words) : undefined;
  return script === undefined ? program : `${program} ${path.basename(script)}`;
}

/** Why this process counts as running under an Omega tool call, or `undefined` when it does not. */
export function omegaToolCallContext(
  env: NodeJS.ProcessEnv,
  ancestry: readonly ProcessEntry[] | undefined
): string | undefined {
  const marker = env[OMEGA_TOOL_CALL_ENV];
  if (marker !== undefined && marker.length > 0) return `${OMEGA_TOOL_CALL_ENV}${OMEGA_TOOL_CALL_SURFACES.has(marker) ? `=${marker}` : ""} is set, which Omega sets on the commands its tools run`;
  if (ancestry === undefined) return "the processes that started it cannot be read, so it cannot rule out an Omega tool call";
  for (const entry of ancestry) {
    const kind = classifyAncestor(entry.command);
    if (kind !== undefined) return `${kind === "omega" ? "an Omega process" : "a process sandbox"} started it (pid ${entry.pid}: ${ancestorLabel(entry.command)})`;
  }
  return undefined;
}

/** The surfaces whose sandboxes set {@link OMEGA_TOOL_CALL_ENV}, and so the only values a refusal prints. */
export const OMEGA_TOOL_CALL_SURFACES: ReadonlySet<string> = new Set(["omega chat", "omega chat --forge-tools", "omega web", "omega code-worker"]);

/** A value {@link omegaToolCallEnv} sets. Any other value (set by hand, or by a script) is named only as "set". */
export type OmegaToolCallSurface = "omega chat" | "omega chat --forge-tools" | "omega web" | "omega code-worker";
