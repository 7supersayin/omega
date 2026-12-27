import { parseTaskTreeBackgroundContinuationPrompt } from "./task-tree-continuation-hint.js";

/** Lines that begin with `>`, with the empty lines in front of them, are a blank. Each run of blanks is read once. */
const withoutQuotedLines = (text: string): string =>
  text.replace(/(\s+)(>.*)?|^>.*/gu, (all: string, blanks: string | undefined, quote: string | undefined, at: number) => {
    if (blanks === undefined) return " ";
    if (quote === undefined) return all;
    const end = at === 0 ? 0 : blanks.search(/[\r\n\u2028\u2029]/u) + 1;
    return at !== 0 && end === 0 ? all : `${blanks.slice(0, end)} `;
  });

/** "follow … instruction" in one line. Behind the first "follow" stands what stands behind each later one. */
const asksToFollow = (text: string): boolean =>
  text.split(/[\r\n\u2028\u2029]/u).some((line) => {
    const verb = /\b(?:follow|perform|execute)\b/iu.exec(line);
    return verb !== null && /\b(?:action|instruction)\b/iu.test(line.slice(verb.index + verb[0].length));
  });

/**
 * Routing hint only: do not create a new tree before an explicit operation on an existing one.
 * This never synthesizes a tool call, extracts an identity, or grants approval/eligibility.
 * Deliberately require a positive imperative and a concrete supported receipt selector.
 */
export function explicitTaskTreeContinuationRequested(text: string): boolean {
  // The scheduled-background protocol retains its existing host drive control.
  if (parseTaskTreeBackgroundContinuationPrompt(text) !== undefined) return false;
  const prose = withoutQuotedLines(text.replace(/```[\s\S]*?(?:```|$)/gu, " ")
    .replace(/~~~[\s\S]*?(?:~~~|$)/gu, " "));
  for (const rawSentence of prose.split(/[.!\n]/u)) {
    // A constraint against creating a new tree is compatible with continuing an existing one.
    const sentence = rawSentence.replace(/\bwithout\s+(?:creating|starting|making)\s+(?:a\s+)?(?:new|fresh)\s+(?:plan|tree)\b/giu, " ");
    // Negation, quoted examples, and questions are not imperative continuation requests.
    if (/[?]/u.test(sentence) || /\b(?:not|never|avoid|without|example|explain|documentation|hypothetical)\b|\bdon['’]t\b/iu.test(sentence)) continue;
    const command = /(?:^|[:;])\s*(?:please\s+)?(?:then\s+)?(?:call|invoke|use|run)\s+`?(?:advance_task_tree|drive_task_tree)`?\b(.*)$/iu.exec(sentence);
    if (command === null) continue;
    const prefix = sentence.slice(0, command.index).trim();
    // A colon in a log/status/example label must not turn quoted prose into an instruction.
    if (prefix.length > 0 && !asksToFollow(prefix)) continue;
    const args = command[1] ?? "";
    if (/\blatest["']?\s*[:=]\s*true\b/iu.test(args) || /\breceiptId["']?\s*[:=]\s*(["'])[^"'\s]+\1/u.test(args)) return true;
  }
  return false;
}
