/**
 * What Omega may do without asking: `/permissions`, `/mode`, and Enter on the level in the rows at the bottom. One line for each level, the
 * one of now marked, and below them one for each yes that stands: Enter takes it back at once. Full access is asked once more, with "No"
 * marked.
 */
import { useState } from "react";
import type { StandingYes } from "../../take-back-yes.js";
import { levelWords } from "../bottom-rows.js";
import type { WithTheme } from "../types.js";
import { ChoiceScreen } from "./ChoiceScreen.js";

export type PermissionLevel = "default" | "auto-edit" | "plan" | "full-access";
const LEVELS: readonly PermissionLevel[] = ["default", "auto-edit", "plan", "full-access"];
/** Beside the name of a level, which is the one that stands at the bottom of the screen. */
const MEANS: Readonly<Record<PermissionLevel, string>> = {
  default: "before edits and most commands",
  "auto-edit": "asks before most commands",
  plan: "changes nothing",
  "full-access": "changes files and runs commands",
};

export interface PermissionPickerProps extends WithTheme {
  /** The level of now; undefined while the chat still starts. */
  readonly current?: string | undefined;
  /** All edits were allowed for this chat: then "asks first" is not true, and choosing it takes that yes back. */
  readonly editsAllowed?: boolean | undefined;
  /** How many rows the screen has. */
  readonly rows: number;
  readonly columns?: number | undefined;
  readonly onLevel: (level: PermissionLevel) => void;
  /** Every yes that stands now. */
  readonly yeses: () => readonly StandingYes[];
  /** Ends one of them, and says so in a sentence. */
  readonly onTakeBack: (yes: StandingYes) => string;
  readonly onCancel: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. No letter of it may change a level. */
  readonly onText: (text: string, isPaste: boolean) => void;
  /** What Omega leaves alone in this folder until the person trusts it. */
  readonly leftAlone?: string | undefined;
}

/** The frame, the title, a note, the empty row above, the hint, the rows at the bottom, and one row of the chat. */
const OTHER_ROWS = 10;

const startsWithCapital = (words: string): string =>
  `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

export function PermissionPicker({
  theme,
  current,
  editsAllowed = false,
  rows,
  columns,
  onLevel,
  yeses,
  onTakeBack,
  onCancel,
  onText,
  leftAlone,
}: PermissionPickerProps) {
  const [full, setFull] = useState<"asked" | "left">();
  const [standing, setStanding] = useState(yeses);
  /** The yes that was taken back last: the sentence about it, and the place of its line. */
  const [taken, setTaken] = useState<{ readonly says: string; readonly at: number }>();
  if (full === "asked")
    return (
      <ChoiceScreen
        key="full"
        theme={theme}
        title="Omega then changes files and runs commands and rarely asks. Turn it on?"
        lines={[
          { value: false, words: "No" },
          { value: true, words: "Yes, turn it on" },
        ]}
        columns={columns}
        digits={false} // it is taken with the arrows and Enter only
        onChoose={(yes) => (yes ? onLevel("full-access") : onCancel())}
        onBack={() => setFull("left")}
        onText={onText}
      />
    );
  const editsAnyway = editsAllowed && current === "default";
  return (
    <ChoiceScreen<PermissionLevel | StandingYes>
      key={`levels ${standing.length}`}
      theme={theme}
      title="What may Omega do without asking?"
      notes={[
        ...(taken === undefined ? [] : [taken.says]),
        ...(editsAnyway
          ? [
              "Now: asks before commands, because you allowed all edits in this chat.",
            ]
          : []),
        ...(leftAlone === undefined ? [] : [leftAlone]),
      ]}
      lines={[
        ...LEVELS.map((level) => ({
          value: level,
          words: startsWithCapital(levelWords(level)),
          more: MEANS[level],
          isNow: level === current && !editsAnyway,
        })),
        ...standing.map((yes) => ({
          value: yes,
          words: `Take back your yes to ${[yes.words, yes.narrow, yes.later ? "in later chats too" : undefined].filter((part) => part !== undefined).join(", ")}`,
        })),
      ]}
      marked={
        full === "left"
          ? "full-access"
          : taken !== undefined
            ? standing[Math.min(taken.at, standing.length - 1)]
            : (current as PermissionLevel | undefined)
      }
      columns={columns}
      room={Math.max(3, rows - OTHER_ROWS)}
      onChoose={(chosen) => {
        if (typeof chosen !== "string") {
          setTaken({ says: onTakeBack(chosen), at: standing.indexOf(chosen) });
          setStanding(yeses());
        } else if (chosen === current && !editsAnyway) onCancel();
        else if (chosen === "full-access") setFull("asked");
        else onLevel(chosen);
      }}
      onBack={onCancel}
      onText={onText}
    />
  );
}
