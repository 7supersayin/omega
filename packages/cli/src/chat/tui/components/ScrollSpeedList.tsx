/**
 * How far the chat goes for a step of the wheel: `/scroll-speed`. While the list is open the wheel moves the chat above it at the speed that has
 * the mark, so nobody has to know what a number means.
 */
import type { WithTheme } from "../types.js";
import { rowsInWords, SCROLL_SPEEDS, stepsInWords } from "../wheel-step.js";
import { ChoiceScreen } from "./ChoiceScreen.js";

/** What a person can choose: rows, or what is usual in the terminal. */
export type ScrollSpeedChoice = number | "usual";

/** So many of the lines are seen at once; the list moves with its mark. */
const LINES = 6;

export interface ScrollSpeedListProps extends WithTheme {
  /** What the person has set, if anything. */
  readonly set: number | undefined;
  readonly usual: number;
  /** Whether the wheel moves the chat above the list. */
  readonly canTry: boolean;
  readonly room: number;
  readonly columns?: number | undefined;
  /** The line that gets the mark: the wheel goes by it at once. */
  readonly onMark: (choice: ScrollSpeedChoice) => void;
  readonly onChoose: (choice: ScrollSpeedChoice) => void;
  readonly onCancel: () => void;
  /** Text is the begin of a message and goes there; the caller closes the list. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
}

export function ScrollSpeedList({
  theme,
  set,
  usual,
  canTry,
  room,
  columns,
  onMark,
  onChoose,
  onCancel,
  onText,
}: ScrollSpeedListProps) {
  const now: ScrollSpeedChoice = set ?? "usual";
  return (
    <ChoiceScreen<ScrollSpeedChoice>
      theme={theme}
      title="Scroll speed"
      notes={[
        `Now ${stepsInWords(set, usual)}.`,
        ...(canTry ? ["Turn the wheel: the chat moves at the marked speed."] : []),
      ]}
      // It stands apart from the same number: who keeps it has another speed in a terminal where another one is usual.
      lines={[
        {
          value: "usual" as const,
          words: "Usual",
          more: `${rowsInWords(usual)} in this terminal`,
          isNow: set === undefined,
        },
        ...SCROLL_SPEEDS.map((rows) => ({
          value: rows,
          words: rowsInWords(rows),
          isNow: rows === set,
        })),
      ]}
      numberOf={(choice) => (choice === "usual" ? undefined : choice)}
      marked={now}
      columns={columns}
      room={Math.max(1, Math.min(LINES, room))}
      onMark={onMark}
      onChoose={(choice) => (choice === now ? onCancel() : onChoose(choice))}
      onBack={onCancel}
      onText={onText}
    />
  );
}
