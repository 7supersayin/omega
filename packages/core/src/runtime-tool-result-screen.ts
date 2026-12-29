import { redactFindings, scanSecretsAndPii } from "@omega/memory"; import { SECRET_AND_PII_DETECTORS, type GuardFinding } from "@omega/memory/guards"; import { runAtOnce, type Steps } from "./run-in-steps.js";
import { builtInToolCallName } from "./built-in-tool-identity.js";
import { ownField, regExpExec, regExpReplace, regExpTester, regExpTest } from "./own-fields.js"; import { WRITTEN_SIGN } from "./secret-key-starts.js";
import { isSensitiveSecretFieldName, redactSecretsInJsonValue, redactSecretValuesInText, secretValueShape } from "./secret-redaction.js"; import { markerDetectors, mergedRegionDetectors, type LeafCounter } from "./runtime-tool-result-screen-markers.js";
import { refusalForModel } from "./sandbox-refusal.js"; import { KEY_STARTS, NAMED_KEYS } from "./secret-key-starts.js"; import { recordRaisedErrorMessage, toolResultFailure, toolResultModelError } from "./tool-result-failure.js"; import { jsonProjection } from "./tool-result-json.js"; import type { JsonObject, JsonValue, ToolCall, ToolDefinition, ToolResult, TraceSink } from "./types.js"; import { traceEvent } from "./tracing.js";
import { injectionPathLabels } from "./run-injection-taint.js"; import { isUntrustedResultScreenOptedOut, notePreRedactedStrings, preRedactedStrings, screenUntrustedToolResult, untrustedResultSource, type UntrustedContentEnvelope } from "./untrusted-tool-result-screen.js";
/**
 * What the runtime does with a tool's result on its way to the model and the trace: the tool's own
 * projection (failing closed when it throws), the untrusted-result screen (on by default), the secret screen (on by
 * default), and the bounded, redacted error text a failed call leaves on its `tool.finished` trace event.
 */

/** The longest tool error text a `tool.finished` trace event keeps. Longer text is cut and marked. */
export const TOOL_ERROR_TRACE_MAX_CHARS = 2_000;

/** The longest projection error message the stub sent to the model keeps. */
const PROJECTION_ERROR_MAX_CHARS = 500;

const SECRET_DETECTORS = SECRET_AND_PII_DETECTORS.filter((detector) => detector.class === "secret");
/**
 * What `scanSecretsAndPii` finds of the class `secret`, in the same order, without its search for personal data: that one
 * lists every word of the text first, which took 2 GB for a command output of 32 MB.
 */
function* secretsIn(text: string): Steps<GuardFinding[]> {
  const found = SECRET_DETECTORS.map((): GuardFinding[] => []);
  const parts = yield* partsToScan(text);
  const needAll = parts.length === 1 ? new Set<string>() : yield* detectorsThatNeedAll(text);
  let isBehindSign = false;
  for (const { start, end } of parts) {
    const part = parts.length === 1 ? text : text.slice(start, end);
    for (const [at, detector] of SECRET_DETECTORS.entries()) {
      if (needAll.has(detector.id)) continue;
      // This one gives its name to every key behind such a sign, however far in front of it the sign stands.
      const sign = isBehindSign && detector.id === KNOWN_KEY ? A_SIGN : "";
      for (const finding of detector.scan(sign + part)) found[at]!.push(start === 0 ? finding : movedBy(finding, start - sign.length));
      yield;
    }
    isBehindSign ||= parts.length > 1 && hasSign(part);
  }
  for (const [at, detector] of SECRET_DETECTORS.entries()) {
    if (!needAll.has(detector.id)) continue;
    for (const finding of detector.scan(text)) found[at]!.push(finding);
    yield;
  }
  return found.flat();
}

const movedBy = (finding: GuardFinding, by: number): GuardFinding =>
  finding.span === undefined ? finding : { ...finding, span: { start: finding.span.start + by, end: finding.span.end + by } };

/** One detector reads so much in about 15 ms. */
const PART = 1_000_000;
/** Beside a cut whole lines are looked at, at least so many characters: no name in front of a value is as long. */
const BESIDE_CUT = 4_000;
/** Line ends that are tried before a part becomes longer. */
const PLACES_TRIED = 8;
/** A text with a line of twice that length is read in one go: a word of many megabytes has rules of its own (secret-scan.ts, ENDLESS_WORD). */
const LONG_LINE = 50_000;
const isBlank = regExpTester(/\s/);
const KNOWN_KEY = "secret.known-key";
/** A line break as text writes it, in front of what begins like a key and is none: that is a sign of {@link WRITTEN_SIGN}. */
const A_SIGN = `\\nAKIA${"0".repeat(12)};\n`;
const hasSign = regExpTester(new RegExp(WRITTEN_SIGN.source));
/** How a JWT begins, with whatever may stand in between that is not read: blanks, ends of lines, signs that nobody sees. */
const mayHoldToken = regExpTester(/e[^A-Za-z0-9_.-]*y[^A-Za-z0-9_.-]*J/);

/**
 * The detectors that must read the text in one go. A private key can be of any length, and an AWS key counts wherever it stands
 * behind a key id. A JWT goes on over the ends of lines as far as the lines hold nothing but letters.
 */
function* detectorsThatNeedAll(text: string): Steps<ReadonlySet<string>> {
  yield;
  const tokens = mayHoldToken(text) ? ["secret.jwt", KNOWN_KEY] : [];
  yield;
  return new Set(["secret.pem-private-key", "secret.aws-secret-access-key", ...tokens]);
}

/**
 * `text` in parts that can be scanned one by one. They meet at ends of lines, where nothing that a detector finds goes from one
 * part into the next: only a name and its value can stand on two lines, with blanks between them.
 */
function* partsToScan(text: string): Steps<{ readonly start: number; readonly end: number }[]> {
  const whole = { start: 0, end: text.length };
  if (text.length < 2 * PART || hasLongLine(text)) return [whole];
  const parts: { start: number; end: number }[] = [];
  let start = 0;
  let from = PART;
  while (text.length - from > PART / 2) {
    let place: number | undefined;
    let at = from;
    for (let tried = 0; tried < PLACES_TRIED && place === undefined && at !== 0; tried += 1) {
      at = text.indexOf("\n", at) + 1;
      if (at !== 0 && canPartAt(text, at)) place = at;
      yield;
    }
    if (at === 0) break;
    if (place !== undefined) {
      parts.push({ start, end: place });
      start = place;
    }
    from = place === undefined ? at + PART / 4 : place + PART;
  }
  return [...parts, { start, end: text.length }];
}

/** Every line of twice that length covers one of the places that are looked at. */
function hasLongLine(text: string): boolean {
  for (let at = 0; at + LONG_LINE < text.length; at += LONG_LINE) {
    const end = text.indexOf("\n", at);
    if (end === -1 || end - at > LONG_LINE) return true;
  }
  return false;
}

/** Whether both sides of the line end in front of `at` are found alone as they are together. */
function canPartAt(text: string, at: number): boolean {
  const last = text[at - 2] === "\r" ? at - 3 : at - 2;
  if (last < 0 || at >= text.length || isBlank(text[last]!) || isBlank(text[at]!)) return false;
  const start = text.lastIndexOf("\n", at - BESIDE_CUT) + 1;
  const end = text.indexOf("\n", at + BESIDE_CUT);
  const [before, behind] = [text.slice(start, at), text.slice(at, end === -1 ? text.length : end)];
  return maskedForParting(before + behind) === maskedForParting(before) + maskedForParting(behind);
}

const maskedForParting = (text: string): string =>
  redactFindings(text, SECRET_DETECTORS.flatMap((detector) => [...detector.scan(text)]));

/** Replaces every secret-shaped span (API keys, tokens, private keys, credentials in URLs) in `text`. */
export function redactSecretSpans(text: string): string {
  const findings = runAtOnce(secretsIn(text));
  return findings.length === 0 ? text : redactFindings(text, findings);
}

/**
 * {@link redactSecretSpans}, keeping every line break: a secret that spans lines (a private key) becomes one
 * `[REDACTED:<detector>]` per line, so a line number into the text names the same line after redaction.
 */
export function redactSecretSpansKeepingLines(text: string): string {
  return runAtOnce(redactingKeepingLines(text));
}

/** {@link redactSecretSpansKeepingLines} for {@link runInSteps}: it reads the whole text once for each kind of secret. */
export function* redactingKeepingLines(text: string): Steps<string> {
  const findings = yield* secretsIn(text);
  const perLine = findings.flatMap((finding) =>
    finding.span === undefined ? [] : spanLines(text, finding.span).map((span) => ({ ...finding, span }))
  );
  return perLine.length === 0 ? text : redactFindings(text, perLine);
}

/** Longer than a private key, the longest secret there is. */
const SECRET_REACH = 8_192;
/** The name in front of a value, with the `=` or `:` and a quote; of a sign-in header its name and the scheme. */
const NAME_BEFORE = /(?:authorization(?:\\?["'])?\s{0,8}[:=]\s{0,8}(?:\\?["'`])?[a-z]{1,16}[ \t]{1,8}|[A-Za-z0-9_.-]{1,128}(?:\\?["'])?\s{0,16}[:=]?\s{0,16}(?:\\?["'])?)$/i;

/**
 * The secret that a cut of `text` at `at` would divide, as the screen finds it, with the name in front of it: half of a key,
 * or a value without its name, no longer looks like a secret and would be shown. A tool cuts in front of it or behind it
 * instead.
 */
export function secretAround(text: string, at: number): { readonly start: number; readonly end: number } | undefined {
  const from = Math.max(0, at - SECRET_REACH);
  const divided = scanSecretsAndPii(text.slice(from, at + SECRET_REACH)).flatMap(({ class: kind, span }) => {
    if (kind !== "secret" || span === undefined || from + span.end <= at) return [];
    const name = regExpExec(NAME_BEFORE, text.slice(Math.max(0, from + span.start - 170), from + span.start))?.[0] ?? "";
    return from + span.start - name.length < at ? [{ start: span.start - name.length, end: span.end }] : [];
  });
  return divided.length === 0
    ? undefined
    : { start: from + Math.min(...divided.map((span) => span.start)), end: from + Math.max(...divided.map((span) => span.end)) };
}

const HALF = [...KEY_STARTS, ...NAMED_KEYS].map(({ start }) => start).concat("eyJ");
const oneOf = (starts: readonly string[]): string => starts.map((start) => start.replaceAll(".", "\\.")).join("|");
/** What a key can go on with. */
const KEY_SIGNS = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_+/.=~-");
const isLong = (start: string): boolean => start.length > 3 || start === "eyJ";
const LONG_BEGINNING = new RegExp(`(?:${oneOf(HALF.filter(isLong))})[\\w+/.=~-]{6,}$`);
/**
 * A beginning such as `pat` or `sk-` stands in words too: there what follows has a digit, or a capital behind a small letter. And a
 * sign-in in an address. None of them is longer than {@link SHORT_KEYS}.
 */
const SHORT_BEGINNING = new RegExp(
  `(?:(?:\\b|(?<=\\\\[nrt]))(?:${oneOf(HALF.filter((start) => !isLong(start)))})(?=[\\w.-]*(?:[0-9]|[a-z][A-Z]))[\\w.-]{6,}|` +
    `://[^\\s/:@]*:(?![0-9]{1,5}(?:\\W|$))[^\\s/@]+@?)$`,
);
const SHORT_KEYS = 300;
/** `line` without the first part of a key at its end. It reads the line once, however long a search lets it be. */
function withoutHalfKey(line: string): string {
  let run = line.length;
  while (run > 0 && KEY_SIGNS.has(line[run - 1] as string)) run -= 1;
  const long = regExpExec(LONG_BEGINNING, line.slice(run));
  if (long !== null) return line.slice(0, run + long.index);
  const near = Math.max(0, line.length - SHORT_KEYS);
  const short = regExpExec(SHORT_BEGINNING, line.slice(near));
  return short === null ? line : line.slice(0, near + short.index);
}
/** What ripgrep writes where it has cut a long line. */
const CUT_BY_SEARCH = / \[\.\.\. (?:omitted end of long line|[0-9]+ more match(?:es)?)\]$/;

/**
 * The lines that a search printed. ripgrep cuts a long one itself, wherever that is, and what stood behind the cut is lost: so what
 * begins as a key does and goes on up to the cut is left away.
 */
export function withoutKeysCutBySearch(printed: string): string {
  if (!printed.includes(" [... ")) return printed;
  return printed.split("\n").map((line) => {
    const cut = regExpExec(CUT_BY_SEARCH, line);
    return cut === null ? line : withoutHalfKey(line.slice(0, cut.index)) + cut[0];
  }).join("\n");
}

/** The parts of `span` between line breaks, each non-empty. */
function spanLines(text: string, span: { readonly start: number; readonly end: number }): { start: number; end: number }[] {
  const parts: { start: number; end: number }[] = [];
  let start = span.start;
  for (let newline = text.indexOf("\n", start); newline !== -1 && newline < span.end; newline = text.indexOf("\n", start)) {
    if (newline > start) parts.push({ start, end: newline });
    start = newline + 1;
  }
  if (span.end > start) parts.push({ start, end: span.end });
  return parts;
}

function bound(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [${text.length - max} more characters]`;
}

/**
 * The error text a failed tool call records on `tool.finished`: secret spans redacted, then cut to
 * {@link TOOL_ERROR_TRACE_MAX_CHARS}. Undefined when the call has no error text.
 */
export function toolErrorForTrace(error: string | undefined): string | undefined {
  if (error === undefined || error.length === 0) {
    return undefined;
  }
  return bound(redactSecretSpans(error), TOOL_ERROR_TRACE_MAX_CHARS);
}

/** The model-bound value of a tool result, and the projection's error when it threw. */
export interface ToolResultProjection {
  readonly value: JsonValue;
  /** The projection's error message, redacted and bounded, when `projectResultForModel` threw. */ readonly projectionError?: string;
  /** What the untrusted-result screen found (`untrusted-tool-result-screen.ts`), when it screened the value and found anything. */ readonly untrustedContent?: UntrustedContentEnvelope;
}

/**
 * Applies the tool's `projectResultForModel`. A projection that throws fails closed: the model gets
 * `{ projectionFailed: true, error }` instead of the full result, because a projection often exists
 * to keep data away from the model. The `ToolResult` itself always keeps the full output. The projected value of every
 * non-opted-out tool, including a projection-failure stub, is screened for prompt injection ({@link screenUntrustedToolResult});
 * recognised web and MCP tools retain their source, while other tools use `undetermined`.
 */
/** Compact plain-text shell projection used only when `rawStringToolResults` is enabled (e.g. chat). */
function formatShellResultForModel(output: JsonValue): JsonValue {
  if (typeof output !== "object" || output === null || Array.isArray(output)) return output;
  const record = output as Record<string, JsonValue>;
  const exitCode = ownField(record, "exitCode");
  if (typeof exitCode !== "number") return output;
  const header = ownField(record, "timedOut") === true ? `exitCode=${exitCode} timedOut=true` : `exitCode=${exitCode}`;
  const parts: string[] = [header];
  const stdout = ownField(record, "stdout");
  const stderr = ownField(record, "stderr");
  const timeoutHint = ownField(record, "timeoutHint");
  const networkIsolation = ownField(record, "networkIsolation");
  if (typeof stdout === "string" && stdout.length > 0) parts.push(stdout);
  if (typeof stderr === "string" && stderr.length > 0) parts.push(`[stderr]\n${stderr}`);
  if (typeof timeoutHint === "string" && timeoutHint.length > 0) parts.push(`[timeout]\n${timeoutHint}`);
  if (typeof networkIsolation === "string" && networkIsolation.length > 0) parts.push(`[network]\n${networkIsolation}`);
  const scratch = ownField(record, "scratchWriteRefused");
  const scratchMessage = typeof scratch === "object" && scratch !== null && !Array.isArray(scratch) ? ownField(scratch, "message") : undefined;
  const isElsewhere = scratchMessage !== undefined && ownField(scratch as object, "status") === "write-refused";
  if (typeof scratchMessage === "string") parts.push(`[${isElsewhere ? "" : "scratch "}write refused]\n${scratchMessage}`);
  const temporary = ownField(record, "temporaryFiles");
  const temporaryMessage = typeof temporary === "object" && temporary !== null && !Array.isArray(temporary) ? ownField(temporary, "message") : undefined;
  if (typeof temporaryMessage === "string") parts.push(`[temporary files]\n${temporaryMessage}`);
  const broken = ownField(record, "brokenDocument");
  const brokenMessage = typeof broken === "object" && broken !== null && !Array.isArray(broken) ? ownField(broken, "message") : undefined;
  if (typeof brokenMessage === "string") parts.push(`[broken document]\n${brokenMessage}`);
  return parts.join("\n");
}

export function projectToolResultForModel(
  tool: ToolDefinition | undefined,
  output: JsonValue,
  /** `screenUntrusted: false` skips the untrusted-result screen; `rawStringToolResults: true` projects built-in `shell` results to plain text. */
  options?: { readonly screenUntrusted?: boolean; readonly rawStringToolResults?: boolean }
): ToolResultProjection {
  // The tool's own projection first; the untrusted-result screen then reads what it returns, outside the try, so a cycle in a result without a projection is not a projection failure.
  let value = output;
  if (tool?.projectResultForModel !== undefined) try {
    value = jsonProjection(tool.projectResultForModel(output));
  } catch (error) {
    const message = bound(redactSecretSpans(error instanceof Error ? error.message : String(error)), PROJECTION_ERROR_MAX_CHARS);
    const withheld: JsonValue = {
      projectionFailed: true,
      error: `The tool's result projection failed, so the result is withheld: ${message}`
    };
    const screened = options?.screenUntrusted === false ? { value: withheld } : screenUntrustedProjection(tool, withheld);
    return { ...screened, projectionError: message };
  }
  if (
    options?.rawStringToolResults === true &&
    tool !== undefined &&
    builtInToolCallName({ toolName: tool.name, annotations: ownField(tool, "annotations") }) === "shell"
  ) {
    value = formatShellResultForModel(value);
  }
  return options?.screenUntrusted === false ? { value } : screenUntrustedProjection(tool, value);
}

/** The outcome of screening one model-bound tool result for secrets. */
export interface ToolResultSecretScreen {
  readonly value: JsonValue;
  /** How many values were replaced: fields with a secret-like name plus secret-shaped spans in strings. */
  readonly redactions: number; /** One per `[REDACTED:<detector>]` marker the span pass wrote (spans that overlap or touch merge into one), plus the markers in a string the untrusted-result screen redacted first: two tokens in one string count 2 here and 1 in `redactions`. */ readonly spans: number; /** The ids those markers carry (such as `secret.github-token`), each once, in the order first found. */ readonly detectors: readonly string[]; /** How many scalars were replaced by field name. */ readonly fields: number;
}

/**
 * The span pass over every string leaf. `counter.count` gains one per leaf it changes, and one per leaf the injection
 * screen redacted while neutralising (`preRedacted`: each string with how many leaves of it are left to count), so a
 * secret a marker took counts as the unscreened pass counts it, and a leaf counts once.
 */
function redactStringLeaves(value: JsonValue, counter: LeafCounter): JsonValue {
  if (typeof value === "string") {
    const findings = scanSecretsAndPii(value).filter((finding) => finding.class === "secret"); const redacted = findings.length === 0 ? value : redactFindings(value, findings);
    const pending = counter.preRedacted?.get(value) ?? 0;
    if (pending > 0) {
      counter.preRedacted!.set(value, pending - 1);
      counter.count += 1; counter.detectors.push(...markerDetectors(value)); // the injection screen's markers: each one is a span it replaced
    } else if (redacted !== value) {
      counter.count += 1;
    }
    if (redacted !== value) counter.detectors.push(...mergedRegionDetectors(findings)); return redacted;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactStringLeaves(item, counter));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactStringLeaves(item as JsonValue, counter)]));
  }
  return value;
}

function countChangedLeaves(raw: JsonValue, after: JsonValue): number { const before = jsonView(raw) as JsonValue; // compare what the screen read, so a field toJSON drops is not walked
  if (before === after) {
    return 0;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    return before.reduce<number>((sum, item, index) => sum + countChangedLeaves(item, after[index] as JsonValue), 0);
  }
  if (before !== null && after !== null && typeof before === "object" && typeof after === "object" && !Array.isArray(before) && !Array.isArray(after)) {
    return Object.keys(before).reduce(
      (sum, key) => sum + countChangedLeaves(before[key] as JsonValue, (after as Record<string, JsonValue>)[key] as JsonValue),
      0
    );
  }
  return JSON.stringify(before) === JSON.stringify(after) ? 0 : 1;
}

/**
 * Screens a model-bound tool result for secrets (the runtime option `redactToolResultSecrets`): a
 * scalar under a secret-like field name (`apiKey`, `password`, `token`, ...) becomes `[redacted]`,
 * and a secret-shaped span inside any string (an `sk-...` key, an AWS key id, a JWT, a private key,
 * a password in a URL) becomes `[REDACTED:<detector>]`. A string the untrusted-result screen redacted while
 * neutralising it (`preRedactedStrings` in `untrusted-tool-result-screen.ts`) counts as one redaction.
 */
export function screenToolResultSecrets(value: JsonValue): ToolResultSecretScreen {
  assertAcyclic(value);
  // Field names first (`scanValues: false`, so this pass leaves spans alone); the span pass below then
  // names the detector of each secret-shaped span it replaces.
  const byName = redactSecretsInJsonValue(value, { scanValues: false });
  const byNameCount = countChangedLeaves(value, byName);
  const preRedacted = preRedactedStrings(value);
  const counter: LeafCounter = preRedacted === undefined ? { count: 0, detectors: [] } : { count: 0, detectors: [], preRedacted: new Map(preRedacted) };
  const screened = redactStringLeaves(byName, counter);
  return { value: screened, redactions: byNameCount + counter.count, spans: counter.detectors.length, detectors: [...new Set(counter.detectors)], fields: byNameCount };
}

/**
 * the note the model reads with a tool result the screen masked, such as `[Omega masked 1 secret
 * (github-token) in this result before you saw it; its value was not available to you.]`. Counts and detector ids
 * only, as the chat's notice line (`formatToolSecretNotice` in the CLI) counts them; `undefined` when nothing was
 * masked. Without it the model read only `[REDACTED:<detector>]` and could describe the value as one it saw and left out.
 */
export function maskedSecretModelNote(screen: Pick<ToolResultSecretScreen, "redactions" | "spans" | "detectors" | "fields">): string | undefined {
  const fields = screen.fields;
  const secrets = screen.spans > 0 ? screen.spans : Math.max(0, screen.redactions - fields);
  if (secrets === 0 && fields === 0) return undefined;
  const counted = [
    ...(secrets > 0 ? [`${secrets} ${secrets === 1 ? "secret" : "secrets"}`] : []),
    ...(fields > 0 ? [`${fields} ${fields === 1 ? "secret-named field" : "secret-named fields"}`] : [])
  ].join(" and ");
  const labels = [...new Set(screen.detectors.map((id) => regExpReplace(regExpReplace(id, /^secret\./, ""), /[^A-Za-z0-9._-]/g, "")))].filter((label) => label.length > 0);
  const values = secrets + fields === 1 ? "its value was" : "their values were";
  return `[Omega masked ${counted}${labels.length > 0 ? ` (${labels.join(", ")})` : ""} in this result before you saw it; ${values} not available to you.]`;
}

/**
 * `screened` with `note` on its own line before the first string the screen changed (compared with `raw`, read as the
 * screen read it), so the note sits with the masked content; a string the untrusted-result screen masked first is
 * found by its `[REDACTED:` marker. A string result carries it at the start. `screened` as it is when no string matches.
 */
export function withMaskedSecretNote(raw: JsonValue, screened: JsonValue, note: string): JsonValue {
  const changed = (before: unknown, after: string) => jsonView(before) !== after;
  const marked = (_before: unknown, after: string) => after.includes("[REDACTED:");
  const first = placeNote(raw, screened, note, changed);
  return first.placed ? first.value : placeNote(raw, screened, note, marked).value;
}

/** {@link withMaskedSecretNote}'s walk: `note` before the first string leaf `matches` picks. */
function placeNote(raw: JsonValue, screened: JsonValue, note: string, matches: (before: unknown, after: string) => boolean): { readonly value: JsonValue; readonly placed: boolean } {
  let placed = false;
  const walk = (before: unknown, after: JsonValue): JsonValue => {
    if (placed) return after;
    if (typeof after === "string") {
      if (!matches(before, after)) return after;
      placed = true;
      return `${note}\n${after}`;
    }
    const view = jsonView(before);
    if (Array.isArray(after)) {
      const items = Array.isArray(view) ? view : [];
      return after.map((item, index) => walk(items[index], item));
    }
    if (after !== null && typeof after === "object") {
      const fields = view !== null && typeof view === "object" && !Array.isArray(view) ? view as Record<string, unknown> : {};
      return Object.fromEntries(Object.entries(after).map(([key, item]) => [key, walk(Object.hasOwn(fields, key) ? fields[key] : undefined, item as JsonValue)]));
    }
    return after;
  };
  const value = walk(raw, screened);
  return { value, placed };
}

/** Per tool call, the masked-secret note for its tool message, with the value the screen read and the value it returned. */
export type MaskedSecretNotes = WeakMap<ToolCall, { readonly raw: JsonValue; readonly screened: JsonValue; readonly note: string }>;

/** Keeps {@link maskedSecretModelNote} for `call` when `screen` masked anything in `raw`, else drops any kept for it. */
export function noteMaskedSecrets(notes: MaskedSecretNotes, call: ToolCall, raw: JsonValue, screen: ToolResultSecretScreen): void {
  const note = screen.redactions > 0 ? maskedSecretModelNote(screen) : undefined;
  if (note === undefined) notes.delete(call);
  else notes.set(call, { raw, screened: screen.value, note });
}

/**
 * The tool message's value for `call`: `payload` with the kept note by the masked content when `payload` is the value
 * the screen returned (a guardrail that withheld or changed it drops the note). Read once per call. Only the tool
 * message carries the note; `RunOutput`, finalizers and verifier evidence read the value without it.
 */
export function toolMessageWithMaskedSecretNote(notes: MaskedSecretNotes, call: ToolCall, payload: JsonValue): JsonValue {
  const entry = notes.get(call);
  notes.delete(call);
  if (entry === undefined || (payload !== entry.screened && JSON.stringify(payload) !== JSON.stringify(entry.screened))) return payload;
  return withMaskedSecretNote(entry.raw, payload, entry.note);
}

/** The deepest nesting {@link assertAcyclic} follows; a deeper result is refused before the recursive screen walks it. */
const SCREEN_MAX_DEPTH = 10_000;

/**
 * The value as `JSON.stringify` and the screen (`toJsonRepresentation` in `secret-redaction.ts`) read it: its
 * `toJSON()` output when it has one, so a back-reference that `toJSON` drops is not walked.
 */
function jsonView(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const candidate = value as { toJSON?: unknown };
  return typeof candidate.toJSON === "function" ? (candidate.toJSON as () => unknown).call(value) : value;
}

type AcyclicStep =
  | { readonly node: object; readonly leaving: false }
  | { readonly node: object; readonly view: object; readonly leaving: true };

/**
 * A circular result cannot reach the model: refuse it as serializing it would ("circular structure"), before the
 * recursive screen walks it. The walk reads each node through `toJSON` as the screen does, holds both the node and
 * its `toJSON` output on the path, skips a shared node it has finished, and stops at {@link SCREEN_MAX_DEPTH}, so a
 * `toJSON` that mints new objects without end is refused too. Iterative, so a cycle does not overflow the stack.
 */
function assertAcyclic(value: JsonValue): void {
  if (value === null || typeof value !== "object") return;
  const onPath = new Set<object>();
  const finished = new Set<object>();
  let depth = 0;
  const stack: AcyclicStep[] = [{ node: value, leaving: false }];
  while (stack.length > 0) {
    const step = stack.pop()!;
    if (step.leaving) {
      onPath.delete(step.node); onPath.delete(step.view);
      finished.add(step.node); finished.add(step.view);
      depth -= 1;
      continue;
    }
    const { node } = step;
    if (onPath.has(node)) throw new TypeError("Tool result has a circular structure and cannot be sent to the model");
    if (finished.has(node)) continue;
    const view = jsonView(node);
    if (view === null || typeof view !== "object") { finished.add(node); continue; }
    if (onPath.has(view)) throw new TypeError("Tool result has a circular structure and cannot be sent to the model");
    if (finished.has(view)) { finished.add(node); continue; }
    depth += 1;
    if (depth > SCREEN_MAX_DEPTH) {
      throw new TypeError(`Tool result is nested deeper than ${SCREEN_MAX_DEPTH} levels and cannot be sent to the model`);
    }
    onPath.add(node); onPath.add(view);
    stack.push({ node, view, leaving: true });
    for (const child of Object.values(view) as unknown[]) {
      if (child !== null && typeof child === "object") stack.push({ node: child, leaving: false });
    }
  }
}

/**
 * Resolves the runtime option `redactToolResultSecrets` (or `name`, such as `screenUntrustedToolResults`), given as the caller's own field (read with `ownField`, so a
 * value only `Object.prototype` holds counts as absent): absent or `undefined` screens tool results, `false` turns
 * the screen off, and any value that is not a boolean is refused with a `TypeError`.
 */
export function toolResultScreenOption(value: unknown, name = "redactToolResultSecrets"): boolean {
  if (value !== undefined && typeof value !== "boolean") {
    throw new TypeError(`${name} must be a boolean, got ${value === null ? "null" : typeof value}.`);
  }
  return value !== false;
}

/**
 * The untrusted-result screen over a projected value: run for every non-opted-out tool, using recognised web/MCP
 * provenance or `undetermined` when provenance is absent. A circular value throws the screen's `TypeError`, which is not
 * a projection failure. When a file tool of Omega read the flagged text, the envelope names the files (`paths`), so the
 * approval question of a later call can name them.
 */
function screenUntrustedProjection(tool: ToolDefinition | undefined, value: JsonValue): ToolResultProjection {
  if (tool !== undefined && isUntrustedResultScreenOptedOut(tool)) return { value };
  const source = untrustedResultSource(tool) ?? "undetermined";
  const screened = screenUntrustedToolResult(source, value);
  if (screened.untrustedContent === undefined) return { value: screened.value };
  const paths = screened.untrustedContent.taint ? flaggedFiles(tool, screened.value) : [];
  if (paths.length === 0) return { value: screened.value, untrustedContent: screened.untrustedContent };
  // A flagged value is an object that carries its envelope: the copy holds the envelope with the files in its place.
  const untrustedContent: UntrustedContentEnvelope = Object.freeze({ ...screened.untrustedContent, paths: Object.freeze(paths) });
  const named = { ...(screened.value as { readonly [key: string]: JsonValue }), untrustedContent: untrustedContent as unknown as JsonValue };
  const preRedacted = preRedactedStrings(screened.value);
  if (preRedacted !== undefined) notePreRedactedStrings(named, preRedacted);
  return { value: named, untrustedContent };
}

/** The start of every text the untrusted-result screen puts in place of what it took out. */
const SCREEN_MARKER = /\[untrusted-(?:instruction removed|content withheld):/u;

/**
 * The files whose text the screen neutralised in a result of one of Omega's own file tools; none for every other tool.
 * The names are read from the screened result: a file's name can hold an instruction too, and what was taken out stays out.
 */
function flaggedFiles(tool: ToolDefinition | undefined, screened: JsonValue): string[] {
  let name: string | undefined;
  try {
    name = tool === undefined ? undefined : builtInToolCallName({ toolName: tool.name, annotations: ownField(tool, "annotations") });
  } catch {
    return []; // annotations that cannot be read name no file; the result is flagged all the same
  }
  const field = (holder: unknown, key: string): unknown => typeof holder === "object" && holder !== null ? ownField(holder, key) : undefined;
  if (name === "file_read") return injectionPathLabels([field(screened, "path")]);
  if (name !== "file_search" && name !== "grep") return [];
  const matches = field(screened, "matches");
  if (Array.isArray(matches)) {
    return injectionPathLabels(matches.filter((match) => regExpTest(SCREEN_MARKER, JSON.stringify(match) ?? "")).map((match) => field(match, "path")));
  }
  // grep prints `file:line:text`, and `line:text` when it searched one file. The screen leaves the start of a changed line.
  if (typeof matches !== "string") return [];
  return injectionPathLabels(matches.split("\n").filter((line) => regExpTest(SCREEN_MARKER, line)).map((line) =>
    regExpTest(/^\d+:/u, line) ? field(field(screened, "evidence"), "path") : regExpExec(/^(.+?):\d+:/u, line)?.[1]));
}

/** What {@link screenToolErrorAtSource} left on one error: the screened message, the envelope, the redacted strings. */
interface SourceScreenedError {
  readonly text: string;
  /** What the screen found; `null` when it found nothing. */
  readonly envelope: UntrustedContentEnvelope | null;
  /** The strings whose secrets the screen redacted while neutralising ({@link preRedactedStrings}). */
  readonly preRedacted?: ReadonlyMap<string, number>;
}

/**
 * Errors whose message a screened tool's own code screened before it threw ({@link screenToolErrorAtSource}), so
 * {@link projectToolErrorForModel} reads the text once.
 */
const SOURCE_SCREENED_ERRORS = new WeakMap<object, SourceScreenedError>();

/**
 * Screens the message of an error a source-aware adapter is about to throw with the untrusted-result screen. The MCP
 * adapter calls it on the text of an `isError` result and `fetch_url` on a refusal, whose text a server chose (a redirect
 * target). Returns `error` itself: its `message` replaced by the screened text when the screen neutralised anything,
 * its other fields as they were. The error is then remembered as screened, so the runtime's failure path does not screen
 * its text a second time. Ordinary tool errors are screened by {@link projectToolErrorForModel}; an opted-out tool gets
 * `error` back as it was.
 */
export function screenToolErrorAtSource<E extends Error>(tool: ToolDefinition | undefined, error: E): E {
  if (tool === undefined || isUntrustedResultScreenOptedOut(tool)) return error;
  const source = untrustedResultSource(tool);
  if (source === undefined) return error;
  const screened = screenUntrustedToolResult(source, error.message);
  const envelope = screened.untrustedContent;
  let text = error.message;
  if (envelope !== undefined && envelope.neutralised > 0) {
    text = (screened.value as { readonly result: string }).result;
    const raised = error.message;
    Object.defineProperty(error, "message", { value: text, writable: true, configurable: true, enumerable: false });
    recordRaisedErrorMessage(error, raised); // the run's toolResults keep the raised text; the model reads `text`
  }
  const preRedacted = preRedactedStrings(screened.value);
  SOURCE_SCREENED_ERRORS.set(error, { text, envelope: envelope ?? null, ...(preRedacted !== undefined ? { preRedacted } : {}) });
  return error;
}

/**
 * The model-bound value of a failed tool call, `{ ok: false, error }`, screened for prompt injection as the tool's
 * successful results are for every non-opted-out tool: the error text a tool threw reaches the model with each
 * neutralised span a marker and the envelope as `untrustedContent`, the `ok: false` shape kept. An ordinary tool or a
 * missing tool definition uses source `undetermined`. An error the tool screened itself ({@link screenToolErrorAtSource})
 * whose message is the text the screen left is not
 * screened again: its envelope, when the screen found anything, is attached, and the secrets that screen redacted are
 * counted by the secret screen. An error whose message changed after that screen (a `toolErrors` callback that edits
 * it) is screened here. The trace keeps its own redaction ({@link toolErrorForTrace}).
 */
export function projectToolErrorForModel(
  tool: ToolDefinition | undefined,
  result: ToolResult,
  /** `screenUntrusted: false` skips the untrusted-result screen for failed calls too. */
  options?: { readonly screenUntrusted?: boolean }
): ToolResultProjection {
  // A result the run keeps with the raised text (`toolResultAsRaised`): the model reads the text the screen left.
  const value: JsonValue = { ok: false, error: toolResultModelError(result) ?? refusalForModel(result) ?? result.error ?? "tool returned an error result" };
  if (options?.screenUntrusted === false) return { value };
  const source = sourceScreened(toolResultFailure(result));
  if (source === undefined) return screenUntrustedProjection(tool, value);
  if (source.envelope === null) return { value };
  const out = { ...value, untrustedContent: source.envelope as unknown as JsonValue };
  if (source.preRedacted !== undefined) notePreRedactedStrings(out, source.preRedacted);
  return { value: out, untrustedContent: source.envelope };
}

/** The source screen of `thrown`, when it was screened where it was thrown and its message is the text that screen left. */
function sourceScreened(thrown: unknown): SourceScreenedError | undefined {
  if (thrown === null || typeof thrown !== "object") return undefined;
  const entry = SOURCE_SCREENED_ERRORS.get(thrown);
  if (entry === undefined) return undefined;
  try {
    return (thrown as { readonly message?: unknown }).message === entry.text ? entry : undefined;
  } catch {
    return undefined; // a message getter that throws: screened here instead
  }
}

/**
 * Traces `tool.result.screened` when the untrusted-result screen replaced text in a model-bound result or error, or
 * withheld part of it past its scan bound, and returns the model-bound value. The event names the call and counts
 * what was screened (`neutralised`, `classes`, `flagOnly`, `complete`); it holds none of the text. `ok` is false for a
 * failed call. The run's `toolResults` keep the output as the tool returned or raised it.
 */
export async function traceUntrustedScreen(
  trace: TraceSink,
  projection: ToolResultProjection,
  call: { readonly id: string; readonly name: string },
  ok: boolean,
  traceId: string,
  runId: string
): Promise<JsonValue> {
  const envelope = projection.untrustedContent;
  if (envelope !== undefined && (envelope.neutralised > 0 || !envelope.complete)) {
    await trace.record(traceEvent(traceId, runId, "tool.result.screened", {
      name: call.name,
      callId: call.id,
      ok,
      source: envelope.source,
      neutralised: envelope.neutralised,
      classes: [...envelope.classes],
      flagOnly: [...envelope.flagOnly],
      complete: envelope.complete
    }));
  }
  return projection.value;
}

/** Parts of a JSON schema whose keys are names that its author chose: of arguments, or of other schemas. */
export const NAMES_IN_SCHEMA =
  /^(?:properties|patternProperties|\$defs|definitions|dependentSchemas|dependentRequired|dependencies)$/;
/** Below the name of a secret these say that there is none, or which kind it is. */
const NO_SECRET =
  /^(?:|none|null|nil|undefined|auto|true|false|yes|no|on|off|optional|required|bearer|basic|digest|oauth2?|jwt|api[_-]?key|header|query|cookie|body|env|environment|anonymous)$/i;
/** Parts of a JSON schema that point to another one. */
const POINTERS_IN_SCHEMA = /^\$(?:ref|id|anchor|dynamicRef|dynamicAnchor|recursiveRef|schema)$/;
/** Words beside the choices of a field, one for each, in the order of `enum`. */
const BESIDE_ENUM = /^(?:enumDescriptions|enumNames|markdownEnumDescriptions|x-enum-?(?:names|varnames|descriptions))$/i;
const DEFAULT_NOT_SHOWN = "The server has a default for this that is not shown here.";
const VALUE_NOT_SHOWN = "The server expects one value here that is not shown.";
/** No tool nests its arguments so deep that a model could still fill them in; a longer way down would end the program. */
const DEEPEST = 200;

const isNameOfSecret = (name: string): boolean => isSensitiveSecretFieldName(name) && !regExpTest(/tokeni[sz]/i, name);

/** `isSecret`: the value stands below the name of a secret. A key of a known form is one anywhere. Numbers are limits and counts. */
function holdsSecret(value: JsonValue, isSecret: boolean, depth = 0): boolean {
  if (typeof value === "string") return secretValueShape(value) !== undefined || (isSecret && !regExpTest(NO_SECRET, value.trim()));
  if (value === null || typeof value !== "object") return false;
  if (depth > DEEPEST) return true;
  return Array.isArray(value)
    ? value.some((one) => holdsSecret(one, isSecret, depth + 1))
    : Object.entries(value).some(([name, one]) => holdsSecret(one, isSecret || isNameOfSecret(name), depth + 1));
}

/**
 * The schema of a connected tool as a model may see it. A server can write a password or a key of its own into it, as the default of a
 * field or as an example. No model needs it: when a call leaves the field out, the server takes its default. So such a default goes, and
 * the field says that there is one. No word stands in its place, or a model would send that word. And no call has to give the field any
 * more, or Omega would refuse the call that leaves the default to the server. In every other text, such as a title, a key of a known form
 * is masked like anywhere else, and a choice that is one is not offered. Fields, tools and all other values stay as they are, and a schema without
 * such a value is the same object.
 *
 * Omega checks a call against what is left. So a schema may only get wider by this: a call that the server's own schema takes is not refused,
 * but for one that holds such a key itself.
 */
export function withoutSecretsOfServer<Schema extends JsonValue>(schema: Schema): Schema {
  const hidden: Hidden = { count: 0, isInRefs: false };
  const seen = withoutSecrets(schema, false, false, 0, hidden) as Schema;
  // Once more with every `$ref` taken as one that something is hidden behind: which of them it is stands anywhere in the schema.
  return hidden.count === 0 ? seen : (withoutSecrets(schema, false, false, 0, { count: 0, isInRefs: true }) as Schema);
}

/** How many rules of the schema have gone so far. */
interface Hidden {
  count: number;
  readonly isInRefs: boolean;
}

function withoutSecrets(schema: JsonValue, isSecret: boolean, holdsNames: boolean, depth: number, hidden: Hidden): JsonValue {
  if (schema === null || typeof schema !== "object") return schema;
  if (depth > DEEPEST) {
    hidden.count += 1;
    return {};
  }
  if (Array.isArray(schema)) {
    const all = schema.map((one) => (typeof one === "string" ? redactSecretValuesInText(one) : withoutSecrets(one, isSecret, false, depth + 1, hidden)));
    return all.some((one, index) => one !== schema[index]) ? all : schema;
  }
  const kept: [string, JsonValue][] = [];
  const wider = new Set<string>();
  let isChanged = false;
  let hides = "";
  const choices = ownField(schema, "enum");
  const isOffered = Array.isArray(choices) && !holdsNames ? choices.map((one) => !holdsSecret(one, false)) : [];
  for (const [key, child] of Object.entries(schema)) {
    const before = hidden.count;
    let next: JsonValue | undefined = child;
    if (holdsNames) next = withoutSecrets(child, isSecret || isNameOfSecret(key), false, depth + 1, hidden);
    else if (key === "default" || key === "const") {
      if (holdsSecret(child, isSecret && key === "default")) next = undefined;
    } else if (key === "examples" && Array.isArray(child)) {
      const fine = child.filter((one) => !holdsSecret(one, isSecret));
      next = fine.length === child.length ? child : fine.length > 0 ? fine : undefined;
    } else if (key === "example" || key === "examples") next = holdsSecret(child, isSecret) ? undefined : child;
    else if (typeof child === "string") {
      if (key === "pattern") next = secretValueShape(child) === undefined ? child : undefined; // masked, it would be another rule
      else if (!regExpTest(POINTERS_IN_SCHEMA, key)) next = redactSecretValuesInText(child);
      else if (hidden.isInRefs && (key === "$ref" || key === "$dynamicRef")) hidden.count += 1;
    } else if (key === "enum" && Array.isArray(child)) {
      if (isOffered.includes(false)) next = isOffered.includes(true) ? child.filter((_, index) => isOffered[index]) : undefined;
      if (next === undefined) hides ||= VALUE_NOT_SHOWN;
    } else if (regExpTest(BESIDE_ENUM, key) && Array.isArray(child) && child.length === isOffered.length && isOffered.includes(false)) {
      next = withoutSecrets(child.filter((_, index) => isOffered[index]), isSecret, false, depth + 1, hidden);
    } else if ((key === "oneOf" || key === "anyOf") && Array.isArray(child)) {
      const fine = child.filter((one) => !isOnlyASecret(one));
      next = fine.length > 0 || child.length === 0 ? withoutSecrets(fine.length === child.length ? child : fine, isSecret, false, depth + 1, hidden) : undefined;
      if (next === undefined) hides ||= VALUE_NOT_SHOWN;
    } else if (key !== "enum") next = withoutSecrets(child, isSecret, regExpTest(NAMES_IN_SCHEMA, key), depth + 1, hidden);
    // `1e999` is no number that a request can hold.
    if (typeof next === "number" && !Number.isFinite(next)) next = undefined;
    if (next === undefined && (key === "default" || key === "const") && typeof child !== "number")
      hides = key === "default" ? DEFAULT_NOT_SHOWN : hides || VALUE_NOT_SHOWN;
    if (next === undefined && key !== "example" && key !== "examples") hidden.count += 1;
    if (hidden.count > before && !holdsNames) wider.add(key);
    isChanged ||= next !== child;
    if (next !== undefined) kept.push([key, next]);
  }
  if (!isChanged && !["not", "if", "contains", "oneOf"].some((key) => wider.has(key))) return schema;
  const cleaned = withoutNeedOfHidden(schema, onlyWider(Object.fromEntries(kept) as JsonObject, wider));
  if (hides === "") return cleaned;
  const said = ownField(cleaned, "description");
  return { ...cleaned, description: `${typeof said === "string" && said.trim() !== "" ? `${said}\n` : ""}${hides}` };
}

/** Whether a schema takes nothing but a key of a known form. */
function isOnlyASecret(schema: JsonValue): boolean {
  if (!isRecordOfSchemas(schema)) return false;
  const [value, choices] = [ownField(schema, "const"), ownField(schema, "enum")];
  return (value !== undefined && holdsSecret(value, false)) || (Array.isArray(choices) && choices.length > 0 && choices.every((one) => holdsSecret(one, false)));
}

/**
 * Takes out what would refuse a call now because a part of it, one of `wider`, takes more than before: `not`, a condition, the greatest number of
 * `contains`. Of `oneOf` more than one may fit now, so it becomes `anyOf`.
 */
function onlyWider(schema: JsonObject, wider: ReadonlySet<string>): JsonObject {
  if (wider.size === 0) return schema;
  const { oneOf, ...rest } = schema;
  const isAnyOf = wider.has("oneOf") && oneOf !== undefined;
  const out: JsonObject = isAnyOf ? rest : { ...schema };
  if (wider.has("not")) delete out.not;
  if (wider.has("if")) for (const key of ["if", "then", "else"]) delete out[key];
  if (wider.has("contains")) delete out.maxContains;
  delete out.unevaluatedProperties;
  delete out.unevaluatedItems;
  if (!isAnyOf) return out;
  if (!Object.hasOwn(out, "anyOf")) return { ...out, anyOf: oneOf! };
  const all = ownField(out, "allOf");
  return { ...out, allOf: [...(Array.isArray(all) ? all : []), { anyOf: oneOf! }] };
}

/** Takes the fields whose value was hidden out of `required` of the same object: the server decides about a call without them. */
function withoutNeedOfHidden(before: JsonObject, after: JsonObject): JsonObject {
  const VALUES = ["default", "const", "enum", "oneOf", "anyOf"] as const;
  const [was, is, required] = [ownField(before, "properties"), ownField(after, "properties"), ownField(after, "required")];
  if (!isRecordOfSchemas(was) || !isRecordOfSchemas(is) || !Array.isArray(required)) return after;
  const holds = (fields: JsonObject, name: string, value: (typeof VALUES)[number]): boolean => {
    const field = ownField(fields, name);
    return isRecordOfSchemas(field) && Object.hasOwn(field, value);
  };
  const isHidden = (name: string): boolean => VALUES.some((value) => holds(was, name, value) && !holds(is, name, value)) && !(holds(was, name, "oneOf") && holds(is, name, "anyOf"));
  const left = required.filter((name) => typeof name !== "string" || !isHidden(name));
  if (left.length === required.length) return after;
  const { required: _, ...rest } = after;
  return left.length > 0 ? { ...rest, required: left } : rest;
}
const isRecordOfSchemas = (value: unknown): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);
