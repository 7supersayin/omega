/**
 * `/doctor` for a person: first whether everything works, then what is to do with the command that helps, then what is fine. The same
 * checks and words as `omega doctor` (doctor-words.ts), and what only a chat knows: its tools and its memory.
 */
import { block } from "../chat/plain-command-words.js";
import type { ChatDoctorStatusInput } from "../chat/status-formatters.js";
import {
  DEFAULT_TRAJECTDB_LOOPBACK_URL,
  type TrajectDbBridgeStatus,
} from "../chat/trajectdb-bridge.js";
import {
  receiptCellWidth,
  receiptHangingIndent,
  wrapReceiptText,
} from "../chat/tui/receipt-layout.js";
import { ownField } from "../own-fields.js";
import type { DoctorCheckResult } from "./checks.js";
import { DOCTOR_HOST_SANDBOX_ID } from "./sandbox-command.js";
import {
  fineThings,
  inState,
  isUntested,
  networkCheck,
  saidCheck,
  things,
  type SaidCheck,
} from "./doctor-words.js";

type ChatMemory = Pick<
  TrajectDbBridgeStatus,
  "connected" | "url" | "lastProbeError" | "droppedRemoteRecords"
>;

export interface DoctorInChat {
  readonly status: Pick<ChatDoctorStatusInput, "mcpNotes" | "shellReadinessFailure" | "toolCount">;
  readonly results: readonly DoctorCheckResult[];
  readonly memory?: ChatMemory | undefined;
  /** A model has answered in this chat, so its key works. */
  readonly hasAnswered: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly notes?: readonly string[];
  /** Of the terminal; no row is wider. `Infinity` where the place that shows the answer breaks its rows itself. */
  readonly columns?: number | undefined;
}

/** What a command could reach on this computer. When the look at it fails, `/doctor` says so and goes on, as `omega doctor` does. */
export function commandsCheck(
  look: () => DoctorCheckResult | undefined,
): readonly DoctorCheckResult[] {
  try {
    const found = look();
    return found === undefined ? [] : [found];
  } catch {
    return [
      {
        id: DOCTOR_HOST_SANDBOX_ID,
        group: "core",
        label: "shell sandbox",
        status: "warn",
        measured: "could not be checked",
        expected: "",
      },
    ];
  }
}

function toolChecks({
  mcpNotes,
  shellReadinessFailure,
  toolCount,
}: DoctorInChat["status"]): readonly SaidCheck[] {
  const broken = (thing: string, words: string): SaidCheck => ({ thing, words, state: "broken" });
  return [
    ...(shellReadinessFailure === undefined
      ? []
      : [broken("Commands", `${shellReadinessFailure.reason}. ${shellReadinessFailure.hint}`)]),
    ...(toolCount > 0 ? [] : [broken("Tools", "None could be loaded")]),
    ...mcpNotes
      .filter((note) => note.includes("⚠"))
      .map((note) => broken("Connected tools", note.replace("⚠", "").trim())),
  ];
}

/**
 * Omega remembers on this computer also without a server. At each start it looks for one at the usual address; that nobody answers there is
 * no news. Only a server that the person named, or one that has answered before, is worth a word.
 */
function memoryCheck(memory: ChatMemory | undefined): readonly SaidCheck[] {
  if (memory === undefined) return [];
  const url = ownField(memory, "url");
  const isNamed = url !== undefined && url !== DEFAULT_TRAJECTDB_LOOPBACK_URL;
  const isSilent =
    !memory.connected &&
    (memory.droppedRemoteRecords > 0 || (isNamed && memory.lastProbeError !== undefined));
  return isSilent
    ? [
        {
          thing: "Memory",
          words: "Your TrajectDB server does not answer. Omega saves on this computer",
          command: "/trajectdb",
          state: "wanted",
        },
      ]
    : [{ thing: "Memory", words: "", state: "fine" }];
}

/** What a window of 80 columns shows in one row. A longer command gets a row of its own, so that it can be copied whole. */
const WHOLE_IN_80 = 72;
/** For a terminal that does not say how wide it is. */
const USUAL_COLUMNS = 78;
/** `block` sets every row in by so many. */
const BLOCK_INDENT = 2;
/** In less than this no row is broken any more. */
const LEAST_ROOM = 8;

/** In a chat one signs in without leaving it. */
const typedHere = (command: string): string =>
  command.startsWith("omega login") ? "/login" : command;

export function doctorInChat({
  status,
  results,
  memory,
  hasAnswered,
  env,
  notes = [],
  columns,
}: DoctorInChat): string {
  // Some terminals say 0 when they do not know.
  const room = Math.max(LEAST_ROOM, (columns || USUAL_COLUMNS) - BLOCK_INDENT);
  const checks = [
    ...toolChecks(status),
    ...results.map(saidCheck),
    ...memoryCheck(memory),
    ...networkCheck(env),
  ];
  const broken = inState(checks, "broken");
  const toDo = inState(checks, "toDo");
  const wanted = inState(checks, "wanted");
  const width = Math.max(0, ...[...broken, ...toDo, ...wanted].map(({ thing }) => thing.length));
  const rowsOf = ({ thing, words, command }: SaidCheck): readonly string[] => {
    const said = `  ${thing.padEnd(width)}   ${words}`;
    if (command === undefined) return [said];
    const beside = `${said} · ${typedHere(command)}`;
    return receiptCellWidth(beside) <= Math.min(WHOLE_IN_80, room)
      ? [beside]
      : [said, `${" ".repeat(receiptHangingIndent(said, room))}${typedHere(command)}`];
  };
  const isUntried = isUntested(results) && !hasAnswered;
  const fine = fineThings(checks);
  const isAllFine = broken.length + toDo.length + wanted.length === 0;
  const rows = [
    broken.length > 0
      ? `${things(broken.length)} ${broken.length === 1 ? "is" : "are"} broken`
      : toDo.length > 0
        ? `${things(toDo.length)} to do`
        : isUntried
          ? "Nothing is broken. No model has answered in this chat yet."
          : "Everything works.",
    ...broken.flatMap(rowsOf),
    ...(broken.length > 0 && toDo.length > 0 ? ["To do"] : []),
    ...toDo.flatMap(rowsOf),
    ...(wanted.length > 0 ? ["You may want", ...wanted.flatMap(rowsOf)] : []),
    ...(fine === "" ? [] : [`Fine: ${fine}`]),
    ...(isAllFine ? [] : ["Every check: omega doctor --verbose"]),
    ...notes,
  ];
  return block(rows.flatMap((row) => wrapReceiptText(row, room)));
}
