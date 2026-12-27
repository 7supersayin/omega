/**
 * What a start says before the chat stands: a limit that is not in force, a folder that was trusted, a name that was changed. It goes to the
 * terminal at once, as always. But a chat whose message box stays at the bottom opens on the terminal's second screen, which covers it:
 * nobody would read it before they leave. So such a chat says these lines again, as its own.
 *
 * It imports nothing: whoever writes before the chat stands loads this file.
 */
interface Kept {
  readonly text: string;
  /** It stands in the terminal already, under the second screen. */
  readonly isWritten: boolean;
}

let kept: Kept[] = [];
let stopKeeping: (() => void) | undefined;
let tell: ((text: string) => void) | undefined;

const ESCAPES = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/gu;
/** Node's own warnings, which are about the program and not for the person. */
const OF_NODE = /^\(node:\d+\)|^\(Use `node /u;

function keep(text: string, isWritten: boolean): void {
  const words = text.replace(ESCAPES, "");
  // A clock that runs in one row ends no line.
  if (!words.endsWith("\n") || words.trim() === "" || OF_NODE.test(words)) return;
  kept.push({ text: words.trim(), isWritten });
}

/** From now on what goes to stderr is kept too, until a chat takes it or {@link nothingIsKept} is called. */
export function keepBeforeChat(): void {
  if (stopKeeping !== undefined) return;
  const { stderr } = process;
  const before = stderr.write;
  const keeping = ((chunk: string | Uint8Array, ...rest: never[]): boolean => {
    keep(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"), true);
    return before.call(stderr, chunk as string, ...rest);
  }) as typeof stderr.write;
  stderr.write = keeping;
  stopKeeping = () => {
    if (stderr.write === keeping) stderr.write = before; // never over somebody who wrapped it later
    stopKeeping = undefined;
  };
}

/** Says a line where a chat with its box at the bottom stands or is about to. It is written nowhere else until {@link neverSaid} asks. */
export function sayInChat(text: string): void {
  if (tell === undefined) keep(text.endsWith("\n") ? text : `${text}\n`, false);
  else tell(text.trim());
}

/** The same for a line that belongs into the terminal while no such chat stands: false then, and whoever asked writes it. */
export function toldInChat(text: string): boolean {
  if (tell !== undefined) {
    tell(text.trim());
    return true;
  }
  if (stopKeeping !== undefined) keep(text, true);
  return false;
}

/** The chat stands: it gets what was kept, and every later line at once. */
export function chatTells(say: (text: string) => void): void {
  stopKeeping?.();
  tell = say;
  for (const { text } of kept.splice(0)) say(text);
}

/** A start that ends without a chat: the lines that no screen shows any more. */
export function neverSaid(): string {
  const lines = kept.filter(({ isWritten }) => !isWritten).map(({ text }) => `${text}\n`);
  nothingIsKept();
  return lines.join("");
}

/** The terminal scrolls the chat, and everything stands above it. */
export function nothingIsKept(): void {
  stopKeeping?.();
  tell = undefined;
  kept = [];
}
