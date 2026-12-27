import { useState } from "react";
import { cellWidth, cutToCells } from "../../cell-width.js";
import { closestNext, type ForgetShown, noFactHasAll } from "../../named-facts.js";
import { sanitizeExternalTerminalText } from "../../terminal-text-sanitizer.js";
import { consentShortcutsArmed } from "../consent-gesture.js";
import { mayStillBeHeld, wasPressedAgain } from "../terminal-input-guard.js";
import type { WithTheme } from "../types.js";
import { useShownAt } from "../use-shown-at.js";
import { notYet } from "./approval-keys.js";
import { ChoiceScreen } from "./ChoiceScreen.js";
import { modelPickerRowBudget } from "./model-picker-window.js";
import { LOST_TO_BREAKS, PickList, searchRows, type PickRow } from "./PickList.js";

interface FactFound {
  readonly id: string;
  readonly content: string;
}

/** What `/forget <words>` found, for the list. */
export interface ForgetAsked {
  readonly typed: string;
  readonly facts: readonly FactFound[];
  /** No fact has all the words: these are the closest. */
  readonly isClose: boolean;
  /** `--yes` was typed, and nothing went. */
  readonly wasYes: boolean;
  /** Omega noted something down from one of them, and that goes with it. */
  readonly hasNotes: boolean;
}

/** What `/forget confirm` takes when the facts were shown as text. */
export interface PendingForget {
  readonly query: string;
  readonly ids?: ReadonlySet<string> | undefined;
  readonly isClose: boolean;
}

export function foundIn(
  typed: string,
  shown: readonly ForgetShown[],
  wasYes: boolean,
): ForgetAsked {
  const facts = shown.flatMap(({ id, content }) => (id === undefined ? [] : [{ id, content }]));
  return {
    ...{ typed, facts, wasYes, hasNotes: shown.length > facts.length },
    isClose: shown.some(({ isClose }) => isClose === true),
  };
}

export interface ForgetListProps extends WithTheme {
  readonly asked: ForgetAsked;
  readonly columns: number;
  readonly rows: number;
  readonly onForget: (facts: readonly FactFound[]) => void;
  readonly onClose: () => void;
  /** With one fact, text is the begin of a message and goes there. In a list of several it searches. */
  readonly onText: (text: string, isPaste: boolean) => void;
}

const KEEP = "keep";
const FORGET = "forget";
/** The typed words in the title: the rest of the line has to have room. */
const TYPED_CELLS = 30;
/** The rows of the card for one fact without its text: room, title, room, two lines, room, hint. */
const CARD_ROWS = 7;

const inOneLine = (text: string): string =>
  sanitizeExternalTerminalText(text).replace(/\s+/gu, " ").trim();

/** `text` for a card with these `notes` below it, cut so that the question above it stays in the window. */
function fitCard(text: string, notes: readonly string[], columns: number, rows: number): string {
  const cells = Math.max(1, columns - 4 - LOST_TO_BREAKS);
  const below = notes.reduce((sum, note) => sum + Math.ceil(cellWidth(note) / cells), 0);
  return cutToCells(text, cells * Math.max(1, modelPickerRowBudget(rows) - CARD_ROWS - below));
}

/**
 * What `/forget <words>` found. Enter marks a fact, typing searches, and the lines at the end forget what is marked, or everything that
 * the list shows. The mark of the list begins on the line that keeps everything, so a second Enter by accident forgets nothing.
 */
export function ForgetList({
  theme,
  asked,
  columns,
  rows,
  onForget,
  onClose,
  onText,
}: ForgetListProps) {
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [searched, setSearched] = useState("");
  const shownAt = useShownAt();
  const { facts } = asked;
  const [only] = facts;
  const typed = `“${cutToCells(inOneLine(asked.typed), TYPED_CELLS)}”`;
  if (only !== undefined && facts.length === 1) {
    const notes = [
      ...(asked.isClose
        ? [
            `No saved fact has all the words of ${typed}${asked.wasYes ? ", so nothing was forgotten" : ""}. This one comes closest.`,
          ]
        : []),
      ...(asked.hasNotes ? ["What Omega noted down from it goes too."] : []),
    ];
    return (
      <ChoiceScreen
        theme={theme}
        columns={columns}
        title="Forget this?"
        notes={[`“${fitCard(inOneLine(only.content), notes, columns, rows)}”`, ...notes]}
        digits={false}
        lines={[
          { value: KEEP, words: "No, keep it" },
          { value: FORGET, words: "Yes, forget it" },
        ]}
        tooEarly={(answer) => {
          const shownMs = Date.now() - shownAt.current;
          const arm = { shownMs, keyHeld: mayStillBeHeld(), again: wasPressedAgain() };
          return answer === KEEP || consentShortcutsArmed(arm)
            ? undefined
            : notYet("Enter", shownMs);
        }}
        onChoose={(answer) => (answer === FORGET ? onForget(facts) : onClose())}
        onBack={onClose}
        onText={onText}
      />
    );
  }
  const lines: readonly PickRow[] = facts.map(({ id, content }) => ({
    ...{ id, found: inOneLine(content) },
    words: `${marked.has(id) ? "[x]" : "[ ]"} ${inOneLine(content)}`,
  }));
  const isShown = new Set(searchRows(lines, searched).map(({ id }) => id));
  // What the line at the end forgets: the marked ones, wherever they stand, else everything in the list.
  const chosen = facts.filter(({ id }) => (marked.size > 0 ? marked.has(id) : isShown.has(id)));
  const words =
    chosen.length === facts.length
      ? `Forget all ${chosen.length}`
      : marked.size > 0
        ? chosen.length === 1
          ? "Forget the marked one"
          : `Forget the ${chosen.length} marked`
        : `Forget ${chosen.length === 1 ? "this one" : `these ${chosen.length}`}`;
  return (
    <PickList
      theme={theme}
      title={
        asked.isClose
          ? `No saved fact has all the words of ${typed}`
          : `${facts.length} saved facts have ${typed}. Forget which?`
      }
      note={`${asked.wasYes ? "Nothing is gone. " : ""}${asked.isClose ? "These come closest. " : ""}Enter marks one.${asked.hasNotes ? " What Omega noted down from it goes too." : ""}`}
      rows={lines}
      lastRows={[
        ...(chosen.length === 0 ? [] : [{ id: FORGET, words }]),
        { id: KEEP, words: "Keep them all" },
      ]}
      startAt={KEEP}
      showsWhole
      nothingFound="No fact here has this."
      onTyped={setSearched}
      openedItself
      terminalRows={rows}
      columns={columns}
      onPick={(id) => {
        if (id === KEEP) onClose();
        else if (id === FORGET) onForget(chosen);
        else {
          setMarked((before) => {
            const now = new Set(before);
            if (!now.delete(id)) now.add(id);
            return now;
          });
          return undefined;
        }
        return "closed";
      }}
      onBack={onClose}
    />
  );
}

/** The facts among what was shown: `/forget confirm` takes these and no other one. */
export function shownIds(shown: readonly ForgetShown[]): ReadonlySet<string> | undefined {
  const ids = shown.flatMap(({ id }) => (id === undefined ? [] : [id]));
  return ids.length === 0 ? undefined : new Set(ids);
}

/** The same as text in the chat, for somebody who writes on already, and when there is no fact to choose. */
export function forgetPreview(
  asked: string,
  shown: readonly ForgetShown[],
  wasYes: boolean,
): string {
  const items = shown.map(({ content, derived }) => `  • ${content}${derived ? " [derived]" : ""}`);
  if (shown.some(({ isClose }) => isClose === true))
    return [
      `◇  ${noFactHasAll(wasYes)}`,
      ...items,
      `  ${closestNext(shownIds(shown)?.size ?? 0)}`,
    ].join("\n");
  return [
    `◇  preview — ${shown.length} match${shown.length === 1 ? "" : "es"} (nothing erased yet):`,
    ...items,
    `  Confirm with /forget confirm or /forget ${asked} --yes, or /forget cancel to abort.`,
  ].join("\n");
}

interface Gone {
  readonly content: string;
  readonly verified: boolean;
  readonly isInOthers?: true;
  readonly files?: readonly string[];
}
/** The person has just seen the facts, so a long list is not written out again. */
const NAMED_AT_MOST = 10;

/** What stands in the chat behind it. `facts`: what was chosen; `gone`: what was erased, with the notes that went along. */
export function forgottenText(facts: readonly string[], gone: readonly Gone[]): string {
  const isGone = new Set(gone.map(({ content }) => content.trim()));
  const forgotten = facts.filter((fact) => isGone.has(fact.trim()));
  const [first] = forgotten;
  if (gone.length === 0)
    return `Nothing was forgotten, Omega did not find this: ${facts.join("; ")}\n/memory shows what it remembers.`;
  if (first === undefined)
    return `Omega did not find this any more: ${facts.join("; ")}\nWhat it had noted down from it is gone. /forget undo brings that back.`;
  const named = forgotten.slice(0, NAMED_AT_MOST).map((fact) => `  • ${inOneLine(fact)}`);
  const more = forgotten.length - named.length;
  return [
    ...(forgotten.length > 1
      ? [
          `✓ Forgotten, ${forgotten.length} facts:`,
          ...named,
          ...(more > 0 ? [`  and ${more} more`] : []),
          "/forget undo brings them back.",
        ]
      : [
          `✓ Forgotten: ${first}${/[.!?…。]$/u.test(first) ? "" : "."} /forget undo brings it back.`,
        ]),
    ...(gone.every(({ verified, isInOthers }) => verified || isInOthers === true)
      ? []
      : ["These words may still stand somewhere else in what Omega remembers: /memory shows it."]),
    ...new Set(gone.flatMap(({ files }) => files ?? [])),
  ].join("\n");
}
