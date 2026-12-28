import { Box, Text, type Key } from "ink";
import { useMemo, useRef, useState } from "react";
import { cellRows, cellWidth } from "../../cell-width.js";
import type { WithTheme } from "../types.js";
import { useLiveState } from "../live-state.js";
import { usePickerInput, type PickerKeyOutcome } from "../picker-input.js";
import { sanitizeStrayPromptText } from "../terminal-input.js";
import {
  validateElicitationValues,
  type ElicitationField,
  type ElicitationRawValues,
  type ElicitationRequest,
  type ElicitationValidationError
} from "../../elicitation.js";
import { SEND_HINT } from "./choice-hint.js";
import { rolesOf } from "../theme.js";
import { wrapWords } from "./approval-card-text.js";
import { cardWordsWidth } from "./surface/card-words.js";
import { ChoiceRow } from "./surface/ChoiceRow.js";
import { QuestionCard } from "./surface/QuestionCard.js";
import { deleteLastWord } from "./ApiKeyOverlay.js";
import { HintRow, Row } from "./surface/index.js";
import { consentShortcutsArmed } from "../consent-gesture.js";
import { usePromptClock } from "./use-shown-ms.js"; import { nextPressCounts, wasPressedAgain } from "../terminal-input-guard.js";

/**
 * W3-02 — the native Ink form an MCP server's `elicitation/create` request renders as. It has
 * the form of every other question: a title, the lines, one hint.
 *
 * The same request is also queued durably (see `elicitation.ts`), so answering here and answering
 * out-of-band via `omega permissions` are two doors to one record. Enter submits (validated); Esc
 * or Ctrl-C cancels (server gets `cancel`); Ctrl-D declines (explicit `no`). Field values never
 * leave the screen for the queue file.
 *
 * The form opens DISARMED. It replaces the composer asynchronously — whenever the server asks — so
 * the keys arriving first are usually the end of a sentence the user was typing. Unarmed, printable
 * text goes back to the composer draft, Enter is refused with a visible line, and the first Tab /
 * arrow gives the form the keys without moving anything (the consent-gesture rule the approval and
 * trust prompts already follow). Esc, Ctrl-C and Ctrl-D are explicit and work at once.
 *
 * Enter submits what was typed, also when it came in the same read as the text or before the form was
 * drawn again. A pasted block never submits: its line breaks become spaces, and it only fills a field
 * that takes text. The one paste that cannot be told from typing is a single line with a break at its
 * end, in a terminal without bracketed paste.
 */

interface FormKey {
  readonly upArrow?: boolean;
  readonly downArrow?: boolean;
  readonly leftArrow?: boolean;
  readonly rightArrow?: boolean;
  readonly return?: boolean;
  readonly escape?: boolean;
  readonly backspace?: boolean;
  readonly delete?: boolean;
  readonly tab?: boolean;
  readonly shift?: boolean;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
}

export type ElicitationFormAction =
  | { readonly kind: "moveField"; readonly delta: -1 | 1 }
  | { readonly kind: "append"; readonly ch: string }
  | { readonly kind: "backspace" }
  | { readonly kind: "clear" }
  | { readonly kind: "deleteWord" }
  | { readonly kind: "toggleBool" }
  | { readonly kind: "cycleEnum"; readonly delta: -1 | 1 }
  | { readonly kind: "submit" }
  | { readonly kind: "decline" }
  | { readonly kind: "cancel" }
  /** Disarmed only: the first navigation key gives the form the keys and moves nothing. */
  | { readonly kind: "arm" }
  /** Disarmed only: Enter answers nothing; the form says why. */
  | { readonly kind: "refuse" }
  /** Disarmed only: the user is still writing their message — hand the text back to the draft. */
  | { readonly kind: "stray"; readonly text: string }
  | { readonly kind: "noop" };

/** Text may enter a string field when it holds no control byte (Ink delivers a paste as one chunk);
 *  number fields restrict to numeric runs so a stray letter can't land in a number. */
const TEXT_RUN = /^[^\x00-\x1f\x7f]+$/;
const NUMERIC_RUN = /^[0-9.\-]+$/;

/** The text of a chunk. A terminal sends the line breaks of a paste as CR, which the sanitizer drops as no text. */
function pastedLines(ch: string): string | undefined {
  return sanitizeStrayPromptText(ch.replace(/\r\n?/g, "\n"));
}

/**
 * Pure key dispatch — exported so the keystroke matrix is testable without Ink/stdin. `activeKind`
 * is the highlighted field's kind (undefined ⇒ a zero-field confirm, where only submit/decline/cancel
 * act). Priority: global keys (Esc/Ctrl-D/Enter/field-move) first, then per-kind editing.
 */
export function elicitationFormAction(
  ch: string,
  key: FormKey,
  activeKind: ElicitationField["kind"] | undefined,
  armed = true,
): ElicitationFormAction {
  if (key.escape || (key.ctrl && ch === "c")) return { kind: "cancel" };
  if (key.ctrl && ch.toLowerCase() === "d") return { kind: "decline" };
  if (!armed) {
    if (key.return) return { kind: "refuse" };
    if (key.upArrow || key.downArrow || key.tab || key.leftArrow || key.rightArrow) return { kind: "arm" };
    if (key.ctrl || key.meta) return { kind: "noop" };
    const spoken = pastedLines(ch);
    return spoken !== undefined ? { kind: "stray", text: spoken } : { kind: "noop" };
  }
  if (key.return) return { kind: "submit" };
  if (key.upArrow || (key.tab && key.shift)) return { kind: "moveField", delta: -1 };
  if (key.downArrow || (key.tab && !key.shift)) return { kind: "moveField", delta: 1 };
  if (activeKind === "boolean") {
    if (ch === " " || key.leftArrow || key.rightArrow) return { kind: "toggleBool" };
    return { kind: "noop" };
  }
  if (activeKind === "enum") {
    if (key.leftArrow) return { kind: "cycleEnum", delta: -1 };
    if (key.rightArrow || ch === " ") return { kind: "cycleEnum", delta: 1 };
    return { kind: "noop" };
  }
  if (activeKind === undefined) return { kind: "noop" }; // zero-field confirm: nothing to type
  if (key.backspace || key.delete) return { kind: "backspace" };
  if (key.ctrl && ch.toLowerCase() === "u") return { kind: "clear" };
  if (key.ctrl && ch.toLowerCase() === "w") return { kind: "deleteWord" };
  if (!key.ctrl && !key.meta && ch.length > 0) {
    // A paste arrives with its bracketed-paste markers as separate printable chunks and may carry
    // line breaks; neither belongs in a one-line field.
    const text = pastedLines(ch)?.replace(/[\r\n]+$/, "").replace(/[\r\n\t]+/g, " ");
    const allowed = text !== undefined &&
      (activeKind === "number" || activeKind === "integer" ? NUMERIC_RUN.test(text) : TEXT_RUN.test(text));
    if (allowed) return { kind: "append", ch: text };
  }
  return { kind: "noop" };
}

/** Seed the editable value map from each field's schema default (booleans default false). */
export function initialElicitationValues(fields: readonly ElicitationField[]): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) {
    if (field.kind === "boolean") {
      values[field.name] = field.default === true;
    } else if (field.default !== undefined) {
      values[field.name] = String(field.default);
    } else {
      values[field.name] = "";
    }
  }
  return values;
}

/** Cycle an enum field's current value to the next/previous option (wraps); empty → first/last. */
export function cycleEnumValue(field: ElicitationField, current: string, delta: -1 | 1): string {
  const options = field.options ?? [];
  if (options.length === 0) return current;
  const found = options.findIndex((option) => option.value === current);
  if (found === -1) {
    return (delta === 1 ? options[0]! : options[options.length - 1]!).value;
  }
  const next = (found + delta + options.length) % options.length;
  return options[next]!.value;
}

export interface ElicitationFormProps extends WithTheme {
  readonly request: ElicitationRequest;
  readonly onSubmit: (content: Readonly<Record<string, string | number | boolean>>) => void;
  readonly onDecline: () => void;
  readonly onCancel: () => void;
  /** Text typed before the form had the keys — handed back to the composer draft. */
  readonly onStrayInput?: (text: string) => void;
  /** Further elicitations queued behind this one (shown so none is a surprise). */
  readonly waitingCount?: number;
  readonly columns?: number;
}

function displayValue(field: ElicitationField, value: string | boolean): string {
  if (field.kind === "boolean") return value === true ? "[x] yes" : "[ ] no";
  const str = typeof value === "string" ? value : String(value);
  if (field.kind === "enum") {
    const label = field.options?.find((option) => option.value === str)?.label ?? str;
    return str.length > 0 ? `‹ ${printableName(label)} ›` : "‹ choose ›";
  }
  return str.length > 0 ? laidOutLine(str) : "(empty)";
}

/** The MCP elicitation form. Thin shell: all keystroke/validation logic is the pure exports above. */
export function ElicitationForm({ theme, request, onSubmit, onDecline, onCancel, onStrayInput, waitingCount = 0, columns = 80 }: ElicitationFormProps) {
  const { fields, serverName, message } = request;
  // Live state: Enter, Tab and Space must act on what the keys before them did, drawn or not.
  const [values, setValues, readValues] = useLiveState(useMemo(() => initialElicitationValues(fields), [fields]));
  const [active, setActive, readActive] = useLiveState(0);
  const [errors, setErrors] = useState<readonly ElicitationValidationError[]>([]);
  // A ref, not state: an arming Tab and the Enter right behind it can land inside one commit.
  const armedRef = useRef(false);
  const [armed, setArmed] = useState(false);
  const [refused, setRefused] = useState(false);
  /** False while the form is as it came: an Enter then accepts what only the server wrote. */
  const editedRef = useRef(false);
  const [unread, setUnread] = useState(false);
  const clock = usePromptClock(`${serverName} ${message}`);
  const edit = (next: Parameters<typeof setValues>[0]): void => {
    editedRef.current = true;
    setUnread(false);
    setValues(next);
  };

  const inner = cardWordsWidth(columns);
  const roles = rolesOf(theme);
  const messageLines = useMemo(() => message.split("\n").flatMap((l) => wrapWords(printableName(l), inner)), [message, inner]);
  const errorFor = (name: string): string | undefined => errors.find((error) => error.field === name)?.message;

  /** One answer per request: a key behind it in the same read must not answer again. */
  const answeredRef = useRef(false);
  const answer = (give: () => void): PickerKeyOutcome => {
    answeredRef.current = true;
    give();
    return "closed";
  };

  const press = (ch: string, key: Key): PickerKeyOutcome => {
    const field = fields[readActive()];
    const action = elicitationFormAction(ch, key, field?.kind, armedRef.current);
    switch (action.kind) {
      case "arm":
        armedRef.current = true;
        setArmed(true);
        setRefused(false);
        return "drop"; // an Enter in the same read is older than the first look at the armed form
      case "refuse":
        setRefused(true);
        return;
      case "stray":
        onStrayInput?.(action.text);
        return;
      case "cancel":
        return answer(onCancel);
      case "decline":
        return answer(onDecline);
      case "submit": {
        const validation = validateElicitationValues(fields, readValues() as ElicitationRawValues);
        if (validation.ok && !editedRef.current && !consentShortcutsArmed({ shownMs: clock.shownMs(), keyHeld: clock.keyHeld(), again: wasPressedAgain() })) {
          nextPressCounts();
          setUnread(true);
          return "drop";
        }
        if (validation.ok) return answer(() => onSubmit(validation.content));
        setErrors(validation.errors);
        return "drop";
      }
      case "moveField":
        if (fields.length > 0) setActive((s) => Math.min(Math.max(0, s + action.delta), fields.length - 1));
        return;
      case "toggleBool":
        if (field !== undefined) edit((v) => ({ ...v, [field.name]: !(v[field.name] === true) }));
        return;
      case "cycleEnum":
        if (field !== undefined) edit((v) => ({ ...v, [field.name]: cycleEnumValue(field, String(v[field.name] ?? ""), action.delta) }));
        return;
      case "append":
        if (field !== undefined) edit((v) => ({ ...v, [field.name]: `${typeof v[field.name] === "string" ? v[field.name] : ""}${action.ch}` }));
        return;
      case "backspace":
        if (field !== undefined) edit((v) => ({ ...v, [field.name]: String(v[field.name] ?? "").slice(0, -1) }));
        return;
      case "clear":
        if (field !== undefined) edit((v) => ({ ...v, [field.name]: "" }));
        return;
      case "deleteWord":
        if (field !== undefined) edit((v) => ({ ...v, [field.name]: deleteLastWord(String(v[field.name] ?? "")) }));
        return;
      default:
        return;
    }
  };
  const takesText = (): boolean => {
    const kind = fields[readActive()]?.kind;
    return kind !== undefined && kind !== "boolean" && kind !== "enum";
  };

  usePickerInput((ch, key, pasted) => {
    if (answeredRef.current) return "closed";
    if (pasted) return !armedRef.current || takesText() ? press(ch, key) : "for-message";
    const typed = !key.ctrl && !key.meta && !key.tab && Array.from(ch).length > 1;
    // Text in front of the first Tab was meant for the draft, and so was that Tab: only a leading one arms.
    if (!typed || (!armedRef.current && !ch.startsWith("\t"))) return press(ch, key);
    for (const part of ch.split(/(\t)/u)) {
      if (part === "\t") press("", { ...key, tab: true });
      else if (takesText()) { if (part.length > 0) press(part, key); }
      else for (const one of part) press(one, key); // each space is a key of a yes/no or a choice
    }
  }, { breaksAreText: () => true });

  const said = (text: string, color: string) => <Text color={color}>{text}</Text>;
  const nameOf = (field: ElicitationField): string => `${consentText(field.title)}${field.required ? " (needed)" : ""}`;
  /** Where the answers begin, behind the longest name; undefined where they need a row of their own. */
  const widest = fields.reduce((most, field) => Math.max(most, cellWidth(nameOf(field))), 0) + 2;
  const answersAt = widest <= inner / 2 ? widest : undefined;
  const fieldRows = (field: ElicitationField, isMarked: boolean) => {
    const takesLetters = field.kind === "string" || field.kind === "number" || field.kind === "integer";
    const value = `${displayValue(field, values[field.name] ?? "")}${isMarked && takesLetters ? "▍" : ""}`;
    const look = { theme, isMarked, hasKeys: armed };
    if (answersAt === undefined)
      return [
        <ChoiceRow key="name" {...look} rows={cellRows(nameOf(field), inner - 2)} />,
        ...cellRows(value, inner - 4).map((row, i) => <Row key={`value-${i}`} theme={theme} pieces={[{ at: 4, words: row, tone: isMarked ? "bright" : "muted" }]} />)
      ];
    const [first = "", ...rest] = cellRows(value, inner - answersAt);
    return [
      <ChoiceRow key="name" {...look} rows={[nameOf(field)]} more={first} moreAt={answersAt} />,
      ...rest.map((row, i) => <Row key={`value-${i}`} theme={theme} pieces={[{ at: answersAt, words: row, tone: isMarked ? "bright" : "muted" }]} />)
    ];
  };
  const { hasSurfaces } = roles;
  return (
    <Box flexDirection="column" marginTop={1}>
      <QuestionCard theme={theme} columns={columns} head={wrapWords(`The connector "${consentText(serverName, CONSENT_NAME_MAX)}" asks you`, inner)}>
        {waitingCount > 0 ? said(`${waitingCount} more ${waitingCount === 1 ? "waits" : "wait"} behind this one`, roles.muted) : null}
        {!armed
          ? said(
              refused
                ? "You were typing, so Enter sent nothing. Press Down to answer."
                : "Press Down to answer. What you type now stays in your message.",
              refused ? roles.waits : roles.muted
            )
          : null}
        {unread ? said("Nothing is sent yet: read it, then press Enter again.", roles.waits) : null}

        <Box flexDirection="column" marginTop={!hasSurfaces || waitingCount > 0 || !armed || unread ? 1 : 0}>
          {messageLines.map((line, i) => (
            <Text key={i} color={roles.text}>{line.length > 0 ? line : " "}</Text>
          ))}
        </Box>

        <Box flexDirection="column" marginTop={1}>
          {fields.length === 0
            ? said("It wants a yes and nothing else.", roles.muted)
            : fields.map((field, i) => {
                const focused = i === active;
                const err = errorFor(field.name);
                return (
                  <Box key={field.name} flexDirection="column">
                    {fieldRows(field, focused)}
                    {focused && field.description !== undefined ? said(`    ${printableName(field.description)}`, roles.dim) : null}
                    {focused && armed && (field.kind === "boolean" || field.kind === "enum") ? said("    Right changes it", roles.muted) : null}
                    {err !== undefined ? said(`    ${printableName(err)}`, roles.bad) : null}
                  </Box>
                );
              })}
        </Box>

        <Box marginTop={1}>
          <HintRow theme={theme} hints={[SEND_HINT]} />
        </Box>
      </QuestionCard>
    </Box>
  );
}

// Imported last (imports are hoisted) so the line numbers above are unchanged.
import { CONSENT_NAME_MAX, consentText, laidOutLine, printableName } from "../../../consent-text.js";
