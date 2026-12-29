/**
 * Writes a bundled file with the same meaning and without a letter above U+007F.
 *
 * V8 keeps the text of a loaded file for as long as the program runs: one byte for each letter, or two bytes for every
 * letter as soon as a single one is above U+00FF, and in Node 24 and later already above U+007F. One arrow or accent in
 * a comment so doubles the memory of a chunk of several megabytes. esbuild writes such letters of a string as escapes; it leaves them in comments, in regular expressions and
 * in tagged templates.
 */

const ALL_WIDE = /[\u0080-\uffff]/g;
/** What counts as white space or as the end of a line outside a literal: an escape there would be a syntax error. */
const SPACE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/;
const LINE_END = /[\u2028\u2029]/;

export const hasWideLetter = (text) => /[\u0080-\uffff]/.test(text);

const escaped = (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** A regular expression, a string, a template or a name. `\→` means `→` there, so its backslash goes. */
const inLiteral = (text) =>
  text.replace(/\\([^])|[\u0080-\uffff]/g, (all, after) => {
    if (after === undefined) return escaped(all);
    return hasWideLetter(after) && !LINE_END.test(after) ? escaped(after) : all;
  });

/** `String.raw` shows an escape as it is typed, so the letters go in as a value. */
const inRawTemplate = (text) =>
  /\\[\u0080-\uffff]/.test(text)
    ? text
    : text.replace(/[\u0080-\uffff]+/g, (letters) => `\${"${letters.replace(ALL_WIDE, escaped)}"}`);

const outsideLiterals = (text) =>
  text.replace(ALL_WIDE, (letter) =>
    LINE_END.test(letter) ? "\n" : SPACE.test(letter) ? " " : escaped(letter),
  );

/**
 * @param {string} code the text of an ES module
 * @param {typeof import('typescript')} ts the TypeScript compiler, for its parser
 * @returns {string} the same code; only a tagged template other than `String.raw` keeps its letters
 */
export function narrowText(code, ts) {
  if (!hasWideLetter(code)) return code;
  const file = ts.createSourceFile(
    "chunk.mjs",
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  const [problem] = file.parseDiagnostics;
  if (problem !== undefined) {
    throw new Error(
      `cannot read the bundled text: ${ts.flattenDiagnosticMessageText(problem.messageText, " ")}`,
    );
  }
  /** @type {{ start: number, end: number, write: (text: string) => string }[]} */
  const literals = [];
  const note = (node, write) => {
    const start = node.getStart(file);
    if (hasWideLetter(code.slice(start, node.end))) literals.push({ start, end: node.end, write });
  };
  const isStringRaw = (tag) =>
    ts.isPropertyAccessExpression(tag) &&
    tag.name.text === "raw" &&
    ts.isIdentifier(tag.expression) &&
    tag.expression.text === "String";
  const visitTemplate = (template, write) => {
    if (ts.isNoSubstitutionTemplateLiteral(template)) {
      note(template, write);
      return;
    }
    note(template.head, write);
    for (const { expression, literal } of template.templateSpans) {
      visit(expression);
      note(literal, write);
    }
  };
  const visit = (node) => {
    if (ts.isTaggedTemplateExpression(node)) {
      visit(node.tag);
      visitTemplate(node.template, isStringRaw(node.tag) ? inRawTemplate : (text) => text);
    } else if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      visitTemplate(node, inLiteral);
    } else if (
      ts.isRegularExpressionLiteral(node) ||
      ts.isStringLiteral(node) ||
      ts.isIdentifier(node) ||
      ts.isPrivateIdentifier(node)
    ) {
      note(node, inLiteral);
    } else {
      ts.forEachChild(node, visit);
    }
  };
  visit(file);
  let narrow = "";
  let done = 0;
  for (const { start, end, write } of literals.sort((a, b) => a.start - b.start)) {
    narrow += outsideLiterals(code.slice(done, start)) + write(code.slice(start, end));
    done = end;
  }
  return narrow + outsideLiterals(code.slice(done));
}
