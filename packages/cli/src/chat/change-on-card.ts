/**
 * change-on-card.ts: a yes to a change of a file counts for what stood on the card.
 *
 * A card can stand for minutes. Meanwhile the person saves the file in their editor, or another window writes it, and the yes would write
 * over their newer text. So the file is read again after the yes, right before the tool runs. When the call would do something else
 * now than the card said, nothing is written and the question comes once more, with the file as it is now.
 */
import path from "node:path";
import {
  applyFileEdits,
  type LocalSandbox,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { noteAgreed } from "./agreed-text.js";
import { editRequestsFromArguments } from "./approval-edit-preview.js";
import { computeLineDiff } from "./edit-diff.js";
import type { EditAnswer } from "./edit-yes.js";
import { fileWriteResult } from "./utils.js";

/** What a call would do to its file. */
interface Change {
  /** The text of the file now; undefined when there is none. */
  readonly before: string | undefined;
  /** What it would hold then; undefined when the call no longer fits it, and the tool says so. */
  readonly after: string | undefined;
}

/** The call of Omega's own `file_write` or `edit_file` that is asked about. */
interface Question {
  readonly callId: string;
  readonly tool: "file_write" | "edit_file";
  readonly args: ToolApprovalRequest["arguments"];
  readonly sandbox: LocalSandbox;
  /** Whether a person answers. A program that answers cards keeps its one answer, and stderr says what it wrote over. */
  readonly isPerson: boolean;
  readonly warn: (line: string) => void;
  /** The call was settled by the answer to another card: this one never asked. */
  readonly isSettled: () => boolean;
}

/** So often the question comes again. A file that never stands still, such as a log, would have no yes at all. */
const ASKED_AGAIN_AT_MOST = 2;

/**
 * Asks with `ask` until the yes is one to what the call does to the file as it is. `offer` is what the first card says about a yes for
 * the chat; the one that comes again covers this one time.
 */
export async function askAboutTheFileAsItIs(
  question: Question,
  offer: EditAnswer | undefined,
  ask: (offer: EditAnswer | undefined) => Promise<ToolApprovalDecision>,
): Promise<ToolApprovalDecision> {
  const file = ownField(question.args, "path");
  if (typeof file !== "string" || file === "") return await ask(offer);
  let shown = await changeNow(question, file);
  let offered = offer;
  for (let again = 0; ; again += 1) {
    const decision = await ask(offered);
    if (question.isSettled()) return decision;
    if (!decision.approved) return again === 0 ? decision : withWhy(decision, file);
    const now = await changeNow(question, file);
    if (again === ASKED_AGAIN_AT_MOST || isWhatStood(shown, now, isWhole(question))) {
      // The write looks at the file once more (files-seen.ts): this text the person has seen.
      if (question.isPerson && isWhole(question))
        noteAgreed({ id: question.callId, arguments: question.args }, now.before ?? "");
      return decision;
    }
    const what =
      shown.before === undefined ? "made" : now.before === undefined ? "deleted" : "changed";
    if (!question.isPerson) {
      question.warn(
        `omega: ${path.basename(file)} was ${what} while the question about it was open; the yes wrote over that version.`,
      );
      return decision;
    }
    shown = now;
    offered = asAnew(
      offer,
      again + 1 === ASKED_AGAIN_AT_MOST
        ? "the file keeps changing. A yes writes over whatever it holds then; this is what it holds now"
        : `the file was ${what} while this question waited. Nothing is written yet: this is what a yes does now`,
    );
  }
}

/** The card of a question that comes again: it says why, opens on "no", is read to its end and covers this one time. */
function asAnew(offer: EditAnswer | undefined, why: string): EditAnswer {
  const { title, place, loadedAlone, always } = offer?.card ?? {};
  return {
    covered: false,
    card: {
      ...(title === undefined ? {} : { title }),
      ...(place === undefined ? {} : { place }),
      ...(loadedAlone === undefined ? {} : { loadedAlone }),
      ...(always === undefined ? {} : { warns: always }),
      always: why,
      isAnew: true,
    },
  };
}

/** A change of a part leaves the rest of the file, so only its own lines count. A whole new text would wipe out any other. */
function isWhatStood(shown: Change, now: Change, whole: boolean): boolean {
  if (now.after === undefined || now.before === now.after) return true;
  if ((now.before ?? "") === (shown.before ?? "")) return true;
  if (whole || shown.after === undefined) return false;
  const [stood, is] = [shown, now].map(({ before, after }) =>
    computeLineDiff(before ?? "", after!),
  );
  return JSON.stringify(stood) === JSON.stringify(is);
}

const isWhole = ({ tool, args }: Question): boolean =>
  tool === "file_write" && ownField(args, "mode") !== "append";

async function changeNow({ tool, args, sandbox }: Question, file: string): Promise<Change> {
  const before = await sandbox.readFile(file).catch(() => undefined);
  if (tool === "file_write") return { before, after: fileWriteResult(args, before ?? null) };
  const edits = editRequestsFromArguments(args);
  const outcome =
    before === undefined || edits === undefined ? undefined : applyFileEdits(before, edits);
  return { before, after: outcome?.ok === true ? outcome.updated : undefined };
}

/** The model has not seen what the file holds now, and would write the same again. */
const withWhy = (decision: ToolApprovalDecision, file: string): ToolApprovalDecision => ({
  ...decision,
  reason:
    `${decision.reason ?? ""} ${file} was changed by somebody else in the meantime: read it before you change it.`.trim(),
});
