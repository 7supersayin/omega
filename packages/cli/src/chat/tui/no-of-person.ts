/**
 * What the person said no to since their last message, for the words on the cards behind it. Core holds back a later command after every change
 * that did not happen, whether the person refused it or a rule did, and says the same of both. Only for words: it allows and refuses nothing.
 */
import path from "node:path";
import type { ToolResult } from "@omega/core";
import { ownField } from "../../own-fields.js";
import { APPROVAL_CHOSE_DENY_MARK } from "../approval-decline-copy.js";

export interface No {
  /** The file, or the files of a command, as core names them. */
  readonly files: string;
  /** The person was asked about a command, and may not know the name of its file. */
  readonly isCommand: boolean;
}

const FILE_TOOLS: ReadonlySet<string> = new Set(["edit_file", "file_delete", "file_write"]);
const AND_MORE = / and \d+ more$/u;

export class NosOfPerson {
  private readonly nos = new Map<string, No>();
  /** Every file behind the newest refusal: its sentence names three of them. */
  private paths: readonly unknown[] = [];

  /** Looks at a result before its card is made. */
  after(result: ToolResult): this {
    const { error } = result;
    if (result.ok !== false || typeof error !== "string") return this;
    const paths = decisionOf(result)?.["declinedWritePaths"];
    this.paths = Array.isArray(paths) ? paths : [];
    const files = changeThatDidNotHappen(error)?.files;
    if (files === undefined || !isNoOfPerson(result, error)) return this;
    const isCommand = !FILE_TOOLS.has(result.name);
    this.nos.set(`${isCommand} ${files}`, { files, isCommand });
    return this;
  }

  /** The person wrote a new message: core asks again from here on. */
  forget(): void {
    this.nos.clear();
  }

  /** The nos behind a refusal that names these files. Without one nobody may be told that they said no. */
  behind(files: string): readonly No[] {
    const listed = `, ${files.replace(AND_MORE, "")}, `;
    const isCut = AND_MORE.test(files);
    return [...this.nos.values()].filter(
      (no) =>
        listed.includes(`, ${no.files.replace(AND_MORE, "")}, `) ||
        (isCut && this.paths.some((one) => isFile(one, no.files))),
    );
  }
}

function isNoOfPerson(result: ToolResult, error: string): boolean {
  if (error.startsWith(`Declined: ${APPROVAL_CHOSE_DENY_MARK}`)) return true;
  return decisionOf(result)?.["declineCause"] === "denied";
}

/** What the gate says beside its answer. */
function decisionOf(result: ToolResult): Readonly<Record<string, unknown>> | undefined {
  const approval = result.metadata == null ? undefined : ownField(result.metadata, "approval");
  const given = isRecord(approval) ? ownField(approval, "metadata") : undefined;
  return isRecord(given) ? { ...given } : undefined;
}

const isFile = (one: unknown, name: string): boolean =>
  typeof one === "string" && (one === name || one.endsWith(`${path.sep}${name}`));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Behind the reason of a refused change stands what the model may not try in its place (declined-write-ledger.ts): which files, and where that begins. */
export function changeThatDidNotHappen(
  error: string,
): { readonly files: string; readonly at: number } | undefined {
  // The last one: what the person wrote on the card can hold the same words.
  const at = error.startsWith("Declined: ") ? error.lastIndexOf(" The write to ") : -1;
  if (at < 1) return undefined;
  const files =
    /^ The write to (.+?) did not happen(?: and must not be attempted|, and no shell line may) /su.exec(
      error.slice(at),
    )?.[1];
  return files === undefined ? undefined : { files, at };
}
