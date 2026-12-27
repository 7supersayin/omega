// A control plane shows this text in place of the value of a setting. It is not a value: written to a file as one, or sent back, it would take the
// place of the real one, and an older control plane stores it without a word.
export const MASKED_VALUE = "[redacted]";

/** Refuses settings whose value is exactly the mask, before anything is sent. It names them, and nothing else. */
export function refuseMaskedValues(settings: Readonly<Record<string, string>>): void {
  const names = Object.keys(settings)
    .filter((name) => settings[name] === MASKED_VALUE)
    .sort();
  if (names.length === 0) return;
  const [value, it] = names.length === 1 ? ["value", "it"] : ["values", "them"];
  throw new Error(
    `Nothing was sent: ${names.join(", ")} would get the text ${MASKED_VALUE}, which a control plane shows in place of a value. Give the real ${value}, or leave ${it} out.`,
  );
}
