/** How much the model thinks: `/effort`. Only the levels that this model takes, the one of now marked. Speed is a switch of its own (`/fast`). */
import type { SlashArgChoice } from "../slash-args.js";
import type { WithTheme } from "../types.js";
import { ChoiceScreen } from "./ChoiceScreen.js";

export interface EffortPickerProps extends WithTheme {
  readonly model: string;
  /** The rows of the menu of `/effort` for this model. */
  readonly levels: readonly SlashArgChoice[];
  /** The level of now; undefined while the model decides itself. */
  readonly current?: string | undefined;
  readonly columns?: number | undefined;
  readonly onLevel: (level: string) => void;
  readonly onCancel: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
}

/** For the line that is there while nobody has picked a level. It is no level, so Enter on it changes nothing. */
const MODEL_DECIDES = "";
const WORDS: Readonly<Record<string, string>> = { xhigh: "Extra high" };

export function EffortPicker({
  theme,
  model,
  levels,
  current,
  columns,
  onLevel,
  onCancel,
  onText,
}: EffortPickerProps) {
  return (
    <ChoiceScreen
      theme={theme}
      title="Effort"
      notes={[`How much ${model} thinks before it answers. More takes longer and costs more.`]}
      lines={[
        ...(current === undefined
          ? [
              {
                value: MODEL_DECIDES,
                words: "Automatic",
                more: "the model decides itself",
                isNow: true,
              },
            ]
          : []),
        ...levels.map(({ value, summary }) => ({
          value,
          words: WORDS[value] ?? `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`,
          more:
            value === "off" ? "answers without thinking first" : summary.replace("in use · ", ""),
          isNow: value === current || (value === "none" && current === "off"),
        })),
      ]}
      marked={current ?? MODEL_DECIDES}
      columns={columns}
      onChoose={(level) => (level === (current ?? MODEL_DECIDES) ? onCancel() : onLevel(level))}
      onBack={onCancel}
      onText={onText}
    />
  );
}
