/**
 * The colours of web pages and style sheets, for `highlightLines`: the names of tags and their attributes, what stands in quotes, comments,
 * and in a style sheet its words and numbers. A page holds styles and programs too. Where all of its lines are there, the tags say what a
 * line belongs to; one line alone, as in a list of changed lines, says it by its own signs.
 */
import type { SyntaxKind, SyntaxToken } from "./syntax-highlight.js";

/** What the next line belongs to. */
type Place = "page" | "tag" | "comment" | "style" | "styleComment" | "program";

const TAG = /<[!/?]?[A-Za-z][\w:.-]*/y;
const WORD = /[\w:@.-]+/y;
const QUOTED = /"[^"]*(?:"|$)|'[^']*(?:'|$)/y;
const STYLE_WORD = /-{0,2}[A-Za-z_][\w-]*/y;
const STYLE_NUMBER = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:%|[A-Za-z]+)?/y;
const STYLE_COLOUR = /#[0-9A-Fa-f]{3,8}(?![\w-])/y;
/** A line without a tag that is a rule of a style sheet, or a part of one. */
const IS_STYLE = /[;{}]\s*$|[\w-]\s*:\s*[^;<>]+;/u;
const IS_PROGRAM = /\b(?:const|let|var|function|return|document|window)\b|=>|===/u;

const at = (pattern: RegExp, line: string, index: number): string => {
  pattern.lastIndex = index;
  return pattern.exec(line)?.[0] ?? "";
};

/** One line of a page or a style sheet: its pieces, and what the line behind it belongs to. */
function readLine(
  line: string,
  from: Place,
  program: (line: string) => readonly SyntaxToken[],
  opened: { tag: string },
): { readonly tokens: SyntaxToken[]; readonly place: Place } {
  const tokens: SyntaxToken[] = [];
  let place = from;
  // The rest of a long line, broken at the edge of the window, begins within a value.
  let isValue = /^[^{}:]*;/u.test(line);
  let index = 0;
  const put = (text: string, kind: SyntaxKind): void => {
    if (text === "") return;
    const last = tokens.at(-1);
    if (last?.kind === kind) tokens[tokens.length - 1] = { text: last.text + text, kind };
    else tokens.push({ text, kind });
    index += text.length;
  };
  /** To the end of a comment, or of the line. */
  const comment = (end: string, after: Place): void => {
    const found = line.indexOf(end, index);
    put(line.slice(index, found < 0 ? line.length : found + end.length), "comment");
    if (found >= 0) place = after;
  };
  while (index < line.length) {
    if (place === "comment") comment("-->", "page");
    else if (place === "styleComment") comment("*/", "style");
    else if (place === "tag") {
      const quoted = at(QUOTED, line, index);
      const word = at(WORD, line, index);
      if (quoted !== "") put(quoted, "string");
      else if (word !== "") put(word, "builtin");
      else {
        const isEnd = line[index] === ">";
        const isEmpty = isEnd && line[index - 1] === "/";
        put(line[index]!, "plain");
        if (isEnd)
          place = isEmpty
            ? "page"
            : opened.tag === "style"
              ? "style"
              : opened.tag === "script"
                ? "program"
                : "page";
      }
    } else if (place === "page") {
      const tag = at(TAG, line, index);
      if (line.startsWith("<!--", index)) place = "comment";
      else if (tag !== "") {
        const name = tag.replace(/^<[!/?]?/u, "");
        put(tag.slice(0, tag.length - name.length), "plain");
        put(name, "keyword");
        opened.tag = /^<[A-Za-z]/u.test(tag) ? name.toLowerCase() : "";
        place = "tag";
      } else {
        const next = line.indexOf("<", index + 1);
        put(line.slice(index, next < 0 ? line.length : next), "plain");
      }
    } else if (place === "program") {
      const end = line.search(/<\/script/iu);
      const code = end < 0 ? line.slice(index) : line.slice(index, end);
      for (const { text, kind } of program(code)) put(text, kind);
      if (end >= 0) place = "page";
    } else {
      const quoted = at(QUOTED, line, index);
      const word = at(STYLE_WORD, line, index);
      const number = at(STYLE_NUMBER, line, index);
      const colour = isValue ? at(STYLE_COLOUR, line, index) : "";
      if (/^<\/style/iu.test(line.slice(index))) place = "page";
      else if (line.startsWith("/*", index)) place = "styleComment";
      else if (quoted !== "") put(quoted, "string");
      else if (colour !== "") put(colour, "number");
      else if (line[index] === "@") put(`@${at(STYLE_WORD, line, index + 1)}`, "keyword");
      else if (isValue && number !== "") put(number, "number");
      else if (word !== "") {
        const rest = line.slice(index + word.length);
        // `a:hover {` is no word with a value: there the rule begins behind it.
        const isName = !isValue && /^\s*:(?!:)[^{]*$/u.test(rest.split(/[;}]/u)[0]!);
        const isCalled = rest.startsWith("(");
        const isTagName = !isValue && !/[.#:[\w-]/u.test(line[index - 1] ?? " ");
        put(word, isName ? "builtin" : isCalled ? "function" : isTagName ? "keyword" : "type");
        if (isName) isValue = true;
      } else {
        if (/[;{}]/u.test(line[index]!)) isValue = false;
        put(line[index]!, "plain");
      }
    }
  }
  return { tokens, place };
}

/** The place of a line that stands alone. */
const placeOf = (line: string, isSheet: boolean): Place => {
  if (isSheet) return "style";
  if (/<[!/?A-Za-z]|-->/u.test(line)) return "page";
  return IS_PROGRAM.test(line) ? "program" : IS_STYLE.test(line) ? "style" : "page";
};

/** The pieces of each line; put together they are the line. `program` colours a line of a script. */
export function highlightPage(
  lines: readonly string[],
  isSheet: boolean,
  program: (line: string) => readonly SyntaxToken[],
): SyntaxToken[][] {
  const opened = { tag: "" };
  let place: Place = lines.length === 1 ? placeOf(lines[0]!, isSheet) : isSheet ? "style" : "page";
  return lines.map((line) => {
    const read = readLine(line, place, program, opened);
    place = read.place;
    return read.tokens;
  });
}
