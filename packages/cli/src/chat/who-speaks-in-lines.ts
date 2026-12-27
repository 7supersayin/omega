/** Who speaks, in the chat without a full screen: the same two names in the same two colours as in the full one (YouBlock, OmegaRow). */
import { chatStyle, resolveChatColor, type ChatStyle } from "./theme.js";
import type { ChatCommandIo } from "./types.js";

const strong = (text: string, colour: (text: string) => string, style: ChatStyle): string =>
  style.enabled ? style.bold(colour(text)) : text;

/** Stands before what the person types; their words begin two columns behind it. */
export function youPrompt(io: ChatCommandIo = {}): string {
  const style = chatStyle(resolveChatColor(io, true), io.env);
  return `  ${strong("You", style.warn, style)}  `;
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
