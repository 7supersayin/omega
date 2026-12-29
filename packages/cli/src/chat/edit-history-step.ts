/**
 * edit-history-step.ts: one /undo or one /redo, for both chats. A file is written only when it is as Omega left it, or
 * already as it is about to be. With `force` it is written anyway, after a copy of it was kept.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  editBatchOf,
  fileOf,
  readNow,
  shownName,
  sidesOf,
  type ChatEditHistory,
  type FileNow,
} from "./edit-history-recorder.js";
import {
  CHANGED_BETWEEN,
  CHANGED_SINCE,
  DELETED_BEFORE_UNDO,
  DELETED_SINCE,
  NOT_IN_WORKSPACE,
  forceHint,
  keepCopy,
  keptCopyNote,
  landsInWorkspace,
} from "./edit-undo-copy.js";
import { computeLineDiff } from "./edit-diff.js";
import { changePinned, NotChanged } from "./pinned-file.js";
import type { ChatEditDelta, ChatEditReply, ChatEditSide } from "./types.js";

/** Files left alone together, and why. `retry`: it can work later. `force`: it can work with --force. */
export interface LeftFiles {
  readonly paths: readonly string[];
  readonly why: string;
  readonly retry: boolean;
  readonly force: boolean;
  /** The one of them the reason is about. */
  readonly at: string;
  /** The person, or something else, deleted that one. */
  readonly gone: boolean;
  /** They lie outside the open folder. */
  readonly outside: boolean;
  /** Files whose rollback failed after a mid-batch write/delete error (disk may be partially changed). */
  readonly rollbackFailed?: readonly string[];
}

export interface EditStep {
  readonly written: readonly string[];
  readonly removed: readonly string[];
  /** Those of `removed` whose file is back at the other end of its move: told once, by the place that gets it. */
  readonly leftByMove: readonly string[];
  /** Files that were already as this step wanted them. */
  readonly already: readonly string[];
  readonly left: readonly LeftFiles[];
  /** The copies `force` kept. */
  readonly copies: readonly string[];
  /** The answer it is about. */
  readonly reply: ChatEditReply | undefined;
  /** What the answer did to the files that are written and removed here. A moved file counts once. */
  readonly kinds: Readonly<Record<"changed" | "new" | "deleted" | "moved", number>>;
}

/** For a change that /undo took back: files that were deleted by then. /redo does not bring them back. */
const deletedBefore = new WeakMap<ChatEditDelta, readonly string[]>();

/** Changes that a command left alone and named. The next one tries them again, and goes past them when they still do not fit. */
const namedBefore = new WeakSet<ChatEditDelta>();

interface StepOptions {
  readonly workspaceRoot: string;
  readonly wholeReply: boolean;
  readonly force: boolean;
  /** Optional path filter: when set, undo/redo ONLY the file group(s) matching these paths, leaving all other files intact. */
  readonly paths?: readonly string[] | undefined;
}

/** One undoable file (or move pair) in a reply, ready for per-file inspection and selective `/undo`. */
export interface UndoFileItem {
  /** Workspace-relative display name (or `old → new` for moves). */
  readonly path: string;
  /** Canonical display paths in this atomic group (2 for moves, 1 otherwise). */
  readonly paths: readonly string[];
  readonly kind: "changed" | "new" | "deleted" | "moved";
  readonly added: number;
  readonly removed: number;
  /** Compact unified diff preview of what Omega changed in this file. */
  readonly diff: string;
  /** Present when this file cannot be cleanly undone without `--force` (or cannot be undone at all). */
  readonly conflict?: {
    readonly why: string;
    readonly force: boolean;
    readonly gone: boolean;
  };
}

/** What /undo would take back now, all of one answer. Nothing changes. */
export const previewUndo = (
  history: Pick<ChatEditHistory, "undoStack">,
  workspaceRoot: string,
): EditStep | undefined =>
  stepEditHistory(
    "undo",
    { undoStack: [...history.undoStack], redoStack: [] },
    { workspaceRoot, wholeReply: true, force: false },
    true,
  );

/**
 * Takes back the last change, or with `wholeReply` all changes of the last answer that has any; for /redo, brings them
 * back. Undefined when there is none. All changes of one answer to one file go together or not at all. `dryRun`: only says
 * what it would do.
 */
export function stepEditHistory(
  command: "undo" | "redo",
  history: Pick<ChatEditHistory, "undoStack" | "redoStack">,
  options: StepOptions,
  dryRun = false,
): EditStep | undefined {
  const source = command === "undo" ? history.undoStack : history.redoStack;
  const passed: ChatEditDelta[] = [];
  let first: EditStep | undefined;
  for (;;) {
    const before = source.length;
    const { step, later } = stepOnce(command, history, options, dryRun);
    const isKnown =
      later.length > 0 &&
      later.every((edit) => namedBefore.has(edit)) &&
      step!.written.length + step!.removed.length + step!.already.length === 0;
    if (step !== undefined && !isKnown) {
      if (!dryRun) for (const edit of later) namedBefore.add(edit);
      source.push(...passed);
      return step;
    }
    first ??= step;
    if (step === undefined || before === later.length) {
      if (step !== undefined) source.splice(-later.length);
      source.push(...later, ...passed);
      return first;
    }
    passed.unshift(...source.splice(-later.length));
  }
}

/** `later`: the changes that stay on their stack, on top of it. */
/** Match a target path passed by a user or UI against an edit side (accepts relative, `./`, or absolute paths). */
function matchesTargetPath(workspaceRoot: string, side: ChatEditSide, targets: ReadonlySet<string>): boolean {
  const abs = path.normalize(fileOf(workspaceRoot, side));
  if (targets.has(abs)) return true;
  const shown = shownName(workspaceRoot, side).replace(/^\.\//u, "");
  return targets.has(shown);
}

function buildTargetSet(workspaceRoot: string, paths: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    // Support `old → new` display strings by indexing both ends cleanly.
    for (const part of trimmed.split(" → ")) {
      const clean = part.trim().replace(/^\.\//u, "");
      if (clean === "") continue;
      out.add(clean);
      out.add(path.normalize(path.resolve(workspaceRoot, clean)));
    }
  }
  return out;
}

function stepOnce(
  command: "undo" | "redo",
  history: Pick<ChatEditHistory, "undoStack" | "redoStack">,
  options: StepOptions,
  dryRun: boolean,
): { readonly step: EditStep | undefined; readonly later: readonly ChatEditDelta[] } {
  const [source, target] =
    command === "undo"
      ? [history.undoStack, history.redoStack]
      : [history.redoStack, history.undoStack];
  if (source.length === 0) return { step: undefined, later: [] };

  const targets =
    options.paths !== undefined && options.paths.length > 0
      ? buildTargetSet(options.workspaceRoot, options.paths)
      : undefined;

  // When targeting specific file(s), locate the newest reply/batch on `source` that touched them
  // while leaving any newer unrelated replies untouched in `afterReply`.
  let endIndex = source.length;
  if (targets !== undefined) {
    let found = -1;
    for (let i = source.length - 1; i >= 0; i -= 1) {
      if (sidesOf(source[i]!).some((side) => matchesTargetPath(options.workspaceRoot, side, targets))) {
        found = i;
        break;
      }
    }
    if (found < 0) return { step: undefined, later: [] };
    const matchedReply = source[found]!.reply;
    const matchedBatch = editBatchOf(source[found]!);
    // Advance endIndex to the end of `matchedReply`/`matchedBatch` so the full group stays together.
    endIndex = found + 1;
    while (
      endIndex < source.length &&
      ((options.wholeReply && matchedReply !== undefined && source[endIndex]?.reply === matchedReply) ||
        (matchedBatch !== undefined && editBatchOf(source[endIndex]!) === matchedBatch))
    ) {
      endIndex += 1;
    }
  }

  const afterReply = endIndex < source.length ? source.splice(endIndex) : [];
  const top = source.at(-1);
  if (top === undefined) {
    source.push(...afterReply);
    return { step: undefined, later: [] };
  }
  const reply = top.reply;
  const topBatch = editBatchOf(top);
  let count = 1;
  while (
    source.at(-1 - count) !== undefined &&
    ((options.wholeReply && reply !== undefined && source.at(-1 - count)?.reply === reply) ||
      (topBatch !== undefined && editBatchOf(source.at(-1 - count)!) === topBatch))
  )
    count += 1;
  const edits = source.splice(-count).reverse();

  const step = { written: [], removed: [], leftByMove: [], already: [], left: [], copies: [] } as {
    [Key in Exclude<keyof EditStep, "reply" | "kinds">]: EditStep[Key][number][];
  };
  const kinds = { changed: 0, new: 0, deleted: 0, moved: 0 };
  const done = new Set<ChatEditDelta>();
  const retry = new Set<ChatEditDelta>();
  const untouched = new Set<ChatEditDelta>();
  const selectedGroups: ChatEditDelta[][] = [];
  for (const group of groupsOfOneFile(edits, options.workspaceRoot)) {
    if (
      targets !== undefined &&
      !group.some((edit) => sidesOf(edit).some((side) => matchesTargetPath(options.workspaceRoot, side, targets)))
    ) {
      for (const edit of group) untouched.add(edit);
      continue;
    }
    selectedGroups.push([...group]);
  }

  // Phase 1: preflight every file group in memory before touching disk.
  // Union batches that share any file in the same reply so overlapping teams stay atomic together.
  const rawGroups = selectedGroups;
  const batchParent = new Map<object, object>();
  const findBatch = (b: object): object => {
    let cur = b;
    while (batchParent.has(cur) && batchParent.get(cur) !== cur) cur = batchParent.get(cur)!;
    batchParent.set(b, cur);
    return cur;
  };
  const unionBatches = (a: object, b: object): void => {
    const ra = findBatch(a);
    const rb = findBatch(b);
    if (ra !== rb) batchParent.set(rb, ra);
  };
  for (const group of rawGroups) {
    const seen = [...new Set(group.map(editBatchOf).filter((one): one is object => one !== undefined))];
    for (let i = 1; i < seen.length; i += 1) unionBatches(seen[0]!, seen[i]!);
  }

  const planned = rawGroups.map((group) => {
    const rawBatch = group.map(editBatchOf).find((one) => one !== undefined);
    return {
      group,
      batch: rawBatch === undefined ? undefined : findBatch(rawBatch),
      plan: planGroup(command, group, options),
    };
  });
  // Only retryable failures (changed-since / deleted-since) hold back an atomic batch for --force/retry;
  // permanently un-undoable entries (retry: false, e.g. >64 MB / link) are reported cleanly in the same pass
  // without splitting the rest of the batch across a second /undo call.
  const retryableFailedBatches = new Set<object>();
  for (const item of planned) {
    if ("left" in item.plan && item.plan.left.retry && item.batch !== undefined) {
      retryableFailedBatches.add(item.batch);
    }
  }
  const atomicBuckets = new Map<object, PlannedGroup[]>();
  const readySolo: PlannedGroup[] = [];
  for (const item of planned) {
    if ("left" in item.plan) {
      step.left.push(item.plan.left);
      if (item.plan.left.retry) for (const edit of item.group) retry.add(edit);
      continue;
    }
    if (item.batch !== undefined && retryableFailedBatches.has(item.batch)) {
      // Keep the entire atomic batch untouched & retryable when any sibling failed a retryable preflight.
      for (const edit of item.group) retry.add(edit);
      continue;
    }
    if (item.batch !== undefined) {
      const bucket = atomicBuckets.get(item.batch) ?? [];
      bucket.push(item.plan);
      atomicBuckets.set(item.batch, bucket);
    } else {
      readySolo.push(item.plan);
    }
  }

  const recordOutcome = (plans: readonly PlannedGroup[], outcomes: readonly AppliedGroup[]): void => {
    for (let i = 0; i < plans.length; i += 1) {
      const outcome = outcomes[i]!;
      for (const edit of plans[i]!.edits) done.add(edit);
      step.written.push(...outcome.written);
      step.removed.push(...outcome.removed);
      step.leftByMove.push(...outcome.leftByMove);
      step.already.push(...outcome.already);
      step.copies.push(...outcome.copies);
      for (const kind of ["changed", "new", "deleted", "moved"] as const)
        kinds[kind] += outcome.kinds[kind];
    }
  };

  // Phase 2: apply atomic multi-file batches with full cross-file rollback on any mid-apply write error.
  for (const bucket of atomicBuckets.values()) {
    const applied = applyPlansAtomically(command, bucket, options, dryRun);
    if ("left" in applied) {
      step.left.push(applied.left);
      if (applied.left.retry) for (const plan of bucket) for (const edit of plan.edits) retry.add(edit);
    } else {
      recordOutcome(bucket, applied.outcomes);
    }
  }
  for (const plan of readySolo) {
    const applied = applyPlansAtomically(command, [plan], options, dryRun);
    if ("left" in applied) {
      step.left.push(applied.left);
      if (applied.left.retry) for (const edit of plan.edits) retry.add(edit);
    } else {
      recordOutcome([plan], applied.outcomes);
    }
  }

  target.push(...edits.filter((edit) => done.has(edit)));
  const later = edits.filter((edit) => retry.has(edit)).reverse();
  const kept = edits.filter((edit) => untouched.has(edit)).reverse();
  // Preserve chronological order on `source`: untouched files from this reply + retriable ones + newer replies.
  source.push(...kept, ...later, ...afterReply);
  return { step: { ...step, reply, kinds }, later };
}

/** Undo or redo a single file (or move pair) cleanly without disturbing any other edited files. */
export const stepSingleFile = (
  command: "undo" | "redo",
  history: Pick<ChatEditHistory, "undoStack" | "redoStack">,
  workspaceRoot: string,
  filePath: string,
  force = false,
): EditStep | undefined =>
  stepEditHistory(command, history, { workspaceRoot, wholeReply: true, force, paths: [filePath] });

/** Whether `filePath` currently has an entry available to undo or redo. */
export function fileUndoState(
  history: Pick<ChatEditHistory, "undoStack" | "redoStack">,
  workspaceRoot: string,
  filePath: string,
): "undo" | "redo" | undefined {
  const targets = buildTargetSet(workspaceRoot, [filePath]);
  if (targets.size === 0) return undefined;
  const hasIn = (stack: readonly ChatEditDelta[]): boolean =>
    stack.some((edit) => sidesOf(edit).some((side) => matchesTargetPath(workspaceRoot, side, targets)));
  if (hasIn(history.undoStack)) return "undo";
  if (hasIn(history.redoStack)) return "redo";
  return undefined;
}

const PREVIEW_MAX_LINES = 60;

/** Compact unified diff preview for one file group's before→after change (bounded for fast rendering). */
function buildGroupDiff(
  displayPath: string,
  before: Content,
  after: Content,
  kind: UndoFileItem["kind"],
  oldPath?: string,
): { readonly diff: string; readonly added: number; readonly removed: number } {
  const isBinary =
    (before.bytes !== null && typeof before.bytes !== "string") ||
    (after.bytes !== null && typeof after.bytes !== "string");
  if (isBinary) {
    return {
      diff: `diff --git a/${displayPath} b/${displayPath}\nBinary files a/${displayPath} and b/${displayPath} differ\n`,
      added: 0,
      removed: 0,
    };
  }
  const beforeText = (before.bytes as string | null) ?? "";
  const afterText = (after.bytes as string | null) ?? "";
  const header =
    kind === "moved" && oldPath !== undefined
      ? [
          `diff --git a/${oldPath} b/${displayPath}`,
          `rename from ${oldPath}`,
          `rename to ${displayPath}`,
          `--- a/${oldPath}`,
          `+++ b/${displayPath}`,
        ]
      : kind === "new"
        ? [
            `diff --git a/${displayPath} b/${displayPath}`,
            "new file mode 100644",
            "--- /dev/null",
            `+++ b/${displayPath}`,
          ]
        : kind === "deleted"
          ? [
              `diff --git a/${displayPath} b/${displayPath}`,
              "deleted file mode 100644",
              `--- a/${displayPath}`,
              "+++ /dev/null",
            ]
          : [
              `diff --git a/${displayPath} b/${displayPath}`,
              `--- a/${displayPath}`,
              `+++ b/${displayPath}`,
            ];
  if (beforeText === afterText) {
    return { diff: `${header.join("\n")}\n`, added: 0, removed: 0 };
  }
  const { removed, added } = computeLineDiff(beforeText, afterText);
  const oldLines = beforeText.length > 0 ? beforeText.split("\n") : [];
  const newLines = afterText.length > 0 ? afterText.split("\n") : [];
  // Find first differing line for accurate hunk start line numbers.
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix += 1;
  const ctxStart = Math.max(0, prefix - 2);
  const ctxBefore = oldLines.slice(ctxStart, prefix);
  const ctxAfterStart = prefix + removed.length;
  const ctxAfter = oldLines.slice(ctxAfterStart, Math.min(oldLines.length, ctxAfterStart + 2));
  const hunkLines = [
    ...ctxBefore.map((l) => ` ${l}`),
    ...removed.slice(0, PREVIEW_MAX_LINES).map((l) => `-${l}`),
    ...added.slice(0, PREVIEW_MAX_LINES).map((l) => `+${l}`),
    ...ctxAfter.map((l) => ` ${l}`),
  ];
  const oldStart = oldLines.length === 0 ? 0 : ctxStart + 1;
  const newStart = newLines.length === 0 ? 0 : ctxStart + 1;
  const oldCount = ctxBefore.length + removed.length + ctxAfter.length;
  const newCount = ctxBefore.length + added.length + ctxAfter.length;
  const hunk = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
  return {
    diff: [...header, hunk, ...hunkLines, ""].join("\n"),
    added: added.length,
    removed: removed.length,
  };
}

/**
 * Inspects every file changed in the top undoable reply (dry-run, zero disk mutation) so `/undo`
 * can present a scannable per-file selector with live diff previews and conflict indicators.
 */
export function listUndoFiles(
  history: Pick<ChatEditHistory, "undoStack">,
  workspaceRoot: string,
): readonly UndoFileItem[] {
  const source = history.undoStack;
  if (source.length === 0) return [];
  const reply = source.at(-1)?.reply;
  let count = 1;
  while (reply !== undefined && source.at(-1 - count)?.reply === reply) count += 1;
  const edits = source.slice(-count).reverse();
  const items: UndoFileItem[] = [];
  for (const group of groupsOfOneFile(edits, workspaceRoot)) {
    const tracks = new Map<string, { readonly path: string; readonly first: Content; last: Content }>();
    for (const side of group.flatMap(sidesOf)) {
      const file = fileOf(workspaceRoot, side);
      const from = contentOf(side, true);
      const to = contentOf(side, false);
      const existing = tracks.get(file);
      if (existing === undefined) {
        tracks.set(file, { path: shownName(workspaceRoot, side), first: from, last: to });
      } else {
        existing.last = to;
      }
    }
    const list = [...tracks.values()];
    if (list.length === 0) continue;
    const kinds = kindsOf(list.map((t) => [t.last, t.first]));
    const kind: UndoFileItem["kind"] =
      kinds.moved > 0 ? "moved" : kinds.new > 0 ? "new" : kinds.deleted > 0 ? "deleted" : "changed";
    const fromTrack = list.find((t) => t.last.bytes !== null && t.first.bytes === null);
    const toTrack = list.find((t) => t.first.bytes !== null) ?? list[0]!;
    const displayPath =
      kind === "moved" && fromTrack !== undefined && fromTrack.path !== toTrack.path
        ? `${fromTrack.path} → ${toTrack.path}`
        : toTrack.path;
    const beforeContent = kind === "moved" && fromTrack !== undefined ? fromTrack.last : toTrack.last;
    const afterContent = toTrack.first;
    const { diff, added, removed } = buildGroupDiff(
      toTrack.path,
      beforeContent,
      afterContent,
      kind,
      fromTrack?.path,
    );
    const outcome = planGroup("undo", group, { workspaceRoot, wholeReply: true, force: false });
    const conflict =
      "left" in outcome
        ? { why: outcome.left.why, force: outcome.left.force, gone: outcome.left.gone }
        : undefined;
    items.push({
      path: displayPath,
      paths: list.map((t) => t.path),
      kind,
      added,
      removed,
      diff,
      ...(conflict !== undefined ? { conflict } : {}),
    });
  }
  return items;
}

/** The changes in groups, each with all changes to its files; a move ties its two files together. */
function groupsOfOneFile(
  edits: readonly ChatEditDelta[],
  workspaceRoot: string,
): readonly (readonly ChatEditDelta[])[] {
  let groups: { readonly keys: ReadonlySet<string>; readonly edits: readonly ChatEditDelta[] }[] =
    [];
  for (const edit of edits) {
    const keys = sidesOf(edit).map((one) => fileOf(workspaceRoot, one));
    const its = groups.filter((group) => keys.some((key) => group.keys.has(key)));
    groups = [
      ...groups.filter((group) => !its.includes(group)),
      {
        keys: new Set([...its.flatMap((group) => [...group.keys]), ...keys]),
        edits: [...its.flatMap((group) => group.edits), edit],
      },
    ];
  }
  return groups.map((group) => edits.filter((edit) => group.edits.includes(edit)));
}

interface Content {
  /** Null is no file. */
  readonly bytes: string | Uint8Array | null;
  readonly mode?: number;
  readonly hash: string;
}

/** One file on its way through the changes of a group. */
interface Track {
  readonly path: string;
  readonly file: string;
  /** It lies outside the open folder, and the person had allowed the change. */
  readonly outside: boolean;
  readonly first: Content;
  readonly hashes: Set<string>;
  last: Content;
}

type AppliedGroup = Omit<EditStep, "left" | "reply">;
type TrackNow = Track & { readonly now: FileNow; readonly hash: string };
interface PlannedGroup {
  readonly edits: readonly ChatEditDelta[];
  readonly paths: readonly string[];
  readonly files: readonly TrackNow[];
  readonly todo: readonly TrackNow[];
  readonly gone: readonly TrackNow[];
  readonly changed: string | undefined;
  readonly ordered: readonly TrackNow[];
}
type PlanOutcome = { readonly left: LeftFiles } | PlannedGroup;

function planGroup(
  command: "undo" | "redo",
  edits: readonly ChatEditDelta[],
  { workspaceRoot, force }: StepOptions,
): PlanOutcome {
  const nameOf = (one: ChatEditSide): string => shownName(workspaceRoot, one);
  const paths = [...new Set(edits.flatMap(sidesOf).map(nameOf))];
  const leave = (
    at: string,
    why: string,
    retry = true,
    canForce = false,
    gone = false,
  ): PlanOutcome => ({
    left: {
      paths,
      why: paths.length === 1 ? why : `${at}: ${why}`,
      retry,
      force: canForce && !force,
      at,
      gone,
      outside: edits.every((edit) => edit.outside === true),
    },
  });
  const lost = edits.find((edit) => edit.cannotUndo !== undefined);
  if (lost !== undefined) return leave(nameOf(lost), lost.cannotUndo!, false);

  const deleted =
    command === "redo" ? edits.flatMap((edit) => deletedBefore.get(edit) ?? [])[0] : undefined;
  if (deleted !== undefined && !force) return leave(deleted, DELETED_BEFORE_UNDO, true, true, true);

  // Go through the changes in memory first. Nothing is written when one of them does not fit.
  const tracks = new Map<string, Track>();
  let between: string | undefined;
  for (const one of edits.flatMap(sidesOf)) {
    const [from, to] = [contentOf(one, command === "undo"), contentOf(one, command !== "undo")];
    const file = fileOf(workspaceRoot, one);
    const track = tracks.get(file) ?? {
      path: nameOf(one),
      file,
      outside: one.outside === true,
      first: from,
      last: from,
      hashes: new Set<string>(),
    };
    if (track.last.hash !== from.hash) between ??= track.path;
    track.hashes.add(from.hash).add(to.hash);
    track.last = to;
    tracks.set(file, track);
  }
  const outside = [...tracks.values()].find(
    (one) => !one.outside && !landsInWorkspace(workspaceRoot, one.file),
  );
  if (outside !== undefined) return leave(outside.path, NOT_IN_WORKSPACE);

  const files = [...tracks.values()].map((track) => {
    const now = readNow(track.file, true);
    return { ...track, now, hash: hashOf(now) };
  });
  const todo = files.filter((one) => one.hash !== one.last.hash);
  // A file that was there after Omega and is not now: deleted since. That is as wanted only when nothing is left to do.
  const gone = files.filter((one) => one.hash === NO_FILE && one.first.hash !== NO_FILE);
  const isGone = todo.length > 0 && gone.length > 0;
  const since = (isGone ? gone[0] : files.find((one) => !one.hashes.has(one.hash)))?.path;
  const doubt = command === "undo" ? edits.find((edit) => edit.doubt !== undefined) : undefined;
  const changed = since ?? between ?? (doubt === undefined ? undefined : nameOf(doubt));
  if (changed !== undefined && !force) {
    const why = isGone
      ? DELETED_SINCE
      : since !== undefined
        ? CHANGED_SINCE
        : between !== undefined
          ? CHANGED_BETWEEN
          : doubt!.doubt!;
    return leave(changed, why, true, true, isGone);
  }

  // Write first, remove then: a move that stops halfway has lost nothing.
  const ordered = [
    ...todo.filter((one) => one.last.bytes !== null),
    ...todo.filter((one) => one.last.bytes === null),
  ];
  return { edits, paths, files, todo, gone, changed, ordered };
}

function applyPlansAtomically(
  command: "undo" | "redo",
  plans: readonly PlannedGroup[],
  { workspaceRoot, force }: StepOptions,
  dryRun: boolean,
): { readonly left: LeftFiles } | { readonly outcomes: readonly AppliedGroup[] } {
  const allPaths = [...new Set(plans.flatMap((plan) => plan.paths))];
  const allOutside = plans.every((plan) => plan.edits.every((edit) => edit.outside === true));
  const leaveAll = (
    at: string,
    why: string,
    rollbackFailed?: readonly string[],
  ): { readonly left: LeftFiles } => ({
    left: {
      paths: allPaths,
      why: allPaths.length === 1 ? why : `${at}: ${why}`,
      retry: true,
      force: false,
      at,
      gone: false,
      outside: allOutside,
      ...(rollbackFailed !== undefined && rollbackFailed.length > 0 ? { rollbackFailed } : {}),
    },
  });

  // Save all --force backup copies before modifying any file.
  const copiesByPlan: string[][] = plans.map(() => []);
  try {
    if (!dryRun) {
      for (let i = 0; i < plans.length; i += 1) {
        const plan = plans[i]!;
        if (plan.changed === undefined) continue;
        for (const one of plan.todo) {
          if (one.now.kind !== "none")
            copiesByPlan[i]!.push(keepCopy(workspaceRoot, one.file, one.outside));
        }
      }
    }
  } catch (error) {
    const at = plans.find((plan) => plan.changed !== undefined)?.changed ?? allPaths[0] ?? "";
    return leaveAll(at, (error as Error).message);
  }

  // Write all restored files across the batch first, then remove newly-created files; roll back every applied file on error.
  const writes = plans.flatMap((plan) => plan.ordered.filter((one) => one.last.bytes !== null));
  const removals = plans.flatMap((plan) => plan.ordered.filter((one) => one.last.bytes === null));
  const sequence = [...writes, ...removals];
  const applied: TrackNow[] = [];
  let activePath = allPaths[0] ?? "";
  try {
    for (const one of dryRun ? [] : sequence) {
      activePath = one.path;
      if (one.outside) putOutside(one.file, one.last, one.hash);
      else
        putWorkspaceSafe(
          workspaceRoot,
          one.file,
          one.last,
          one.now.kind === "none" || one.first.mode !== one.last.mode,
        );
      applied.push(one);
    }
  } catch (error) {
    const rollbackFailed: string[] = [];
    for (const one of [...applied].reverse()) {
      try {
        const prev = one.now;
        if (prev.kind === "other") {
          rollbackFailed.push(one.path);
          continue;
        }
        if (one.outside) {
          changePinned(one.file, () => {
            if (prev.kind === "none") return null;
            const bytes = typeof prev.bytes === "string" ? Buffer.from(prev.bytes) : prev.bytes;
            return { bytes, ...(prev.mode === undefined ? {} : { mode: prev.mode }) };
          });
        } else if (prev.kind === "none") {
          putWorkspaceSafe(workspaceRoot, one.file, { bytes: null }, false);
        } else {
          putWorkspaceSafe(
            workspaceRoot,
            one.file,
            { bytes: prev.bytes, ...(prev.mode === undefined ? {} : { mode: prev.mode }) },
            true,
          );
        }
      } catch {
        rollbackFailed.push(one.path);
      }
    }
    const failedRollback = [...new Set(rollbackFailed)];
    return leaveAll(
      activePath,
      `it could not be read or written: ${(error as Error).message}`,
      failedRollback,
    );
  }

  const outcomes: AppliedGroup[] = plans.map((plan, index) => {
    if (command === "undo" && !dryRun) {
      for (const edit of plan.edits)
        deletedBefore.set(
          edit,
          plan.gone.map((one) => one.path),
        );
    }
    const kinds = kindsOf(
      plan.ordered.map((one) => (command === "undo" ? [one.last, one.first] : [one.first, one.last])),
    );
    const removed = plan.ordered.filter((one) => one.last.bytes === null);
    const places = plan.edits.flatMap((edit) =>
      edit.also === undefined ? [] : [fileOf(workspaceRoot, command === "undo" ? edit.also : edit)],
    );
    return {
      written: plan.ordered.filter((one) => one.last.bytes !== null).map((one) => one.path),
      removed: removed.map((one) => one.path),
      leftByMove:
        kinds.moved > 0
          ? removed.filter((one) => places.includes(one.file)).map((one) => one.path)
          : [],
      already: plan.todo.length === 0 ? plan.files.map((one) => one.path) : [],
      copies: copiesByPlan[index]!,
      kinds,
    };
  });
  void force;
  return { outcomes };
}

/** `files`: each as it was before the answer and as the answer left it. Files that a move ties together are one group. */
function kindsOf(files: readonly (readonly Content[])[]): EditStep["kinds"] {
  const [was, is] = [0, 1].map((side) => files.filter((one) => one[side]!.bytes !== null).length);
  const both = files.filter(([before, after]) => before!.bytes !== null && after!.bytes !== null);
  const moved = Math.min(was! - both.length, is! - both.length);
  return {
    changed: both.length,
    new: is! - both.length - moved,
    deleted: was! - both.length - moved,
    moved,
  };
}

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const DIRECTORY_FLAG = constants.O_DIRECTORY ?? 0;

/**
 * Verifies every parent directory segment from `workspaceRoot` down to `path.dirname(file)` without
 * following symlinks or entering `.git`, creating missing segments only when `createMissing` is true.
 */
function ensureVerifiedParent(
  workspaceRoot: string,
  file: string,
  createMissing: boolean,
): { readonly realRoot: string; readonly realParent: string } | undefined {
  if (!landsInWorkspace(workspaceRoot, file)) throw new NotChanged(NOT_IN_WORKSPACE);
  const resolvedRoot = path.resolve(workspaceRoot);
  const realRoot = realpathSync.native(resolvedRoot);
  const targetDir = path.dirname(path.resolve(file));
  let relDir = path.relative(realRoot, targetDir);
  if (relDir.startsWith("..") || path.isAbsolute(relDir)) {
    relDir = path.relative(resolvedRoot, targetDir);
  }
  if (relDir.startsWith("..") || path.isAbsolute(relDir)) throw new NotChanged(NOT_IN_WORKSPACE);
  const segments = relDir === "" || relDir === "." ? [] : relDir.split(path.sep).filter(Boolean);
  let cur = realRoot;
  for (const segment of segments) {
    if (segment.toLowerCase() === ".git") throw new NotChanged(NOT_IN_WORKSPACE);
    cur = path.join(cur, segment);
    const seen = lstatSync(cur, { throwIfNoEntry: false });
    if (seen === undefined) {
      if (!createMissing) return undefined;
      mkdirSync(cur);
      const created = lstatSync(cur);
      if (created.isSymbolicLink() || !created.isDirectory())
        throw new NotChanged("a folder on the path is a link");
    } else if (seen.isSymbolicLink()) {
      throw new NotChanged("a folder on the path is a link");
    } else if (!seen.isDirectory()) {
      throw new NotChanged("a folder on the path is not a directory");
    }
  }
  const realParent = realpathSync.native(cur);
  const checkRel = path.relative(realRoot, realParent);
  if (checkRel.startsWith("..") || path.isAbsolute(checkRel)) throw new NotChanged(NOT_IN_WORKSPACE);
  return { realRoot, realParent };
}

/**
 * Revalidates parent and target without following symlinks right before write/unlink, using a pinned
 * `O_DIRECTORY | O_NOFOLLOW` parent fd and atomic `O_NOFOLLOW` temp-file + `fchmodSync` + `renameSync`
 * so a symlink swap after preflight can never escape the workspace.
 */
export function putWorkspaceSafe(
  workspaceRoot: string,
  file: string,
  content: Pick<Content, "bytes" | "mode">,
  setMode: boolean,
): void {
  const creating = content.bytes !== null;
  const verified = ensureVerifiedParent(workspaceRoot, file, creating);
  if (verified === undefined) return;
  const { realParent } = verified;
  const base = path.basename(file);
  if (base === "" || base === "." || base === ".." || base.toLowerCase() === ".git") {
    throw new NotChanged(NOT_IN_WORKSPACE);
  }
  const runInDir = (
    at: (entry: string) => string,
    stillThere: (tmp?: string, ino?: number) => void,
  ): void => {
    const target = at(base);
    stillThere();
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (existing?.isSymbolicLink() === true) throw new NotChanged("it is a link");
    if (existing !== undefined && !existing.isFile()) throw new NotChanged("it is not a regular file");
    if (content.bytes === null) {
      if (existing !== undefined) {
        stillThere();
        unlinkSync(target);
      }
      return;
    }
    const temporary = at(`.omega-undo-${randomBytes(8).toString("hex")}.tmp`);
    const handle = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
      0o600,
    );
    try {
      try {
        stillThere(temporary, fstatSync(handle).ino);
        writeFileSync(handle, content.bytes);
        const mode =
          setMode && content.mode !== undefined
            ? content.mode
            : existing !== undefined
              ? existing.mode & 0o7777
              : content.mode;
        if (mode !== undefined) fchmodSync(handle, mode);
      } finally {
        closeSync(handle);
      }
      stillThere();
      if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
        throw new NotChanged("it is a link");
      }
      renameSync(temporary, target);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  };

  if (process.platform === "win32") {
    const stillThere = (): void => {
      if (realpathSync.native(realParent) !== realParent || !landsInWorkspace(workspaceRoot, file))
        throw new NotChanged("its folder is another one than before");
    };
    runInDir((entry) => path.join(realParent, entry), stillThere);
    return;
  }

  const dirFd = openSync(realParent, constants.O_RDONLY | DIRECTORY_FLAG | NO_FOLLOW);
  try {
    const through = `/proc/self/fd/${dirFd}`;
    let fdReal: string | undefined;
    if (process.platform === "linux") {
      try {
        fdReal = readlinkSync(through);
      } catch {
        fdReal = undefined;
      }
    }
    if (fdReal !== undefined) {
      if (fdReal !== realParent) throw new NotChanged("its folder is another one than before");
      runInDir(
        (entry) => `${through}/${entry}`,
        () => undefined,
      );
      return;
    }
    const own = fstatSync(dirFd);
    const stillThere = (inside?: string, ino?: number): void => {
      const now = statSync(realParent);
      if (realpathSync.native(realParent) !== realParent || now.dev !== own.dev || now.ino !== own.ino)
        throw new NotChanged("its folder is another one than before");
      if (inside !== undefined && lstatSync(inside, { throwIfNoEntry: false })?.ino !== ino)
        throw new NotChanged("its folder is another one than before");
    };
    runInDir((entry) => path.join(realParent, entry), stillThere);
  } finally {
    closeSync(dirFd);
  }
}

/** The same for a file outside the open folder: only through its own folder, and only over what was looked at. */
function putOutside(file: string, content: Pick<Content, "bytes" | "mode">, seen: string): void {
  changePinned(file, (now) => {
    if ((now === undefined ? NO_FILE : sha256(now.bytes)) !== seen)
      throw new NotChanged("it changed just now");
    if (content.bytes === null) return null;
    const bytes = typeof content.bytes === "string" ? Buffer.from(content.bytes) : content.bytes;
    return { bytes, ...(content.mode === undefined ? {} : { mode: content.mode }) };
  });
}

const sha256 = (content: string | Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");
const NO_FILE = "no file";
const hashOf = (now: FileNow): string =>
  now.kind === "file" ? sha256(now.bytes) : now.kind === "none" ? NO_FILE : now.why;

function contentOf(one: ChatEditSide, after: boolean): Content {
  const text = after ? one.after : one.before;
  const mode = after ? one.afterMode : one.beforeMode;
  const bytes = text === null ? null : ((after ? one.afterBytes : one.beforeBytes) ?? text);
  return {
    bytes,
    hash: bytes === null ? NO_FILE : sha256(bytes),
    ...(mode !== undefined ? { mode } : {}),
  };
}

const NAMES_SHOWN = 3;
const andMore = (count: number): string => (count > 0 ? ` and ${count} more` : "");
/** The first names of a list, and how many more there are. */
export const named = (paths: readonly string[]): string =>
  paths.slice(0, NAMES_SHOWN).join(", ") + andMore(paths.length - NAMES_SHOWN);

/** What the chat says about a step. `asked`: the question before it has told all but the outcome. */
export function describeEditStep(command: "undo" | "redo", step: EditStep, asked = false): string {
  const { written, already, copies } = step;
  const removed = step.removed.filter((name) => !step.leftByMove.includes(name));
  const reasons = new Map<string, string[]>();
  for (const { paths, why } of step.left) reasons.set(why, [...(reasons.get(why) ?? []), ...paths]);
  const left = [...reasons].map(([why, paths]) => `${named(paths)}: ${why}`).join("; ");
  const rollbackFailed = [...new Set(step.left.flatMap((one) => one.rollbackFailed ?? []))];
  const rollbackNote =
    rollbackFailed.length > 0 ? `could not roll back: ${rollbackFailed.join(", ")}` : undefined;
  const canForce = step.left.filter((one) => one.force);
  const hint =
    canForce.length > 0
      ? forceHint(
          command,
          canForce.some((one) => !one.gone),
          canForce.every((one) => one.outside),
        )
      : undefined;
  const again = `Run /${command} again for the message ${command === "undo" ? "before" : "after"} it`;
  const count = written.length + removed.length;
  if (count > 0) {
    // At least one name of each kind, and three in all.
    const gone = removed.slice(0, Math.max(1, NAMES_SHOWN - written.length));
    const back = written.slice(0, NAMES_SHOWN - gone.length);
    const what = [
      ...(back.length > 0
        ? [`${command === "undo" ? "restored" : "reapplied"} ${back.join(", ")}`]
        : []),
      ...(gone.length > 0 ? [`removed ${gone.join(", ")}`] : []),
    ].join("; ");
    return [
      `${command === "undo" ? "↩ undid" : "↪ redid"} ${count} file change${count === 1 ? "" : "s"}: ${what}${andMore(count - back.length - gone.length)}`,
      ...(left === ""
        ? []
        : [
            asked
              ? `left as it is: ${named(step.left.flatMap(({ paths }) => paths))}`
              : `left alone: ${left}`,
          ]),
      ...(rollbackNote === undefined ? [] : [rollbackNote]),
      ...(already.length === 0 ? [] : [`already so: ${named(already)}`]),
      ...(command === "undo" ? ["/redo to reapply"] : []),
      ...(copies.length === 0 ? [] : [keptCopyNote(copies)]),
      ...(hint === undefined || asked ? [] : [hint]),
    ].join(" · ");
  }
  if (left === "")
    return `nothing to ${command} in the last message: ${named(already)} ${already.length === 1 ? "is" : "are"} already as ${command === "undo" ? "before" : "after"} it. Nothing was changed. ${again}`;
  const next = hint ?? (step.left.some((one) => one.retry) ? undefined : again);
  if (rollbackNote !== undefined) {
    return `couldn't ${command} ${left}; ${rollbackNote}${next === undefined ? "" : `. ${next}`}`;
  }
  return `couldn't ${command} ${left}. Nothing was changed${next === undefined ? "" : `. ${next}`}`;
}
