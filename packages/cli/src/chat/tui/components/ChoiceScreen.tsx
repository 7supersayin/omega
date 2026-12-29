/**
 * One screen that is chosen from: a title, perhaps a dim line or two, the lines to choose, one hint. Up and Down move the mark, Enter takes
 * the marked line, Esc goes back; 1 to 9 take a line at once, as before. A list longer than the room moves with its mark.
 */
import { Text, useStdout } from "ink";
import { type ReactNode, useRef, useState } from "react";
import { ownField } from "../../../own-fields.js";
import { cellWidth, padToCells } from "../../cell-width.js";
import { useLiveState } from "../live-state.js";
import { usePickerInput } from "../picker-input.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { CHOICE_HINT, ChoiceHint } from "./choice-hint.js";
import { airRows, ListFrame, ListNote, ListRow } from "./ListFrame.js";
import { modelPickerAction } from "./ModelPicker.js";

export interface ChoiceLine<Value> {
  readonly value: Value;
  readonly words: string;
  /** What the line means, dim beside it. */
  readonly more?: string | undefined;
  /** This is what holds at the moment. */
  readonly isNow?: boolean;
  /** `more` says that something waits for the person. */
  readonly warns?: boolean;
}

export interface ChoiceScreenProps<Value> extends WithTheme {
  readonly title: string;
  /** The title says that something is wrong. */
  readonly isWarning?: boolean;
  /** Dim, below the title: what must be known before one chooses. */
  readonly notes?: readonly string[];
  /** What the screen shows besides, above its lines. */
  readonly children?: ReactNode;
  readonly lines: readonly ChoiceLine<Value>[];
  /** The line that is marked when the screen opens; the first one without it. */
  readonly marked?: Value | undefined;
  /** The width of the window. */
  readonly columns?: number | undefined;
  /** How many of the lines have room. */
  readonly room?: number | undefined;
  /** Without them: for a question where a digit typed too much must not answer. */
  readonly digits?: boolean;
  /** For lines that are numbers: what is typed marks the line with that number, also one of two digits, and Enter takes it. */
  readonly numberOf?: (value: Value) => number | undefined;
  /**
   * Letters that took a line before there were lines. They still do, and nothing on the screen names them: so never for a line that writes,
   * deletes or starts something, which a typed word would do by accident.
   */
  readonly letters?: Readonly<Record<string, Value>>;
  readonly hint?: string;
  /** Called with the line that gets the mark, for a screen that shows at once what the line does. */
  readonly onMark?: (value: Value) => void;
  /** A key may come before the screen could be read. What this returns is said in the place of the hint, and nothing is chosen. */
  readonly tooEarly?: (value: Value, key: string) => string | undefined;
  /** "stays": the screen stays open after this choice. */
  readonly onChoose: (value: Value) => "stays" | void;
  readonly onBack: () => void;
  /**
   * Text is the begin of a message, and goes there. The caller closes the screen; an Enter behind it chooses nothing. A paste comes
   * whole, with its lines.
   */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
}

/** The part of a list that has room, with the marked line always in it. */
export function linesInView(
  total: number,
  marked: number,
  room: number,
): { readonly start: number; readonly end: number } {
  const count = Math.max(1, Math.min(total, room));
  const start = Math.max(0, Math.min(marked - Math.floor(count / 2), total - count));
  return { start, end: start + count };
}

export function ChoiceScreen<Value>({
  theme,
  title,
  isWarning = false,
  notes = [],
  children,
  lines,
  marked,
  columns,
  room = Infinity,
  digits = true,
  numberOf,
  letters,
  hint = CHOICE_HINT,
  onMark,
  tooEarly,
  onChoose,
  onBack,
  onText,
}: ChoiceScreenProps<Value>) {
  const [sel, setSel, liveSel] = useLiveState(
    Math.max(
      0,
      lines.findIndex((line) => line.value === marked),
    ),
  );
  const [early, setEarly] = useState<string | undefined>(undefined);
  const typedNumber = useRef("");
  const mark = (at: number): void => {
    setSel(at);
    setEarly(undefined);
    if (lines[at] !== undefined) onMark?.(lines[at].value);
  };
  usePickerInput(
    (ch, key, pasted) => {
      if (pasted) return "for-message";
      if (numberOf !== undefined && /^\d$/u.test(ch)) {
        // "1" and then "0" is 10; a digit that goes on with nothing begins anew.
        const found = [typedNumber.current + ch, ch]
          .map((typed) => ({
            typed,
            at: lines.findIndex(({ value }) => numberOf(value) === Number(typed)),
          }))
          .find(({ at }) => at >= 0);
        typedNumber.current = found?.typed ?? "";
        if (found !== undefined) mark(found.at);
        return undefined;
      }
      typedNumber.current = "";
      if (!digits && /^\d$/u.test(ch)) return "drop";
      const choose = (value: Value): "closed" | undefined => {
        const why = tooEarly?.(value, key.return ? "Enter" : ch);
        setEarly(why);
        return why !== undefined || onChoose(value) === "stays" ? undefined : "closed";
      };
      const letter =
        key.ctrl || key.meta
          ? undefined
          : letters === undefined
            ? undefined
            : ownField(letters, ch.toLowerCase());
      if (letter !== undefined) return choose(letter);
      const action = modelPickerAction(ch, key, liveSel(), lines.length);
      if (action.kind === "move") {
        mark(liveSel() + action.delta);
      } else if (action.kind === "cancel") {
        onBack();
        return "closed";
      } else if (action.kind === "select") {
        const line = lines[action.index];
        return line === undefined ? "drop" : choose(line.value);
      } else if (ch.length > 0) return "drop"; // typed text, and the Enter that ends it, is not for this list
      return undefined;
    },
    // A digit that letters follow at once is the begin of a message all the same.
    { onText, ...(numberOf === undefined ? {} : { letters: "0123456789" }) },
  );
  return (
    <ChoiceView
      theme={theme}
      title={title}
      isWarning={isWarning}
      notes={notes}
      lines={lines}
      marked={sel}
      columns={columns}
      room={room}
      hint={hint}
      early={early}
    >
      {children}
    </ChoiceView>
  );
}

export interface ChoiceViewProps extends WithTheme {
  readonly title: string;
  /** What is typed to search the lines, behind the title. */
  readonly typed?: string;
  readonly isWarning?: boolean;
  readonly notes?: readonly string[];
  readonly children?: ReactNode;
  readonly lines: readonly {
    readonly words: string;
    readonly more?: ReactNode;
    readonly isNow?: boolean;
    readonly warns?: boolean;
  }[];
  /** Which line has the mark. */
  readonly marked: number;
  readonly columns?: number | undefined;
  readonly room?: number | undefined;
  readonly hint?: string;
  /** Why the last key did nothing, in the place of the hint. */
  readonly early?: string | undefined;
}

/** The picture of such a screen, for one whose keys do more than {@link ChoiceScreen} knows. */
export function ChoiceView({
  theme,
  title,
  typed,
  isWarning = false,
  notes = [],
  children,
  lines,
  marked,
  columns,
  room = Infinity,
  hint = CHOICE_HINT,
  early,
}: ChoiceViewProps) {
  const width = Math.max(
    0,
    ...lines
      .filter(({ more }) => more !== undefined && more !== "")
      .map(({ words }) => cellWidth(words)),
  );
  const { stdout } = useStdout();
  const { start, end } = linesInView(lines.length, marked, room - airRows(stdout?.rows));
  return (
    <ListFrame
      theme={theme}
      title={title}
      typed={typed}
      isWarning={isWarning}
      columns={columns}
      note={lines.length > end - start ? `${start + 1} to ${end} of ${lines.length}` : undefined}
      head={
        notes.length === 0 && (children === undefined || children === null) ? null : (
          <>
            {notes.map((note) => (
              <ListNote key={note} theme={theme}>
                {note}
              </ListNote>
            ))}
            {children}
          </>
        )
      }
      foot={
        early !== undefined ? (
          <Text color={rolesOf(theme).waits}>{early}</Text>
        ) : (
          <ChoiceHint theme={theme} text={hint} />
        )
      }
    >
      {lines.slice(start, end).map(({ words, more, isNow, warns }, offset) => (
        <ListRow
          key={start + offset}
          theme={theme}
          isMarked={start + offset === marked}
          isNow={isNow === true}
          words={more === undefined || more === "" ? words : padToCells(words, width)}
          more={more}
          {...(warns === true ? { moreColor: theme.warn } : {})}
        />
      ))}
    </ListFrame>
  );
}
