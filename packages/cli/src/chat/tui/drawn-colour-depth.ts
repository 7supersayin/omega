import { createElement } from "react";
import { renderToString, Text } from "ink";
import { askedBackground } from "./background-question.js";
import type { ColourDepth } from "./readable-palette.js";
import type { MeasuredBackground } from "./terminal-background.js";
import { groundIsOffered } from "./own-ground.js";
import {
  DEFAULT_TUI_THEME_NAME,
  goByGroundOf,
  goesByWhatItSays,
  terminalHasSaid,
} from "./theme.js";

/**
 * How colours are drawn in this process, read from what Ink writes for one. The library under Ink picks the escape
 * code by rules of its own (TERM, COLORTERM, TERM_PROGRAM, FORCE_COLOR), and a second guess beside it could differ.
 * A process that draws no colour at all counts as 24-bit: there is nothing to correct.
 *
 * Ink is asked once, before the first picture. While a component is drawn it only takes the order: it would draw the
 * sample later, when its place in the layout has been freed already, and that ends the program.
 */
export function drawnColourDepth(env: NodeJS.ProcessEnv = process.env): ColourDepth {
  sample ??= renderToString(createElement(Text, { color: "#4d9dff" }, "x"));
  const drawn = sample;
  if (drawn.includes("[38;5;")) return "ansi256";
  // GNU screen has COLORTERM from the terminal around it and reads a 24-bit colour as other orders: blinking, red, a fill.
  if ((env["STY"] ?? "") !== "" && drawn.includes("[38;2;")) return "ansi256";
  return drawn === "x" || drawn.includes("[38;2;") ? "truecolor" : "ansi16";
}

let sample: string | undefined;

/** What the terminal said about its background, for a look that goes by it ({@link goesByWhatItSays}). */
export function answerFor(
  themeName: string | undefined,
  depth: () => ColourDepth = drawnColourDepth,
): MeasuredBackground | undefined {
  const question = askedBackground();
  const answer = question?.answer();
  if (question === undefined || answer === undefined) return undefined;
  return goesByWhatItSays(
    themeName ?? DEFAULT_TUI_THEME_NAME,
    question.takesGround() === true,
    depth(),
  )
    ? answer
    : undefined;
}

/** Takes over what the terminal has said by now, for the look that is on the screen. */
export function hearWindow(themeName: string): void {
  const question = askedBackground();
  const answer = question?.answer();
  const isProven = question?.takesGround() === true;
  if (answer !== undefined) terminalHasSaid(answer, isProven);
  groundIsOffered(isProven ? answer?.colour : undefined);
  goByGroundOf(themeName);
}
