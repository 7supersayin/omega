import { backgroundWithoutAsking } from "./tui/terminal-background.js";
import { readablePalette } from "./tui/readable-palette.js";
import type { TuiTheme } from "./tui/theme.js";
import { TOKENS, type Half } from "./tui/theme-tokens.js";

/**
 * The colours of the line chat, whose text scrolls through the terminal instead of being drawn as a screen. Secondary
 * text and hints were "bright black" and the faint attribute: several terminal schemes draw the first as their
 * background, and the second halves whatever contrast there was. They are greys now, corrected like every palette
 * (tui/readable-palette.ts) for the background the environment names, and the terminal's own text colour when it names none.
 * The hues are the ones of the default look (tui/theme-tokens.ts).
 */
const linePalette = (half: Half) => ({
  accent: TOKENS.blue[half] as string,
  accentBright: TOKENS.ice[half] as string,
  success: TOKENS.green[half] as string,
  warn: TOKENS.amber[half] as string,
  danger: TOKENS.red[half] as string,
  muted: TOKENS.soft[half] as string,
  dim: TOKENS.dim[half] as string,
  highlight: TOKENS.violet[half] as string,
});
const LINE_PALETTE = linePalette("dark");
const LINE_INK = linePalette("light");
/** The hues of an answer's Markdown and code. */
type AnswerHue = "cyan" | "brightCyan" | "green" | "yellow" | "magenta";
/** For a terminal that does not say its background: hues that read on black and on white. */
const ANSWER_PALETTE = {
  accent: "#2aa5b8",
  accentBright: "#1b8a9e",
  success: "#3fa34d",
  warn: "#b58900",
  highlight: "#a347ba",
};

export interface LineColours {
  readonly line: Readonly<Record<keyof typeof LINE_PALETTE, string>>;
  readonly diff: Readonly<Record<"added" | "removed" | "hunk" | "header", string>>;
  readonly answer: Readonly<Record<AnswerHue, string>>;
}

const drawn = new Map<string, LineColours>();

/** The escape codes for the terminal this environment describes. */
export function lineColours(env: NodeJS.ProcessEnv = process.env): LineColours {
  const background = backgroundWithoutAsking(env, undefined);
  const exact = /^(?:truecolor|24bit)$/iu.test(env.COLORTERM ?? "");
  const key = `${background ?? "unknown"} ${exact}`;
  let colours = drawn.get(key);
  if (colours === undefined) {
    // Without 24-bit colour a terminal gets one of the 256 fixed ones, which even the sixteen-colour console maps.
    const codes = <T extends object>(palette: T): Readonly<Record<keyof T, string>> => {
      const readable = readablePalette(
        palette as unknown as TuiTheme,
        { background },
        exact ? "truecolor" : "ansi256",
      );
      return Object.fromEntries(
        Object.entries(readable).map(([token, colour]) => [token, foreground(String(colour))]),
      ) as Record<keyof T, string>;
    };
    const line = codes(background === "dark" ? LINE_PALETTE : LINE_INK);
    const answer = background === undefined ? codes(ANSWER_PALETTE) : line;
    colours = {
      line,
      // added and removed lines, the place of a hunk and the name of the file
      diff: { added: line.success, removed: line.danger, hunk: line.accent, header: line.muted },
      answer: {
        cyan: answer.accent,
        brightCyan: answer.accentBright,
        green: answer.success,
        yellow: answer.warn,
        magenta: answer.highlight,
      },
    };
    drawn.set(key, colours);
  }
  return colours;
}

function foreground(colour: string): string {
  if (colour === "") return ""; // the terminal's own text colour
  if (!colour.startsWith("#")) return `\x1b[38;5;${colour.slice("ansi256(".length, -1)}m`;
  return `\x1b[38;2;${[1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16)).join(";")}m`;
}
