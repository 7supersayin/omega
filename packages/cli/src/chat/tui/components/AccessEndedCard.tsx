import { CHOICE_HINT } from "./choice-hint.js";
import { Box, Text, useStdout } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cutToCells } from "../../cell-width.js";
import { type AccessChoice, choiceWords } from "../../ended-access.js";
import { HAPPENS_ALONE } from "../../limit-wait.js";
import { ENTER_KEY } from "../consent-gesture.js";
import { useLiveState } from "../live-state.js";
import { isLowWindow } from "../page.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { planAccessCard, TOO_SMALL_TO_CHOOSE } from "./access-card-layout.js";
import { approvalTypedRow, wrapApprovalPaint } from "./approval-card-text.js";
import { holdsKey } from "../../typed-keys.js";
import { wordsToShow } from "../open-field.js";
import { keyNotUsedNotice } from "./approval-keys.js";
import { ChosenRow } from "./surface/MarkedRow.js";
import { usePlace } from "./surface/place.js";
import { Row, SIGN_BEFORE } from "./surface/Row.js";
import { Surface } from "./surface/Surface.js";
import type { Tone } from "./surface/Words.js";
import { useQuestionKeys } from "./use-question-keys.js";
import { usePaintAtOnce } from "./use-shown-ms.js";

export interface AccessEndedCardProps extends WithTheme {
  /**
   * The mark opens on the last one, "Not now" or "Choose another model", or on the first model when the provider refused its
   * default. Esc is "Not now", also where that has no row.
   */
  readonly choices: readonly AccessChoice[];
  readonly title?: string;
  /** How many messages wait for the choice. */
  readonly waits: number;
  readonly onChoose: (choice: AccessChoice) => void;
  /** The marked choice happens at its time also when nobody chooses, until a key is pressed here. */
  readonly happensAlone?: boolean;
  /** A key was pressed: from now on nothing happens by itself. */
  readonly onTouched?: () => void;
  /** What the person was typing when the card came: it belongs to the message box. */
  readonly onStrayInput: (text: string) => void;
  /** Backspace in the message box. */
  readonly onStrayErase?: () => void;
  /** What stands in the message box. */
  readonly draft: () => string;
  /** The size of the window. */
  readonly columns?: number;
  readonly rows?: number;
  /** After how long a card that nobody touches waits for the provider by itself. */
  readonly waitsAfterMs?: number;
}

const WAITS_AFTER_MS = 20_000;

const TITLE = "How do you want to go on?";
/** Said when Enter came before the marked choice stood whole on a small card. */
const READ_FIRST = "read the marked one, then press ⏎";
const KEYS = CHOICE_HINT;
/** The rows of the two edges of the surface, or of the frame where none can be drawn. */
const EDGES = 2;

const isInstead = (choice: AccessChoice | undefined): boolean =>
  choice?.kind === "go-on" &&
  (choice.insteadOfDefault === true || choice.insteadOfEnded === "no dearer");

/** A field for a key, or the ways to connect: nothing is read by somebody else or paid before the person has gone on there. */
const opensWaysIn = (choice: AccessChoice | undefined): boolean =>
  choice?.kind === "connect" || (choice?.kind === "sign-in" && !choice.account);

/** What the card marks itself: with it nobody else reads the message, and nobody else pays. */
const isMarkedByCard = (choice: AccessChoice | undefined): boolean =>
  opensWaysIn(choice) ||
  (choice?.kind === "take-up" && choice.atOnce !== true) ||
  choice?.kind === "again" ||
  (choice?.kind === "wait" && choice.marked === true) ||
  (choice?.kind === "sign-in" && choice.isNext === true) ||
  isInstead(choice);

/** An Enter that was meant for a message must not take it. */
const opensSomething = (choice: AccessChoice | undefined): boolean =>
  isMarkedByCard(choice) || choice?.kind === "choose-model";

/** Said behind an Enter that was meant for a message: only an arrow makes the next one count. */
const MOVE_FIRST = "Up or Down, then Enter · Esc back";
const NOT_NOW: AccessChoice = { kind: "not-now", label: "Not now" };

/**
 * The ways on after a sign-in, a key or a plan ended. It comes while the person may be typing, or stands there before the
 * first message, and one of the ways changes who pays: so it opens on "Not now", a number only marks its row, and text
 * never chooses. The rest are the rules of every question (consent-gesture.ts). Another model in the place of a refused
 * default changes nothing about who pays, so there one key is enough. The same for a provider that is busy: the card opens on
 * waiting for it, and does that by itself when nobody touches it. In a small window only the marked choice stands whole
 * (access-card-layout.ts), and Enter takes no choice that was cut.
 */
export function AccessEndedCard({
  theme,
  choices,
  title = TITLE,
  waits,
  happensAlone = false,
  onTouched,
  onChoose,
  onStrayInput,
  onStrayErase,
  draft,
  columns,
  rows,
  waitsAfterMs = WAITS_AFTER_MS,
}: AccessEndedCardProps) {
  const [first] = choices;
  const [at, setAt, readAt] = useLiveState(isMarkedByCard(first) ? 0 : choices.length - 1);
  const [isTouched, setIsTouched] = useState(false);
  const [line, setLine] = useState("");
  /** A number that still waits to be alone: its row is marked at once. */
  const [pressed, setPressed] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  /** The person has moved the mark: until then it stands where the card put it. */
  const moved = useRef(false);
  const { stdout } = useStdout();
  const say = (text: string | undefined): false => {
    setNotice(text);
    return false;
  };
  const answer = (choice: AccessChoice | undefined): boolean => {
    if (choice === undefined) return false;
    if (choice.kind === "open") {
      defaultOpenBrowser(choice.url);
      setAt(
        Math.max(
          0,
          choices.findIndex(({ kind }) => kind === "again"),
        ),
      );
      return say("The page opens in your browser. Press Enter here when you are done.");
    }
    clock.answered();
    onChoose(choice);
    return true;
  };
  const choose = (row: number): boolean => answer(choices[row]);
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const waitByItself = useRef(() => {});
  waitByItself.current = () => void choose(0);
  const waitsByItself = first?.kind === "again" && first.byItself === true;
  useEffect(() => {
    if (!waitsByItself) return;
    waiting.current = setTimeout(() => waitByItself.current(), waitsAfterMs);
    return () => clearTimeout(waiting.current);
  }, [waitsByItself, waitsAfterMs]);
  /** Whether the person could read all of the choice before they took it. "Not now" changes nothing. */
  const wasRead = (row: number): boolean =>
    plan.whole || row === choices.length - 1 || (!plan.cut && row === shown && onScreen() === says);
  const take = (row: number): boolean =>
    wasRead(row) ? choose(row) : say(plan.cut ? TOO_SMALL_TO_CHOOSE : READ_FIRST);
  /** A number can be the answer to a question that the model had just put, and here it would spend money. */
  const costsMoney = choices.some(
    (choice) => choice.kind === "raise" || (choice.kind === "take-up" && choice.atOnce === true),
  );
  /** The card itself put the mark there, and words stand below it: an Enter is meant for them, unless they are the next key. */
  const isBehindWords = (): boolean => {
    const marked = choices[readAt()];
    return !moved.current && opensSomething(marked) && draft().trim().length > 0 && !(opensWaysIn(marked) && holdsKey(draft()));
  };
  const howToChoose = (): string => (isBehindWords() ? MOVE_FIRST : KEYS);
  const { keys, clock } = useQuestionKeys({
    prompt: choices.map(({ label }) => label).join("\n"),
    isKey: (key) => !costsMoney && /^\d$/u.test(key),
    draft,
    onStrayInput,
    onStrayErase,
    onInput: (input, withEnter) => {
      if (happensAlone) onTouched?.();
      if (waiting.current !== undefined) {
        clearTimeout(waiting.current); // somebody is there
        waiting.current = undefined;
        setIsTouched(true);
      }
      switch (input.kind) {
        case "line":
          setLine(keys.line);
          setPressed(keys.pressed());
          return say(undefined);
        case "message":
          onStrayInput(input.text);
          return say(keyNotUsedNotice("", "typing", howToChoose()));
        case "key": {
          const row = Number(input.key) - 1;
          if (choices[row] === undefined) return say(`there is no ${input.key} here · ${KEYS}`);
          setPressed(undefined);
          moved.current = true;
          setAt(row);
          return withEnter ? take(row) : say(undefined);
        }
        case "words":
          keys.line = "";
          setLine("");
          onStrayInput(input.text);
          return say(keyNotUsedNotice(ENTER_KEY, "typing", howToChoose()));
        case "enter":
          // The card itself put the mark there: behind a message this Enter was meant for the message.
          if (isBehindWords()) return say(keyNotUsedNotice(ENTER_KEY, "typing", MOVE_FIRST));
          // Another key was pasted: "Not now" leads to the message box, and the next Enter there to the question about the key.
          if (!moved.current && opensWaysIn(choices[readAt()]) && holdsKey(draft()))
            return answer(choices.find(({ kind }) => kind === "not-now") ?? NOT_NOW);
          return take(readAt());
        case "esc":
          return answer(choices.find(({ kind }) => kind === "not-now") ?? NOT_NOW);
        case "move":
          moved.current = true;
          setAt((row) => Math.min(Math.max(0, row + input.delta), choices.length - 1));
          return say(undefined);
        case "unused":
          return say(keyNotUsedNotice(input.key, input.why, KEYS));
        default:
          return false;
      }
    },
  });
  const shown =
    pressed !== undefined && choices[Number(pressed) - 1] !== undefined ? Number(pressed) - 1 : at;
  const width = columns ?? stdout?.columns ?? 80;
  const place = usePlace(width);
  // Without a column beside the words the sign of the marked row takes two cells of them.
  const signs = place.pad >= SIGN_BEFORE ? 0 : SIGN_BEFORE;
  const room = Math.max(1, place.room - signs);
  const texts = choices.map((choice) => choiceWords(choice, waits));
  const typed = line.trim().length > 0;
  const keysLine =
    waitsByItself && !isTouched
      ? `${KEYS} · after ${Math.round(waitsAfterMs / 1000)} s it waits by itself`
      : happensAlone
        ? `${HAPPENS_ALONE} ${KEYS}`
        : KEYS;
  const footer = typed
    ? `${approvalTypedRow(`${wordsToShow(line) ?? "••••••"}${/\s$/u.test(line) ? " " : ""}`, Math.max(8, room - 38))}  Enter: kept for your message`
    : (notice ?? keysLine);
  const high = rows ?? stdout?.rows;
  const isLow = isLowWindow(high);
  const plan = planAccessCard({
    texts,
    short: choices[shown]?.label ?? "",
    at: shown,
    title,
    footer,
    says: footer !== keysLine,
    width: room,
    air: place.pad === 0 ? [] : isLow ? [EDGES] : [EDGES + (title === "" ? 1 : 2), EDGES],
    rows: high,
    draft: draft().trim().length > 0,
  });
  const says = JSON.stringify([shown, line, notice, plan]);
  const onScreen = usePaintAtOnce(says);
  const inRows = (text: string): readonly string[] =>
    plan.whole ? wrapApprovalPaint(text, room) : [cutToCells(text, room)];
  const said = (text: string, tone: Tone, isBold = false): ReactNode =>
    inRows(text).map((words, index) => (
      <Row key={index} theme={theme} pieces={[{ at: 0, words, tone, bold: isBold }]} />
    ));
  const gap = plan.air > EDGES ? <Text> </Text> : null;
  const { hasSurfaces } = rolesOf(theme);
  return (
    <Surface
      theme={theme}
      columns={width}
      isTight={plan.air <= EDGES}
      hasEdges={plan.air > 0}
      hasKeys={!hasSurfaces && plan.air > 0}
      head={
        plan.title && title !== "" ? (
          <Box flexDirection="column">{said(title, "bright", true)}</Box>
        ) : undefined
      }
    >
      {plan.shown.map((index) => {
        const isMarked = index === shown;
        // What is marked is never cut: its end says who pays.
        const lines = isMarked ? wrapApprovalPaint(plan.marked, room) : inRows(texts[index]!);
        return lines.map((words, line) => (
          <ChosenRow
            key={`${index} ${line}`}
            theme={theme}
            isMarked={isMarked}
            isFirst={line === 0}
            pieces={[
              {
                at: isMarked && line === 0 ? Math.max(0, signs - 1) : signs,
                words,
                tone: isMarked ? "plateInk" : "text",
                bold: isMarked,
              },
            ]}
          />
        ));
      })}
      {plan.hidden > 0 && !plan.cut ? said(`+${plan.hidden} more, ↑/↓ shows them`, "muted") : null}
      {plan.footer ? gap : null}
      {plan.footer ? said(plan.cut ? TOO_SMALL_TO_CHOOSE : footer, "dim") : null}
    </Surface>
  );
}
import { defaultOpenBrowser } from "../../../open-browser.js"; // last, so no line above moves
