/**
 * The full-screen chat gives its window a ground of its own, takes its second screen and hears its mouse, and gives all of it back on
 * every way out (own-ground.ts, terminal-guard.ts). Only when everything of it is ended hard, or the line to another machine is cut,
 * nobody is left who could. The next chat in that window puts it right; `omega doctor` does it too, for whoever does not want to start one.
 */
import { ordinaryStartAsks } from "../chat/tui/background-question.js";
import { MARKING_DISABLE } from "../chat/tui/mouse.js";
import { mayBeLeftBehind, TAKE_BACK_LEFT_BEHIND } from "../chat/tui/own-ground.js";
import {
  nodeTerminalBackgroundIo,
  OSC11_QUERY,
  queryTerminalBackground,
  type TerminalBackgroundIo,
} from "../chat/tui/terminal-background.js";
import { KEYBOARD_ENHANCE_DISABLE } from "../chat/tui/terminal-input.js";

const SECOND_SCREEN = 1049;
/** Presses, drags, every movement. At a prompt nothing has them on. */
const MOUSE = [1000, 1002, 1003];
/** Asks which of them are on. A terminal that prints the last sign of a question it does not know gets its row wiped. */
const MODES_QUERY = `${[SECOND_SCREEN, ...MOUSE].map((mode) => `\x1b[?${mode}$p`).join("")}\r\x1b[K`;
const MODE_REPLY = /\x1b\[\?(\d+);([1-4])\$y/gu;
/** The mouse, the keys, pasting, wrapping, colours and the cursor as a shell has them. */
const ORDINARY = `${MARKING_DISABLE}\x1b[?1003l${KEYBOARD_ENHANCE_DISABLE}\x1b[?2004l\x1b[?7h\x1b[0m\x1b[?25h`;

/** Over a slow line an answer comes late, and the shell would get one that nobody waits for any more as typed text. */
const ANSWERED_MS = 2_000;

/** Takes back what a chat that was ended hard has left in a window: ground, cursor, mouse, keys, second screen. Whether there was something. */
export async function putWindowRight(
  env: NodeJS.ProcessEnv,
  io: TerminalBackgroundIo,
): Promise<boolean> {
  if (!ordinaryStartAsks({ theme: undefined, env, isTTY: io.isTTY })) return false;
  // GNU screen gives the closing answer itself, before the terminal around it has said its colour. A chat in it has no ground of its own.
  if ((env["STY"] ?? "") !== "") return false;
  let heard = "";
  const listening: TerminalBackgroundIo = {
    ...io,
    subscribe: (listener) =>
      io.subscribe((chunk) => {
        heard += chunk;
        listener(chunk);
      }),
  };
  const colour = (await queryTerminalBackground(listening, ANSWERED_MS, MODES_QUERY + OSC11_QUERY))
    ?.colour;
  const isOn = new Map(
    [...heard.matchAll(MODE_REPLY)].map(([, mode, value]) => [
      Number(mode),
      value === "1" || value === "3",
    ]),
  );

  let hasGround = false;
  if (colour !== undefined && mayBeLeftBehind(colour)) {
    // Back to what the settings of the terminal say. When that is another colour, this one was Omega's.
    const own = await queryTerminalBackground(io, ANSWERED_MS, TAKE_BACK_LEFT_BEHIND + OSC11_QUERY);
    hasGround = own !== undefined && own.colour !== colour;
  }
  if (!hasGround && !MOUSE.some((mode) => isOn.get(mode) === true)) return false;
  // On the first screen the order would move the cursor, so it goes out only where the terminal says that it is on the second one, or says nothing.
  const leaveSecond =
    (isOn.get(SECOND_SCREEN) ?? hasGround)
      ? `${KEYBOARD_ENHANCE_DISABLE}\x1b[?${SECOND_SCREEN}l`
      : "";
  io.write(leaveSecond + ORDINARY);
  return true;
}

/** {@link putWindowRight} for the window that this command runs in, said in a line of its own. */
export async function putThisWindowRight(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { stdin, stdout } = process;
  const wasRaw = stdin.isRaw === true;
  const wasLeftBehind = await putWindowRight(env, nodeTerminalBackgroundIo());
  if (stdin.isTTY === true && !wasRaw) stdin.setRawMode(false);
  if (wasLeftBehind)
    stdout.write(
      "A chat that was ended hard had left its colours, its screen or its mouse in this window. The window is as it was before.\n",
    );
}
