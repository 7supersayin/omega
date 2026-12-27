/**
 * What Omega asks a terminal at the start is answered on the keyboard's stream. On a slow line the answers can still be on their way
 * when somebody leaves, and the shell would find them behind its prompt, as if they had been typed.
 *
 * So whoever asks says so here, and whoever hears the last answer says that, too. When the program ends in between, it reads on until
 * the answers are in, for a moment at the most. No event comes any more then, so it reads the terminal itself, sign by sign, and stops
 * right behind the last answer: what is typed after it is for the shell. A signal ends it as ever, but not in front of an answer.
 */
import { closeSync, constants, openSync, readSync } from "node:fs";
import { showTyping } from "../../typing-held.js";

/** Leaving waits this long at the most (ms). */
export const LAST_ANSWERS_MS = 200;
/** An answer that has not come so long after the question (ms) does not come any more. Nobody waits for it. */
const STILL_COMING_MS = 2_000;
/** Between two looks at a terminal that has said nothing (ms). */
const PAUSE_MS = 3;

const ESC = "\x1b";
/** DA1, the closing question: terminals answer in order, so nothing comes after it. */
const CLOSING = /^\x1b\[\?[\d;]*c$/u;
/** Any whole answer, or the beginning of one: a place of the cursor, a colour, a mode, a name. */
const WHOLE =
  /^\x1b(?:\[[\d;?<>=$]*[A-Za-z~]|\][^\x07\x1b\x9c]*(?:\x07|\x9c|\x1b\\)|[P_][^\x1b\x9c]*(?:\x9c|\x1b\\))$/u;
const BEGUN = /^\x1b(?:\[[\d;?<>=$]*|[\]P_][^\x07\x1b\x9c]*\x1b?)?$/u;

/** Closing questions whose answer has not come. */
let due = 0;
let askedAt = Number.NEGATIVE_INFINITY;
const ENDING = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** Whoever ends the program by a signal only when nobody else hears it carries this mark. Core's sandbox ends its services first then. */
const ENDS_WHEN_ALONE = Symbol.for("omega.signal.ends-when-alone");
let isEndHeard = false;

/** A question that ends with DA1 goes out now. */
export function answersDue(): void {
  due += 1;
  askedAt = performance.now();
  if (isEndHeard) return;
  isEndHeard = true;
  process.once("exit", () => hearOutTerminal());
  // They stay when all is said: Node puts the terminal back at a signal only as long as nobody has ever listened for it.
  for (const signal of ENDING) process.on(signal, onSignal);
}

/** The answer to DA1 was heard. */
export function answersCame(): void {
  due = Math.max(0, due - 1);
}

/** Whether an answer can still come. */
export function awaitsAnswers(): boolean {
  return due > 0 && performance.now() - askedAt < STILL_COMING_MS;
}

/** Leaving has waited long enough. */
export function forgetAnswers(): void {
  due = 0;
}

function stopHearingSignals(): void {
  for (const signal of ENDING) process.off(signal, onSignal);
}

function onSignal(signal: NodeJS.Signals): void {
  stopHearingSignals();
  const others = process.listeners(signal) as readonly { readonly [ENDS_WHEN_ALONE]?: true }[];
  // Else a screen is up, which ends the program itself.
  if (others.every((other) => other[ENDS_WHEN_ALONE] === true)) endBy(signal);
}
Object.assign(onSignal, { [ENDS_WHEN_ALONE]: true });

/** Ends the program by this signal, behind the last answer and with the terminal as it was. */
export function endBy(signal: NodeJS.Signals): void {
  hearOutTerminal();
  stopHearingSignals();
  setRaw(false);
  showTyping();
  process.kill(process.pid, signal);
}

/** Reads what the terminal still owes, for whoever ends the program now. `begun`: the beginning of an answer that was read already. */
export function hearOutTerminal(begun = "", read: typeof readTerminalNow = readTerminalNow): void {
  if (!awaitsAnswers()) return;
  let open = due;
  forgetAnswers(); // nobody waits twice
  let text = /\x1b[^\x1b]*$/u.exec(begun)?.[0] ?? "";
  if (!BEGUN.test(text)) text = "";
  read((sign) => {
    text = sign === ESC && !/^\x1b[\]P_]/u.test(text) ? ESC : text + sign;
    if (WHOLE.test(text)) {
      if (CLOSING.test(text)) open -= 1;
      text = "";
      return open <= 0;
    }
    if (!BEGUN.test(text)) text = "";
    return false;
  });
}

/** Gives each sign that the terminal says to `isLast`, until that is true or the time is over. */
export function readTerminalNow(isLast: (sign: string) => boolean, mostMs = LAST_ANSWERS_MS): void {
  const { stdin } = process;
  if (process.platform === "win32" || stdin.isTTY !== true) return;
  let terminal: number;
  try {
    terminal = openSync("/dev/tty", constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  } catch {
    return;
  }
  const wasRaw = stdin.isRaw === true;
  const until = performance.now() + mostMs;
  const sign = Buffer.alloc(1);
  const clock = new Int32Array(new SharedArrayBuffer(4));
  try {
    if (!wasRaw) setRaw(true); // else the terminal writes every answer on the screen
    while (performance.now() < until) {
      if (hasRead(terminal, sign)) {
        if (isLast(sign.toString("latin1"))) return;
      } else {
        Atomics.wait(clock, 0, 0, PAUSE_MS);
      }
    }
  } catch {
    // the terminal is gone, or belongs to another program: nothing to hear
  } finally {
    closeSync(terminal);
    if (!wasRaw) setRaw(false);
  }
}

function setRaw(isRaw: boolean): void {
  try {
    if (process.stdin.isTTY) process.stdin.setRawMode(isRaw);
  } catch {
    // The window was closed: Node says that as an error of the stream.
  }
}

function hasRead(terminal: number, into: Buffer): boolean {
  try {
    if (readSync(terminal, into, 0, 1, null) === 1) return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EAGAIN") return false;
    throw error;
  }
  throw new Error("the terminal has ended");
}
