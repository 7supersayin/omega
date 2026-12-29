/**
 * The checks of the doctor as a person reads them, the same in `omega doctor` and in `/doctor` of a chat: what it is about, what is the
 * matter, and the one command that helps. `--json`, `--verbose` and a pipe keep the rows of checks.ts.
 */
import { makerName } from "../chat/ended-access.js";
import { proxyUse } from "../model-network-error.js";
import { NODE_FLOOR, type DoctorCheckResult } from "./checks.js";

/** `broken` does not work, `toDo` keeps the chat from answering, `wanted` is worth a look. */
export type CheckState = "broken" | "toDo" | "wanted" | "fine";

export interface SaidCheck {
  readonly thing: string;
  readonly words: string;
  readonly command?: string | undefined;
  readonly state: CheckState;
}

/** The names that the chat uses for the same things. */
const THINGS: Readonly<Record<string, string>> = {
  node: "Node",
  "windows-prerequisites": "Windows",
  "update-cache": "Updates",
  credentials: "Model",
  "model-server": "Model",
  "chat-backend": "New chats",
  "backend-vendor": "New chats",
  "mcp-config": "Connected tools",
  "mcp-command": "Connected tools",
  "mcp-placeholder": "Connected tools",
  "chat-config": "This project's settings",
  "user-config": "Settings",
  "host-sandbox": "Commands",
  "memory-store": "Memory",
  browser: "Web pages",
};
/** Without these nobody answers in the chat. */
const NEEDED = new Set(["credentials", "model-server", "chat-backend", "backend-vendor"]);

type Plain = Pick<SaidCheck, "words" | "command">;

/** A finding in plain words. Undefined: the check's own words stay, because they say something that no sentence here knows. */
function plainly({ id, status, measured, fixCommand }: DoctorCheckResult): Plain | undefined {
  if (id === "browser") {
    const command = /(?:Run|or run) (npm i -g \S+?|npx .+?)(?:,|\.?$)/u.exec(measured)?.[1];
    return { words: "Omega cannot look at web pages yet", command };
  }
  if (status === "ok") return undefined;
  if (id === "node" && status === "fail")
    return {
      words: `${measured} is too old. Omega needs ${NODE_FLOOR} or newer`,
      command: fixCommand,
    };
  if (id === "credentials") {
    if (measured === "none connected")
      return { words: "No model is connected", command: fixCommand };
    const refused = /^key rejected: ([\w-]+)(?: key file)? \([^()]*\)$/u.exec(measured)?.[1];
    if (refused !== undefined)
      return { words: `${makerName(refused)} does not accept your key`, command: fixCommand };
    const unreached = /^could not verify \(offline\): ([\w-]+) \([^()]*\)$/u.exec(measured)?.[1];
    if (unreached !== undefined)
      return {
        words: `Omega could not reach ${makerName(unreached)} to test your key`,
        command: fixCommand,
      };
  }
  if (id === "chat-backend" && measured.includes("'echo'"))
    return { words: "A stand-in answers new chats, not a model", command: fixCommand };
  if (id === "host-sandbox") {
    const words = measured.startsWith("chat's shell runs without filesystem isolation")
      ? "A command could read every file that you can read"
      : measured.startsWith("chat's shell can change files outside")
        ? "A command can change files outside this folder"
        : measured.startsWith("a local sandbox with network")
          ? "Omega cannot keep a command off the internet on this computer"
          : measured.startsWith("could not be checked")
            ? "Omega could not check what a command can reach"
            : undefined;
    if (words !== undefined) return { words, command: "omega doctor sandbox" };
  }
  return undefined;
}

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The check's own words, and how it should be where nothing else says what helps. */
function asMeasured({ measured, expected, fix, fixHint, fixCommand }: DoctorCheckResult): Plain {
  const command = fix === undefined ? fixCommand : "omega doctor --fix";
  if (fixHint !== undefined) return { words: `${measured}. ${sentence(fixHint)}`, command };
  return {
    words: command === undefined ? `${measured}. It should be: ${expected}` : measured,
    command,
  };
}

/** A browser that is not there is no fault, so its check says ok. */
const isMissing = ({ id, measured }: DoctorCheckResult): boolean =>
  id === "browser" && measured.startsWith("not ready");

function stateOf(check: DoctorCheckResult): CheckState {
  if (check.status === "fail") return "broken";
  if (check.status === "ok") return isMissing(check) ? "wanted" : "fine";
  return NEEDED.has(check.id) ? "toDo" : "wanted";
}

export function saidCheck(check: DoctorCheckResult): SaidCheck {
  const state = stateOf(check);
  const thing = THINGS[check.id] ?? sentence(check.label);
  if (state === "fine")
    return { thing: check.id === "node" ? check.measured : thing, words: "", state };
  return { thing, state, ...(plainly(check) ?? asMeasured(check)) };
}

/** Whether requests go through the proxy that the person has set. Its address is never said: it can hold a password. */
export function networkCheck(env: NodeJS.ProcessEnv, version?: string): readonly SaidCheck[] {
  const thing = "Proxy";
  switch (proxyUse(env, version)) {
    case "none":
      return [];
    case "used":
      return [{ thing, words: "", state: "fine" }];
    case "old Node":
      return [
        {
          thing,
          words: "Omega does not use your proxy. That needs Node 22.21 or newer",
          state: "wanted",
        },
      ];
    case "not asked":
      return [
        {
          thing,
          words: "Omega does not use your proxy",
          command: "NODE_USE_ENV_PROXY=1 omega",
          state: "wanted",
        },
      ];
  }
}

/** An account is there, and nobody has asked its company whether it works. A sign-in stays so: only a key can be asked about. */
export const isUntested = (results: readonly DoctorCheckResult[]): boolean =>
  results.some(
    ({ id, status, measured }) =>
      id === "credentials" && status === "ok" && measured.includes("not checked"),
  );

export const inState = (checks: readonly SaidCheck[], state: CheckState): readonly SaidCheck[] =>
  checks.filter((check) => check.state === state);

/** `Node v22.18.0 · Model · Settings`: what is in order, each thing once. */
export const fineThings = (checks: readonly SaidCheck[]): string => {
  const open = new Set(checks.filter(({ state }) => state !== "fine").map(({ thing }) => thing));
  const fine = inState(checks, "fine").map(({ thing }) => thing);
  return [...new Set(fine)].filter((thing) => !open.has(thing)).join(" · ");
};

export const things = (count: number): string => (count === 1 ? "1 thing" : `${count} things`);
