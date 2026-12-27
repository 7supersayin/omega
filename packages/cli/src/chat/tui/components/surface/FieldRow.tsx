/** The one line of a list or a card that is typed into: the sign of the place where the keys go, what is typed, and the cursor. */
import type { WithTheme } from "../../types.js";
import { Row } from "./Row.js";

/** So much of a hidden value is drawn; the rest is only counted by who typed it. */
const HIDDEN_AT_MOST = 40;
export const hiddenValue = (value: string): string =>
  "•".repeat(Math.min(value.length, HIDDEN_AT_MOST));

export function FieldRow({
  theme,
  value,
  hint,
}: WithTheme & {
  /** As it may be seen. */
  readonly value: string;
  /** Behind the cursor while nothing is typed. */
  readonly hint: string;
}) {
  return (
    <Row
      theme={theme}
      sign={{ text: "❯", tone: "accent", bold: true }}
      pieces={[
        {
          at: 0,
          words: [
            { text: value, tone: "bright" },
            { text: "▏", tone: "accent" },
            ...(value === "" ? [{ text: hint, tone: "dim" as const }] : []),
          ],
        },
      ]}
    />
  );
}
