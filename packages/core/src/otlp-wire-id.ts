import { createHash } from "node:crypto";

/**
 * OMEGA IDS ARE NOT OTLP IDS, and a real collector says so by rejecting the batch.
 *
 * `tracing.ts` mints `span_<8 hex>` for spans and Omega's own `trace_...` for traces, which are
 * readable and stable and exactly right for the in-process consumers that already depend on them.
 * The OTLP wire format is stricter: a trace id is 32 lowercase hex characters and a span id is 16,
 * both non-zero. Posting the Omega forms produced an accepted-looking `200 {"partialSuccess":{}}`
 * with nothing ingested — the failure mode that makes "we ship OTLP" true on paper and false in a
 * collector.
 *
 * Normalizing here rather than in `toOtelSpans` is deliberate: the transform's existing consumers
 * read those ids, and changing them would be a breaking change to satisfy a transport. The wire is
 * the only place the wire's rules apply.
 *
 * SHA-256 truncation gives a deterministic, uniformly distributed mapping, so the same Omega id
 * always yields the same OTLP id — which is what preserves parent/child linkage, since a child's
 * `parentSpanId` and its parent's `spanId` are the same input string and therefore the same output.
 *
 * Valid non-zero lowercase W3C ids pass through unchanged; only local or invalid ids are hashed.
 * @param value - An Omega or W3C trace or span id.
 * @param hexChars - 32 for a trace id, 16 for a span id.
 * @returns The lowercase hex OTLP id, never all zeros. The same input always gives the same id.
 */
export function toOtlpWireId(value: string, hexChars: 16 | 32): string {
  if (value.length === hexChars && /^[0-9a-f]+$/.test(value) && !/^0+$/.test(value)) return value;
  const digest = createHash("sha256").update(value).digest("hex").slice(0, hexChars);
  // An all-zero id is invalid in OTLP and means "absent". Astronomically unlikely, cheap to exclude.
  return /^0+$/.test(digest) ? digest.slice(0, hexChars - 1) + "1" : digest;
}
