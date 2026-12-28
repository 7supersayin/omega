/**
 * How a provider refuses a request for its length. Apart from request-size-limit.ts, which writes trace events: the spend
 * ledger asks here, and its module must not load the trace sinks.
 */
import { contextOverflowRejection } from "./context-overflow-rejection.js";
import { modelErrorHttpStatus } from "./model-retry.js";
import { MODEL_WROTE } from "./model-wrote-words.js";

/** Why a request was cut or refused for its size: its body passed the route's byte limit, or its tokens the model's window. */
export type RequestLimitCause = "body_too_large" | "context_length";

/** A context-length refusal as the Chat Completions, Responses and Anthropic routes word it, number or not. */
const CONTEXT_LENGTH_REFUSAL =
  /context_length_exceeded|maximum context length|prompt is too long|exceeds the context window|context window exceeded|model_context_window_exceeded|input is too long|input too long|request is too large for the model|too many input tokens/i;
/** A limit on tokens a minute, an hour or a day, not on requests, and not on input tokens alone. */
const TOKEN_RATE_REFUSAL =
  /(?<!input )(?:tokens[ -]per[ -](?:min|hour|day)|\btpm limit)|token rate limit/i;
/** The names that providers give the output a call asks for. */
const ASKED_OUTPUT = /max_(?:completion_|output_|new_)?tokens/i;

/**
 * A refusal of a request for its size: HTTP 413 (`body_too_large`), or a context-length refusal (`context_length`) on
 * the Chat Completions, Responses or Anthropic routes: the `context_length_exceeded` code, "maximum context length",
 * "prompt is too long" or "context window". Undefined for any other failure. A refusal that states the model's window
 * is read by context-overflow-rejection.ts; this one also covers a refusal that states no number.
 */
export function requestLimitRefusal(
  error: unknown,
): { readonly cause: RequestLimitCause; readonly status?: number } | undefined {
  // Only an Error's own data fields are read: a getter, a proxy trap or a `toString` of a failure is not run here.
  if (!(error instanceof Error)) return undefined;
  const { status, text } = refusalFields(error);
  if (status === 413) return { cause: "body_too_large", status };
  if (status !== undefined && status !== 400 && status !== 422) return undefined;
  if (CONTEXT_LENGTH_REFUSAL.test(text))
    return { cause: "context_length", ...(status !== undefined ? { status } : {}) };
  return undefined;
}

/**
 * Whether `error` refuses the length of a call before the model wrote anything, so that it costs nothing and a shorter
 * answer may pass: the answer could cost more than the credit left (402), it is more than the tokens a minute allow (413, or
 * a 429 that counts tokens, because providers count what a call asks to write before it writes), question and answer are
 * longer than the window, or a 400 or 422 names the asked output. Any other 400 or 422 may come after the model has written.
 */
export function refusedForLength(error: unknown): boolean {
  const status = modelErrorHttpStatus(error);
  const { text } = refusalFields(error);
  if (status === 402 || status === 413 || (status === 429 && TOKEN_RATE_REFUSAL.test(text)))
    return true;
  if (MODEL_WROTE.test(text)) return false;
  if (
    contextOverflowRejection(error) !== undefined ||
    requestLimitRefusal(error)?.cause === "context_length"
  )
    return true;
  return (status === 400 || status === 422) && ASKED_OUTPUT.test(text);
}

/** The HTTP status and the message and code text of `error` and its causes, from own data fields only. */
function refusalFields(error: unknown): {
  readonly status: number | undefined;
  readonly text: string;
} {
  const parts: string[] = [];
  let status: number | undefined;
  let entry: unknown = error;
  for (let depth = 0; depth < 8 && entry !== null && typeof entry === "object"; depth += 1) {
    const message = dataField(entry, "message");
    if (typeof message === "string") parts.push(message);
    const code = dataField(entry, "code");
    if (typeof code === "string") parts.push(code);
    for (const key of ["status", "statusCode", "httpStatus"]) {
      const value = dataField(entry, key);
      if (
        status === undefined &&
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 100 &&
        value <= 599
      )
        status = value;
    }
    entry = dataField(entry, "cause");
  }
  return { status, text: parts.join("\n") };
}

/** An own data field of `value`, without running a getter or a proxy trap that throws. */
function dataField(value: object, key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}
