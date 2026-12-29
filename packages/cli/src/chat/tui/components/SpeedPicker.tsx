/**
 * How fast Omega answers: `/fast`. Two lines, the one of now marked, and one sentence that says what Fast does on this model and what it
 * costs. It is a switch of its own, apart from the levels of thinking (`/effort`), and every model has it.
 */
import type { ChatSpeed } from "../../model-effort-profile.js";
import type { WithTheme } from "../types.js";
import { ChoiceScreen, type ChoiceLine } from "./ChoiceScreen.js";

export interface SpeedPickerProps extends WithTheme {
  readonly speed: ChatSpeed;
  readonly columns?: number | undefined;
  readonly onSpeed: (fast: boolean) => void;
  /** Opens the list of models. */
  readonly onModels: () => void;
  readonly onCancel: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
}

export function SpeedPicker({
  theme,
  speed,
  columns,
  onSpeed,
  onModels,
  onCancel,
  onText,
}: SpeedPickerProps) {
  const lines: readonly ChoiceLine<boolean | "models">[] = [
    { value: false, words: "Standard", more: "the usual speed and price", isNow: !speed.on },
    { value: true, words: "Fast", more: speed.short, isNow: speed.on },
    ...(speed.fasterModels === undefined
      ? []
      : [
          {
            value: "models" as const,
            words: "Another model",
            more: `faster service: ${speed.fasterModels}`,
          },
        ]),
  ];
  return (
    <ChoiceScreen
      theme={theme}
      title="Speed"
      notes={[speed.says]}
      lines={lines}
      marked={speed.on}
      columns={columns}
      onChoose={(chosen) => {
        if (chosen === "models") onModels();
        else if (chosen === speed.on) onCancel();
        else onSpeed(chosen);
      }}
      onBack={onCancel}
      onText={onText}
    />
  );
}
