import type { ToolResult } from "@omega/core";
import { previewToolResult } from "./tool-output-preview.js";
import { deriveToolResultState, type StructuredToolResultStatus } from "./tool-result-status.js";
import { whyToolDidNotRun } from "./turn-error-copy.js";

type EvidenceResult = StructuredToolResultStatus & Partial<Pick<ToolResult, "error" | "metadata">>;

/** Why none of these calls ran, in the words of their cards; undefined when one of them did start. */
function whyNoneRan(results: readonly EvidenceResult[]): string | undefined {
  const reasons = results.map((result) =>
    result.ok ? undefined : whyToolDidNotRun(previewToolResult({ id: "", ...result } as ToolResult).output),
  );
  return reasons.includes(undefined) ? undefined : reasons[0];
}

/** Fence labels that mark a quotation or prose, not code. */
const PROSE_FENCE = /^(?:text|txt|plain|plaintext|markdown|md)$/iu;

/** Whether the answer shows code: a diff, or a fenced block that is not labelled as text. */
function showsCode(answer: string): boolean {
  let open: string | undefined;
  for (const line of answer.split(/[\n\r\u2028\u2029]/u)) {
    const text = line.trimStart();
    if (open === undefined && text.startsWith("diff --git ")) return true;
    const marks = /^(?:`{3,}|~{3,})/u.exec(text)?.[0];
    if (marks === undefined) continue;
    const label = text.slice(marks.length).trim().split(" ", 1)[0]!;
    if (open !== undefined) {
      if (marks.startsWith(open) && label === "") open = undefined;
      continue;
    }
    if (!PROSE_FENCE.test(label)) return true;
    open = marks;
  }
  return false;
}

/**
 * "run `npm test` with the shell tool" asks for the shell, not for a tool called "npm". Only this exact form counts: a
 * sentence that starts with the request, the command line in backticks, and the shell named right behind it. A line
 * break alone starts no sentence: "do not" can stand on the line before.
 */
const QUOTED_COMMAND_FOR_SHELL =
  /(?<=(?:^|[.!?])\s*(?:(?:please|now|then)\s+)*)run\s+`(?!fetch\b|\w*_)[^`\n]+`\s+(?:with|using|via|through)\s+(?:the|your)\s+`?shell`?\s+tool(?=\s*(?:$|[.,;:!?\n]|(?:and|then)\b))/iuy;

/** Read once, where the request stands: a search through the whole prompt takes seconds in a long run of blank lines. */
function asksShellForCommandLine(prompt: string, at: number): boolean {
  QUOTED_COMMAND_FOR_SHELL.lastIndex = at;
  return QUOTED_COMMAND_FOR_SHELL.test(prompt);
}

/** Receipts come from this turn's runtime results, never tool-shaped text in a reply. */
export function answerEvidence(prompt: string, answer: string, results: readonly EvidenceResult[], changed: readonly string[], mayHaveChanged = false): string {
  const notes: string[] = [];
  const request = /\b(?:use|run|call|invoke)\s+(?:the\s+)?`?([\w.-]+)/iu.exec(prompt);
  const named = request?.[1]?.toLowerCase();
  const mcp = /\bmcp\b/iu.test(prompt);
  const explicit = /\b(?:tools?|mcp|web_fetch|web_search|shell|browser)\b/iu.test(prompt);
  if ((request && (explicit || named?.includes("_") || named === "fetch")) || /\b(?:fetch|browse)\s+https?:/iu.test(prompt)) {
    const specific = named && !/^(?:a|an|tools?|mcp|your)$/u.test(named) ? named : undefined;
    const asked = results.filter(({ name }) => {
      const tool = name.toLowerCase();
      if (specific === "fetch") return tool === "fetch" || tool === "web_fetch" || tool === "fetch_url";
      if (specific) return tool.split(/[.:/]/u).includes(specific) || tool.endsWith("_" + specific) || tool.startsWith(specific + "_");
      if (mcp) return tool.includes("mcp");
      return explicit || /fetch|browser/iu.test(tool);
    });
    // A tool with the first word's name always wins; the shell counts only when that word names no result.
    const relevant = asked.length === 0 && request !== null && asksShellForCommandLine(prompt, request.index) ? results.filter(({ name }) => name === "shell") : asked;
    const ran = relevant.some((result) => deriveToolResultState(result) === "ok");
    const why = ran ? undefined : relevant.length === 0 ? "no tool result" : whyNoneRan(relevant);
    notes.push(ran ? "Tool ran · result received" : why !== undefined ? `Tool not run · ${why}` : "Tool ran but failed · no tool result");
  }
  // After a command nobody knows whether this code already stands in a file.
  if (showsCode(answer) && (changed.length > 0 || !mayHaveChanged)) {
    notes.push("Displayed code is a suggestion." + (changed.length ? ` Applied changes recorded in ${changed.length} file(s).` : " No applied edits recorded."));
  }
  return notes.join("\n");
}
