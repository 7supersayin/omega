/** What a person and the model read about a call that Omega could not check against the rules for tools. It never runs. */
export const END_WORD_NOT_READ =
  "Omega could not read this command, so it did not run it. Write the text to a file with a file step, or use an end word without a hyphen.";
export const NOT_READ =
  "Omega could not check this step against your rules, so it did not run it. Try it in a simpler form.";

/** The few words for the row of such a call; undefined for any other text. */
export const wordsOfNotRead = (sentence: string): string | undefined =>
  sentence === END_WORD_NOT_READ
    ? "Omega could not read it"
    : sentence === NOT_READ
      ? "Omega could not check it"
      : undefined;

/** Omega refuses it and not the person, so what the sentence offers may run in the same message. */
export const refusalOfNotRead = (sentence: string) => ({
  approved: false as const,
  reason: sentence,
  metadata: {
    posture: "sandbox-policy",
    reasonForModel: sentence,
    offersAnotherWay: true,
    isSameEffect: true,
  },
});
