/**
 * @module model-wrote-words
 *
 * How providers word an error that comes after the model has written: it used up its output while it was thinking, or wrote
 * a tool call or JSON that nobody can read. Such a call may be charged, so it is never sent again.
 *
 * The core and the CLI package each have this file, with the same text (chat/model-wrote-words.test.ts in the CLI checks it).
 */
export const MODEL_WROTE =
  /could not finish|failed_generation|failed to generate json|truncated|(?:was|been|is) reached|(?:hit|reached) the|ran out|(?:during|while) (?:generat|think|reason)/iu;
