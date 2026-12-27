import { regExpReplace } from "../own-fields.js";

/**
 * Keeps TrajectDB trajectory recall and episode recall personal, safe at prompt boundaries, and free
 * of internal harness check jargon. Internal verification bookkeeping (such as `missing-verification-signal`
 * or diff-budget warnings) is not a durable user preference or failure lesson and must never leak into
 * answers like "what do you remember".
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
 * Escapes tag delimiters (`<`, `>`) and strips ASCII C0/C1 control and Unicode bidi/format characters
 * so recalled text can never close wrapper tags (such as `</prior_trajectories>`) or inject control
 * sequences into model prompts.
 */
export function sanitizeRecallText(text: string): string {
  const withoutBreaks = regExpReplace(text, /[\r\n\t]+/gu, " ");
  const withoutControls = regExpReplace(
    withoutBreaks,
    /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    "",
  );
  const escaped = withoutControls.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return regExpReplace(escaped, /\s+/gu, " ").trim();
}

/**
 * Cleans a stored task episode string for user-facing recall without altering user-saved facts:
 * strips internal harness verification notes and noisy status/tool brackets while keeping the work
 * summary (including any literal `|` shell pipes inside the goal), changed files, and real lessons.
 */
export function cleanRecalledEpisodeText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("Task [")) return text;

  // Split only at structured episode field separators so literal pipes in goals (e.g. `ls | wc -l`) stay intact.
  const segments = trimmed.split(/ \| (?=(?:files=|tools=|lesson: ))/u);
  const headMatch = /^Task \[([^|\]]+)(?:\|verify:([^\]]+))?\]:\s*(.*)$/u.exec(segments[0] ?? "");
  if (headMatch === null) return text;

  const status = sanitizeRecallText(headMatch[1]!).toLowerCase();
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
    // Omit internal `tools=...` lists and status/verify tags from recalled prose summaries.
  }

  const statusTag = status !== "" && status !== "completed" ? ` (${status})` : "";
  const parts = [`Past work${statusTag}: ${goal}`];
  if (files !== undefined) parts.push(`files: ${files.split(",").join(", ")}`);
  if (keptLessons.length > 0) parts.push(`note: ${keptLessons.join("; ")}`);
  return parts.join(" — ");
}

/**
 * True ONLY when the user asks a bare memory overview question ("what do you remember",
 * "tell me what you remember", "list what you remember", "what do you know about me",
 * "what have we worked on?") with no specific topic/file words that should instead run
 * through BM25 search.
 */
const MEMORY_OVERVIEW_RE =
  /^(?:(?:hey|hi|hello|omega)[,\s]+)*(?:so[,\s]+)?(?:(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:tell\s+me\s+|list\s+|show\s+me\s+)?)?(?:what\s+(?:(?:do\s+you|can\s+you|you)\s+remember|(?:do\s+you|you)\s+know\s+about\s+me|(?:have\s+we|we\s+have|we've)\s+(?:worked\s+on|done|built)(?:\s+(?:so\s+far|together|here|recently))?|(?:did\s+we\s+(?:work\s+on|do|build)|we\s+(?:worked\s+on|did|built))(?:\s+(?:so\s+far|together|here|recently))?))(?:\s+(?:about\s+me|from\s+(?:before|earlier)|so\s+far|here))?[\s?!.]*$/iu;

export function isMemoryOverviewQuestion(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (trimmed.length < 10 || trimmed.length > 120) return false;
  return MEMORY_OVERVIEW_RE.test(trimmed);
}
