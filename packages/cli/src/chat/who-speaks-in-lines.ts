/** Who speaks, in the chat without a full screen: the same two names in the same two colours as in the full one (YouBlock, OmegaRow). */
import { chatStyle, resolveChatColor, type ChatStyle } from "./theme.js";
import type { ChatCommandIo } from "./types.js";

const strong = (text: string, colour: (text: string) => string, style: ChatStyle): string =>
  style.enabled ? style.bold(colour(text)) : text;

/** Only a line of the person begins with it: what others write does not hold it ({@link notThePerson}). */
const YOURS = "▸";
/** That sign and the triangles that look like it. */
const LIKE_YOURS = /[▶▷▸▹►▻⏵⯈][\ufe0e\ufe0f]?/gu;

/** Stands before what the person types, at the margin as "◆ Omega" does; their words begin two columns behind it. */
export function youPrompt(io: ChatCommandIo = {}): string {
  const style = chatStyle(resolveChatColor(io, true), io.env);
  return `${strong(`${YOURS} You`, style.warn, style)}  `;
}

/**
 * What a model, a file or a program wrote, for the screen of a chat in lines. An answer stands two columns in, but a long line goes on
 * at the margin and `/raw` begins every line there. So the sign itself, and what looks like it, is another one in it, and without colours too nothing reads as
 * a line of the person. A script gets every sign as it is.
 */
export function notThePerson(io: ChatCommandIo, text: string): string {
  const isScreen = io.isTty ?? io.stdout?.isTTY ?? process.stdout.isTTY === true;
  return isScreen && io.oneShot !== true ? text.replace(LIKE_YOURS, "›") : text;
}

/** Stands in a row of its own, above everything that Omega does and says until the person writes again. */
export function omegaRow(io: ChatCommandIo): string {
  const style = chatStyle(resolveChatColor(io), io.env);
  return strong("◆ Omega", style.accent, style);
}

/** What the person wrote before the chat could read it: as it would stand there if they had typed it now. A script keeps its old rows. */
export function youSaid(io: ChatCommandIo, words: string, isPerson: boolean): string {
  return isPerson ? `\n${youPrompt(io)}${words}\n` : `\nyou\n  ${words}\n`;
}
