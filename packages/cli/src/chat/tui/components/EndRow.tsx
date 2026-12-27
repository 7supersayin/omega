/**
 * What stays below an answer: one quiet sentence in italics with what was done, `Changed cart.js and cart.test.js in 2m 14s · 14 tests pass`. No
 * sign stands in front of it. Only the word for a failure is red and only tests that passed are green, so it reads the same without
 * colour.
 */
import { Text } from "ink";
import { Fragment, type ReactNode } from "react";
import type { WithTheme } from "../types.js";
import { readInEveryWindow } from "../theme.js";
import { toneColour, type Word } from "./surface/index.js";

/** The sign that the program keeps in front of a closing row (run-closing.ts). */
const SIGN = /^[✓✗■–] /u;

export const withoutSign = (text: string): string => text.replace(SIGN, "");

const GOOD = /(?:(?:some |[\d,]+ )?tests? pass(?:es)?(?= ·|,|$)|[^·]+ ended well)/iu;
const BAD = /\b(?:Not finished|failed|fails?|cut off)\b/u;

/** `Changed cart.js in 21s, +2 −1`: the counts have the colours of lines that come and go. */
const COUNTS = /((?:(?<=, )\+[\d,]*\d|(?<=, |\d )−[\d,]*\d)(?= |$))/u;
const withCounts = (text: string): readonly Word[] =>
  text
    .split(COUNTS)
    .map(
      (part, at): Word =>
        at % 2 === 0 ? { text: part } : { text: part, tone: part.startsWith("+") ? "good" : "bad" },
    );

/** The words of a closing row with their jobs. The names of commands and files stay as they are: only the first word that says it is coloured. */
export function endWords(line: string, isOpen: boolean): readonly Word[] {
  const found = (isOpen ? BAD : GOOD).exec(line);
  if (found === null) return withCounts(line).filter(({ text }) => text !== "");
  const { index } = found;
  return [
    ...withCounts(line.slice(0, index)),
    { text: found[0], tone: isOpen ? ("bad" as const) : ("good" as const) },
    { text: line.slice(index + found[0].length) },
  ].filter(({ text }) => text !== "");
}

export function EndRow({
  theme,
  text,
  draw = (line) => line,
  children,
}: WithTheme & {
  /** As the program keeps it, with its sign. */
  readonly text: string;
  /** Names of files in it become links. */
  readonly draw?: (words: string) => string;
  /** Below the first line: the changed lines themselves. */
  readonly children?: ReactNode;
}) {
  const sign = SIGN.exec(text)?.[0].trim() ?? "";
  const isOpen = sign === "✗" || sign === "■";
  return (
    <>
      {withoutSign(text)
        .split("\n")
        .map((line, index) => {
          // The rows below the first are set in for the program: here all begin at one edge.
          const words = endWords(line.replace(/^ {2}/u, ""), isOpen || index > 0);
          return (
            <Fragment key={index}>
              <Text
                wrap="wrap"
                italic
                color={readInEveryWindow(toneColour(theme, "aside", undefined))}
              >
                {line.trim() === ""
                  ? " "
                  : words.map((word, at) =>
                      word.tone === undefined ? (
                        draw(word.text)
                      ) : (
                        <Text key={at} color={toneColour(theme, word.tone, undefined)}>
                          {word.text}
                        </Text>
                      ),
                    )}
              </Text>
              {index === 0 ? children : null}
            </Fragment>
          );
        })}
    </>
  );
}
