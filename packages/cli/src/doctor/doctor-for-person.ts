/**
 * `omega doctor` for a person at a terminal: what is broken, what is to do and what one may want, each with the command that helps in
 * its row, and one row for all that is fine. A pipe, `--json` and `--verbose` get every check instead (doctor-command.ts).
 */
import type { ChatCommandIo } from "../chat/types.js";
import { shellVoice, widestThing, type SaidRow } from "../say.js";
import type { DoctorCheckResult } from "./checks.js";

/** The rows of the checks in the words that the chat uses for the same things. */
const THINGS: Readonly<Record<string, string>> = {
  node: "Node",
  "windows-prerequisites": "Windows",
  "update-cache": "Updates",
  credentials: "Model",
  "chat-backend": "New chats",
  "backend-vendor": "New chats",
  "mcp-config": "Connected tools",
  "mcp-command": "Connected tools",
  "mcp-placeholder": "Connected tools",
  "chat-config": "This project's settings",
  "user-config": "Settings",
  browser: "Browser",
};
/** Without these nobody answers in the chat. */
const NEEDED = new Set(["credentials", "chat-backend", "backend-vendor"]);

const thingOf = ({ id, label }: DoctorCheckResult): string =>
  THINGS[id] ?? label.charAt(0).toUpperCase() + label.slice(1);

function rowOf(check: DoctorCheckResult): SaidRow {
  const command = check.fix !== undefined ? "omega doctor --fix" : check.fixCommand;
  const words =
    check.fixHint !== undefined
      ? `${check.measured}. ${check.fixHint.charAt(0).toUpperCase()}${check.fixHint.slice(1)}`
      : check.measured;
  // Without a command the healthy state is the only remedy that is known.
  return [
    thingOf(check),
    command === undefined && check.fixHint === undefined
      ? `${words}. It should be: ${check.expected}`
      : words,
    command,
  ];
}

const things = (count: number): string => (count === 1 ? "1 thing" : `${count} things`);

export interface DoctorForPerson {
  readonly io: ChatCommandIo;
  readonly results: readonly DoctorCheckResult[];
  /** What `--fix` did, each in one sentence; undefined without `--fix`. */
  readonly repaired: readonly { readonly ok: boolean; readonly said: string }[] | undefined;
  /** A sign-in of another program that is on this computer. */
  readonly foundLogin: string | undefined;
  readonly wasOnline: boolean;
}

/** The browser is no fault, so its check says ok; but what is not ready does not stand under what is fine. */
function openly(check: DoctorCheckResult): DoctorCheckResult {
  const [, why, command] = /^not ready: (.+?)\.? Run (.+?)\.?$/u.exec(check.measured) ?? [];
  return check.status !== "ok" || why === undefined
    ? check
    : { ...check, status: "warn", measured: why, fixCommand: command! };
}

export function doctorForPerson({
  io,
  results: found,
  repaired,
  foundLogin,
  wasOnline,
}: DoctorForPerson): string {
  const results = found.map(openly);
  const say = shellVoice(io);
  const broken = results.filter(({ status }) => status === "fail");
  const warned = results.filter(({ status }) => status === "warn");
  const toDo = warned.filter(({ id }) => NEEDED.has(id));
  const wanted = warned.filter(({ id }) => !NEEDED.has(id));
  const fine = [
    ...new Set(
      results
        .filter(({ status }) => status === "ok")
        .map((check) => (check.id === "node" ? check.measured : thingOf(check))),
    ),
  ];
  const tables = [broken, toDo, wanted].map((checks) => checks.map(rowOf));
  const [brokenRows = [], toDoRows = [], wantedRows = []] = tables;
  const least = widestThing(...tables);
  const isUntried =
    !wasOnline &&
    results.some(
      ({ id, status, measured }) =>
        id === "credentials" && status === "ok" && measured.includes("not checked"),
    );
  const open = broken.length + toDo.length;
  const out: string[] = [];
  if (repaired !== undefined) {
    const [first, ...more] =
      repaired.length > 0
        ? repaired.map(({ ok, said }) => ({
            ok,
            said: `${ok ? "Repaired" : "Not repaired"}: ${said}`,
          }))
        : [
            {
              ok: true,
              said:
                open === 0
                  ? "Nothing to repair"
                  : `Nothing here that Omega can repair. ${things(open)} ${open === 1 ? "is" : "are"} for you:`,
            },
          ];
    out.push(
      say.first(first!.said, first!.ok ? "plain" : "bad"),
      ...more.map(({ said }) => say.also(said)),
    );
    if (repaired.length > 0 && open > 0) out.push("\n", say.head("Still open"));
  } else if (broken.length > 0)
    out.push(
      say.first(`${things(broken.length)} ${broken.length === 1 ? "is" : "are"} broken`, "bad"),
    );
  else if (toDo.length > 0) out.push(say.first(`${things(toDo.length)} to do`, "waits"));
  else
    out.push(
      say.first(
        isUntried ? "Everything is in place." : "Everything works.",
        "good",
        isUntried ? "No key was tried." : "",
      ),
    );
  if (brokenRows.length > 0) out.push(say.table(brokenRows, least));
  if (toDoRows.length > 0)
    out.push(
      ...(broken.length > 0 && repaired === undefined ? ["\n", say.head("To do")] : []),
      say.table(toDoRows, least),
    );
  if (foundLogin !== undefined && toDo.some(({ id }) => id === "credentials"))
    out.push(say.last(foundLogin, ["omega login", "omega setup"]));
  if (wantedRows.length > 0) out.push("\n", say.head("You may want"), say.table(wantedRows, least));
  if (open + wantedRows.length > 0) out.push("\n");
  if (fine.length > 0) out.push(say.last(`Fine: ${fine.join(" · ")}`));
  out.push(
    say.last(
      `${isUntried ? "Try your keys: omega doctor --online · every" : "Every"} check: omega doctor --verbose`,
      ["omega doctor --online", "omega doctor --verbose"],
    ),
  );
  return `${out.join("")}\n`;
}
