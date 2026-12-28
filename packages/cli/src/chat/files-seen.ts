/**
 * files-seen.ts: a whole new text does not go over words that Omega has not read.
 *
 * With a yes for all edits, or in full access, nobody is asked before a file is written. Somebody who saved the file between Omega's
 * look at it and its write would lose what they wrote. So nothing is written then: the model hears that the file has changed, reads it
 * and makes its change on the new text. That holds before a card too, which shows the right change from the start. An edit of a part is
 * made on the file as it is and needs none of this.
 *
 * A file that Omega has not read in this chat is written, and the person is told what was there. What a helper reads or writes does not
 * count: it has a conversation of its own.
 */
import {
  builtInToolCallName,
  type RuntimeMiddleware,
  type ToolCall,
  type ToolDefinition,
  type ToolResult,
} from "@omega/core";
import { ownField } from "../own-fields.js";
import { digestOf, forgetAgreed, wasAgreed } from "./agreed-text.js";
import { computeLineDiff } from "./edit-diff.js";
import { type ChatEditHistory, fileOf, readNow } from "./edit-history-recorder.js";
import { landsInWorkspace } from "./edit-undo-copy.js";
import { asksAsLane } from "./lane-approval-origin.js";
import { lookAgainFirst } from "./look-again-words.js";
import { insideBackgroundLane } from "./reduced-run-stop.js";
import { safeTuiDetailText } from "./tui/error-safety.js";
import type { ChatEditDelta, ChatEditReply } from "./types.js";
import { countLines, fileWriteResult, textAndBytes } from "./utils.js";

/** One look of Omega at a file, or its own write. */
interface Look {
  readonly digest: string;
}

/** Files remembered at once; the ones used longest ago are forgotten first. */
const MAX_FILES = 2_000;

export class FilesSeen {
  private readonly looks = new Map<string, Look>();
  /** The last refusal for each file: in which message, and what Omega had seen of the file then. */
  private readonly refused = new Map<string, { readonly reply: ChatEditReply; look: Look }>();

  /** Omega has read this text in the file, or written it there. */
  note(file: string, text: string): void {
    this.looks.delete(file);
    this.looks.set(file, { digest: digestOf(text) });
    if (this.looks.size > MAX_FILES) this.looks.delete(this.looks.keys().next().value!);
  }

  has(file: string): boolean {
    return this.looks.has(file);
  }

  /** Whether `text` is what Omega last read or wrote there. */
  knows(file: string, text: string): boolean {
    return this.looks.get(file)?.digest === digestOf(text);
  }

  /** The file has another name now, or there is a copy of it. */
  follow(from: string, to: string): void {
    const look = this.looks.get(from);
    this.looks.delete(to);
    if (look !== undefined) this.looks.set(to, look);
  }

  /**
   * Whether a whole new text for `file`, which holds `text`, has to wait for one more look. Once in a message for each file: when it has
   * changed again after that look, the write goes on and the person is told, so a file that never stands still stops nothing.
   */
  mustLookAgain(file: string, text: string, reply: ChatEditReply): boolean {
    const look = this.looks.get(file);
    if (look === undefined || look.digest === digestOf(text)) return false;
    const last = this.refused.get(file);
    if (last?.reply === reply && last.look !== look) return false;
    this.refused.set(file, { reply, look });
    return true;
  }
}

const chats = new WeakMap<readonly ChatEditDelta[], FilesSeen>();
/** One for each chat, also when its runtime is made anew. */
export function filesSeenIn(undoStack: readonly ChatEditDelta[]): FilesSeen {
  const known = chats.get(undoStack) ?? new FilesSeen();
  chats.set(undoStack, known);
  return known;
}

/** What the person reads when a whole new text went over a file that Omega had not read. Undefined when no line of it is gone. */
export function wroteAnew(
  name: string,
  before: { readonly text: string; readonly isText: boolean },
  after: string,
  cannotUndo: string | undefined,
): string | undefined {
  if (before.isText && computeLineDiff(before.text, after).removed.length === 0) return undefined;
  const lines = before.isText ? countLines(before.text) : undefined;
  if (lines === 0) return undefined;
  const [what, them] =
    lines === undefined
      ? ["what was there", "it"]
      : lines === 1
        ? ["the line that was there", "it"]
        : [`the ${lines.toLocaleString("en-US")} lines that were there`, "them"];
  return `Wrote ${name} anew over ${what}; ${cannotUndo === undefined ? `/undo brings ${them} back` : `/undo cannot bring ${them} back: ${cannotUndo}`}.`;
}

/** Of a result: the sentence for the person ({@link wroteAnew}), and whether /undo gives the older version back. */
const FOR_THE_PERSON = "wroteOver";
export function wroteOver({ metadata }: Pick<ToolResult, "metadata">): {
  readonly said: string | undefined;
  readonly canUndo: boolean;
} {
  const over = field(metadata, FOR_THE_PERSON);
  const said = field(over, "said");
  return {
    said: typeof said === "string" ? said : undefined,
    canUndo: field(over, "canUndo") === true,
  };
}

/**
 * The middleware that keeps {@link FilesSeen}. `last` stands right around the record of /undo, next to the tool. `first` stands right
 * behind the first one of that record: what the hooks made of a file that Omega wrote is what Omega left there.
 */
export function createFilesSeenMiddleware(options: {
  readonly workspaceRoot: string;
  readonly history: ChatEditHistory;
  readonly tools: readonly Pick<ToolDefinition, "name" | "annotations">[];
}): { readonly first: RuntimeMiddleware; readonly last: RuntimeMiddleware } {
  const { workspaceRoot, history } = options;
  const seen = filesSeenIn(history.undoStack);
  const written = new Map<string, string>();
  type Tool = Pick<ToolDefinition, "annotations">;
  const toolOf = (call: ToolCall, tool: Tool | undefined): string | undefined =>
    tool === undefined || insideBackgroundLane() || asksAsLane()
      ? undefined
      : builtInToolCallName({ toolName: call.name, annotations: ownField(tool, "annotations") });
  const fileIn = (call: ToolCall, key = "path"): string | undefined => {
    const named = field(call.arguments, key);
    return typeof named === "string" && named !== ""
      ? fileOf(workspaceRoot, { path: named, before: null, after: null })
      : undefined;
  };
  /** A whole new text that would go over something that Omega has not read. */
  const mustWait = (call: ToolCall, file: string, now: Text | undefined, isAgreed?: boolean) =>
    history.isPerson === true &&
    now !== undefined &&
    isAgreed !== true &&
    fileWriteResult(call.arguments, null) !== now.text &&
    (isAgreed === false || seen.mustLookAgain(file, now.text, history.reply()));
  return {
    first: {
      name: "files-seen-settle",
      editsArguments: false,
      afterTool({ id }) {
        const file = written.get(id);
        written.delete(id);
        const now = file === undefined ? undefined : textNow(file);
        if (now !== undefined) seen.note(file!, now.text);
      },
    },
    last: {
      name: "files-seen",
      editsArguments: false,
      beforeTool(call) {
        const tool = toolOf(
          call,
          options.tools.find(({ name }) => name === call.name),
        );
        const file = isWholeText(tool, call) ? fileIn(call) : undefined;
        if (file !== undefined) forgetAgreed(call);
        return file !== undefined && mustWait(call, file, textNow(file))
          ? { result: notWritten(call) }
          : undefined;
      },
      async wrapToolExecution(call, next, context) {
        const tool = toolOf(call, ownField(context, "tool"));
        const file = tool === undefined ? undefined : fileIn(call);
        if (tool === "file_move") {
          const [from, to] = [fileIn(call, "from"), fileIn(call, "to")];
          const moved = await next();
          if (went(moved) && from !== undefined && to !== undefined) seen.follow(from, to);
          return moved;
        }
        if (file === undefined || (tool !== "file_read" && !WRITES.has(tool!))) return await next();
        // Read before the tool reads: what is saved in between counts as not read.
        const was = textNow(file);
        const isKnown = was === undefined || seen.knows(file, was.text);
        const isWhole = isWholeText(tool, call);
        const isAgreed = isWhole ? wasAgreed(call, was?.text ?? "") : undefined;
        // Two calls of one answer are both looked at before the first one runs, and that one can take minutes.
        if (isWhole && mustWait(call, file, was, isAgreed)) return notWritten(call);
        const wasRead = seen.has(file);
        const result = await next();
        if (!went(result)) return result;
        if (tool === "file_read") {
          if (was !== undefined) seen.note(file, was.text);
          return result;
        }
        const now = textNow(file);
        // An edit shows the model nothing of the rest of the file, so what it had not seen of it stays unseen.
        if (
          now !== undefined &&
          (isWhole || (wasRead && isKnown)) &&
          landsInWorkspace(workspaceRoot, file)
        ) {
          seen.note(file, now.text);
          written.set(call.id, file);
        }
        if (!isWhole || history.isPerson !== true || was === undefined || isKnown) return result;
        const last = history.undoStack.at(-1);
        const kept = last !== undefined && fileOf(workspaceRoot, last) === file ? last : undefined;
        const cannotUndo = kept === undefined ? "it is not kept" : (kept.cannotUndo ?? kept.doubt);
        const named = safeTuiDetailText(String(field(call.arguments, "path")));
        // Who said yes on a card has seen what was there.
        const isSaid = wasRead || isAgreed === true;
        const said = isSaid ? undefined : wroteAnew(named, was, now?.text ?? "", cannotUndo);
        return {
          ...result,
          metadata: {
            ...result.metadata,
            [FOR_THE_PERSON]: {
              canUndo: cannotUndo === undefined,
              ...(said === undefined ? {} : { said }),
            },
          },
        };
      },
    },
  };
}

interface Text {
  readonly text: string;
  readonly isText: boolean;
}
function textNow(file: string): Text | undefined {
  const now = readNow(file);
  if (now.kind !== "file") return undefined;
  const { text, bytes } = textAndBytes(now.bytes);
  return { text, isText: bytes === undefined };
}

const WRITES: ReadonlySet<string> = new Set(["file_write", "edit_file"]);
const isWholeText = (tool: string | undefined, call: ToolCall): boolean =>
  tool === "file_write" && field(call.arguments, "mode") !== "append";
/** A tool can say in its result that it did not write. */
const went = ({ ok, content }: ToolResult): boolean => ok && field(content, "ok") !== false;
const notWritten = (call: ToolCall): ToolResult => ({
  id: call.id,
  name: call.name,
  ok: false,
  content: null,
  error: lookAgainFirst(String(field(call.arguments, "path"))),
  metadata: { toolExecuted: false },
});
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? ownField(value, key) : undefined;
