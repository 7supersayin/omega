/**
 * The page on which a person looks at a file without leaving Omega. Four keys are enough: Up and Down read, letters look for words, Enter
 * shows what one can do with the file, and Esc goes one step back. It is as high at the first moment as at the last one, and nothing on
 * it goes to the model.
 *
 * The mouse is the terminal's here, as on the other pages of the list under Down: it marks and copies as everywhere in that terminal, and a
 * click on the name of the file opens it where the terminal knows how.
 */
import { Box, type DOMElement, Text } from "ink";
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { cellWidth, cutToCells, padToCells, tailOf } from "../../cell-width.js";
import { nameOnScreen } from "../../terminal-text-sanitizer.js";
import { wrapWords } from "../components/approval-card-text.js";
import { ListRow } from "../components/ListFrame.js";
import { usePaintAtOnce } from "../components/use-shown-ms.js";
import { HELD_ENTER_MS, SECOND_TAP_MS } from "../held-key.js";
import { inFlowBottom } from "../live-region-cap.js";
import { type MotionLevel, subscribeMotion } from "../motion.js";
import type { FileChoice } from "../open-file.js";
import { osc8Link } from "../markdown-format.js";
import { filterChunkText, usePickerInput } from "../picker-input.js";
import { count, plural } from "../step-words.js";
import { rolesOf, type TuiTheme, textOnCard } from "../theme.js";
import type { WithTheme } from "../types.js";
import { MOST_HITS } from "./find-in-file.js";
import { cellsForKeys, LastRow, placeOfPage } from "./LastRow.js";
import type { LookKind } from "./log-parts.js";
import { type Looking, type LookPart, type LookRow, NUMBER_GAP } from "./looking.js";
import type { WorkNow } from "./work-now.js";

export interface FileLookProps extends WithTheme {
  readonly look: Looking;
  /** Of the window. */
  readonly columns: number;
  /** Of the page, from its first moment to its last. */
  readonly rows: number;
  readonly motion: MotionLevel;
  /** What the computer can do with the file, at this line when it is known: open it, copy its path, show its folder. They close the page. */
  readonly choices: (line: number | undefined) => readonly FileChoice[];
  /** The whole path, as it works for the person, and why nothing can be opened here. */
  readonly place: { readonly path: string; readonly why?: string | undefined };
  /** What Omega changed in it, over the chat. */
  readonly changes?: FileChoice | undefined;
  /** What Omega does meanwhile. */
  readonly work?: WorkNow | undefined;
  /** Puts the beginning of a question into the message box and closes the page. */
  readonly onAsk: (text: string) => void;
  /** Back to where the person came from. */
  readonly onBack: () => void;
}

/** So often somebody looks whether the file was written to. */
const LOOK_AGAIN_MS = 500;
/** From this height on an empty row stands above the last one. */
const AIRY_FROM = 24;
const LEAST_TEXT_ROWS = 3;
/** So many things that one can do stand there at the most. */
const MOST_CHOICES = 6;

interface Choice {
  readonly id: string;
  readonly text: string;
  readonly more?: string;
  /** The page stays. */
  readonly stays?: true;
  /** When there are too many, these go, the highest number first. */
  readonly givesWay?: number;
  readonly run: () => void;
}

export function FileLook({
  theme,
  look,
  columns,
  rows,
  motion,
  choices,
  place,
  changes,
  work,
  onAsk,
  onBack,
}: FileLookProps) {
  const version = useSyncExternalStore(look.subscribe, look.version);
  // Before it is drawn for the first time: a page that was left has closed its file.
  useState(() => look.wake());
  /** The marked line of what one can do; undefined while one reads. */
  const [chosen, setChosenRow] = useState<number | undefined>(undefined);
  const setChosen = (row: number | undefined): void => {
    if ((row === undefined) !== (chosen === undefined)) look.hold(row !== undefined);
    setChosenRow(row);
  };
  const [said, setSaid] = useState<string | undefined>(undefined);
  const pageRef = useRef<DOMElement | null>(null);
  // The Enter that opened this page, or that answered a question over it, is not one for what stands here.
  const enterAt = useRef(performance.now());
  const typedAt = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    const looksAgain = (): void => void look.tick();
    looksAgain();
    return subscribeMotion({
      level: motion,
      baseMs: LOOK_AGAIN_MS,
      essential: true,
      onTick: looksAgain,
    });
  }, [look, motion]);
  // A question of Omega can take the page away while somebody chooses: a log goes on afterwards.
  useEffect(() => () => look.hold(false), [look]);

  const { edge, width, pad, inside } = placeOfPage(columns);
  // What Omega may do and what runs always stand below the page. A row more down there, such as a message that waits in the box, is taken
  // from the page and never from them.
  const [taken, setTaken] = useState({ rows: 0, ofWindow: `${columns} ${rows}` });
  const less = taken.ofWindow === `${columns} ${rows}` ? taken.rows : 0;
  const canGive = rows - less - (LEAST_TEXT_ROWS + 2);
  useLayoutEffect(() => {
    const over = canGive <= 0 ? 0 : Math.min(canGive, rowsTooMany(pageRef.current));
    if (over > 0) setTaken({ rows: less + over, ofWindow: `${columns} ${rows}` });
  });
  const height = Math.max(LEAST_TEXT_ROWS + 2, rows - less);
  const air = height >= AIRY_FROM ? 1 : 0;

  const list = (): readonly Choice[] =>
    choicesOf(look, { choices, place, changes, onAsk, setSaid });
  const all = chosen === undefined ? [] : list();
  const at = Math.min(chosen ?? 0, Math.max(0, all.length - 1));
  const choiceRows = Math.min(all.length, height - 2 - LEAST_TEXT_ROWS);
  // An empty row between the text and what one can do, as soon as there is room for it.
  const gap = all.length > 0 && height - 2 - choiceRows > LEAST_TEXT_ROWS + 1 ? 1 : 0;
  const why = all.length === 0 || place.why === undefined ? [] : wrapWords(place.why, inside);
  // Without room for all of it nothing is said: half a sentence helps nobody.
  const facts = why.length <= height - 2 - LEAST_TEXT_ROWS - choiceRows - gap ? why : [];
  // What one can do covers the last rows, and the text above it stays where it is.
  const screen = look.screen(inside, height - 2 - air);
  const textRows = height - 2 - (all.length > 0 ? gap + choiceRows + facts.length : air);

  const lineNow = useRef(screen.lines);
  lineNow.current = screen.lines;

  usePickerInput((ch, key, pasted) => {
    setSaid(undefined);
    look.isLineMissing = false;
    if (pasted) {
      // Several lines are no words to look for: they are kept for the message.
      if (/[\r\n]./u.test(ch.trim())) return "for-message";
      type(filterChunkText(ch));
      return;
    }
    if (key.ctrl && ch === "c") {
      onBack();
      return "closed";
    }
    if (key.escape) {
      if (chosen !== undefined) return setChosen(undefined);
      if (look.back()) return;
      onBack();
      return "closed";
    }
    if (key.return) return enter();
    if (chosen !== undefined) {
      if (key.upArrow) return move(-1);
      if (key.downArrow || key.tab) return move(1);
    }
    if (look.showsErrors) {
      if (key.upArrow) return look.moveMark(-1);
      if (key.downArrow) return look.moveMark(1);
      if (key.pageUp) return look.moveMark(-textRows);
      if (key.pageDown) return look.moveMark(textRows);
    }
    if (key.upArrow || key.downArrow) {
      const by = key.upArrow ? -1 : 1;
      if (look.wantedLine !== undefined) look.beginSearch();
      else if (look.isSearching) look.nextHit(by);
      else look.scroll(by);
      return;
    }
    if (key.pageUp) return look.page(-1);
    if (key.pageDown) return look.page(1);
    if (key.home) return look.toBeginning();
    if (key.end) return look.toEnd();
    if (key.backspace || key.delete) {
      if (look.words !== "") look.erase();
      else if (look.isTyping) look.setTyping(false);
      return;
    }
    if (key.ctrl || key.meta || key.tab) return;
    if (ch === " " && !look.isTyping) return look.page(1);
    if (ch === "/" && !look.isTyping) {
      setChosen(undefined);
      look.setTyping(true);
      return;
    }
    type(filterChunkText(ch));
  });

  const type = (text: string | undefined): void => {
    if (text === undefined || (text.trim() === "" && look.words === "")) return;
    setChosen(undefined);
    typedAt.current = performance.now();
    look.type(text);
  };
  const move = (by: number): void =>
    setChosenRow((now) => Math.min(Math.max(0, (now ?? 0) + by), Math.max(0, list().length - 1)));
  const enter = (): "closed" | undefined => {
    const now = performance.now();
    // A key that is held down, or a word that somebody typed with its Enter.
    const isHeld = now - enterAt.current < HELD_ENTER_MS || now - typedAt.current < SECOND_TAP_MS;
    enterAt.current = now;
    const line = look.wantedLine;
    if (line !== undefined) {
      if (look.goToLine(line) === false) setSaid(linesSaid(look));
      else look.setTyping(false);
      return undefined;
    }
    if (isHeld) return undefined;
    if (chosen !== undefined) {
      const choice = list()[chosen];
      setChosen(undefined);
      choice?.run();
      return choice?.stays === true ? undefined : "closed";
    }
    if (look.showsErrors) look.openError();
    else setChosen(0);
    return undefined;
  };
  // What Omega does stands at the end of the last row, from the first moment on: no row of the page comes or goes with it.
  const foot = footOf(look, {
    isChoosing: chosen !== undefined,
    said: said ?? (look.isLineMissing ? linesSaid(look) : undefined),
    inside: cellsForKeys(inside, work),
  });
  usePaintAtOnce(`${version} ${chosen ?? "-"} ${foot}`);
  const { surface: fill, raised, plate } = rolesOf(theme);
  const filled = fill === undefined ? {} : { backgroundColor: fill };
  const text = look.showsErrors ? undefined : screen.rows.slice(0, textRows);
  const errors = look.showsErrors ? look.allErrors() : [];
  const markedAt = Math.max(
    0,
    errors.findIndex(({ key }) => key === look.marked),
  );
  const errorsFrom = Math.min(
    Math.max(0, markedAt - textRows + 1),
    Math.max(0, errors.length - textRows),
  );
  const shownErrors = errors.slice(errorsFrom, errorsFrom + textRows);
  const empty = textRows - (text?.length ?? shownErrors.length);
  const firstChoice = Math.min(Math.max(0, at - choiceRows + 1), all.length - choiceRows);
  return (
    <Box ref={pageRef} flexDirection="column" marginLeft={edge} width={width} height={height}>
      <Band theme={theme} look={look} screen={screen} width={inside} pad={pad} fill={raised} />
      {text?.map((row) => (
        <TextRow
          key={row.id}
          theme={theme}
          row={row}
          width={width}
          numberCells={screen.numberCells}
          pad={pad}
          fill={row.isNamed ? (plate ?? fill) : fill}
        />
      ))}
      {shownErrors.map(({ key, text: words, times, last }, index) => (
        <Box key={key} flexDirection="column" paddingX={pad} width={width} {...filled}>
          <ListRow
            theme={theme}
            isMarked={errorsFrom + index === markedAt}
            words={cutToCells(words, inside - 4 - cellWidth(timesSaid(times, last, inside)))}
            more={timesSaid(times, last, inside)}
          />
        </Box>
      ))}
      {Array.from({ length: empty + (all.length > 0 ? gap : air) }, (_, index) => (
        <Box key={`empty ${index}`} width={width} {...filled}>
          <Text color={theme.muted}>
            {index === 0 && look.isEmpty
              ? padToCells(`${" ".repeat(pad)}This file is empty.`, width)
              : " ".repeat(width)}
          </Text>
        </Box>
      ))}
      {facts.map((words) => (
        <Box key={words} paddingX={pad} width={width} {...filled}>
          <Text color={theme.muted}>{padToCells(words, inside)}</Text>
        </Box>
      ))}
      {all.slice(firstChoice, firstChoice + choiceRows).map((choice, index) => (
        <Box key={choice.id} flexDirection="column" paddingX={pad} width={width} {...filled}>
          <ListRow
            theme={theme}
            isMarked={firstChoice + index === at}
            words={cutToCells(choice.text, inside - 2)}
            more={endOf(choice.more ?? "", inside - 4 - cellWidth(choice.text))}
          />
        </Box>
      ))}
      <LastRow theme={theme} inside={inside} pad={pad} keys={foot} work={work} fill={fill} />
    </Box>
  );
}

const linesSaid = (look: Looking): string =>
  `This file has ${plural(look.lineCount ?? 0, "line")}.`;

/** The rows by which something around the page is higher than the room it has: they would fall out at the bottom of the window. */
function rowsTooMany(page: DOMElement | null): number {
  let most = 0;
  for (let around = page?.parentNode; around !== undefined; around = around.parentNode) {
    if (around.nodeName === "ink-root") break;
    most = Math.max(most, inFlowBottom(around) - (around.yogaNode?.getComputedHeight() ?? 0));
  }
  return most;
}

/** A path that is too long loses its beginning: the name of the file is what a person looks for. */
const endOf = (text: string, cells: number): string =>
  cellWidth(text) <= cells ? text : cells < 8 ? "" : `…${tailOf(text, cells - 1)}`;

/** From this width on the time of the last one stands beside how often it came. */
const LAST_FROM = 72;
const timesSaid = (times: number, last: string | undefined, width: number): string =>
  times === 1
    ? (last ?? "once")
    : `${plural(times, "time")}${last === undefined || width < LAST_FROM ? "" : `, last ${last}`}`;

/** The name of the file, how long it is, and where one is in it. The name is never cut from its end. */
function Band({
  theme,
  look,
  screen,
  width,
  pad,
  fill,
}: WithTheme & {
  readonly look: Looking;
  readonly screen: ReturnType<Looking["screen"]>;
  readonly width: number;
  readonly pad: number;
  readonly fill: string | undefined;
}) {
  const name = nameOnScreen(look.file.name);
  const place = whereSaid(look, screen);
  const news = newsSaid(look);
  const where = [place, news].filter((words) => words !== "").join(" · ");
  const room = width - cellWidth(where) - (where === "" ? 0 : 2);
  const shown = cellWidth(name) <= room ? name : `…${tailOf(name, Math.max(4, room - 1))}`;
  const facts = [`   ${factsOf(look)}`, ""].find((words) => cellWidth(shown + words) <= room) ?? "";
  const gap = Math.max(0, width - cellWidth(shown + facts + where));
  return (
    <Box
      paddingX={pad}
      width={width + 2 * pad}
      {...(fill === undefined ? {} : { backgroundColor: fill })}
    >
      <Text wrap="truncate-end">
        {/* Blue opens, as everywhere: without a program that a click could open, the name is a plain one. */}
        {look.address === undefined ? (
          <Text color={textOnCard(theme)} bold>
            {shown}
          </Text>
        ) : (
          <Text color={theme.accent} bold underline={fill === undefined}>
            {osc8Link(shown, look.address)}
          </Text>
        )}
        <Text color={theme.muted}>{facts + " ".repeat(gap)}</Text>
        <Text color={theme.muted}>{where.slice(0, where.length - news.length)}</Text>
        <Text color={look.isFollowing && look.fate === undefined ? theme.muted : theme.warn}>
          {news}
        </Text>
      </Text>
    </Box>
  );
}

function factsOf(look: Looking): string {
  if (look.showsErrors)
    return `${plural(look.errorCount, "error")}${look.areErrorsCounted ? "" : " so far"}`;
  const size = bytesSaid(look.bytes);
  const { lineCount } = look;
  if (lineCount !== undefined) return `${plural(lineCount, "line")} · ${size}`;
  return look.isLog ? size : `${size} · counting lines, ${Math.floor(look.countedShare * 100)}%`;
}

function whereSaid(look: Looking, screen: ReturnType<Looking["screen"]>): string {
  if (look.showsErrors) return "";
  const line = look.markedLine;
  return [
    ...(screen.hidesKeys ? ["keys are hidden here"] : []),
    ...(line === undefined ? [] : [`line ${count(line)}`]),
    ...(screen.percent === undefined || look.isFollowing || look.newLines > 0
      ? []
      : [screen.percent === 100 ? "end" : `${screen.percent}%`]),
  ].join(" · ");
}

/** What happened to the file while one looks at it. */
function newsSaid(look: Looking): string {
  if (look.fate === "gone") return "deleted just now, this is what it was";
  if (look.fate === "changed") return "changed just now";
  if (look.hasFailed) return "Omega cannot read all of it";
  if (look.showsErrors) return "";
  if (look.isFollowing) return "new lines come by themselves";
  return look.newLines > 0 ? `${plural(look.newLines, "new line")} below` : "";
}

/** `100 kB`, `1.9 MB`, `2 GB` */
export function bytesSaid(bytes: number): string {
  const units = ["bytes", "kB", "MB", "GB", "TB"];
  let size = bytes;
  let unit = 0;
  while (size >= 999.5 && unit < units.length - 1) {
    size /= 1_000;
    unit += 1;
  }
  if (unit === 0) return `${count(size)} ${size === 1 ? "byte" : "bytes"}`;
  return `${size < 9.95 ? size.toFixed(1).replace(/\.0$/u, "") : Math.round(size)} ${units[unit]}`;
}

const TextRow = memo(
  function TextRow({
    theme,
    row,
    width,
    pad,
    numberCells,
    fill,
  }: WithTheme & {
    readonly row: LookRow;
    readonly width: number;
    readonly pad: number;
    readonly numberCells: number;
    readonly fill: string | undefined;
  }) {
    const cells = row.parts.reduce((sum, { text }) => sum + cellWidth(text), 0);
    const used = cells + 2 * pad + (row.number === undefined ? 0 : numberCells + NUMBER_GAP);
    return (
      <Box paddingX={pad} width={width} {...(fill === undefined ? {} : { backgroundColor: fill })}>
        <Text wrap="truncate-end" bold={row.isNamed}>
          {row.number === undefined ? null : (
            <Text color={theme.muted}>
              {`${row.number.padStart(numberCells)}${" ".repeat(NUMBER_GAP)}`}
            </Text>
          )}
          {row.parts.map((part, index) => (
            <Text key={index} {...styleOf(theme, part)}>
              {part.text}
            </Text>
          ))}
          {" ".repeat(Math.max(0, width - used))}
        </Text>
      </Box>
    );
  },
  (a, b) =>
    a.theme === b.theme &&
    a.width === b.width &&
    a.pad === b.pad &&
    a.numberCells === b.numberCells &&
    a.fill === b.fill &&
    a.row.id === b.row.id &&
    a.row.number === b.row.number &&
    a.row.isNamed === b.row.isNamed &&
    a.row.parts.length === b.row.parts.length &&
    a.row.parts.every((part, index) => {
      const other = b.row.parts[index]!;
      return part.text === other.text && part.kind === other.kind && part.hit === other.hit;
    }),
);

function styleOf(theme: TuiTheme, { kind, hit }: LookPart) {
  if (hit === "this") return { color: theme.warn, bold: true, underline: true };
  return { ...colourOf(theme, kind), ...(hit === "other" ? { underline: true } : {}) };
}

/** The colours that code has in an answer; in a log only its times are quiet and what went wrong is loud. */
function colourOf(theme: TuiTheme, kind: LookKind) {
  switch (kind) {
    case "keyword":
      return { color: theme.highlight };
    case "string":
    case "diffAdd":
      return { color: theme.success };
    case "number":
    case "warning":
      return { color: theme.warn };
    case "comment":
      return { color: theme.muted, italic: true };
    case "time":
      return { color: theme.muted };
    case "function":
    case "diffMeta":
      return { color: theme.accent };
    case "type":
    case "builtin":
      return { color: theme.accentBright };
    case "diffDel":
      return { color: theme.danger };
    case "error":
      return { color: theme.danger, bold: true };
    default:
      return { color: textOnCard(theme) };
  }
}

/** What one can do with the file, in the order that all lists have: open it, ask about it, its path and its folder, then what only a log has. */
function choicesOf(
  look: Looking,
  {
    choices,
    place,
    changes,
    onAsk,
    setSaid,
  }: Pick<FileLookProps, "choices" | "place" | "changes" | "onAsk"> & {
    readonly setSaid: (text: string) => void;
  },
): readonly Choice[] {
  const { lines } = look.lastScreen;
  const rank = (text: string): number =>
    /^(?:Open|Choose)\b/u.test(text) ? 0 : /^Copy\b/u.test(text) ? 1 : 2;
  const own = choices(look.markedLine ?? lines?.[0]).map(
    ({ text, run }): Choice & { readonly rank: number } => ({
      id: text,
      text,
      rank: rank(text),
      ...(rank(text) === 1 ? { more: nameOnScreen(place.path) } : {}),
      run,
    }),
  );
  const ofRank = (wanted: number): readonly Choice[] => own.filter((one) => one.rank === wanted);
  const opens = ofRank(0).map((one, index) => (index === 0 ? one : { ...one, givesWay: 2 }));
  const ask = askAbout(look, lines);
  const all: readonly Choice[] = [
    ...(look.fate === "changed"
      ? [
          {
            id: "now",
            text: "Show it as it is now",
            stays: true as const,
            run: () =>
              void look.showNow().then(
                (opened) => {
                  if (opened === "gone") setSaid("It is not there any more.");
                  if (opened === "another")
                    setSaid("Another file lies there now. Omega does not show it.");
                },
                () => setSaid("It cannot be read any more."),
              ),
          },
        ]
      : []),
    // Where nothing can be opened, its path is what helps.
    ...(opens.length > 0 ? opens : ofRank(1)),
    { id: "ask", text: "Ask about this", more: ask.lines, run: () => onAsk(ask.text) },
    ...(changes === undefined ? [] : [{ id: "changes", ...changes }]),
    ...(opens.length > 0 ? ofRank(1) : []),
    ...ofRank(2).map((one) => ({ ...one, givesWay: 1 })),
    ...(look.errorCount > 0 && !look.showsErrors
      ? [
          {
            id: "errors",
            text: `Only the errors, ${count(look.errorCount)}${look.areErrorsCounted ? "" : " so far"}`,
            stays: true as const,
            run: () => look.openErrors(),
          },
        ]
      : []),
  ];
  const tooMany = all
    .filter(({ givesWay = 0 }) => givesWay > 0)
    .sort((a, b) => b.givesWay! - a.givesWay!)
    .slice(0, Math.max(0, all.length - MOST_CHOICES));
  return all.filter((row) => !tooMany.includes(row));
}

/** Longer files are not read by a message that names some lines of them. */
const NAMED_LINES_BYTES = 960_000;

/** The beginning of a question about the lines on the screen. A file of the project goes along with these lines; of another one Omega gets the name. */
function askAbout(
  look: Looking,
  lines: readonly [number, number] | undefined,
): { readonly text: string; readonly lines: string } {
  // The message box takes this one for every folder, also on Windows.
  const name = process.platform === "win32" ? look.file.name.replaceAll("\\", "/") : look.file.name;
  if (lines === undefined) return { text: `${nameOnScreen(name)}: `, lines: "" };
  const [first, last] = lines;
  const said = first === last ? `line ${count(first)}` : `lines ${count(first)} to ${count(last)}`;
  const isInProject = !/^(?:[/~\\]|[a-z]:|\.\.[\\/])/iu.test(name);
  // Keys that are hidden here do not go along behind the back of the person who sees them hidden.
  const { hidesKeys } = look.lastScreen;
  if (!isInProject || hidesKeys || look.bytes > NAMED_LINES_BYTES || /["\\\p{Cc}]/u.test(name))
    return {
      text: `${nameOnScreen(name)}, ${first === last ? `line ${first}` : `lines ${first} to ${last}`}: `,
      lines: said,
    };
  const place = `${name}:${first}${first === last ? "" : `-${last}`}`;
  return { text: /[\s@]/u.test(name) ? `@"${place}" ` : `@${place} `, lines: said };
}

function footOf(
  look: Looking,
  {
    isChoosing,
    said,
    inside,
  }: { readonly isChoosing: boolean; readonly said: string | undefined; readonly inside: number },
): string {
  if (said !== undefined) return cutToCells(said, inside);
  if (look.isSlow) return fitting(["Reading … · Esc back", "Reading …"], inside);
  if (isChoosing)
    return fitting(
      ["Up and Down choose · Enter chooses · Esc back", "Enter chooses · Esc back"],
      inside,
    );
  if (look.isTyping) return findSaid(look, inside);
  if (look.showsErrors)
    return fitting(
      [
        "Up and Down choose · Enter shows it in the log · Esc back",
        "Enter shows it in the log · Esc back",
        "Enter shows it · Esc back",
      ],
      inside,
    );
  return fitting(
    [
      ...(look.isLog && !look.lastScreen.isAtEnd
        ? ["Up and Down read · End: the newest · Type to search · Enter: more · Esc back"]
        : []),
      "Up and Down read · Type to search · Enter: more · Esc back",
      "Type to search · Enter: more · Esc back",
      "Enter: more · Esc back",
    ],
    inside,
  );
}

const fitting = (forms: readonly string[], width: number): string =>
  forms.find((form) => cellWidth(form) <= width) ?? forms.at(-1)!;

/** `Find: total▍   3 of 41 · Down next · Up back · Esc ends`. The words give way before the number. */
function findSaid(look: Looking, inside: number): string {
  const line = look.wantedLine;
  const { found } = look;
  const forms = ((): readonly string[] => {
    if (look.words === "") return ["Type what you look for · Esc ends", "Esc ends"];
    if (line !== undefined)
      return [
        `Enter goes there · Down finds “${line}” in the text · Esc ends`,
        "Enter goes there · Down finds it in the text",
        "Enter goes there",
      ];
    if (found === undefined) return ["Esc ends"];
    if (found.hasFailed) return ["The search did not work here · Esc ends", "It did not work"];
    const share = `${Math.floor(found.share * 100)}% looked through`;
    if (found.count === 0) {
      if (!found.isDone) return [`${share} · Esc ends`, share];
      return found.hidden > 0
        ? ["It stands only in keys that are hidden here · Esc ends", "only in hidden keys"]
        : ["Nothing found · Esc ends", "nothing found"];
    }
    const many = found.isCut ? `more than ${count(MOST_HITS)}` : count(found.count);
    const which =
      found.number !== undefined
        ? `${count(found.number)} of ${many}`
        : found.isDone
          ? many
          : `${many} so far, ${share}`;
    return [
      ...(found.count > 1
        ? [`${which} · Down next · Up back · Esc ends`, `${which} · Down next · Esc ends`]
        : []),
      `${which} · Esc ends`,
      which,
    ];
  })();
  const head = line === undefined ? "Find: " : "Line ";
  const words = nameOnScreen(look.words);
  const least = Math.min(cellWidth(words), 12);
  const says = fitting(forms, inside - head.length - least - 4);
  const room = inside - head.length - cellWidth(says) - 4;
  return `${head}${cellWidth(words) <= room ? words : `…${tailOf(words, Math.max(1, room - 1))}`}▍   ${says}`;
}
