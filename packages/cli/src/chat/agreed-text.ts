/**
 * agreed-text.ts: what a file held on the card that a person said yes to. The gate notes it (change-on-card.ts), and the write looks
 * once more (files-seen.ts). A file of its own, because the gate must not load the record of /undo.
 *
 * Some servers give every call the same id. So a note belongs to the id together with the file and the new text, and each call begins
 * without one.
 */
import { createHash } from "node:crypto";
import { ownField } from "../own-fields.js";

export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A call of `file_write`. */
interface Write {
  readonly id: string;
  readonly arguments: object;
}
/** Text by text, so that no foreign `toJSON` answers for it. What is no text is no write that runs. */
const inKey = (value: unknown): string =>
  typeof value === "string" ? JSON.stringify(value) : typeof value;
const keyOf = ({ id, arguments: args }: Write): string =>
  digestOf([id, ownField(args, "path"), ownField(args, "content")].map(inKey).join("\n"));

const agreed = new Map<string, string>();
/** `text` is what the file held on the card that the person said yes to. */
export function noteAgreed(call: Write, text: string): void {
  agreed.set(keyOf(call), digestOf(text));
  if (agreed.size > 100) agreed.delete(agreed.keys().next().value!);
}
export function forgetAgreed(call: Write): void {
  agreed.delete(keyOf(call));
}
/** Undefined when nobody was asked; else whether the file still holds what stood on the card. */
export function wasAgreed(call: Write, text: string): boolean | undefined {
  const digest = agreed.get(keyOf(call));
  forgetAgreed(call);
  return digest === undefined ? undefined : digest === digestOf(text);
}
