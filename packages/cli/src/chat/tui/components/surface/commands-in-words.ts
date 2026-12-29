/** Finds what one can type in a sentence: it is blue wherever Omega names it. */
import type { Word } from "./Words.js";

/** `/model`, `/vim off`, `omega setup`, `omega -c`, and what stands between two backticks. Not a path, and not the slash between two words. */
const TYPED =
  /(?<![\w/.~:-])(`[^`\n]+`|\/(?!(?:tmp|usr|etc|var|home|opt|dev|bin|root|mnt|srv|private)\b)[a-z][a-z-]*(?![\w/])(?!\.\w)(?: (?:diagnostics )?(?:on|off|add|list|export|undo|\d+)\b)?|omega (?:-c|--[a-z-]+|(?:auth|chat|config|doctor|gateway|help|login|mcp|memory|permissions|sessions|setup|update)(?: (?:login|list|add|--[a-z-]+|-c))*)(?![\w/.-]))/u;

/** Stands for a blank that no row may end at. */
const KEPT_BLANK = "\u00a0";

/** For whoever folds a sentence before it is coloured: what stands between two backticks stays in one row. */
export const commandsWhole = (text: string): string =>
  text.replace(/`[^`\n]{1,40}`/gu, (command) => command.replaceAll(" ", KEPT_BLANK));

export const withCommands = (text: string): readonly (string | Word)[] =>
  text
    .replaceAll(KEPT_BLANK, " ")
    .split(TYPED)
    .flatMap((part, index) =>
      part === ""
        ? []
        : [index % 2 === 1 ? { text: part.replaceAll("`", ""), tone: "omega" as const } : part],
    );
