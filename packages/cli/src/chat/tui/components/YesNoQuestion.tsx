import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { answerInWords, saysNo, saysStop } from "../../answer-words.js";
import {
  ENTER_KEY,
  QUESTION_NEW_MS,
  QuestionKeys,
  type QuestionInput,
} from "../consent-gesture.js";
import { asAnswerKey, lastAnsweringKey } from "../terminal-input-guard.js";
import type { WithTheme } from "../types.js";
import { rolesOf } from "../theme.js";
import { approvalTypedRow, wrapWords } from "./approval-card-text.js";
import {
  enterAgainNotice,
  keyArrivedNotice,
  keyNotUsedNotice,
  youWereTyping,
} from "./approval-keys.js";
import { cardWordsWidth } from "./surface/card-words.js";
import { choiceIndent, ChoiceRow } from "./surface/ChoiceRow.js";
import { HintRow } from "./surface/index.js";
import { Answers, QuestionCard } from "./surface/QuestionCard.js";
import { usePaintAtOnce, usePromptClock } from "./use-shown-ms.js";

export interface YesNoQuestionProps extends WithTheme {
  readonly title: string;
  readonly question: string;
  /** What each answer does, in a few words. */
  readonly yes: string;
  readonly no: string;
  readonly columns: number;
  readonly onAnswer: (yes: boolean) => void;
  /** Text that was no answer goes to the message line. */
  readonly onStrayInput: (text: string) => void;
  /** What stands in the message line. */
  readonly draft: () => string;
}

const NO_BEHIND_ESC = "Enter chooses · Esc: no";

/** "stop" and "cancel" are a no here: nobody who types them wants the question to stay. */
const answerOf = (text: string): "yes" | "no" | undefined =>
  answerInWords(text) ?? (saysNo(text) || saysStop(text) ? "no" : undefined);

/**
 * A question of Omega with a no and a yes, for what cannot be taken back. Its keys are those of the approval card, but the no stands first
 * and is marked, and the digit 1 is that first line: nothing goes away by the key that says yes elsewhere.
 */
export function YesNoQuestion({
  theme,
  title,
  question,
  yes,
  no,
  columns,
  onAnswer,
  onStrayInput,
  draft,
}: YesNoQuestionProps) {
  const [marked, setMarked] = useState<"yes" | "no">("no");
  const markedRef = useRef(marked);
  const [line, setLine] = useState("");
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const clock = usePromptClock(`${title} ${question}`);
  const keysInWords = NO_BEHIND_ESC;
  const answered = useRef(false);
  /** When text went to the message last, for example a paste: the Enter behind it was for that text, as it is behind typed words. */
  const textAt = useRef<number | undefined>(undefined);
  const answer = (said: "yes" | "no"): true => {
    if (answered.current) return true;
    answered.current = true;
    keys.dropWaiting();
    clock.answered();
    onAnswer(said === "yes");
    return true;
  };
  /** What `text` with Enter does. */
  const doesOf = (text: string): string => {
    const said = text.trim() === "1" ? "no" : answerOf(text); // the first line
    return said === undefined ? "kept for your message" : said === "yes" ? yes : no;
  };
  const say = (text: string | undefined): false => {
    setNotice(text);
    return false;
  };
  const onInput = (input: QuestionInput): boolean => {
    if (input.kind !== "message" && input.kind !== "erase") clock.tookKey();
    switch (input.kind) {
      case "line":
        setLine(keys.line);
        if (keys.standing() === "1") return say(youWereTyping("1", `Enter twice: ${no}`));
        return say(
          keys.pressed() === "1"
            ? keyArrivedNotice("1", no, columns, draft().trim().length === 0)
            : undefined,
        );
      case "message":
        textAt.current = performance.now();
        onStrayInput(input.text);
        return say(keyNotUsedNotice("", "typing", keysInWords));
      case "key":
        return input.key === "1"
          ? answer("no")
          : say(`there is no ${input.key} here · ${keysInWords}`);
      case "words": {
        const said = answerOf(input.text);
        keys.line = "";
        setLine("");
        if (said !== undefined) return answer(said);
        onStrayInput(input.text);
        return say(keyNotUsedNotice(ENTER_KEY, "typing", keysInWords));
      }
      case "again":
        setLine(keys.line);
        return say(enterAgainNotice(doesOf(input.text)));
      case "enter":
        if (textAt.current !== undefined) {
          // One that came with the text was a part of it, so the next one still belongs to the text.
          if (performance.now() - textAt.current >= QUESTION_NEW_MS) textAt.current = undefined;
          clock.restart(); // nor is a second one right behind it an answer
          return say(keyNotUsedNotice(ENTER_KEY, "typing", keysInWords));
        }
        return answer(markedRef.current);
      case "esc":
        return answer("no");
      case "move":
        textAt.current = undefined;
        markedRef.current = input.delta < 0 ? "no" : "yes";
        setMarked(markedRef.current);
        return say(undefined);
      case "unused":
        return say(keyNotUsedNotice(input.key, input.why, keysInWords));
      default:
        return false;
    }
  };
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const latest = useRef(onInput);
  latest.current = onInput;
  const keysRef = useRef<QuestionKeys>(undefined);
  keysRef.current ??= new QuestionKeys({
    shownMs: clock.shownMs,
    newForMs: () => QUESTION_NEW_MS,
    typing: clock.typing,
    writing: clock.writing,
    wroteOn: clock.wroteOn,
    typedOn: clock.typedOn,
    begun: () => draftRef.current().trim().length > 0,
    sinceSameKey: clock.sinceSameKey,
    asksAgain: (text) => text === "1" || answerOf(text) !== undefined,
    answeredLast: () => lastAnsweringKey(Number.POSITIVE_INFINITY), // it asks about what cannot be taken back
    isKey: (key) => /^\d$/u.test(key),
    on: (input) => latest.current(input),
  });
  const keys = keysRef.current;
  useEffect(
    () => () => {
      keys.clear();
    },
    [keys],
  );
  useInput((ch, inkKey) => {
    const key = asAnswerKey(inkKey, ch);
    if (key.ctrl === true && ch === "c") {
      clock.tookKey();
      answer("no");
      return;
    }
    keys.press(ch, key);
  });
  usePaintAtOnce(JSON.stringify([marked, line, notice]));
  const does = doesOf(line);
  const twice = draft().trim().length > 0 && does !== doesOf("") && notice === undefined;
  const roles = rolesOf(theme);
  const wide = cardWordsWidth(columns);
  const isWriting = line.trim().length > 0 && keys.pressed() === undefined;
  const row = (said: "yes" | "no", words: string) => (
    <ChoiceRow
      theme={theme}
      rows={wrapWords(
        `${said === "yes" ? "Yes" : "No"}, ${words}`,
        wide - choiceIndent(columns),
      )}
      isMarked={marked === said && !isWriting}
    />
  );
  return (
    <Box flexDirection="column" marginTop={1}>
      <QuestionCard theme={theme} columns={columns} head={wrapWords(title, wide)}>
        <Text color={roles.text}>{wrapWords(question, wide).join("\n")}</Text>
        <Box flexDirection="column" marginTop={1}>
          <Answers theme={theme}>
            {row("no", no)}
            {row("yes", yes)}
          </Answers>
        </Box>
        <Box marginTop={1}>
          {line.trim().length > 0 || notice !== undefined ? (
            <Text color={roles.waits}>
              {line.trim().length > 0
                ? `${approvalTypedRow(line, Math.max(8, columns - 40))}  ${notice ?? `Enter${twice ? " twice" : ""}: ${does}`}`
                : notice}
            </Text>
          ) : (
            <HintRow theme={theme} hints={[NO_BEHIND_ESC]} />
          )}
        </Box>
      </QuestionCard>
    </Box>
  );
}
