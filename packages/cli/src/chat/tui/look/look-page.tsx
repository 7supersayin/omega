/**
 * The look at a file as a page of the list under Down (use-bottom-list.tsx): which files have one, what stands behind its choices, and that
 * its file is closed when nobody looks at it any more. A question of Omega hides that page and does not end it.
 *
 * The file is opened beside the drawing. Mostly that takes no time that anybody sees, and the list stands there until then. When the disk
 * takes longer, or does not answer at all, a page says so, and Esc leads back.
 */
import { Box, Text } from "ink";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cellWidth, padToCells, tailOf } from "../../cell-width.js";
import { ownField } from "../../../own-fields.js";
import { nameOnScreen } from "../../terminal-text-sanitizer.js";
import type { FileLines, FileOfChat, FilesOfChat } from "../answer-files.js";
import { bottomRowCount } from "../bottom-rows.js";
import { SECOND_TAP_MS } from "../held-key.js";
import type { MotionLevel } from "../motion.js";
import type { FileChoice, NoScreen } from "../open-file.js";
import { usePickerInput } from "../picker-input.js";
import type { RunTally, RunView } from "../run-status.js";
import { count } from "../step-words.js";
import { rolesOf, textOnCard } from "../theme.js";
import type { TuiStatus, WithTheme } from "../types.js";
import { after } from "./after.js";
import type { FileAtLine, Looking } from "./looking.js";
import { cellsForKeys, LastRow, placeOfPage } from "./LastRow.js";
import { SEEN_OUTSIDE } from "./seen-outside.js";
import { workNow, workOver } from "./work-now.js";

/** What reads a file and what draws it: a chat in which nobody looks into one does not load them. */
interface Parts {
  readonly lookAtFile: typeof import("./looking.js").lookAtFile;
  readonly FileLook: typeof import("./FileLook.js").FileLook;
}
let parts: Parts | undefined;
async function loaded(): Promise<Parts> {
  if (parts !== undefined) return parts;
  const [{ lookAtFile }, { FileLook }] = await Promise.all([
    import("./looking.js"),
    import("./FileLook.js"),
  ]);
  parts = { lookAtFile, FileLook };
  return parts;
}

interface OfFile {
  readonly file: FileOfChat;
  readonly list: FilesOfChat;
}

/** The file stands there. */
export interface OpenPage extends OfFile {
  readonly kind: "look";
  readonly look: Looking;
  readonly lines?: FileLines | undefined;
}

/** The disk has not given the file yet. */
export interface ComingPage extends OfFile {
  readonly kind: "look";
  /** Opens it, or finds that it has only its card. Nothing is asked before this is called. */
  readonly opens: () => Promise<OpenPage | CardPage>;
  /** When Enter was pressed on the page that waits: none of these is for what comes in its place. */
  readonly enter: { at: number };
}
export type LookedPage = OpenPage | ComingPage;

/** The card of a file that is no text, that stays closed, or that a person sees better in a program of their own. */
export interface CardPage extends OfFile {
  readonly kind: "file";
  readonly lines?: FileLines | undefined;
}

/** What Enter on a file of the list opens: the file itself, or its card. */
export function pageFor(
  file: FileOfChat,
  list: FilesOfChat,
  isAsText = false,
): ComingPage | CardPage {
  if (SEEN_OUTSIDE.test(file.path) && !isAsText)
    return { kind: "file", file, list, lines: file.lines?.() };
  const opens = async (): Promise<OpenPage | CardPage> => {
    const { look, lines } = await (await loaded()).lookAtFile(file, isAsText);
    return look === undefined
      ? { kind: "file", file, list, lines }
      : { kind: "look", look, file, list, lines };
  };
  return { kind: "look", file, list, opens, enter: { at: Number.NEGATIVE_INFINITY } };
}

/** A page of the web or a drawing opens in the browser; its text can be looked at all the same. */
export const hasTextBehindIt = ({ path }: FileOfChat): boolean =>
  SEEN_OUTSIDE.test(path) && /\.(?:html?|svg)$/iu.test(path);

/** So long the list stands there before a page says that the file is still being read. */
const SAID_AFTER_MS = 100;

const isComing = (page: { readonly kind: string } | undefined): page is ComingPage =>
  page !== undefined && "opens" in page;

/**
 * For who keeps the page: a file is opened when its page is turned to, and closed when another page takes its place, or none. Whatever
 * somebody does before the file is there ends the opening.
 */
export function useLookedPages<P extends { readonly kind: string }>([page, setPage]: readonly [
  P | undefined,
  (page: P | undefined) => void,
]): readonly [P | undefined, (page: P | undefined) => void] {
  const coming = useRef<ComingPage | undefined>(undefined);
  const turnTo = useCallback(
    (next: P | undefined): void => {
      if (!isComing(next)) {
        coming.current = undefined;
        setPage(next);
        return;
      }
      // Enter once more, on a disk that takes its time.
      if (coming.current?.file.path === next.file.path) return;
      coming.current = next;
      const isWanted = (): boolean => coming.current === next;
      let isShown = false;
      const forgets = after(SAID_AFTER_MS, () => {
        if (!isWanted()) return;
        isShown = true;
        setPage(next as P);
      });
      const show = (there: OpenPage | CardPage): void => {
        forgets();
        if (!isWanted()) {
          if (there.kind === "look") there.look.close();
          return;
        }
        // Whoever presses Enter again and again while it is read does not mean what then stands under the key.
        const wait = isShown ? next.enter.at + SECOND_TAP_MS - performance.now() : 0;
        if (wait > 0) {
          after(wait, () => show(there));
          return;
        }
        coming.current = undefined;
        setPage(there as unknown as P);
      };
      const { file, list } = next;
      next.opens().then(show, () => show({ kind: "file", file, list }));
    },
    [setPage],
  );
  const look = page !== undefined && "look" in page ? (page.look as Looking) : undefined;
  useEffect(() => () => look?.close(), [look]);
  useEffect(
    () => () => {
      coming.current = undefined;
    },
    [],
  );
  return [page, turnTo];
}

export interface LookPageProps extends WithTheme {
  readonly page: LookedPage;
  readonly turnTo: (
    page:
      | LookedPage
      | { readonly kind: "files"; readonly list: FilesOfChat; readonly at: string }
      | undefined,
  ) => void;
  readonly columns: number;
  readonly rows: number;
  readonly motion: MotionLevel;
  /** Only where the terminal scrolls the chat: there the words of the chat are looked for on another page. */
  readonly onFind?: (() => void) | undefined;
  readonly noScreen?: NoScreen | undefined;
  readonly fileChoices: (file: FileOfChat) => readonly FileChoice[];
  readonly showLines: (file: FileOfChat, lines: FileLines, back: OpenPage) => void;
  readonly canUndoFile?: ((filePath: string) => "undo" | "redo" | undefined) | undefined;
  readonly undoFile?: ((filePath: string) => void) | undefined;
  readonly redoFile?: ((filePath: string) => void) | undefined;
  readonly onText: (text: string) => void;
  readonly status?: Pick<TuiStatus, "statusLabel"> | undefined;
  /** What Omega does now, in the words of the rows that stand above the message box. */
  readonly tally?: Pick<RunTally, "subscribe" | "getSnapshot"> | undefined;
}

/** Where the terminal scrolls the chat, one row of the window has to stay free. */
const rowsFor = ({ rows, columns, onFind }: Pick<LookPageProps, "rows" | "columns" | "onFind">): number =>
  rows - bottomRowCount(rows, columns) - (onFind === undefined ? 0 : 1);

export function LookPage({ page, ...props }: LookPageProps) {
  const hasFailed = /failed/u.test(ownField(props, "status")?.statusLabel ?? "");
  return isComing(page) ? (
    <Reading key={page.file.path} {...props} page={page} />
  ) : (
    <OpenFile key={page.file.path} {...props} page={page} hasFailed={hasFailed} />
  );
}

/** From then on the disk has the blame. */
const NO_ANSWER_MS = 4_000;

/** The page of a file that the disk has not given yet: as high as the other one, with its name, and a way back. */
function Reading({
  page,
  turnTo,
  theme,
  columns,
  rows,
  onFind,
  tally,
}: Omit<LookPageProps, "page"> & { readonly page: ComingPage }) {
  const work = workNow(useRunning(tally));
  const [isLong, setLong] = useState(false);
  useEffect(() => after(NO_ANSWER_MS, () => setLong(true)), []);
  usePickerInput((ch, key, pasted) => {
    if (pasted) return "for-message";
    if (key.return) page.enter.at = performance.now();
    if (!key.escape && !(key.ctrl && ch === "c")) return;
    turnTo({ kind: "files", list: page.list, at: page.file.path });
    return "closed";
  });
  const { edge, width, pad, inside } = placeOfPage(columns);
  const { surface: fill, raised: band } = rolesOf(theme);
  const name = nameOnScreen(page.file.name);
  const filled = (color: string | undefined) =>
    color === undefined ? {} : { backgroundColor: color };
  const height = Math.max(3, rowsFor({ rows, columns, onFind }));
  const keys = [
    ...(isLong ? ["The disk with this file does not answer yet · Esc back"] : []),
    "Reading … · Esc back",
    "Esc back",
  ].find((words) => cellWidth(words) <= cellsForKeys(inside, work));
  return (
    <Box flexDirection="column" marginLeft={edge} width={width} height={height}>
      <Box paddingX={pad} width={width} {...filled(band)}>
        <Text color={textOnCard(theme)} bold wrap="truncate-end">
          {padToCells(
            cellWidth(name) <= inside ? name : `…${tailOf(name, Math.max(4, inside - 1))}`,
            inside,
          )}
        </Text>
      </Box>
      {Array.from({ length: height - 2 }, (_, index) => (
        <Box key={index} width={width} {...filled(fill)}>
          <Text>{" ".repeat(width)}</Text>
        </Box>
      ))}
      <LastRow theme={theme} inside={inside} pad={pad} keys={keys ?? ""} work={work} fill={fill} />
    </Box>
  );
}

const NO_ROWS = { rows: [], showsText: false } as const;
const nothing = (): (() => void) => () => undefined;
const useRunning = (tally: LookPageProps["tally"]): RunView["rows"] =>
  useSyncExternalStore(tally?.subscribe ?? nothing, tally?.getSnapshot ?? (() => NO_ROWS)).rows;

function OpenFile({
  page,
  turnTo,
  theme,
  columns,
  rows,
  motion,
  onFind,
  noScreen,
  fileChoices,
  showLines,
  canUndoFile,
  undoFile,
  redoFile,
  onText,
  tally,
  hasFailed,
}: Omit<LookPageProps, "page"> & {
  readonly page: OpenPage;
  /** What Omega did last has not worked. */
  readonly hasFailed: boolean;
}) {
  const { look, file, list, lines } = page;
  const close = (then: () => void) => (): void => {
    turnTo(undefined);
    then();
  };
  const choicesAt = (line: number | undefined): readonly FileChoice[] => {
    const here: FileAtLine = line === undefined ? file : { ...file, line };
    const base = fileChoices(here).map((one) => ({ ...one, run: close(one.run) }));
    const undoState = canUndoFile?.(file.path);
    const undoAction: FileChoice | undefined =
      undoState === "undo" && undoFile !== undefined
        ? { text: "Undo changes in this file", run: close(() => undoFile(file.path)) }
        : undoState === "redo" && redoFile !== undefined
          ? { text: "Bring this file back", run: close(() => redoFile(file.path)) }
          : undefined;
    if (undoAction === undefined) return base;
    const first = base.filter((c) => c.isFirst === true);
    const rest = base.filter((c) => c.isFirst !== true);
    return [...first, undoAction, ...rest];
  };
  // The card of a file says these, too.
  const why = [
    ...(noScreen === undefined ? [] : [noScreen.why]),
    ...(noScreen === undefined &&
    !file.showsItself &&
    !choicesAt(undefined).some(({ text }) => text.startsWith("Open"))
      ? [
          file.isToEdit === true
            ? "Your computer could run a file of this kind, so Omega opens it only in an editor."
            : "A file of this kind can run something, so Omega does not open it.",
        ]
      : []),
    ...(file.lines !== undefined && lines === undefined
      ? ["The lines that Omega changed in it are not kept."]
      : []),
  ].join(" ");
  const works = workNow(useRunning(tally));
  if (works !== undefined) look.sawWork = true;
  // Its file was opened by them, so they are there.
  const { FileLook } = parts!;
  return (
    <FileLook
      theme={theme}
      look={look}
      columns={columns}
      rows={rowsFor({ rows, columns, onFind })}
      motion={motion}
      choices={choicesAt}
      place={{
        path: noScreen?.pathOf(file.path) ?? file.path,
        ...(why === "" ? {} : { why }),
      }}
      changes={
        lines === undefined || lines.added + lines.removed === 0
          ? undefined
          : {
              text: `Show all changed lines, +${count(lines.added)} −${count(lines.removed)}`,
              run: close(() => showLines(file, lines, page)),
            }
      }
      work={works ?? (look.sawWork ? workOver(hasFailed) : undefined)}
      onAsk={(text) => close(() => onText(text))()}
      onBack={() => turnTo({ kind: "files", list, at: file.path })}
    />
  );
}
