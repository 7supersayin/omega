/**
 * The OpenAI models Omega uses when nobody chose one. Change these values here only.
 * `standard` is the OpenAI API default; `small` is the editor and gateway default.
 * Named and saved models are never replaced.
 */
export const OPENAI_DEFAULT_MODELS: Readonly<{ standard: string; small: string }> = Object.freeze({
  standard: "gpt-6.2-sol",
  small: "gpt-6-luna",
});

/** The small model before the current one, until OpenAI ends it. */
export function previousSmallOpenAiModel(now: Date = new Date()): string | undefined {
  return now.toISOString().slice(0, 10) < "2027-01-14" ? "gpt-4o-mini" : undefined;
}
