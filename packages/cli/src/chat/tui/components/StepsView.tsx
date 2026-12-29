/**
 * All steps of the chat (Ctrl+O, `/steps`), at any time, also while the agent works. The list opens on the newest step
 * and follows the work until somebody goes up; from then on no row moves. The chosen step shows the end of its output,
 * Enter or a click opens all of it. As in every list, typing searches at once: words, a number, or `failed`. Only the rows in the window are read from the {@link StepSource}.
 */
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { Box, Text, useStdout, type DOMElement } from "ink";
import { useLiveState } from "../live-state.js";
import { parseMouseEvent, WHEEL_LINE_STEP } from "../mouse.js";
import { insideMargins, isLowWindow } from "../page.js";
import { filterChunkText, usePickerInput } from "../picker-input.js";
import type { StepRow, StepSource } from "../step-source.js";
import type { OutputRows } from "../tool-output-artifacts.js";
import {
  capital,
  cells,
  clockTime,
  count,
  fit,
  lastLines,
  linesOf,
  longTime,
  plural,
  wrapped,
} from "../step-words.js";
import { writeTtyControlSequence } from "../terminal-input.js";
import { clickedRow, CURSOR_REPORT_RE, type ClickTarget } from "../terminal-row.js";
import type { WithTheme } from "../types.js";
import { aroundHit, foundWords, hitsIn, nothingFound } from "./found-words.js";
import { HintRow, MarkedRow, RaisedRow, Row, Surface, toneOfKind, type Tone } from "./surface/index.js";

/** What `/steps …` asks for. */
export type StepsRequest =
  /** `asList`: the person chose the list of all steps, so it never opens a single one by itself. */
  | { readonly kind: "all"; readonly asList?: true }
  | { readonly kind: "failed" }
  | { readonly kind: "step"; readonly n: number }
  | { readonly kind: "words"; readonly words: string };

export function stepsRequest(args: string): StepsRequest {
  const text = args.trim();
  if (text === "") return { kind: "all" };
  if (/^failed$/iu.test(text)) return { kind: "failed" };
  const n = /^#?(\d[\d,]*)$/u.exec(text)?.[1];
  return n === undefined
    ? { kind: "words", words: text }
    : { kind: "step", n: Number(n.replaceAll(",", "")) };
}

export interface StepsViewProps extends WithTheme {
  readonly source: StepSource;
  /** Called when a step came or ended, so that the list is drawn anew. */
  readonly subscribe: (listener: () => void) => () => void;
  readonly version: () => unknown;
  readonly request: StepsRequest;
  /** The agent works right now. */
  readonly working: boolean;
  /** Details are saved as open (`/verbose`): the first row says how to close them. */
  readonly allOpen: boolean;
  readonly columns: number;
  /** Rows of the window. */
  readonly rows: number;
  /** The window itself has few rows: no empty ones inside. */
  readonly isLow?: boolean;
  readonly onClose: () => void;
  /** Text is the begin of a message and goes there; the caller closes the page. */
  readonly onText?: ((text: string, isPaste: boolean) => void) | undefined;
  readonly onCopy: (text: string) => string;
  /** Tab: the team board, while there is a team. */
  readonly onTeam?: () => void;
}

interface Place {
  /** The row at the top, by its place in the chat; undefined while the list follows the newest step. */
  readonly top: number | undefined;
  readonly chosen: number | undefined;
}

export function StepsView({
  theme,
  source,
  subscribe,
  version,
  request,
  working,
  allOpen,
  columns,
  rows,
  isLow: isLowNow,
  onClose,
  onText,
  onCopy,
  onTeam,
}: StepsViewProps) {
  useSyncExternalStore(subscribe, version);
  const [, again] = useReducer((n: number) => n + 1, 0);
  const { stdout } = useStdout();
  const [onlyFailed, setOnlyFailed, liveOnlyFailed] = useLiveState(request.kind === "failed");
  const [place, setPlace, livePlace] = useLiveState<Place>({
    top: undefined,
    chosen: working ? undefined : newestStep(source),
  });
  /** What is typed to search the list; `draft` is the same for the opened step. */
  const [typed, setTyped, liveTyped] = useLiveState(typedOf(request));
  const [draft, setDraft, liveDraft] = useLiveState<string | undefined>(undefined);
  /** Enter came while the search still looked: it opens what is found. */
  const opensFound = useRef(false);
  const [found, setFound, liveFound] = useLiveState<
    | { readonly words: string; readonly rows: readonly StepRow[]; readonly done: boolean }
    | undefined
  >(undefined);
  /** `alone`: it was opened at once, because the last work was this one step. Enter leads back to the chat then. */
  const [opened, setOpened, liveOpened] = useLiveState<
    | {
        readonly row: StepRow;
        /** `Infinity` while it follows what the step prints. */
        readonly from: number;
        readonly alone?: true;
      }
    | undefined
  >(request.kind === "all" && request.asList !== true && !working ? onlyStep(source) : undefined);
  const [said, setSaid] = useState<string | undefined>(undefined);
  /** Steps counted when the list was left standing: "7 new steps below". */
  const [stoodAt, setStoodAt] = useState(0);
  const listRef = useRef<DOMElement | null>(null);
  const pendingClick = useRef<ClickTarget | undefined>(undefined);
  const search = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => search.current?.abort(), []);

  const width = Math.max(20, insideMargins(columns));
  const isLow = isLowNow ?? isLowWindow(rows);
  const tailRows = rows >= 20 ? 3 : 0;
  // A high window has an empty row at both ends of the card and one before the keys.
  const listRows = Math.max(3, rows - (tailRows > 0 ? 13 : 9) - (isLow ? 0 : 3));

  // ── what is in the list ─────────────────────────────────────────────────────────────────────────────────────────────
  const size = (): number => liveFound()?.rows.length ?? source.size(liveOnlyFailed());
  const page = (from: number, n: number): readonly StepRow[] =>
    liveFound()?.rows.slice(from, from + n) ?? source.page(from, n, liveOnlyFailed());
  /** Where a row stands now; the next one when it is no longer kept. */
  const indexOf = (seq: number): number => {
    let low = 0;
    let high = size();
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((page(middle, 1)[0]?.seq ?? Number.MAX_SAFE_INTEGER) < seq) low = middle + 1;
      else high = middle;
    }
    return Math.min(low, Math.max(0, size() - 1));
  };
  const topIndex = (at: Place): number => {
    const last = Math.max(0, size() - listRows);
    return at.top === undefined ? last : Math.min(indexOf(at.top), last);
  };
  const chosenIndex = (at: Place): number =>
    at.chosen === undefined ? Math.max(0, size() - 1) : indexOf(at.chosen);
  const choose = (index: number): void => {
    const n = size();
    if (n === 0) return;
    const at = Math.min(Math.max(0, index), n - 1);
    if (at === n - 1) {
      setPlace({ top: undefined, chosen: undefined });
      return;
    }
    const before = livePlace();
    const top = Math.min(Math.max(topIndex(before), at - listRows + 1), at);
    if (before.top === undefined) setStoodAt(source.total());
    setPlace({ top: page(top, 1)[0]?.seq, chosen: page(at, 1)[0]?.seq });
  };
  const chosenRow = (): StepRow | undefined => page(chosenIndex(livePlace()), 1)[0];

  // ── searching ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const endSearch = (): void => {
    const row = chosenRow();
    search.current?.abort();
    search.current = undefined;
    setFound(undefined);
    if (row !== undefined) goTo(row.seq);
  };
  const goTo = (seq: number): void => choose(indexOf(seq));
  const lookFor = (words: string): void => {
    setTyped(words);
    find(words, true);
  };
  const find = (words: string, isTyped = false): void => {
    const wanted = stepsRequest(words);
    if (wanted.kind === "all" || wanted.kind === "failed") return showFailed(wanted.kind === "failed");
    // A number that is no step can stand in an output.
    if (wanted.kind === "step" && !(isTyped && wanted.n > source.total())) {
      const all = source.page(0, Number.MAX_SAFE_INTEGER, false);
      const hit = all.find((row) => row.n === wanted.n);
      search.current?.abort();
      setFound(undefined);
      setOnlyFailed(false);
      if (hit !== undefined) goTo(hit.seq);
      setSaid(
        hit !== undefined
          ? undefined
          : wanted.n > source.total()
            ? `There is no step ${count(wanted.n)} yet.`
            : `Step ${count(wanted.n)} is counted, not kept.`,
      );
      return;
    }
    const text = words.trim();
    search.current?.abort();
    const own = new AbortController();
    search.current = own;
    setOnlyFailed(false);
    setPlace({ top: undefined, chosen: undefined });
    // While one types on, the rows of before stay until the new ones are there.
    setFound((now) => ({ words: text, rows: now?.rows ?? [], done: false }));
    void source.find(text, own.signal).then((hits) => {
      if (own.signal.aborted) return;
      if (hits.length === 0 && wanted.kind === "step") {
        endSearch();
        setSaid(`There is no step ${count(wanted.n)} yet.`);
        return;
      }
      setFound({ words: text, rows: hits, done: true });
      if (opensFound.current) open(chosenRow());
      opensFound.current = false;
    });
  };
  useEffect(() => {
    if (request.kind === "step") find(String(request.n));
    if (request.kind === "words") find(request.words);
  }, [request]);

  // ── one step, opened ────────────────────────────────────────────────────────────────────────────────────────────────
  const openedRow = opened === undefined ? undefined : source.now(opened.row);
  const openedLines = useMemo(
    () => (openedRow === undefined ? NO_ROWS : openedStep(openedRow, source, width)),
    [
      openedRow,
      width,
      openedRow === undefined ? undefined : source.long(openedRow, width),
      openedRow === undefined ? undefined : source.live(openedRow).at(-1),
    ],
  );
  const openRows = Math.max(3, rows - (isLow ? 8 : 12));
  const lastFrom = Math.max(0, openedLines.count - openRows);
  const open = (row: StepRow | undefined): void => {
    if (row === undefined) return;
    if (row.state === "running") return setOpened({ row, from: Infinity });
    // Found by words: it opens where they stand.
    const words = liveFound()?.words;
    const at = words === undefined ? 0 : (openedStep(row, source, width).find(words) ?? 0);
    setOpened({ row, from: at < openRows - 2 ? 0 : at - 2 });
  };
  const scroll = (to: (from: number) => number): void => {
    const now = liveOpened();
    if (now === undefined) return;
    const from = Math.min(Math.max(0, to(Math.min(now.from, lastFrom))), lastFrom);
    const follows = from === lastFrom && source.now(now.row).state === "running";
    setOpened({ ...now, from: follows ? Infinity : from });
  };

  /** The words that were looked for last in the opened step, and the row they stood in. */
  const inside = useRef<{ readonly words: string; readonly at: number } | undefined>(undefined);
  const findInside = (words: string): void => {
    const now = liveOpened();
    if (now === undefined || words.trim() === "") return;
    const before = inside.current?.words === words ? inside.current.at + 1 : 0;
    const at = openedLines.find(words, before) ?? openedLines.find(words);
    inside.current = at === undefined ? undefined : { words, at };
    if (at === undefined) return setSaid(`"${fit(words, 30)}" is not in it.`);
    setOpened({ ...now, from: Math.min(at, lastFrom) });
    setSaid(`Row ${count(at + 1)} · n finds the next one`);
  };

  const click = (target: ClickTarget): void => {
    const line = clickedRow(listRef.current, target, stdout);
    if (line === undefined) return;
    if (liveOpened()?.alone === true) return onClose();
    if (liveOpened() !== undefined) return setOpened(undefined);
    const at = topIndex(livePlace()) + line;
    if (line < 0 || line >= listRows || at >= size()) return;
    choose(at);
    open(page(at, 1)[0]);
  };

  usePickerInput((ch, key, pasted) => {
    setSaid(undefined);
    opensFound.current = false;
    if (pasted) {
      if (liveDraft() === undefined) return "for-message";
      const text = filterChunkText(ch);
      if (text !== undefined) setDraft((now) => (now ?? "") + text);
      return;
    }
    const report = CURSOR_REPORT_RE.exec(ch);
    if (report !== null) {
      const target = pendingClick.current;
      pendingClick.current = undefined;
      if (target !== undefined) click({ ...target, cursorRow: Number(report[1]) });
      return;
    }
    if (key.ctrl && (ch === "c" || ch === "o")) {
      onClose();
      return "closed";
    }
    const mouse = parseMouseEvent(ch);
    if (mouse !== undefined) {
      if (mouse.kind === "click") {
        pendingClick.current = { row: mouse.row, cursorRow: undefined };
        // The terminal says where the cursor stands, and so where these rows are.
        if (process.stdout.isTTY === true) writeTtyControlSequence(process.stdout, "\x1b[6n");
        return;
      }
      const by = mouse.kind === "wheel-up" ? -WHEEL_LINE_STEP : WHEEL_LINE_STEP;
      if (liveOpened() !== undefined) scroll((from) => from + by);
      else choose(chosenIndex(livePlace()) + by);
      return;
    }
    const inStep = liveDraft();
    if (inStep !== undefined) {
      if (key.return) {
        setDraft(undefined);
        findInside(inStep);
      } else if (key.escape) setDraft(undefined);
      else if (key.backspace || key.delete) setDraft(inStep.slice(0, -1));
      else if (ch.length > 0 && !key.ctrl && !key.meta && ch >= " ") setDraft(inStep + ch);
      return;
    }
    if (liveOpened() !== undefined) {
      if (key.return && liveOpened()?.alone === true) {
        onClose();
        return "closed";
      }
      if (key.escape || key.return) setOpened(undefined);
      else if (key.upArrow || ch === "k") scroll((from) => from - 1);
      else if (key.downArrow || ch === "j") scroll((from) => from + 1);
      else if (key.pageUp || ch === "b") scroll((from) => from - openRows + 1);
      else if (key.pageDown || ch === " ") scroll((from) => from + openRows - 1);
      else if (ch === "g") scroll(() => 0);
      else if (ch === "G") scroll(() => openedLines.count);
      else if (ch === "/") setDraft("");
      else if (ch === "n" && inside.current !== undefined) findInside(inside.current.words);
      else if (ch === "c") copy(source.now(liveOpened()!.row));
      return;
    }
    const at = chosenIndex(livePlace());
    if (key.escape && liveTyped() !== "") lookFor("");
    else if (key.escape) {
      onClose();
      return "closed";
    } else if (key.tab && onTeam !== undefined) {
      onTeam();
      return "closed";
    } else if (key.return) {
      if (liveFound()?.done === false) opensFound.current = true;
      else open(chosenRow());
    } else if (key.upArrow) choose(at - 1);
    else if (key.downArrow) choose(at + 1);
    else if (key.pageUp) choose(at - listRows + 1);
    else if (key.pageDown) choose(at + listRows - 1);
    else if (key.home) choose(0);
    else if (key.end) choose(size() - 1);
    else if (key.backspace || key.delete) {
      if (liveTyped() !== "") lookFor([...liveTyped()].slice(0, -1).join(""));
    } else if (key.ctrl && ch === "u") lookFor("");
    else if (!key.ctrl && !key.meta && !key.tab) {
      const text = filterChunkText(ch);
      if (text !== undefined && !(liveTyped() === "" && text.trim() === "")) {
        const words = liveTyped() + text;
        lookFor(words.startsWith("/") ? words.slice(1) : words); // `/` began the search before
      }
    }
    again();
    // In the list a letter searches; in an opened step it begins a message.
  }, { onText: opened === undefined ? undefined : onText, letters: "jkbgGnc/", breaksAreText: () => liveDraft() !== undefined });
  const showFailed = (on: boolean): void => {
    const row = chosenRow();
    search.current?.abort();
    setFound(undefined);
    setOnlyFailed(on);
    if (row === undefined || on) setPlace({ top: undefined, chosen: undefined });
    else goTo(row.seq);
  };
  const copy = (row: StepRow | undefined): void => {
    if (row === undefined) return;
    const output = source.whole(row);
    const words = onCopy(output === undefined || output === "" ? row.what : output);
    // Some terminals take only a short text. The path of the file is one.
    const file = words === "Copied." ? undefined : row.outputPath;
    setSaid(
      file !== undefined && onCopy(file) === "Copied."
        ? "It is too long for this clipboard. The path of its file is copied."
        : [words, savedLines(row, source.long(row, width))]
            .filter((part) => part !== undefined)
            .join(" "),
    );
  };

  // ── drawing ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (opened !== undefined) {
    const row = source.now(opened.row);
    const from = Math.min(opened.from, lastFrom);
    const shown = openedLines.page(from, openRows);
    const until = Math.min(from + openRows, openedLines.count);
    const title = `${row.n === undefined ? capital(row.word) : `Step ${count(row.n)} · ${row.word}`}${row.right[0] === undefined ? "" : ` · ${row.right[0]}`}`;
    const more = openedLines.count - until;
    const place =
      openedLines.count > openRows
        ? ` · ${count(from + 1)} to ${count(until)} of ${count(openedLines.count)}`
        : "";
    const esc = opened.alone === true ? "Esc all steps" : "Esc back";
    const keys = [
      ...(more > 0 ? [`Down shows ${plural(more, "more line")} · ${esc}`] : []),
      ...(more === 0 && from > 0 ? [`Up goes back to its beginning · ${esc}`] : []),
      ...(source.output(row) === undefined ? [] : [`c copies the output · ${esc}`]),
      esc,
    ];
    const saved = savedLines(row, openedLines);
    return (
      <Box flexDirection="column" marginTop={1} ref={listRef}>
        <Surface
          theme={theme}
          columns={columns}
          isTight={isLow}
          hasKeys
          head={<RaisedRow theme={theme} title={title} hasFailed={row.state === "failed"} note={`${clockTime(row.at, true)}${place}`} />}
        >
          {isLow ? <Text> </Text> : null}
          {shown.map((line, index) => {
            const isHead = from + index === 0;
            return (
              <Row
                key={index}
                theme={theme}
                pieces={[{ at: 0, words: foundWords(line === "" ? " " : line, inside.current?.words ?? found?.words ?? "", isHead ? "omega" : "text"), bold: isHead ? true : undefined }]}
              />
            );
          })}
          <Text> </Text>
          <HintRow
            theme={theme}
            hints={[
              draft !== undefined
                ? `Search: ${draft}▏ · Enter searches · Esc ends it`
                : (said ?? firstThatFits([...(saved === undefined ? [] : [`${saved} · ${keys[0]}`, `${saved} · ${esc}`, saved]), ...keys], width)),
            ]}
          />
        </Surface>
      </Box>
    );
  }
  const n = size();
  const top = topIndex(place);
  const at = chosenIndex(place);
  const shown = page(top, listRows);
  const chosen = page(at, 1)[0];
  const newer = place.top === undefined ? 0 : source.total() - stoodAt;
  const words = found?.words ?? "";
  const tail =
    tailRows === 0 || chosen === undefined
      ? []
      : words === ""
        ? endOf(chosen, source, tailRows)
        : foundLines(chosen, source, words, tailRows, width - TAIL_AT);
  // It keeps its row while one searches, so that nothing moves. Where there is nothing to tell it takes none.
  const told = headline({ source, allOpen, team: onTeam !== undefined, width });
  const hits = onlyFailed ? source.failed() : found?.done === true ? found.rows.length : undefined;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Surface
        theme={theme}
        columns={columns}
        isTight={isLow}
        hasGap={false}
        hasKeys
        head={
          <RaisedRow
            theme={theme}
            title={typed === "" ? "All steps" : ["All steps", { text: `   Search: ${typed}▏`, tone: "text", bold: false }]}
            {...(typed === ""
              ? { note: `${count(source.total())}${working ? ", still working" : ""}` }
              : hits === undefined ? {} : { note: `${count(hits)} found` })}
          />
        }
      >
        {told === "" ? null : <Row theme={theme} pieces={[{ at: 0, words: typed === "" ? fit(told, width) : " ", tone: "muted" }]} />}
        <Text> </Text>
        <Box flexDirection="column" ref={listRef}>
          {n === 0 ? (
            <Row
              theme={theme}
              pieces={[{
                at: 0,
                tone: "muted",
                words: found === undefined
                  ? onlyFailed ? "No step failed." : source.isOlder?.() === true ? " " : "No step yet."
                  : found.done ? nothingFound(typed, width) : "Searching …",
              }]}
            />
          ) : (
            shown.map((row, index) => (
              <StepLine
                key={row.seq}
                theme={theme}
                row={row}
                isMarked={top + index === at}
                width={width}
                numbers={count(source.total()).length}
                typed={words}
                why={words === "" ? undefined : foundLines(row, source, words, 1, Math.max(24, Math.floor(width * 0.3)))[0]}
              />
            ))
          )}
        </Box>
        {/* The end of the chosen one, below its name. */}
        {tailRows === 0 ? null : <Text> </Text>}
        {Array.from({ length: tailRows }, (_, index) => (
          <Row key={index} theme={theme} pieces={[{ at: TAIL_AT, words: n === 0 || tail[index] === undefined ? " " : foundWords(fit(tail[index]!, width - TAIL_AT), words, "muted") }]} />
        ))}
        {isLow ? null : <Text> </Text>}
        <HintRow
          theme={theme}
          hints={[said ?? (n === 0 ? (typed === "" ? "Esc back" : " ") : keyRow(newer, chosen, source, width))]}
        />
      </Surface>
    </Box>
  );
}

/** Below the names of the steps. */
const TAIL_AT = 17;

/** What stands in the search line when the list opens: `/steps npm test` begins with a search. */
function typedOf(request: StepsRequest): string {
  if (request.kind === "words") return request.words;
  return request.kind === "failed" ? "failed" : "";
}

/** The lines of a step that hold the words, so that one sees why it was found; the end of its output when its own row says it. */
function foundLines(row: StepRow, source: StepSource, words: string, most: number, room: number): readonly string[] {
  const text = `${row.word} ${row.what}`;
  const lines: string[] = [];
  const low = words.toLowerCase();
  if (most > 1 || !text.toLowerCase().includes(low)) {
    for (const line of (source.output(row) ?? "").split("\n")) {
      if (!line.toLowerCase().includes(low) || hitsIn(line, words).length === 0) continue;
      lines.push(aroundHit(line.trim(), words, room));
      if (lines.length === most) break;
    }
  }
  return lines.length > 0 || most === 1 ? lines : endOf(row, source, most);
}

/** The newest step when something was said after it; the list then opens on the step, not on the remark. */
function newestStep(source: StepSource): number | undefined {
  const end = source.page(Math.max(0, source.size(false) - 50), 50, false);
  const at = end.map((row) => row.n !== undefined).lastIndexOf(true);
  return at < 0 || at === end.length - 1 ? undefined : end[at]!.seq;
}

/** What a command that the person typed (`! npm test`) printed, as a row of the list. */
const isTypedCommand = (row: StepRow): boolean =>
  row.word === "you" &&
  row.what.startsWith("! ") &&
  (row.output !== undefined || row.outputPath !== undefined);

/** The newest step, when it was the only one of its piece of work; or the person's own command, when that came last. */
function onlyStep(
  source: StepSource,
): { readonly row: StepRow; readonly from: number; readonly alone: true } | undefined {
  const all = source.page(Math.max(0, source.size(false) - 50), 50, false);
  const newest = all.at(-1);
  if (newest !== undefined && isTypedCommand(newest)) return { row: newest, from: 0, alone: true };
  const end = all.filter((row) => row.n !== undefined);
  const row = end.at(-1);
  return row === undefined || end.at(-2)?.run === row.run
    ? undefined
    : { row, from: 0, alone: true };
}

/** The colour of the word: what was said is quiet, what the person wrote has theirs. */
const toneOfRow = ({ state, word }: StepRow): Tone =>
  state === "failed" ? "bad" : state === "text" ? (word === "you" ? "you" : "muted") : toneOfKind(capital(word));

/** One step. */
function StepLine({
  theme,
  row,
  isMarked,
  width,
  numbers,
  typed,
  why,
}: WithTheme & {
  readonly row: StepRow;
  readonly isMarked: boolean;
  /** For its words. */
  readonly width: number;
  readonly numbers: number;
  /** What is searched for: its letters are marked. */
  readonly typed: string;
  /** The line of its output that was found, when the row itself does not hold the words. */
  readonly why: string | undefined;
}) {
  const right = row.state === "running" ? [longTime(Date.now() - row.at)] : row.right;
  const number = (row.n === undefined ? "" : count(row.n)).padStart(Math.max(5, numbers));
  // Why a step did not run stands there in every width: whole beside a short name, shorter beside a long one, which is cut for it.
  const besideWhy = row.state === "notRun" ? width - cells(number) - 14 : 0;
  const left = besideWhy - cells(row.what);
  const edge = right.find((form) => cells(form) <= Math.max(left, Math.floor(width * (width >= 70 ? 0.32 : 0.24)))) ?? right.at(-1) ?? "";
  const what = row.state === "notRun" ? fit(row.what, Math.max(12, besideWhy - cells(edge))) : row.what;
  return (
    <MarkedRow
      theme={theme}
      isMarked={isMarked}
      words={[
        { text: `${number}  `, tone: "muted", bold: false },
        { text: `${capital(row.word)} `.padEnd(10), tone: toneOfRow(row) },
        ...foundWords(what, typed, row.state === "text" ? "muted" : undefined),
        ...(why === undefined ? [] : [{ text: " · ", tone: "muted" as const }, ...foundWords(why, typed, "muted")]),
      ]}
      {...(edge === "" ? {} : { right: row.state === "failed" && edge.startsWith("failed") ? [{ text: edge, tone: "bad" as const }] : edge })}
    />
  );
}

function headline(input: {
  readonly source: StepSource;
  readonly allOpen: boolean;
  readonly team: boolean;
  readonly width: number;
}): string {
  const { source, allOpen, team, width } = input;
  const lost = source.lost();
  if (lost > 0) {
    return firstThatFits(
      [
        `Steps 1 to ${count(lost)} are counted, not kept. Omega keeps the newest 2,000 and 500 that failed.`,
        `Steps 1 to ${count(lost)} are counted, not kept.`,
      ],
      width,
    );
  }
  if (source.isOlder?.() === true)
    return firstThatFits(
      ["Of the messages from before no steps are kept.", "Older steps are not kept."],
      width,
    );
  if (allOpen)
    return firstThatFits(
      [
        "Everything stays open in the chat. /verbose compact closes it.",
        "/verbose compact closes the steps in the chat.",
      ],
      width,
    );
  return [
    ...(source.failed() === 0 ? [] : [`${count(source.failed())} failed, type failed to see only those`]),
    ...(team ? ["Tab team"] : []),
  ].join(" · ");
}

function firstThatFits(forms: readonly string[], width: number): string {
  return forms.find((form) => cells(form) <= width) ?? forms.at(-1)!;
}

function keyRow(
  newer: number,
  chosen: StepRow | undefined,
  source: StepSource,
  width: number,
): string {
  const { all, kept } = keptLines(chosen, source);
  const opens =
    all <= 3
      ? "Enter opens"
      : kept === all
        ? `Enter opens all ${count(all)} lines`
        : `Enter opens ${count(kept)} of ${count(all)} lines`;
  const below = newer > 0 ? `${plural(newer, "new step")} below · ` : "";
  return firstThatFits(
    [
      `${below}Type to search · ${opens} · Esc back`,
      `${below}${opens} · Esc back`,
      `${below}Enter opens · Esc back`,
      "Enter opens · Esc back",
    ],
    width,
  );
}

/** How many lines a step printed, and how many of them can be opened. */
function keptLines(
  row: StepRow | undefined,
  source: StepSource,
): { readonly all: number; readonly kept: number } {
  const all = row?.facts?.lines;
  if (all !== undefined && row?.outputLost !== true) return { all, kept: row!.facts!.kept ?? all };
  return linesOf((row === undefined ? undefined : source.output(row)) ?? "");
}

/** The end of the chosen step: its last lines, or the first ones of what somebody said. */
function endOf(row: StepRow, source: StepSource, rows: number): readonly string[] {
  if (row.state === "running") {
    const lines = source.live(row);
    return lines.length === 0 ? ["It runs now."] : lines.slice(-rows);
  }
  const output = source.output(row);
  if (row.outputLost === true && output === undefined) return [NOT_KEPT];
  if (row.state === "text") return wrapped(output ?? row.what, 90).slice(0, rows);
  if (row.tail.length > 0) return row.tail;
  if (row.facts !== undefined) return row.facts.end.slice(-rows);
  return output === undefined || output === "" ? ["No output."] : lastLines(output, rows);
}

/** Said while the file of a very long output does not have all of it: `265,754 of 701,368 lines are saved`. */
function savedLines(row: StepRow, body: OutputRows | undefined): string | undefined {
  const all = row.facts?.kept ?? row.facts?.lines;
  return all === undefined || body?.lines === undefined || body.lines >= all
    ? undefined
    : `${count(body.lines)} of ${count(all)} lines are saved`;
}

const NOT_KEPT = "Output not kept.";

const NO_ROWS = rowsOf([]);

function rowsOf(rows: readonly string[]): OutputRows {
  return {
    count: rows.length,
    page: (from, wanted) => rows.slice(from, from + wanted),
    find: (words, from = 0) => {
      const low = words.toLowerCase();
      const at = rows.findIndex((row, index) => index >= from && row.toLowerCase().includes(low));
      return at < 0 ? undefined : at;
    },
  };
}

/** The rows of an opened step. Those of a long output are read from its file when they are shown. */
function openedStep(row: StepRow, source: StepSource, width: number): OutputRows {
  const body = source.long(row, width);
  if (row.state === "running") {
    const lines = source.live(row);
    return rowsOf(wholeStep(row, lines.length === 0 ? undefined : lines.join("\n"), width));
  }
  if (body === undefined) return rowsOf(wholeStep(row, source.output(row), width));
  const head = rowsOf([...wrapped(row.what, width), ""]);
  return {
    count: head.count + body.count,
    ...(body.lines === undefined ? {} : { lines: body.lines }),
    page: (from, wanted) => {
      const above = head.page(from, wanted);
      return [...above, ...body.page(Math.max(0, from - head.count), wanted - above.length)];
    },
    find: (words, from = 0) => {
      const at = head.find(words, from);
      if (at !== undefined) return at;
      const inside = body.find(words, Math.max(0, from - head.count));
      return inside === undefined ? undefined : head.count + inside;
    },
  };
}

/** The command or file, then everything the step printed. */
function wholeStep(row: StepRow, output: string | undefined, width: number): readonly string[] {
  if (row.state === "text" && !isTypedCommand(row)) return wrapped(output ?? row.what, width);
  const body =
    output === undefined
      ? row.outputLost === true
        ? NOT_KEPT
        : row.state === "running"
          ? "It runs now."
          : "No output."
      : output;
  return [...wrapped(row.what, width), "", ...wrapped(body.replace(/\n+$/u, ""), width)];
}
