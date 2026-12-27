import { Box } from "ink";
import { useRef, useState } from "react";
import type { KeyAnswer, KeyQuestionText } from "../../key-question.js";
import { rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { wrapWords } from "./approval-card-text.js";
import { cardWordsWidth } from "./surface/card-words.js";
import { choiceIndent, ChoiceRow } from "./surface/ChoiceRow.js";
import { Answers, QuestionCard } from "./surface/QuestionCard.js";
import { useQuestionKeys } from "./use-question-keys.js";
import { usePaintAtOnce } from "./use-shown-ms.js";

export interface KeyQuestionProps extends WithTheme {
  readonly asked: KeyQuestionText;
  /** Of the window. */
  readonly columns?: number;
  readonly onAnswer: (answer: KeyAnswer) => void;
  /** Typed text is no answer. It stands in the message box, apart from the message that is asked about. */
  readonly onStrayInput: (text: string) => void;
  readonly onStrayErase: () => void;
}

/** Before a key in a message goes to the model: the question, and its answers under it. Up, Down, Enter and Esc. */
export function KeyQuestion({
  theme,
  asked,
  columns = 80,
  onAnswer,
  onStrayInput,
  onStrayErase,
}: KeyQuestionProps) {
  const [marked, setMarked] = useState(asked.marked);
  const markedRef = useRef(asked.marked);
  const answer = (what: KeyAnswer): true => {
    clock.answered();
    onAnswer(what);
    return true;
  };
  const { keys, clock } = useQuestionKeys({
    prompt: asked.question,
    isKey: () => false,
    draft: () => "",
    onStrayInput,
    onStrayErase,
    onInput: (input) => {
      switch (input.kind) {
        case "enter":
          return answer(asked.choices[markedRef.current]!.answer);
        case "esc":
          return answer("back");
        case "line":
          if (keys.line.length > 0) onStrayInput(keys.line);
          keys.line = "";
          return false;
        case "message":
        case "words":
          keys.line = "";
          onStrayInput(input.text);
          return false;
        case "move":
          markedRef.current = Math.min(
            Math.max(0, markedRef.current + input.delta),
            asked.choices.length - 1,
          );
          setMarked(markedRef.current);
          return false;
        default:
          return false;
      }
    },
  });
  usePaintAtOnce(String(marked));
  const wide = cardWordsWidth(columns);
  return (
    <Box flexDirection="column" marginTop={1}>
      <QuestionCard
        theme={theme}
        columns={columns}
        head={asked.question.split("\n").flatMap((line) => wrapWords(line, wide))}
      >
        <Box flexDirection="column" marginTop={rolesOf(theme).hasSurfaces ? 0 : 1}>
          <Answers theme={theme}>
          {asked.choices.map(({ answer: what, words }, index) => (
            <ChoiceRow
              key={what}
              theme={theme}
              rows={wrapWords(words, wide - choiceIndent(columns))}
              isMarked={index === marked}
            />
          ))}
          </Answers>
        </Box>
      </QuestionCard>
    </Box>
  );
}
