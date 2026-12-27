/**
 * Keeps TrajectDB trajectory recall and episode recall personal and free of internal harness check jargon.
 * Internal verification bookkeeping (such as `missing-verification-signal` or diff-budget warnings) is not a
 * durable user preference or failure lesson and must never leak into answers like "what do you remember".
 */

const INTERNAL_HARNESS_LESSON_PATTERNS: readonly RegExp[] = [
  /\bmissing-verification-signal\b/iu,
  /no passing test,\s*lint,\s*or typecheck command observed after the last edit/iu,
  /\bdiff-budget-exceeded\b/iu,
  /\bsingle-file-diff-oversized\b/iu,
  /\bunintended-lockfile-churn\b/iu,
  /\bverify\[(?:fast|strict)\]\s+(?:PASS|WARN|FAIL)\b/u,
];

/** True when a lesson string is internal verification telemetry rather than user-facing memory or a real failure lesson. */
export function isInternalVerificationLesson(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  return INTERNAL_HARNESS_LESSON_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/** Filters internal verification telemetry out of lesson lists while preserving genuine failure/actionable lessons. */
export function filterUserFacingLessons(lessons: readonly string[]): string[] {
  return lessons.filter((lesson) => !isInternalVerificationLesson(lesson));
}

/**
 * Cleans a stored task episode string for user-facing recall without altering user-saved facts:
 * strips internal harness verification notes and noisy status/tool brackets while keeping the work summary and files.
 */
export function cleanRecalledEpisodeText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("Task [")) return text;

  const segments = trimmed.split(" | ");
  const headMatch = /^Task \[([^|\]]+)(?:\|verify:([^\]]+))?\]:\s*(.*)$/u.exec(segments[0] ?? "");
  if (headMatch === null) return text;

  const status = headMatch[1]!.trim();
  const goal = headMatch[3]!.trim();
  let files: string | undefined;
  const keptLessons: string[] = [];

  for (const segment of segments.slice(1)) {
    if (segment.startsWith("files=")) {
      const value = segment.slice("files=".length).trim();
      if (value.length > 0) files = value;
    } else if (segment.startsWith("lesson:")) {
      const rawLessons = segment
        .slice("lesson:".length)
        .split(/\s*;\s*/u)
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && !isInternalVerificationLesson(part));
      keptLessons.push(...rawLessons);
    }
    // Omit internal `tools=...` lists from recalled prose summaries.
  }

  const prefix = status === "failed" || status === "interrupted" ? `Past work (${status})` : "Past work";
  const parts = [`${prefix}: ${goal}`];
  if (files !== undefined) parts.push(`files: ${files.split(",").join(", ")}`);
  if (keptLessons.length > 0) parts.push(`note: ${keptLessons.join("; ")}`);
  return parts.join(" — ");
}

/**
 * True when the user is asking an open memory overview question ("what do you remember", "what do you know about me")
 * that carries no project keywords for BM25 matching, so TrajectDB should surface recent workspace work directly.
 */
const MEMORY_OVERVIEW_RE =
  /^(?:hey\s+|hi\s+|omega\s+)?(?:so\s+)?(?:what\s+do\s+you\s+remember|what\s+can\s+you\s+remember|what\s+do\s+you\s+know\s+about\s+me|what\s+have\s+we\s+(?:worked\s+on|done|built)|what\s+did\s+we\s+(?:work\s+on|do|build)|tell\s+me\s+what\s+you\s+remember|list\s+what\s+you\s+remember)(?:\b[^a-z0-9]*.*)?$/iu;

export function isMemoryOverviewQuestion(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length < 10 || trimmed.length > 120) return false;
  return MEMORY_OVERVIEW_RE.test(trimmed);
}
