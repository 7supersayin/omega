/**
 * The ground of the default look behind the whole window of the full-screen chat. Not one cell is painted for it: the terminal itself is
 * asked to take another background colour (OSC 11), which costs nothing after that, and it gets its own back before anybody else has the
 * window: on leaving, on Ctrl+Z, while an editor or a shell is open, after a signal, and from the guard (terminal-guard.ts) after a crash.
 *
 * Only a terminal that has shown that it can gets it: at the start the colour is set, asked for and set back in one breath
 * (background-question.ts). One that says its own colour then may only have answered after the breath: it is asked once more while the chat
 * has its screen. In every other one, in a chat that is printed into the terminal, with another theme and for `/theme terminal`
 * the surfaces of the look are the same small steps on the terminal's own background. So a window never is dark with light words' colours.
 */
import { shownHex } from "./readable-palette.js";
import { TOKENS, type Half } from "./theme-tokens.js";

const ENTER_SCREEN = "\x1b[?1049h";
const LEAVE_SCREEN = "\x1b[?1049l";
const ST = "\x1b\\";
export const setTo = (colour: string): string => `\x1b]11;${colour}${ST}`;
/** Back to what the settings of the terminal say. */
const RESET = `\x1b]111${ST}`;
/** The cursor in the one accent of the look, which says where the keys are; it goes and comes with the ground. */
const cursorOf = (ground: string): string => {
  const isLight = [TOKENS.page.light, TOKENS.page.light256].some(
    (page) => shownHex(page) === ground,
  );
  return `\x1b]12;${isLight ? TOKENS.accent.light : TOKENS.accent.dark}${ST}`;
};
const RESET_CURSOR = `\x1b]112${ST}`;
/** All that the window gets, and what takes it away again. */
const dress = (ground: string): string => setTo(ground) + cursorOf(ground);
const undress = (own: string): string => giveBack(own) + RESET_CURSOR;

/** What the terminal said its background is; undefined while nobody has shown that it takes another one. */
let terminals: string | undefined;
/** What the window should have while the chat has it. */
let wanted: string | undefined;
let isOnScreen = false;
/** Whether the window has a ground from us now. */
let isWorn = false;
/** The second trial, which waits for the screen of the chat. */
let trial:
  | {
      readonly ground: string;
      readonly own: string;
      readonly half: Half;
      readonly ask: () => string;
      isOpen: boolean;
    }
  | undefined;
/** Which windows the look on the screen wants to dress. */
type Dresses = Half | "both" | "none";
let dresses: Dresses = "both";

/** The terminal has shown that it takes another background; its own is `colour`. */
export function groundIsOffered(colour: string | undefined): void {
  terminals = colour;
}

/** Whether the look can have its own ground in this terminal. */
export const canHaveGround = (): boolean => terminals !== undefined;

/** The colour first, for terminals that do not know the way back to their settings; one that knows it follows them again. */
export const giveBack = (colour: string): string => setTo(colour) + RESET;

/** Sets a background, asks for it and sets the old one back: what it answers shows whether it has done it. */
export const tryGround = (ground: string, own: string, question: string): string =>
  setTo(ground) + question + giveBack(own);

/**
 * What is tried in a window whose own colour is `own`: the ground, or a small step from its own where the two are too near to be told apart.
 * A white window that takes nothing would else pass for one that has taken the light ground.
 */
export function toTry(ground: string, own: string): string {
  if (!isGround(own, ground)) return ground;
  const step = Number.parseInt(ground.slice(1, 3), 16) > 127 ? -TOLD_APART : TOLD_APART;
  return `#${[1, 3, 5].map((at) => (Number.parseInt(own.slice(at, at + 2), 16) + step).toString(16).padStart(2, "0")).join("")}`;
}
/** Some terminals round a colour, by so much in each of its three parts. */
const ROUNDED = 6;
/** Hardly to be seen, and no rounding. */
const TOLD_APART = 9;

/** Whether an answer is the ground that was tried; some terminals round a colour. */
export function isGround(answer: string | undefined, ground: string): boolean {
  if (answer === undefined) return false;
  const off = [1, 3, 5].map((at) =>
    Math.abs(
      Number.parseInt(answer.slice(at, at + 2), 16) - Number.parseInt(ground.slice(at, at + 2), 16),
    ),
  );
  return off.every((one) => one <= ROUNDED);
}

/**
 * The ground of the look in a window that nobody gave back, after a hard end: it is not what the terminal's settings say. Only the two of 24
 * bit say so for sure: the ones among the 256 fixed colours are plain white and a black that many windows have, so with them it only may be.
 */
export const isLeftBehind = (colour: string): boolean =>
  [TOKENS.page.dark, TOKENS.page.light].some((ground) => ground === colour.toLowerCase());
export const mayBeLeftBehind = (colour: string): boolean =>
  Object.values(TOKENS.page).some((ground) => shownHex(ground) === colour.toLowerCase());
export const TAKE_BACK_LEFT_BEHIND = RESET + RESET_CURSOR;

/** The chat takes the second screen of the terminal, with the ground that it wants. */
export function enterScreen(): string {
  isOnScreen = true;
  if (wanted === undefined) return ENTER_SCREEN + beginTrial();
  isWorn = true;
  return ENTER_SCREEN + dress(wanted);
}

/** The chat gives it back, and the background before that. */
export function leaveScreen(): string {
  const back = groundBackNow();
  isOnScreen = false;
  return back + LEAVE_SCREEN;
}

function groundBackNow(): string {
  const back = isWorn ? wayBack() : "";
  isWorn = false;
  return back;
}

/**
 * Only a window that has shown that it takes a colour is told its own one again. The terminal inside an editor takes none and answers to
 * every order that names one, and whoever reads it then, such as the shell, gets that as typed text.
 */
const wayBack = (): string => (terminals === undefined ? RESET + RESET_CURSOR : undress(terminals));

/**
 * The second trial: the ground stays until the terminal has said what it has now. Only on the chat's own screen, so nobody sees a window
 * that changes its colour and changes it back. `ask` begins it and gives the question. Returns what has to be written now.
 */
export function tryOnScreen(ground: string, own: string, half: Half, ask: () => string): string {
  trial = { ground, own, half, ask, isOpen: false };
  return isOnScreen ? beginTrial() : "";
}

/** The windows that a look wants to dress: the usual one every window, one of its halves the windows of this half, any other look none. */
export function dressedBy(look: string): Dresses {
  const name = look.toLowerCase();
  if (name === "auto") return "both";
  if (name === "light") return "light";
  return name === "dark" || name === "color" ? "dark" : "none";
}

/** This look is on the screen now. A trial that nobody would want to see waits for a look that needs it. Returns what has to be written. */
export function lookIsOn(look: string): string {
  dresses = dressedBy(look);
  return isOnScreen ? beginTrial() : "";
}

const isWelcome = (half: Half): boolean => dresses === "both" || dresses === half;

function beginTrial(): string {
  if (trial === undefined || trial.isOpen || isWorn || !isWelcome(trial.half)) return "";
  trial.isOpen = true;
  isWorn = true;
  return setTo(trial.ground) + trial.ask();
}

/** What the terminal has shown. Returns what has to be written for it. */
export function triedOnScreen(takesIt: boolean): string {
  if (trial === undefined) return "";
  if (takesIt) terminals = trial.own;
  const back = takesIt ? "" : groundBackNow();
  trial = undefined;
  return back;
}

/** The ground of what is drawn from now on. Returns what has to be written for it. */
export function wearGround(ground: string | undefined): string {
  // While its question is out, the ground of a trial stays, as long as the look is one that it was begun for.
  const isTried = ground === undefined && trial !== undefined && isWelcome(trial.half);
  if (ground === wanted && (ground !== undefined || !isWorn || isTried)) return "";
  wanted = ground;
  if (!isOnScreen) return "";
  if (ground === undefined) return groundBackNow();
  if (terminals === undefined) return "";
  isWorn = true;
  return dress(ground);
}

/** The ground that the chat has now, or will have as soon as it has the screen. */
export const groundWorn = (): string | undefined => wanted;

/**
 * For whoever switches the terminal back when nothing of Omega runs any more. Nothing before the window has got a colour from us that stays.
 */
export function groundBackAfterCrash(): string {
  return terminals !== undefined || trial?.isOpen === true ? wayBack() : "";
}

/** For tests: as in a process that has just begun. */
export function forgetGround(): void {
  terminals = undefined;
  wanted = undefined;
  isOnScreen = false;
  isWorn = false;
  trial = undefined;
  dresses = "both";
}
