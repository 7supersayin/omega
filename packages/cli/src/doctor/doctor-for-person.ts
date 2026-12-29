/**
 * `omega doctor` for a person at a terminal: what is broken, what is to do and what one may want, each with the command that helps in
 * its row, and one row for all that is fine. A pipe, `--json` and `--verbose` get every check instead (doctor-command.ts).
 */
import type { ChatCommandIo } from "../chat/types.js";
import { shellVoice, widestThing, type SaidRow } from "../say.js";
import type { DoctorCheckResult } from "./checks.js";
import {
  fineThings,
  inState,
  isUntested,
  networkCheck,
  saidCheck,
  things,
  type SaidCheck,
} from "./doctor-words.js";

const rowOf = ({ thing, words, command }: SaidCheck): SaidRow => [thing, words, command];

export interface DoctorForPerson {
  readonly io: ChatCommandIo;
  readonly results: readonly DoctorCheckResult[];
  /** What `--fix` did, each in one sentence; undefined without `--fix`. */
  readonly repaired: readonly { readonly ok: boolean; readonly said: string }[] | undefined;
  /** A sign-in of another program that is on this computer. */
  readonly foundLogin: string | undefined;
  readonly wasOnline: boolean;
}

export function doctorForPerson({
  io,
  results,
  repaired,
  foundLogin,
  wasOnline,
}: DoctorForPerson): string {
  const say = shellVoice(io);
  const checks = [...results.map(saidCheck), ...networkCheck(io.env ?? process.env)];
  const [broken, toDo, wanted] = (["broken", "toDo", "wanted"] as const).map((state) =>
    inState(checks, state).map(rowOf),
  ) as [SaidRow[], SaidRow[], SaidRow[]];
  const least = widestThing(broken, toDo, wanted);
  const fine = fineThings(checks);
  const isUntried = isUntested(results);
  const open = broken.length + toDo.length;
  const out: string[] = [];
  if (repaired !== undefined) {
    const [first, ...more] =
      repaired.length > 0
        ? repaired.map(({ ok, said }) => ({
            ok,
            said: `${ok ? "Fixed" : "Not fixed"}: ${said}`,
          }))
        : [
            {
              ok: true,
              said:
                open === 0
                  ? "Nothing to fix"
                  : `Nothing here that Omega can fix. ${things(open)} ${open === 1 ? "is" : "are"} for you:`,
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
        isUntried ? "Nothing is broken." : "Everything works.",
        "good",
        isUntried ? "Your account was not tested yet." : "",
      ),
    );
  if (broken.length > 0) out.push(say.table(broken, least));
  if (toDo.length > 0)
    out.push(
      ...(broken.length > 0 && repaired === undefined ? ["\n", say.head("To do")] : []),
      say.table(toDo, least),
    );
  if (foundLogin !== undefined && toDo.some(([thing]) => thing === "Model"))
    out.push(say.last(foundLogin, ["omega login", "omega setup"]));
  if (wanted.length > 0) out.push("\n", say.head("You may want"), say.table(wanted, least));
  if (open + wanted.length > 0) out.push("\n");
  if (fine !== "") out.push(say.last(`Fine: ${fine}`));
  out.push(
    say.last(
      `${isUntried && !wasOnline ? "Test your key: omega doctor --online · every" : "Every"} check: omega doctor --verbose`,
      ["omega doctor --online", "omega doctor --verbose"],
    ),
  );
  return `${out.join("")}\n`;
}
