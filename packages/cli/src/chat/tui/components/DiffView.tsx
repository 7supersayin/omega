/**
 * The changes that `/diff` found, when they do not fit the window: in the frame of every list the files, each with its
 * counts beside its name, and below them the first changed lines of the chosen one. Enter or a click opens the whole file.
 */
import { nameOnScreen } from "../../terminal-text-sanitizer.js";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Box, Text, useStdout, type DOMElement } from "ink";
import {
  changedFiles,
  comparedInWords,
  diffRows,
  plainRows,
  stateColor,
  type ChangedFile,
  type DiffRow,
} from "../diff-rows.js";
import { fileFinder } from "../answer-files.js";
import { useLiveState } from "../live-state.js";
import { diffFileStateLabel, osc8Link } from "../markdown-format.js";
import { rolesOf } from "../theme.js";
import { parseMouseEvent, WHEEL_LINE_STEP } from "../mouse.js";
import { usePickerInput } from "../picker-input.js";
import { cells, count, countsInWords, plural } from "../step-words.js";
import { writeTtyControlSequence } from "../terminal-input.js";
import { clickedRow, CURSOR_REPORT_RE, type ClickTarget } from "../terminal-row.js";
import type { WithTheme } from "../types.js";
import { changedWords, spanInPiece, type Span } from "./changed-words.js";
import { ChangedLine, Counts } from "./ChangedLine.js";
import { ChoiceHint } from "./choice-hint.js";
import { insideFrame, ListFrame, ListRow } from "./ListFrame.js";
import { listCardRows } from "./surface/ListCard.js";
import type { Word, Wording } from "./surface/Words.js";
import { truncatePathMiddle } from "./SlashMenu.js";

/** The empty row above, and the one between the files and the lines. */
const OWN_ROWS = 2;
/** A name that is longer is cut in its middle when the window is narrow; the counts stand right behind the longest one. */
const NAME_AT_MOST = 80;
/** The changed lines of a file that are looked at for the few rows below the list. */
const PEEK_CHARS = 20_000;

export interface DiffViewProps extends WithTheme {
  readonly diff: string;
  /** What was compared, such as "working tree". */
  readonly label: string;
  /** For "Files of this chat": no marks of a diff, and numbers only when they are those of the file as it is now. */
  readonly ofChat?: { readonly hasNumbers: boolean };
  readonly columns: number;
  /** Rows of the window. */
  readonly rows: number;
  readonly onClose: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
  readonly onCopy: (text: string) => string;
  /** Open the highlighted file in the user's editor or default program. */
  readonly onOpenFile?: ((filePath: string) => void) | undefined;
  /** Inspect the full file inside Omega (FileLook) without leaving the chat. */
  readonly onPreviewFile?: ((filePath: string) => void) | undefined;
  /** Whether a file can be selectively undone or brought back right from this view. */
  readonly canUndoFile?: ((filePath: string) => "undo" | "redo" | undefined) | undefined;
  readonly onUndoFile?: ((filePath: string) => { readonly ok: boolean; readonly note: string }) | undefined;
  readonly onRedoFile?: ((filePath: string) => { readonly ok: boolean; readonly note: string }) | undefined;
}

export function DiffView({
  theme,
  diff,
  label,
  ofChat,
  columns,
  rows,
  onClose,
  onText,
  onCopy,
  onOpenFile,
  onPreviewFile,
  canUndoFile,
  onUndoFile,
  onRedoFile,
}: DiffViewProps) {
  const { stdout } = useStdout();
  const allFiles = useMemo(() => changedFiles(diff), [diff]);
  const [filter, setFilter] = useState<string | undefined>(undefined);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const [collapsed, setCollapsed] = useState(false);
  const [pendingUndo, setPendingUndo] = useState<{ readonly path: string; readonly mode: "undo" | "redo" } | undefined>(undefined);
  const pendingUndoRef = useRef(pendingUndo);
  pendingUndoRef.current = pendingUndo;
  const [, setUndoTick] = useState(0);
  const files = useMemo(() => {
    if (filter === undefined || filter.trim() === "") return allFiles;
    const needle = filter.trim().toLowerCase();
    const matched = allFiles.filter((one) => nameOf(one).toLowerCase().includes(needle));
    return matched.length > 0 ? matched : allFiles;
  }, [allFiles, filter]);
  const isOne = allFiles.length === 1;
  const [at, setAt, liveAt] = useLiveState(0);
  /** The first row that is shown of the open file. */
  const [from, setFrom, liveFrom] = useLiveState<number | undefined>(isOne ? 0 : undefined);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const sizes = useMemo(
    () => ({
      /** Rows that the longest file needs. */
      lines: most(files, linesIn),
      name: Math.min(NAME_AT_MOST, most(files, (one) => cells(nameOf(one)))),
      counts: most(files, (one) => cells(countsOf(one))),
      state: most(files, (one) => cells(stateOf(one))),
      added: files.reduce((sum, one) => sum + one.added, 0),
      removed: files.reduce((sum, one) => sum + one.removed, 0),
    }),
    [files],
  );
  const listRef = useRef<DOMElement | null>(null);
  const pendingClick = useRef<ClickTarget | undefined>(undefined);

  const width = insideFrame(columns);
  const room = Math.max(4, rows - OWN_ROWS - listCardRows(theme, rows));
  const listRows = collapsed
    ? Math.min(files.length, room + 1)
    : Math.min(files.length, Math.max(2, Math.floor(room / (room < 24 ? 3 : 2)), room - sizes.lines));
  /** As many as the longest file needs: the frame keeps its height while the mark moves, and has no empty half. */
  const peekRows = collapsed ? 0 : Math.min(sizes.lines, room - listRows);
  const openRows = room + 1;
  const safeAt = Math.min(at, Math.max(0, files.length - 1));
  const file = files[safeAt]!;
  const isOpen = from !== undefined;
  const all = useMemo(() => {
    if (!isOpen) return [];
    return plainRows(diffRows([file], width, ofChat?.hasNumbers === false));
  }, [file, isOpen, width, ofChat]);
  const peek = useMemo(
    () => plainRows(diffRows([{ ...file, text: file.text.slice(0, PEEK_CHARS) }], width)),
    [file, width],
  );
  const topOf = (chosen: number): number =>
    Math.min(Math.max(0, chosen - Math.floor(listRows / 2)), files.length - listRows);

  const choose = (to: number): void => setAt(Math.min(Math.max(0, to), files.length - 1));
  const scroll = (to: number): void =>
    setFrom(Math.min(Math.max(0, to), Math.max(0, all.length - openRows)));
  const click = (target: ClickTarget): void => {
    const line = clickedRow(listRef.current, target, stdout);
    if (line === undefined || liveFrom() !== undefined || line < 0 || line >= listRows) return;
    choose(topOf(liveAt()) + line);
    setFrom(0);
  };

  usePickerInput((ch, key, pasted) => {
    if (pasted) return "for-message";
    setSaid(undefined);
    const report = CURSOR_REPORT_RE.exec(ch);
    if (report !== null) {
      const target = pendingClick.current;
      pendingClick.current = undefined;
      if (target !== undefined) click({ ...target, cursorRow: Number(report[1]) });
      return;
    }
    const start = liveFrom();
    const mouse = parseMouseEvent(ch);
    if (mouse?.kind === "click") {
      pendingClick.current = { row: mouse.row, cursorRow: undefined };
      // The terminal says where the cursor stands, and so where these rows are.
      if (process.stdout.isTTY === true) writeTtyControlSequence(process.stdout, "\x1b[6n");
      return;
    }
    const by =
      mouse !== undefined
        ? mouse.kind === "wheel-up"
          ? -WHEEL_LINE_STEP
          : WHEEL_LINE_STEP
        : key.upArrow || ch === "k"
          ? -1
          : key.downArrow || ch === "j"
            ? 1
            : key.pageUp || ch === "b"
              ? 1 - (start === undefined ? listRows : openRows)
              : key.pageDown || ch === " "
                ? (start === undefined ? listRows : openRows) - 1
                : ch === "g"
                  ? -Infinity
                  : ch === "G"
                    ? Infinity
                    : undefined;
    if (by !== undefined) {
      if (start === undefined) choose(liveAt() + by);
      else scroll(start + by);
      return;
    }
    const activeFilter = filterRef.current;
    if (activeFilter !== undefined && start === undefined) {
      if (key.escape) {
        setFilter(undefined);
        setAt(0);
        return;
      }
      if (key.backspace || key.delete) {
        setFilter(activeFilter.length > 0 ? activeFilter.slice(0, -1) : undefined);
        setAt(0);
        return;
      }
      if (!key.ctrl && !key.meta && !key.return && !key.upArrow && !key.downArrow && ch.length > 0 && !/[\u0000-\u001f\u007f]/u.test(ch)) {
        setFilter(activeFilter + ch);
        setAt(0);
        return;
      }
    }
    const armedUndo = pendingUndoRef.current;
    if (armedUndo !== undefined) {
      if (key.escape) {
        setPendingUndo(undefined);
        return;
      }
      if (key.return) {
        setPendingUndo(undefined);
        const res =
          armedUndo.mode === "redo"
            ? onRedoFile?.(armedUndo.path)
            : onUndoFile?.(armedUndo.path);
        if (res !== undefined) {
          setUndoTick((n) => n + 1);
          setSaid(res.note);
        }
        return;
      }
      setPendingUndo(undefined);
    }
    const currentFile = files[Math.min(liveAt(), Math.max(0, files.length - 1))]!;
    if (ch === "/" && !key.ctrl && start === undefined && allFiles.length > 1) {
      setFilter("");
      return;
    }
    if (ch === "t" && !key.ctrl && start === undefined && allFiles.length > 1) {
      setCollapsed((was) => !was);
      return;
    }
    if (ch === "o" && !key.ctrl && onOpenFile !== undefined) {
      onOpenFile(currentFile.path);
      return;
    }
    if (ch === "v" && !key.ctrl && onPreviewFile !== undefined) {
      onPreviewFile(currentFile.path);
      return "closed";
    }
    if (ch === "u" && !key.ctrl && (onUndoFile !== undefined || onRedoFile !== undefined)) {
      const undoState = canUndoFile?.(currentFile.path);
      if (undoState === "redo" && onRedoFile !== undefined) {
        setPendingUndo({ path: currentFile.path, mode: "redo" });
        return;
      }
      if (onUndoFile !== undefined) {
        setPendingUndo({ path: currentFile.path, mode: "undo" });
        return;
      }
    }
    if (ch === "c" && !key.ctrl) {
      setSaid(onCopy(currentFile.text));
      return;
    }
    const closes = key.escape || (key.return && start !== undefined);
    if ((key.ctrl && ch === "c") || (closes && (start === undefined || isOne))) {
      onClose();
      return "closed";
    }
    if (closes) setFrom(undefined);
    else if (key.return) setFrom(0);
  }, {
    onText: filter !== undefined ? undefined : onText,
    letters: `jkbgGct/${onOpenFile !== undefined ? "o" : ""}${onPreviewFile !== undefined ? "v" : ""}${onUndoFile !== undefined || onRedoFile !== undefined ? "u" : ""}`,
  });

  const framed = (title: string, note: Wording, lines: ReactNode, keys: readonly string[]) => (
    <ListFrame
      theme={theme}
      title={title}
      note={note}
      columns={columns}
      rows={rows}
      foot={<ChoiceHint theme={theme} text={keys.find((form) => cells(form) <= width) ?? keys.at(-1)!} />}
    >
      {lines}
    </ListFrame>
  );
  if (from !== undefined) {
    const until = Math.min(from + openRows, all.length);
    const place =
      all.length > openRows
        ? `   ${count(from + 1)} to ${count(until)} of ${count(all.length)}`
        : "";
    return framed(
      cutName(file, Math.max(8, width - cells(`  ${countsOf(file)}${place}`))),
      [...countsWords(file), ...(place === "" ? [] : [{ text: place }])],
      <DiffLines theme={theme} rows={all.slice(from, until)} width={width} indent={0} file={file.path} />,
      pendingUndo !== undefined
        ? [
            `${pendingUndo.mode === "redo" ? "Bring back" : "Undo changes in"} ${nameOnScreen(pendingUndo.path)}? Enter confirms · Esc cancels`,
            "Enter confirms · Esc cancels",
          ]
        : said !== undefined || until === all.length
          ? [said ?? "Esc back"]
          : [`Down shows ${plural(all.length - until, "more row")} · Esc back`, "Esc back"],
    );
  }
  const top = topOf(safeAt);
  const isWhole = !collapsed && peek.length <= peekRows && file.text.length <= PEEK_CHARS;
  const shown = files.slice(top, top + listRows);
  const roles = rolesOf(theme);
  const find = fileFinder();
  const hasUndoBadges = canUndoFile !== undefined;
  const badgeReserve = hasUndoBadges ? 9 : 0;
  const nameWidth = Math.min(sizes.name, Math.max(8, width - 6 - sizes.counts - sizes.state - badgeReserve));
  const which =
    listRows < files.length
      ? `${count(safeAt + 1)} of ${plural(files.length, "file")}`
      : plural(files.length, "file");
  const title =
    filter !== undefined
      ? `Filter: /${filter} (${files.length} of ${allFiles.length})`
      : `Changed${comparedInWords(label)}: ${which}`;
  const sums = countsInWords(sizes.added, sizes.removed);
  const undoNow = canUndoFile?.(file.path);
  const extras = [
    ...(onOpenFile !== undefined ? ["o open"] : []),
    ...(onPreviewFile !== undefined ? ["v view"] : []),
    ...(undoNow === "undo" && onUndoFile !== undefined
      ? ["u undo file"]
      : undoNow === "redo" && onRedoFile !== undefined
        ? ["u bring back"]
        : []),
  ];
  const baseHint = isWhole ? "Esc back" : "Enter opens · Esc back";
  const hints =
    pendingUndo !== undefined
      ? [
          `${pendingUndo.mode === "redo" ? "Bring back" : "Undo changes in"} ${nameOnScreen(pendingUndo.path)}? Enter confirms · Esc cancels`,
          "Enter confirms · Esc cancels",
        ]
      : said !== undefined
        ? [said]
        : filter !== undefined
          ? ["Type to filter · Enter opens · Esc clears filter", "Esc clears filter"]
          : extras.length > 0
            ? [`${isWhole ? "" : "Enter opens · "}${extras.join(" · ")} · Esc back`, baseHint]
            : [baseHint];
  return framed(
    cells(`${title}  ${sums}`) <= width ? title : which,
    countsWords(sizes),
    <>
      <Box flexDirection="column" ref={listRef}>
        {shown.map((one, index) => {
          const name = cutName(one, nameWidth);
          const pad = " ".repeat(Math.max(0, nameWidth - cells(name)));
          const href = find?.(one.path)?.href;
          const fileUndo = canUndoFile?.(one.path);
          return (
            <ListRow
              key={top + index}
              theme={theme}
              isMarked={top + index === safeAt}
              words={href !== undefined && top + index !== safeAt ? `${osc8Link(name, href)}${pad}` : `${name}${pad}`}
              more={
                <>
                  <Counts theme={theme} {...one} />
                  {" ".repeat(Math.max(0, sizes.counts - cells(countsOf(one))))}
                  <Text color={stateColor(theme, one.state)}>{`  ${stateOf(one)}`}</Text>
                  {fileUndo === "redo" ? <Text color={roles.good}>{"  undone"}</Text> : null}
                </>
              }
            />
          );
        })}
      </Box>
      {peekRows > 0 ? (
        <>
          <Text> </Text>
          <Box flexDirection="column" height={peekRows}>
            <DiffLines theme={theme} rows={peek.slice(0, peekRows)} width={width} indent={0} file={file.path} />
          </Box>
        </>
      ) : null}
    </>,
    hints,
  );
}

const most = (files: readonly ChangedFile[], of: (file: ChangedFile) => number): number =>
  files.reduce((all, one) => Math.max(all, of(one)), 0);
const countsOf = ({ added, removed }: ChangedFile): string => countsInWords(added, removed);
/** The same in the colours of lines that come and go. */
const countsWords = ({ added, removed }: { readonly added: number; readonly removed: number }): readonly Word[] =>
  countsInWords(added, removed)
    .split(" ")
    .map((part, index): Word => ({ text: index === 0 ? part : ` ${part}`, tone: part.startsWith("+") ? "good" : "bad" }));
/** Most files are changed, so only what else happened to one is said. */
const stateOf = ({ state }: ChangedFile): string =>
  state === "edited" ? "" : diffFileStateLabel(state).verb.toLowerCase();
const nameOf = (file: ChangedFile): string =>
  nameOnScreen(file.oldPath === undefined ? file.path : `${file.oldPath} → ${file.path}`);
const cutName = (file: ChangedFile, room: number): string => truncatePathMiddle(nameOf(file), room);
/** Its changed lines and those around them, without breaking the long ones. */
function linesIn({ text }: ChangedFile): number {
  const from = text.search(/^@@ /mu);
  return from < 0 ? 1 : text.slice(from).trimEnd().split("\n").length - 1;
}

/** Changed-word spans mapped back onto wrapped {@link DiffRow} pieces. */
function rowChangedSpans(rows: readonly DiffRow[]): readonly (Span | undefined)[] {
  const logical: { text: string; readonly pieces: { readonly index: number; readonly offset: number; readonly length: number }[] }[] = [];
  rows.forEach((row, index) => {
    const isComparable = (row.kind === "add" || row.kind === "del") && row.isWholeFile !== true;
    if (row.goesOn === true && logical.length > 0 && logical.at(-1)!.text !== "") {
      const last = logical.at(-1)!;
      last.pieces.push({ index, offset: last.text.length, length: row.text.length });
      last.text += row.text;
    } else {
      logical.push({
        text: isComparable ? row.text : "",
        pieces: [{ index, offset: 0, length: row.text.length }],
      });
    }
  });
  const spans = changedWords(logical.map((entry) => entry.text));
  const out: (Span | undefined)[] = rows.map(() => undefined);
  logical.forEach((entry, at) => {
    const span = spans[at];
    if (span === undefined) return;
    for (const piece of entry.pieces) {
      out[piece.index] = spanInPiece(span, piece.offset, piece.length);
    }
  });
  return out;
}

/** Changed lines with their numbers, as in the card in the chat. `width`: the one that the rows were made for. */
export function DiffLines({
  theme,
  rows,
  width,
  indent = 2,
  file,
}: WithTheme & {
  readonly rows: readonly DiffRow[];
  readonly width: number;
  readonly indent?: number;
  /** The file that the first lines belong to; with several each begins with a row of its name. */
  readonly file?: string | undefined;
}) {
  const spans = useMemo(() => rowChangedSpans(rows), [rows]);
  let name = file;
  return rows.map((row, index) => {
    if (row.kind === "file") name = row.text;
    return (
      <Box key={index} paddingLeft={indent}>
        <ChangedLine
          theme={theme}
          kind={row.kind}
          number={row.numbers}
          text={row.text}
          width={width}
          file={name}
          changed={spans[index]}
          {...(row.goesOn === true ? { goesOn: true } : {})}
          {...(row.isWholeFile === true ? { isWholeFile: true } : {})}
        />
      </Box>
    );
  });
}
