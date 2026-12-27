import path from "node:path";
import { nameOnScreen } from "../terminal-text-sanitizer.js";
import { useEffect, useReducer, useState, type ReactNode } from "react";
import { cellWidth, headOf } from "../cell-width.js";
import { fmtTokens, modelOnScreen } from "./components/StatusBar.js";
import {
  BottomList,
  otherRows,
  useListPaste,
  type BottomChoice,
} from "./components/BottomList.js";
import { insideFrame } from "./components/ListFrame.js";
import { changedFiles, diffRows, plainRows, type DiffRow } from "./diff-rows.js";
import { contextOnScreen, levelNow, workWords } from "./bottom-rows.js";
import { type Job, jobFar, jobKindWords, type JobPage, type JobsNow, jobStateWords, sumWords } from "./agent-groups.js";
import type { FileChoice, NoScreen } from "./open-file.js";
import { type FileLines, type FileOfChat, type FilesOfChat, isPage } from "./answer-files.js";
import type { TrayEntry, TrayState } from "./background-tray.js";
import { openHelpers } from "./team-now.js";
import { wrapWords } from "./components/approval-card-text.js";
import { count } from "./step-words.js";
import type { ChatTuiController, TuiAccessQuestion, TuiStatus, WithTheme } from "./types.js";
import type { TeamBoardHandle } from "./use-team-board.js"; import { hasTextBehindIt, type LookedPage, LookPage, pageFor, useLookedPages } from "./look/look-page.js"; import type { RunTally } from "./run-status.js";
import { subscribeMotion, type MotionLevel } from "./motion.js";

type Page =
  /** `at`: the line that the person comes back to. */
  | { readonly kind: "all"; readonly at?: string }
  /** `isFromRows`: it was opened from the rows below the message box, and Esc leads back there. */
  | { readonly kind: "work"; readonly id: string; readonly isFromRows?: true }
  /** Every swarm, workflow, plan, agent and command, where not all of them have a row below the message box. */
  | { readonly kind: "jobs" }
  | { readonly kind: "files"; readonly list: FilesOfChat; readonly at?: string }
  /** `lines`: what Omega changed in it, put together when the page opens. */
  | {
      readonly kind: "file";
      readonly file: FileOfChat;
      readonly list: FilesOfChat;
      readonly lines?: FileLines | undefined;
      /** The person came from the first list, and Esc leads back there. */
      readonly isFromFirst?: true;
    }
  | LookedPage
  | { readonly kind: "copy" }
  | { readonly kind: "context" }
  /** Words are looked for in the chat: components/FindBar.tsx stands in place of a list. */
  | { readonly kind: "find" };

export interface BottomListSeams extends WithTheme {
  readonly motion: MotionLevel;
  readonly status: TuiStatus;
  readonly tally?: RunTally;
  readonly tray: TrayState;
  /** The one picture of all jobs, as the rows below the message box show it. */
  readonly jobs: JobsNow;
  /** Opens one of them in the place of the chat. */
  readonly openJob: (page: JobPage) => void;
  readonly team: TeamBoardHandle;
  readonly columns: number;
  readonly rows: number;
  readonly onText: (text: string) => void;
  readonly onPaste: (text: string) => void;
  readonly openSteps: () => void;
  /** The reader of the whole chat, also of what was said before it was opened again. */
  readonly openWholeChat: () => void;
  /** The board of the helpers: what each one does, and the way to stop them, which asks first. */
  readonly openHelpers: () => void;
  /** What Omega may do: the levels, and what was allowed in this chat. */
  readonly openPermissions: () => void;
  /** The list of `/model`. */
  readonly openModels: () => void;
  /** What helps while a sign-in waits in the browser (sign-in-wait-rows.ts). */
  readonly signInWait?: readonly BottomChoice[] | undefined;
  /** The connected tool that wants the person to sign in again. */
  readonly signInAgain?: { readonly name: string; readonly run: () => void } | undefined;
  readonly stopWork: (process: string) => void;
  /** The chat waits for a `!` line no longer, and it runs on. */
  readonly letGoWork: (process: string) => void;
  readonly showWork: (process: string) => void;
  readonly shorten: () => void;
  /** This chat cannot be saved now: where a copy of it can go. `file` is missing when only the person knows a place. */
  readonly unsaved?: { readonly file?: string } | undefined;
  readonly copyTo: (file: string) => void;
  /** The person writes the place. */
  readonly copyElsewhere: () => void;
  /** The cost limit of the chat; undefined without one. Enter on its line asks for another limit. */
  readonly money: ReturnType<NonNullable<ChatTuiController["money"]>>;
  readonly ask: (question: TuiAccessQuestion) => void;
  /** The line that finds words in the chat. */
  readonly findText: string | undefined;
  /** Opens the search where it does not stand in place of the message box. */
  readonly onFind?: (() => void) | undefined;
  /** The files that this chat names and that are there. They are looked up when the person asks. */
  readonly files: () => FilesOfChat;
  /** What can be done with one of them here; the first is marked. */
  readonly fileChoices: (file: FileOfChat) => readonly FileChoice[];
  /** Nothing opens on this computer: why, and the path as the person needs it. */
  readonly noScreen?: NoScreen | undefined;
  /** The page, picture or document that the last answer is about. */
  readonly toOpen?: FileOfChat | undefined;
  /** All changed lines of a file, over the chat. `back`: the page that comes back after them. */
  readonly showLines: (file: FileOfChat, lines: FileLines, back: Page) => void;
  /** Per-file undo/redo availability & actions for files Omega changed (FILES.md 5.2 #2). */
  readonly canUndoFile?: ((filePath: string) => "undo" | "redo" | undefined) | undefined;
  readonly undoFile?: ((filePath: string) => void) | undefined;
  readonly redoFile?: ((filePath: string) => void) | undefined;
}

export interface BottomListHandle {
  readonly isOpen: boolean;
  readonly open: () => void;
  readonly list: ReactNode;
}

const processOf = ({ id }: TrayEntry): string => id.replace(/^(?:task|shell|mcp|activity):/u, "");

/** A path that is too long loses its beginning: the name of the file is what a person looks for. */
function endOf(name: string, cells: number): string {
  if (cellWidth(name) <= cells) return name;
  const signs = [...name];
  let room = cells - 1;
  let from = signs.length;
  while (from > 0 && room >= cellWidth(signs[from - 1]!)) room -= cellWidth(signs[(from -= 1)]!);
  return `…${signs.slice(from).join("")}`;
}

/** A whole path, however long: it is there to be read. */
function inRows(text: string, width: number): readonly string[] {
  const rows: string[] = [];
  for (let rest = text; rest !== ""; ) {
    const row = headOf(rest, width) || rest;
    rows.push(row);
    rest = rest.slice(row.length);
  }
  return rows;
}

/** What the `title` of the page leaves out of a command, such as the loop round it, or its end. */
function wholeLine(line: string | undefined, title: string, width: number): readonly string[] {
  if (line === undefined || title.startsWith(`${line} · `)) return [];
  const rows = inRows(line, width);
  return rows.length <= 4 ? rows : [...rows.slice(0, 3), `${headOf(rows[3]!, width - 1)}…`];
}

/** `src/cart.ts · changed, +12 −3`: a name that is too long gives way to what was done with the file. */
function fileInWords({ name, word }: FileOfChat, cells: number): string {
  const end = word === undefined ? "" : ` · ${word}`;
  return `${endOf(nameOnScreen(name), Math.max(8, cells - cellWidth(end)))}${end}`;
}

/** `checkout · swarm of 5 · 4 working · 1 of 5 done`. */
function jobInWords(job: Job, now: number): string {
  const { done, rest, failed } = jobFar(job, now);
  const far = `${done === undefined ? "" : `${done} `}${rest}${failed === undefined ? "" : `, ${failed}`}`;
  return [nameOnScreen(job.name), jobKindWords(job), jobStateWords(job).words, far].join(" · ");
}

/** The changed lines of a file that are looked at for its page. */
const PEEK_CHARS = 20_000;

/** The first changed lines that have room, and whether these are all. */
function linesInRoom(
  lines: FileLines,
  width: number,
  room: number,
): { readonly rows: readonly DiffRow[]; readonly isWhole: boolean } {
  const [file] = changedFiles(lines.diff);
  if (file === undefined) return { rows: [], isWhole: true };
  const part = { ...file, text: file.text.slice(0, PEEK_CHARS) };
  const all = plainRows(diffRows([part], width, !lines.hasNumbers));
  if (all.length <= room && part.text.length === file.text.length)
    return { rows: all, isWhole: true };
  return { rows: all.slice(0, Math.max(0, room)), isWhole: false };
}

/** One unit for all parts: beside `6.2k` a `378` reads like something else. How the whole divides is always an estimate. */
const thousands = (tokens: number): string =>
  tokens >= 10_000 ? fmtTokens(tokens) : `${Math.max(0.1, tokens / 1_000).toFixed(1)}k`;

/** The list that Down opens from the message: what runs, the steps, the files, the model, what Omega may do, and how much context is left. */
export function useBottomList(): readonly [Page | undefined, (page: Page | undefined) => void] {
  return useLookedPages(useState<Page | undefined>(undefined));
}

export function BottomLists({
  page,
  turnTo,
  ...seams
}: BottomListSeams & { readonly page: Exclude<Page, { readonly kind: "find" }>; readonly turnTo: (page: Page | undefined) => void }) {
  const { theme, status, tray, team, columns, rows, money } = seams;
  const now = Date.now();
  const works = tray.entries.filter((entry) => entry.status === "running");
  // The row below goes on counting, so the list and the question about one of them do too.
  const [, draw] = useReducer((drawn: number) => drawn + 1, 0);
  const isCounting = works.length > 0;
  const { motion } = seams;
  useEffect(
    () => subscribeMotion({ level: motion, baseMs: 1000, essential: true, active: isCounting, onTick: draw }),
    [motion, isCounting],
  );
  const boards = team.boards.boards.filter((board) => board.exists && board.endedAt === undefined);
  // Helpers in the background are tasks of the tray, each with a line of its own.
  const helpers = boards.reduce((sum, board) => sum + openHelpers(board, "of the message"), 0);
  // Between two helpers, and while it is put together, a team works too.
  const isTeam =
    helpers === 0 && boards.some((board) => board.over === undefined && openHelpers(board) === 0);
  const they = isTeam ? "a team" : helpers === 1 ? "1 agent" : `${helpers} agents`;
  const close = (then?: () => void) => (): void => {
    turnTo(undefined);
    then?.();
  };
  const paste = useListPaste(
    (text) => {
      turnTo(undefined);
      seams.onText(text);
    },
    (text) => {
      turnTo(undefined);
      seams.onPaste(text);
    },
  );
  const common = {
    theme,
    columns,
    rows,
    paste,
  };
  const back = (at: string) => (): void => (page.kind === "work" && page.isFromRows === true ? turnTo(undefined) : turnTo({ kind: "all", at }));
  const work = page.kind === "work" ? works.find((entry) => entry.id === page.id) : undefined;
  if (page.kind === "work" && work !== undefined)
    return (
      <BottomList
        key="work"
        {...common}
        title={workWords(work, now)}
        {...(work.kind === "shell" ? { facts: [...wholeLine(work.line, workWords(work, now), insideFrame(columns)), ...(work.detail !== undefined ? [work.detail] : [])] } : {})}
        choices={[
          // What cannot be taken back is never marked at the start: Enter held a moment longer would do it.
          ...(work.kind === "task"
            ? [
                {
                  id: "show",
                  text: "Show what it does",
                  onChoose: close(() => seams.showWork(processOf(work))),
                },
              ]
            : []),
          { id: "back", text: "Let it run", onChoose: back(work.id) },
          ...(work.holdsChat === true
            ? [
                {
                  id: "let-go",
                  text: "Go on talking while it runs",
                  onChoose: close(() => seams.letGoWork(processOf(work))),
                },
              ]
            : []),
          ...(work.kind === "task" || work.kind === "shell"
            ? [
                {
                  id: "stop",
                  text: "Stop it",
                  onChoose: close(() => seams.stopWork(processOf(work))),
                },
              ]
            : []),
        ]}
        onBack={back(work.id)}
      />
    );
  if (page.kind === "jobs") {
    const { jobs, sum } = seams.jobs;
    const said = sumWords(sum);
    return (
      <BottomList
        key="jobs"
        {...common}
        title={[said.needsYou, said.forms[0], said.failed, said.stopped, said.commands].filter((part) => part !== undefined).join(" · ")}
        choices={jobs.map((job) => ({ id: job.id, text: jobInWords(job, now), onChoose: () => seams.openJob(job.open) }))}
        onBack={close()}
      />
    );
  }
  if (page.kind === "files") {
    const { files, isCut } = page.list;
    return (
      <BottomList
        key="files"
        {...common}
        title="Files of this chat"
        facts={[
          ...(files.length === 0
            ? ["Omega has not made, changed or named a file in this chat that is there now."]
            : []),
          ...(isCut ? ["These are the newest. There can be more."] : []),
        ]}
        choices={
          files.length > 0
            ? files.map((file) => ({
                id: file.path,
                text: fileInWords(file, insideFrame(columns) - 2), // the mark
                onChoose: () => turnTo(pageFor(file, page.list)),
              }))
            : [{ id: "back", text: "Back", onChoose: back("files") }]
        }
        {...(page.at === undefined ? {} : { startAt: page.at })}
        onBack={back("files")}
      />
    );
  }
  if (page.kind === "look") return <LookPage {...seams} page={page} turnTo={turnTo} />;
  if (page.kind === "file") {
    const { file, list, lines } = page;
    const facts = [
      ...inRows(seams.noScreen?.pathOf(file.path) ?? file.path, insideFrame(columns)),
      ...(file.showsItself
        ? []
        : wrapWords(
            file.isToEdit === true
              ? "Your computer could run a file of this kind, so Omega opens it only in an editor."
              : "A file of this kind can run something, so Omega does not open it.",
            insideFrame(columns),
          )),
      ...(isPage(file.path) &&
      file.showsItself &&
      seams.noScreen === undefined &&
      status.folderTrusted === false
        ? wrapWords(
            "You have not trusted this folder. A page can send out what stands in it.",
            insideFrame(columns),
          )
        : []),
      ...(file.isToLookAt === true && seams.noScreen !== undefined
        ? wrapWords(seams.noScreen.why, insideFrame(columns))
        : []),
      ...(file.lines !== undefined && lines === undefined
        ? ["The lines that Omega changed in it are not kept."]
        : []),
      ...(lines?.why === undefined ? [] : wrapWords(lines.why, insideFrame(columns))),
    ];
    const does = seams.fileChoices(file).map(({ text, run, isFirst }) => ({
      id: text,
      text,
      isFirst: isFirst === true,
      onChoose: close(run),
    }));
    const { rows: shown, isWhole } =
      lines === undefined
        ? { rows: [], isWhole: true }
        : linesInRoom(lines, insideFrame(columns), rows - otherRows(rows) - facts.length - does.length - 1);
    return (
      <BottomList
        key={`file ${file.path}`}
        {...common}
        title={fileInWords(file, insideFrame(columns))}
        facts={facts}
        lines={shown}
        choices={[
          ...does.filter(({ isFirst }) => isFirst),
          ...(seams.canUndoFile?.(file.path) === "undo" && seams.undoFile !== undefined
            ? [{ id: "undo-file", text: "Undo changes in this file", onChoose: close(() => seams.undoFile!(file.path)) }]
            : seams.canUndoFile?.(file.path) === "redo" && seams.redoFile !== undefined
              ? [{ id: "redo-file", text: "Bring this file back", onChoose: close(() => seams.redoFile!(file.path)) }]
              : []),
          ...(lines === undefined || isWhole
            ? []
            : [
                {
                  id: "lines",
                  text: `Show all changed lines, +${count(lines.added)} −${count(lines.removed)}`,
                  onChoose: close(() => seams.showLines(file, lines, page)),
                },
              ]),
          ...(hasTextBehindIt(file) ? [{ id: "text", text: "Look at its text", onChoose: () => turnTo(pageFor(file, list, true)) }] : []),
          ...does.filter(({ isFirst }) => !isFirst),
        ]}
        onBack={() =>
          turnTo(
            page.isFromFirst === true
              ? { kind: "all", at: "open" }
              : { kind: "files", list, at: file.path },
          )
        }
      />
    );
  }
  const { unsaved } = seams;
  if (page.kind === "copy" && unsaved !== undefined) {
    const { file } = unsaved;
    return (
      <BottomList
        key="copy"
        {...common}
        title="Save a copy elsewhere"
        facts={
          file === undefined
            ? wrapWords("Omega knows no place on another disk. Name a folder there.", insideFrame(columns))
            : inRows(file, insideFrame(columns))
        }
        choices={[
          ...(file === undefined
            ? []
            : [{ id: "there", text: "Save it there", onChoose: close(() => seams.copyTo(file)) }]),
          { id: "name", text: "Name another place", onChoose: close(seams.copyElsewhere) },
          { id: "back", text: "Go on without a copy", onChoose: close() },
        ]}
        onBack={back("copy")}
      />
    );
  }
  const context = contextOnScreen(status);
  if (page.kind === "context") {
    const parts = status.contextSegments;
    const fills: readonly (readonly [string, number])[] =
      parts === undefined
        ? []
        : [
            ["this chat", parts.history],
            ["what Omega is told", parts.system],
            ["its tools", parts.toolSchemas],
            ["files you pinned", parts.pins],
          ];
    return (
      <BottomList
        key="context"
        {...common}
        title={context?.words ?? "Context"}
        facts={[
          ...(context === undefined
            ? []
            : [
                context.max > 0 && parts?.windowKnown !== false
                  ? `this model holds ${fmtTokens(context.max)} tokens`
                  : "nothing says how many tokens this model holds",
              ]),
          ...fills
            .filter(([, many]) => many > 0)
            .map(([what, many]) => `${what} about ${thousands(many)} tokens`),
        ]}
        choices={[
          // The mark stands on the first line: one Enter too many must not shorten the chat.
          { id: "back", text: "Leave it as it is", onChoose: back("context") },
          {
            id: "shorten",
            text: "Shorten the chat: Omega goes on with a summary of the older part",
            onChoose: close(seams.shorten),
          },
        ]}
        onBack={back("context")}
      />
    );
  }
  const { toOpen } = seams;
  const opensIt =
    toOpen && seams.noScreen === undefined
      ? seams.fileChoices(toOpen).find(({ isFirst }) => isFirst === true)
      : undefined;
  const last = toOpen === undefined ? undefined : endOf(nameOnScreen(path.basename(toOpen.path)), 40);
  const { signInAgain } = seams;
  const choices: readonly BottomChoice[] = [
    ...(seams.signInWait ?? []).map((row) => ({ ...row, onChoose: close(row.onChoose) })),
    // The most urgent one: with the program the chat would be gone.
    ...(unsaved === undefined
      ? []
      : [{ id: "copy", text: "Save a copy elsewhere", onChoose: () => turnTo({ kind: "copy" }) }]),
    ...(signInAgain === undefined
      ? []
      : [
          {
            id: "sign-in",
            text: `Sign in to ${nameOnScreen(signInAgain.name)} again`,
            onChoose: close(signInAgain.run),
          },
        ]),
    ...works.map((entry) => ({
      id: entry.id,
      text: workWords(entry, now),
      onChoose: () => turnTo({ kind: "work", id: entry.id }),
    })),
    ...(helpers > 0 || isTeam
      ? [{ id: "helpers", text: isTeam ? they : `${they}: see what ${helpers > 1 ? "each one does, or stop them" : "it does, or stop it"}`, onChoose: close(seams.openHelpers) }]
      : []),
    // What the last answer is about: one Enter opens it.
    ...(toOpen === undefined
      ? []
      : opensIt !== undefined
        ? [{ id: "open", text: `Open ${last}`, onChoose: close(opensIt.run) }]
        : [
            {
              id: "open",
              text: `How to open ${last}`,
              onChoose: () =>
                turnTo({ kind: "file", file: toOpen, list: seams.files(), isFromFirst: true }),
            },
          ]),
    { id: "steps", text: "All steps of this chat", onChoose: close(seams.openSteps) },
    { id: "whole", text: "The whole chat, to read", onChoose: close(seams.openWholeChat) },
    {
      id: "files",
      text: "Files of this chat",
      onChoose: () => turnTo({ kind: "files", list: seams.files() }),
    },
    { id: "model", text: `Model: ${modelOnScreen(status)}`, onChoose: close(seams.openModels) },
    {
      id: "level",
      text: `What Omega may do: ${levelNow(status)}`,
      onChoose: close(seams.openPermissions),
    },
    {
      id: "context",
      text: context?.words ?? "Context",
      onChoose: () => turnTo({ kind: "context" }),
    },
    ...(money === undefined
      ? []
      : [{ id: "money", text: money.line, onChoose: close(() => seams.ask(money.question)) }]),
    ...(seams.findText !== undefined
      ? [{ id: "find", text: seams.findText, onChoose: seams.onFind === undefined ? () => turnTo({ kind: "find" }) : close(seams.onFind) }]
      : []),
  ];
  return (
    <BottomList
      key="all"
      {...common}
      title={
        seams.signInWait !== undefined
          ? "The sign-in waits in your browser"
          : works.length + helpers > 0 || isTeam
            ? "Running now"
            : status.busy
              ? "Nothing else runs"
              : "Nothing runs beside this chat"
      }
      choices={choices}
      {...(page.kind === "all" && page.at !== undefined ? { startAt: page.at } : {})}
      onBack={close()}
    />
  );
}
