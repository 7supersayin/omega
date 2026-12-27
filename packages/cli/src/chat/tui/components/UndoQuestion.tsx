import { Box, Text } from "ink";
import { useRef, useState } from "react";
import { answerInWords, mayBecomeAnswer } from "../../answer-words.js";
import type { UndoPlan } from "../../undo-plan.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { ENTER_KEY } from "../consent-gesture.js";
import { keyArrivedNotice, keyNotUsedNotice } from "./approval-keys.js";
import { wrapWords } from "./approval-card-text.js";
import { cardWordsWidth } from "./surface/card-words.js";
import { choiceIndent, ChoiceRow } from "./surface/ChoiceRow.js";
import { HintRow } from "./surface/index.js";
import { Answers, QuestionCard } from "./surface/QuestionCard.js";
import { useQuestionKeys } from "./use-question-keys.js";
import { usePaintAtOnce } from "./use-shown-ms.js";

/** `anyway`: also the files that changed since. `message`: no answer, the person began a message. */
export type UndoAnswer = "take" | "anyway" | "leave" | "message";
type Choice = Exclude<UndoAnswer, "message">;

export interface UndoQuestionProps extends WithTheme {
  readonly plan: UndoPlan;
  readonly onAnswer: (answer: UndoAnswer) => void;
  /** Anything but an answer is the start of a message: nothing is taken back, and the message box gets it. */
  readonly onStrayInput: (text: string) => void;
  /** What stands in the message box. */
  readonly draft: () => string;
  /** Of the window; without them the terminal is asked. */
  readonly columns?: number;
  readonly rows?: number;
}

const HINT = "Enter chooses · Esc no";

/**
 * From the top down, in the order of every question: yes, no, and below them the yes that takes back more. Without a plain
 * yes `anyway` is a whole answer: `yes (a copy is kept)`.
 */
const choicesOf = ({ takes, anyway }: UndoPlan): readonly (readonly [Choice, string])[] => {
  const no = ["leave", "No"] as const;
  if (anyway === undefined) return takes ? [["take", "Yes"], no] : [no];
  return takes
    ? [["take", "Yes"], no, ["anyway", `Yes, ${anyway}`]]
    : [["anyway", `Y${anyway.slice(1)}`], no];
};

/**
 * The question before /undo: what it takes back, what stays as it is, and the choices below each other. "Yes" is marked,
 * because /redo brings the files back; files that changed since are only taken by a choice of the person. "No" is marked when
 * it passes over a newer message whose commands did something: the person may have meant that one. Its keys follow
 * the rules of every question (consent-gesture.ts). Only a message that begins here closes it at once: nothing is lost by
 * that, and the box has the text.
 */
export function UndoQuestion({
  theme,
  plan,
  columns = 80,
  rows,
  onAnswer,
  onStrayInput,
  draft,
}: UndoQuestionProps) {
  const choices = choicesOf(plan);
  const yes: Choice = plan.takes ? "take" : "anyway";
  const [mark, setMark] = useState<Choice>(
    plan.takes && plan.passesOver !== true ? "take" : "leave",
  );
  /** A ref too, because two keys can come before the next render. */
  const markRef = useRef(mark);
  const [line, setLine] = useState("");
  /** The digit that waits to be alone. */
  const [pressed, setPressed] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const say = (text: string | undefined): false => {
    setNotice(text);
    return false;
  };
  const moveTo = (choice: Choice): void => {
    markRef.current = choice;
    setMark(choice);
  };
  /** What a choice says, behind "Enter: ". */
  const textOf = (choice: Choice): string => {
    const text = choices.find(([one]) => one === choice)?.[1] ?? "";
    return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  };
  const answer = (what: UndoAnswer): true => {
    clock.answered();
    onAnswer(what);
    return true;
  };
  /** Its keys were no answer to a question, so an Enter behind them sends the message. */
  const goOnAsMessage = (): true => {
    onAnswer("message");
    return true;
  };
  /** The mark is drawn on the line of a 2 that still waits, or an arrow has just taken that one back: it goes on from there. */
  const isDrawnByTwo = useRef(false);
  /** 1 and 2 stand for the same answers on every question of /undo, whichever choices it has. */
  const choiceOfKey = (key: string | undefined): Choice | undefined => {
    if (key === "1" && plan.takes) return "take";
    return key === "2" && plan.anyway !== undefined ? "anyway" : undefined;
  };
  const { keys, clock } = useQuestionKeys({
    prompt: plan.question,
    isKey: (key) => /^\d$/u.test(key),
    draft,
    onStrayInput,
    onInput: (input) => {
      const waits = keys.pressed();
      setPressed(waits);
      const wasDrawnByTwo = isDrawnByTwo.current;
      isDrawnByTwo.current =
        choiceOfKey(waits) === "anyway" ||
        (wasDrawnByTwo && input.kind === "line" && keys.line.length === 0);
      switch (input.kind) {
        case "line": {
          if (!mayBecomeAnswer(keys.line)) return goOnAsMessage();
          setLine(keys.line);
          return say(waits === "1" && plan.takes ? keyArrivedNotice(waits, "Yes") : waits === ENTER_KEY && keys.line.trim() === "" ? keyArrivedNotice(ENTER_KEY, textOf(markRef.current)) : undefined);
        }
        case "message":
          onStrayInput(input.text);
          return goOnAsMessage(); // else the Enter that sends the message would take the files back
        case "key": {
          const chosen = choiceOfKey(input.key);
          if (chosen === undefined) return say(`there is no ${input.key} here`);
          if (chosen === "take") return answer(chosen);
          // The lines have no numbers, and "No" is one of the first two: so a 2 only marks its line, and Enter takes it.
          moveTo(chosen);
          return say(`Enter: ${textOf(chosen)}`);
        }
        case "words": {
          const said = draft().trim().length > 0 ? undefined : answerInWords(input.text);
          keys.line = said === undefined ? input.text : ""; // what is no answer goes to the message box with the rest
          if (said === undefined) return goOnAsMessage();
          return answer(said === "no" ? "leave" : yes);
        }
        case "enter":
          return answer(markRef.current);
        case "move": {
          const from = wasDrawnByTwo ? "anyway" : markRef.current;
          const to = choices.findIndex(([choice]) => choice === from) + input.delta;
          moveTo(choices[Math.min(Math.max(0, to), choices.length - 1)]?.[0] ?? "leave");
          return say(undefined);
        }
        case "esc":
          return answer("leave");
        case "unused":
          return say(keyNotUsedNotice(input.key, input.why, HINT));
        default:
          return false;
      }
    },
  });
  const said = answerInWords(line);
  const byWord = said === undefined ? undefined : said === "no" ? "leave" : yes;
  /** What Enter takes now. A word or a digit that stands here goes before the mark; a word that is no answer yet has none. */
  const marked = line.trim().length > 0 ? byWord : (choiceOfKey(pressed) ?? mark);
  usePaintAtOnce(JSON.stringify([line, notice, marked]));
  const foot = [
    ...(line.trim().length > 0 ? [`${line.trim()}  Enter: ${said ?? "no answer"}`] : []),
    ...(notice === undefined ? [] : [notice]),
  ];
  const roles = rolesOf(theme);
  const wide = cardWordsWidth(columns);
  return (
    <Box flexDirection="column" marginTop={1}>
      <QuestionCard theme={theme} columns={columns} rows={rows} head={wrapWords(plan.question, wide)}>
        {plan.notes.map((note) => (
          <Text key={note} color={roles.text}>
            {wrapWords(note, wide).join("\n")}
          </Text>
        ))}
        <Box flexDirection="column" marginTop={plan.notes.length > 0 || !roles.hasSurfaces ? 1 : 0}>
          <Answers theme={theme}>
          {choices.map(([choice, text]) => (
            <ChoiceRow
              key={choice}
              theme={theme}
              rows={wrapWords(text, wide - choiceIndent(columns))}
              isMarked={choice === marked}
            />
          ))}
          </Answers>
        </Box>
        <Box flexDirection="column" marginTop={1}>
          {foot.length === 0 ? <HintRow theme={theme} hints={[HINT]} /> : null}
          {foot.map((text) => (
            <Text key={text} color={roles.waits}>
              {text}
            </Text>
          ))}
        </Box>
      </QuestionCard>
    </Box>
  );
}
