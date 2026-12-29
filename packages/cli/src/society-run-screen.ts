/**
 * What `omega society run` shows in a terminal while its agents work: who they are, what each one does now and since when, and
 * what all of it has used and cost. The rows are those of the team in the chat (chat/tui/team-list.ts); they change in place, on
 * stderr. A pipe, a log, CI and `--json` never get here.
 */
import type { ModelProvider, SocietyTreeStreamEvent } from "@omega/core";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import { cellWidth, frameSigns } from "./chat/cell-width.js";
import { ciEnvironment } from "./cli-headless-exit.js";
import { safeTuiHandlers, teamRow, teamText } from "./chat/tui/error-safety.js";
import { cells, fit, padEnd, padStart, type Row, type Tone } from "./chat/tui/team-cells.js";
import {
  FOLD_LEVELS,
  itemRows,
  type TeamColumns,
  teamColumns,
  teamHeadRow,
  teamItems,
  type TeamItem,
  type TeamListChoice,
} from "./chat/tui/team-list.js";
import { countedTokens, TeamBoardModel } from "./chat/tui/team-rows.js";
import { countOf, limitWords, money, plainNumber, teamClock } from "./chat/tui/team-words.js";
import type { TeamWatch } from "./society/member-watch.js";
import { regExpExec, regExpReplace } from "./own-fields.js";
import { type OwnWork, type PlannedPart, watchedRun } from "./society/run-watch.js";

/** stderr, as far as the rows need it. */
export interface ScreenStream {
  write: (text: string) => unknown;
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
  /** The bin hides keys in what is written, and holds back an end that could begin one. */
  readonly flushPendingOutput?: () => void;
  readonly on?: (event: "resize", listener: () => void) => unknown;
  readonly off?: (event: "resize", listener: () => void) => unknown;
}

/** Whether rows can change in place there. */
export function isLiveTerminal(stream: ScreenStream, env: NodeJS.ProcessEnv): boolean {
  return stream.isTTY === true && env.TERM !== "dumb" && !ciEnvironment(env);
}

export interface RunLimits {
  /** The most agents of this run; undefined when there is no limit. */
  readonly agents?: number;
  /** Set by the person, each one: what it may cost, how many tokens it may use, how long it may take. */
  readonly usd?: number;
  readonly tokens?: number;
  readonly ms?: number;
  /** How long one agent may work. */
  readonly memberMs?: number;
  /** When the run ends at the latest, whoever set it. */
  readonly endsAfterMs?: number;
}

export interface RunEnd {
  readonly interrupted: boolean;
  readonly delivered: boolean;
  /** Why it stopped before it was done. */
  readonly why?: string | undefined;
}

export interface SocietyRunScreen {
  /** The model of the run, whose calls the rows are made of. */
  readonly provider: (inner: ModelProvider) => ModelProvider;
  readonly watch: TeamWatch;
  readonly onStreamEvent: (event: SocietyTreeStreamEvent) => void;
  /** Into how many parts the job was cut. */
  readonly onTasks: (runId: string, tasks: number) => void;
  /** The stream for everybody else who writes there: it stands above the rows. */
  readonly stderr: Pick<NodeJS.WriteStream, "write">;
  /** A sentence for the person, above the rows. */
  readonly note: (sentence: string) => void;
  /** Runs a check that may ask the person. As soon as it writes, the rows are gone until it is over. */
  readonly whileAsking: <T>(ask: () => Promise<T>) => Promise<T>;
  /**
   * The rows as they stay. The answer comes below them and can be longer than the window, so how long it took and what it cost is
   * said by what this gives back, once the answer stands there: `above` is the stream of an answer on the same terminal.
   */
  readonly end: (how: RunEnd) => (above?: unknown) => void;
  /** Gives the terminal back, whatever has happened. */
  readonly close: () => void;
}

const EVERY_MS = 1_000;
/** Many things can happen at once. */
const SOONEST_MS = 100;
const NARROWEST = 20;
/** Below so many columns what an agent does stands under its name, as long as there is room for two rows each. */
const FOLDED_BELOW = 100;
/** Below so many there is no room for it beside the name. */
const BESIDE_FROM = 70;
/** Below so many there is no room for the tokens of each one. */
const TOKENS_FROM = 40;
const ALL: TeamListChoice = {
  open: new Set(),
  sort: "who works for whom",
  filter: undefined,
  search: "",
};
const COLOURS: Readonly<Record<Tone, string>> = {
  title: "1",
  text: "",
  soft: "2",
  need: "33",
  held: "33",
  bad: "31",
  good: "32",
  busy: "",
  line: "2",
  rest: "2",
};

export function openRunScreen(
  stream: ScreenStream,
  env: NodeJS.ProcessEnv,
  job: string,
  route: "fixed" | "elastic" | "tree",
  limits: RunLimits,
): SocietyRunScreen {
  const startedAt = Date.now();
  const board = new TeamBoardModel(job, startedAt);
  const isColoured = env.NO_COLOR === undefined || env.NO_COLOR === "";
  const parts = new Map<string, string>();
  const own: Record<OwnWork, number> = { plans: 0, joins: 0 };
  let ownLast: OwnWork = "plans";
  let hasJoined = false;
  /** The newest plan, until its first part begins: only then it is known which run it is for. */
  let planned: readonly PlannedPart[] | undefined;
  /** The parts of the plan that is being worked on, and what became of them. */
  let plan: readonly PlannedPart[] = [];
  const begun = new Set<string>();
  const over = new Set<string>();
  let drawn: readonly string[] = [];
  let drawnAt = 0;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let checks = 0;
  /** A question to the person stands there. */
  let isAsking = false;
  /** Somebody wrote a line that has no end yet: the rows would stand in it. */
  let isInLine = false;
  let isClosed = false;

  const { write } = stream;
  const put = (text: string): void => {
    write.call(stream, text);
    stream.flushPendingOutput?.();
  };
  /**
   * For everybody else who writes on the terminal while the rows stand there, also straight on it, as a provider that has to wait does:
   * what they write stays, above the rows.
   */
  const writeAbove = (text: string | Uint8Array, ...rest: readonly unknown[]): unknown => {
    if (isClosed) return (write as Writer).call(stream, text, ...rest);
    erase();
    if (checks > 0) isAsking = true;
    const result = (write as Writer).call(stream, text, ...rest);
    const written = typeof text === "string" ? text : Buffer.from(text).toString("latin1");
    if (written !== "") isInLine = !isAsking && !written.endsWith("\n");
    draw();
    return result;
  };
  const nothing = (): void => undefined;
  /** What a model wrote goes through the cleaning of the chat, which hides keys as well. */
  const safe = safeTuiHandlers({
    ...{
      onMessage: nothing,
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
    },
    ...{ onStatus: nothing, onApproval: nothing, onModelOptions: nothing, onExit: nothing },
    onSocietyBoardEvent: (event) => board.apply(event),
    onTeamWatch: (event) => board.watch(event),
  });
  const watch: TeamWatch = (event) => {
    safe.onTeamWatch?.(event);
    drawSoon();
  };

  const size = (): { readonly columns: number; readonly rows: number } => ({
    columns: Math.max(NARROWEST, (stream.columns ?? 80) - 1),
    rows: Math.max(8, stream.rows ?? 24),
  });
  /** The rows on the screen now, in a window that may have become narrower since. */
  const heightOf = (lines: readonly string[]): number => {
    const { columns } = size();
    return lines.reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(cellWidth(plain(line)) / (columns + 1))),
      0,
    );
  };
  const toTop = (): string => {
    const height = heightOf(drawn);
    return height === 0 ? "" : `\u001b[${height}A\r`;
  };
  const erase = (): void => {
    if (drawn.length === 0) return;
    put(`${toTop()}\u001b[J`);
    drawn = [];
  };
  const draw = (): void => {
    clearTimeout(soon);
    soon = undefined;
    if (isClosed || isAsking || isInLine) return;
    drawnAt = Date.now();
    try {
      show(liveRows(drawnAt));
    } catch {
      // The answer is worth more than its rows.
      close();
    }
  };
  const show = (rows: readonly Row[]): void => {
    const lines = rows.map((row) => painted(row, isColoured));
    // One write for one picture, and every row to its end: nothing flickers.
    put(`${toTop()}${lines.map((line) => `${line}\u001b[K\n`).join("")}\u001b[J`);
    drawn = lines;
  };
  function drawSoon(): void {
    if (soon !== undefined || isClosed) return;
    soon = setTimeout(draw, Math.max(0, SOONEST_MS - (Date.now() - drawnAt)));
    soon.unref?.();
  }

  /** One agent can have several parts of the job, and a row for each. */
  const agents = (): number =>
    new Set([...board.current()].map(({ team, memberId }) => `${team.id} ${memberId}`)).size;

  /** What happens now, in one row that moves as long as anything runs. */
  const liveRow = (now: number, columns: number, showsComing: boolean): Row => {
    const { all, done, couldNot, working, waiting, needsYou } = board.counts();
    const open = working + waiting + needsYou;
    const parts_ = all + board.toBegin;
    const words =
      open > 0
        ? parts_ === 1
          ? "One agent is working"
          : `${agents() === 1 ? "One agent is working" : "The team is working"} · ${plainNumber(done + couldNot)} of ${plainNumber(parts_)} done`
        : (own.joins > 0 ? "joins" : own.plans > 0 ? "plans" : ownLast) === "joins" ||
            (all > 0 && own.plans === 0)
          ? "Omega puts the answers together"
          : all > 0
            ? "Omega is planning the next step"
            : "Omega is planning";
    const time = teamClock(now - startedAt);
    const forms = [
      [
        open > 0 && board.toBegin > 0 && !showsComing
          ? `${words}, ${plainNumber(board.toBegin)} to come`
          : words,
        limits.ms === undefined ? time : `${time}, at most ${limitWords(limits.ms)}`,
        "Ctrl+C stops",
      ],
      [words, time, "Ctrl+C stops"],
      [words, time],
    ].map((said) => said.join(" · "));
    const text =
      forms.find((form) => cells(form) <= columns - 2) ?? fit(forms.at(-1)!, columns - 2);
    return [{ text: "◆ ", tone: "title" }, { text }];
  };

  /** Undefined as long as no provider has told how many. */
  const countedOnes = (): TeamBoardModel["tokens"] =>
    board.tokens !== undefined && board.tokens.input + board.tokens.output > 0
      ? board.tokens
      : undefined;

  /** `$0.05 of $2.00 · 7k of 200k tokens`; dollars only where every request has a price. */
  const spent = (soFar: boolean): string => {
    const tokens = countedOnes();
    const usd = board.planPays ? undefined : tokens?.usd;
    const cost =
      usd === undefined || usd === 0
        ? limits.usd === undefined
          ? ""
          : `money limit ${money(limits.usd)}`
        : `${money(usd)}${limits.usd !== undefined ? ` of ${money(limits.usd)}` : soFar ? " so far" : ""}`;
    const used =
      tokens === undefined
        ? limits.tokens === undefined
          ? ""
          : `token limit ${plainNumber(limits.tokens)}`
        : `${countedTokens(tokens)}${limits.tokens !== undefined ? ` of ${plainNumber(limits.tokens)}` : ""} tokens`;
    return [cost, used].filter((part) => part !== "").join(" · ");
  };

  /** The parts that nobody has begun. Who will do one is certain only when it begins, so until then it has its number. */
  const comingParts = (): readonly PlannedPart[] => {
    const coming = plan.filter(({ id }) => !begun.has(id));
    // The run may have changed the plan since: then only their number is known.
    return coming.length === board.toBegin ? coming : [];
  };
  const numberOf = (part: PlannedPart): string => plainNumber(plan.indexOf(part) + 1);
  /** `for both others · Join both sets of findings into one answer`. */
  const waitsFor = ({ after, task }: PlannedPart): string => {
    const open = after.filter((id) => !over.has(id));
    const others = plan.length - 1;
    const one = plan.find(({ id }) => id === open[0]);
    const helper = [...board.current()].find(({ partId }) => partId === open[0]);
    const words =
      open.length === 0
        ? "for its turn"
        : open.length > 1
          ? open.length < others
            ? `for ${plainNumber(open.length)} others`
            : others === 2
              ? "for both others"
              : `for the other ${plainNumber(others)}`
          : helper !== undefined
            ? `for ${helper.name}`
            : one !== undefined
              ? `for part ${numberOf(one)}`
              : "for its turn";
    return task.trim() === "" ? words : `${words} · ${cleaned(task)}`;
  };

  const memberRows = (
    now: number,
    columns: number,
    most: number,
  ): { readonly rows: readonly Row[]; readonly showsComing: boolean } => {
    const itemsAt = (level: number): readonly TeamItem[] =>
      teamItems(board, ALL, level, now).filter(({ kind }) => kind !== "omega" && kind !== "act");
    let coming = comingParts();
    let items = itemsAt(0);
    for (let level = 1; items.length + coming.length > most && level <= FOLD_LEVELS; level += 1)
      items = itemsAt(level);
    if (items.length === 0) return { rows: [], showsComing: false };
    if (items.length + coming.length > most) coming = [];
    if (coming.length > 0) items = withMoreBelow(items);
    const count = items.length + coming.length;
    const isFolded = columns < BESIDE_FROM || (columns < FOLDED_BELOW && count * 2 <= most);
    const longest = Math.max(
      ...items.map(({ name, rails, branch }) => rails.length + branch.length + cells(name)),
      ...coming.map((part) => 2 + cells(`Part ${numberOf(part)}`)),
    );
    const table = teamColumns(
      columns,
      !isFolded,
      longest,
      board.tokens !== undefined && columns >= TOKENS_FROM,
    );
    // Outside the chat nothing stands beside the table: a name has more room.
    const wide = isFolded ? table : { ...table, stateAt: 6 + Math.min(Math.max(longest, 8), 22) };
    const each = isFolded && count * 2 <= most ? 2 : 1;
    const left = count * each - most;
    const shown = left > 0 ? items.slice(0, most - 1) : items;
    const rows = [
      teamHeadRow(wide, ""),
      ...shown
        .flatMap((item) => itemRows(board, { ...item, two: each === 2 }, wide, now, false))
        .map(inPlainWords)
        .map(atWords),
      ...coming.flatMap((one, index) =>
        comingRows(
          `Part ${numberOf(one)}`,
          board.endedAt === undefined ? waitsFor(one) : undefined,
          index === coming.length - 1,
          each === 2,
          wide,
        ),
      ),
      ...(left > 0
        ? [
            [
              {
                text: `  and ${plainNumber(items.length - shown.length)} more`,
                tone: "soft" as const,
              },
            ],
          ]
        : []),
    ];
    return { rows, showsComing: coming.length > 0 };
  };

  const liveRows = (now: number): readonly Row[] => {
    const { columns, rows } = size();
    const sum = spent(true);
    const members = memberRows(now, columns, rows - 6);
    return [
      liveRow(now, columns, members.showsComing),
      ...members.rows,
      ...(sum === "" ? [] : [[{ text: `  ${fit(sum, columns - 2)}`, tone: "soft" as const }]]),
    ];
  };

  const endWords = ({ interrupted, delivered, why }: RunEnd, now: number): Row => {
    const { all, done, couldNot } = board.counts();
    // A part that nobody began was not done either.
    const parts_ = all + board.toBegin;
    const many = agents();
    const time = teamClock(now - startedAt);
    const usd = board.planPays ? undefined : board.tokens?.usd;
    // A request that was cut off is not counted, and the provider may still bill it.
    const isMore =
      interrupted ||
      own.plans + own.joins > 0 ||
      [...board.helpers.values()].some(({ end }) => end === "stopped" || end === "no end");
    const counted = countedOnes();
    const cost =
      usd !== undefined && usd > 0
        ? ` ${many > 1 ? "The team" : "It"} cost ${isMore ? "at least " : ""}${money(usd)}.`
        : counted === undefined
          ? ""
          : isMore
            ? ` At least ${countedTokens({ ...counted, unknown: 0 })} tokens in all.`
            : ` ${countedTokens(counted)} tokens in all.`;
    const some = `${plainNumber(done + couldNot)} of ${countOf(parts_, many === parts_ ? "agent" : "part")} ${done + couldNot === 1 ? "was" : "were"} done.`;
    if (delivered) {
      const worked = `${countOf(many, "agent")} ${many === all ? "worked" : `did ${countOf(all, "part")}`}`;
      // Nobody writes one answer out of those of a tree: they stand one after the other.
      const isEachItsOwn = route === "tree" && all > 0 && !hasJoined;
      return [
        { text: "◆ ", tone: "title" },
        {
          text: isEachItsOwn
            ? `${many === all ? `${countOf(many, "agent")} answered` : worked} in ${time}.`
            : `${all === 0 ? "Omega" : `${worked} and Omega`} wrote the answer in ${time}.`,
          bold: true,
        },
        { text: cost },
      ];
    }
    const [first, rest] = interrupted
      ? ["Stopped by you", ` after ${time}.`]
      : ["Not finished", `${why === undefined ? "" : `: ${cleaned(why)}`}, after ${time}.`];
    return [
      { text: "◆ ", tone: "title" },
      { text: first, tone: "bad", bold: true },
      { text: `${rest}${all === 0 ? "" : ` ${some}`}${cost}` },
    ];
  };

  const timer = setInterval(draw, EVERY_MS);
  timer.unref?.();
  const onResize = (): void => drawSoon();
  stream.on?.("resize", onResize);
  const close = (): void => {
    if (isClosed) return;
    isClosed = true;
    clearInterval(timer);
    clearTimeout(soon);
    stream.off?.("resize", onResize);
    // Somebody may have put a writer of their own round this one since: then it stays, and hands everything on.
    if (stream.write === writeAbove) stream.write = write;
  };

  stream.write = writeAbove as ScreenStream["write"];
  board.watch({
    kind: "forming",
    at: startedAt,
    talk: route !== "elastic",
    ...(limits.memberMs !== undefined ? { helperLimitMs: limits.memberMs } : {}),
    ...(limits.endsAfterMs !== undefined ? { teamLimitMs: limits.endsAfterMs } : {}),
  });
  const most = limits.agents;
  const note = (sentence: string): void => {
    erase();
    if (isInLine) put("\n");
    isInLine = false;
    put(
      `${wrapped([{ text: cleaned(sentence) }], size().columns, "")
        .map((row) => painted(row, false))
        .join("\n")}\n`,
    );
    draw();
  };
  note(
    `${most === 1 ? "One agent" : most === undefined ? "As many agents as the job needs" : `Up to ${plainNumber(most)} agents`} will work on this.${most === 1 ? "" : " Agents cost more than Omega alone."}`,
  );

  return {
    provider: (inner) =>
      watchedRun(inner, {
        watch,
        partOf: (memberId) => parts.get(memberId),
        onPlan: (parts_) => {
          const { working, waiting, needsYou } = board.counts();
          // While others work it is one of them that plans for a team of its own.
          if (working + waiting + needsYou === 0) planned = parts_;
        },
        own: (work, begins) => {
          own[work] = Math.max(0, own[work] + (begins ? 1 : -1));
          if (begins) ownLast = work;
          if (work === "joins") hasJoined = true;
          drawSoon();
        },
      }),
    watch,
    onStreamEvent: (event) => {
      const { memberId, subtaskId } = (event.metadata ?? {}) as {
        readonly memberId?: unknown;
        readonly subtaskId?: unknown;
      };
      if (
        event.kind === "agent.task.delegated" &&
        typeof memberId === "string" &&
        typeof subtaskId === "string"
      )
        parts.set(memberId, subtaskId);
      if (event.kind === "agent.task.delegated" && planned !== undefined) {
        board.watch({ kind: "tasks", at: Date.now(), runId: event.runId, tasks: planned.length });
        plan = planned;
        planned = undefined;
        begun.clear();
        over.clear();
      }
      if (typeof subtaskId === "string" && event.kind === "agent.task.delegated")
        begun.add(subtaskId);
      if (typeof subtaskId === "string" && event.kind === "agent.task.completed")
        over.add(subtaskId);
      safe.onSocietyBoardEvent?.(event as unknown as SocietyBoardEvent);
      drawSoon();
    },
    onTasks: (runId, tasks) => watch({ kind: "tasks", at: Date.now(), runId, tasks }),
    note,
    stderr: stream as Pick<NodeJS.WriteStream, "write">,
    whileAsking: async (ask) => {
      checks += 1;
      try {
        return await ask();
      } finally {
        checks -= 1;
        if (checks === 0 && isAsking) {
          isAsking = false;
          isInLine = false;
          draw();
        }
      }
    },
    end: (how) => {
      if (isClosed) return () => undefined;
      let words: Row = [];
      try {
        const now = Date.now();
        board.end(now, how.interrupted ? "stopped by you" : how.delivered ? "ended" : "failed");
        const { columns, rows } = size();
        if (isInLine) put("\n");
        words = endWords(how, now);
        show(memberRows(now, columns, rows - 6).rows);
      } catch {
        // The answer comes all the same.
      } finally {
        close();
      }
      return (above) => {
        if (words.length === 0) return;
        const rows = wrapped(words, size().columns).map((row) => painted(row, isColoured));
        words = [];
        (above as ScreenStream | undefined)?.flushPendingOutput?.();
        put(`${above === undefined ? "" : "\n"}${rows.join("\n")}\n`);
      };
    },
    close,
  };
}

type Writer = (
  this: ScreenStream,
  text: string | Uint8Array,
  ...rest: readonly unknown[]
) => unknown;

/** A reason can hold words of a model: in one row, without a key and without signs that a terminal obeys. */
const cleaned = (text: string): string => teamRow(teamText(text), 1_000);

/** As wide as in the rows of the team: a state, and a time. */
const [STATE_CELLS, TIME_CELLS] = [11, 8];

/** The one or two rows of a part that nobody has begun; without `waits` nobody will any more. */
function comingRows(
  name: string,
  waits: string | undefined,
  isLast: boolean,
  isInTwo: boolean,
  { width, inline, tokens, stateAt }: TeamColumns,
): readonly Row[] {
  const head: Row = [
    { text: "  " },
    { text: frameSigns(isLast ? "└ " : "├ "), tone: "line" },
    { text: padEnd(name, stateAt - 5) },
    { text: " " },
    { text: padEnd(waits === undefined ? "– not begun" : "○ waiting", STATE_CELLS) },
  ];
  const right: Row = [
    { text: padStart("–", TIME_CELLS) },
    ...(tokens > 0 ? [{ text: padStart("–", tokens) }] : []),
  ];
  const room = Math.max(0, width - stateAt - STATE_CELLS - TIME_CELLS - tokens);
  const words = waits ?? "";
  if (inline) {
    const text = padEnd(fit(` ${words}`, room), room);
    return [atWords([...head, { text }, ...right])];
  }
  return [
    [...head, { text: " ".repeat(room) }, ...right],
    ...(isInTwo && words !== ""
      ? [
          [
            { text: frameSigns(isLast ? "      " : "  │   "), tone: "line" as const },
            { text: fit(words, width - 6) },
          ],
        ].map(atWords)
      : []),
  ];
}

/** The rows of the team when others stand below them. */
function withMoreBelow(items: readonly TeamItem[]): readonly TeamItem[] {
  const last = items.map(({ rails }) => rails).lastIndexOf("");
  return items.map((item, index) =>
    index < last
      ? item
      : index === last
        ? { ...item, branch: "├ " }
        : { ...item, rails: `│ ${item.rails.slice(2)}` },
  );
}

/**
 * Here a row needs no word for what it holds: the task itself says what an agent does. The lines of a result are not counted either,
 * nobody can open it here.
 */
function inPlainWords(row: Row): Row {
  return row.map((piece) => {
    const { text } = piece;
    const [, task] = regExpExec(/^task “([\s\S]*)$/u, text) ?? [];
    const said =
      task === undefined
        ? regExpReplace(text, /^(“[\s\S]*”)(?: · ?\d[^”]*| ?·?…\s*)$/u, "$1")
        : regExpReplace(task, /”(?=\s*$|\s·\s)/u, "");
    return said === text ? piece : { ...piece, text: padEnd(said, cells(text)) };
  });
}

/** A row whose words were cut in the middle of one ends in front of that word. */
function atWords(row: Row): Row {
  return row.map((piece) => {
    const [, kept, cut, pad] = /^([\s\S]*\S) (\S*…)(\s*)$/u.exec(piece.text) ?? [];
    if (kept === undefined || cut === undefined || pad === undefined) return piece;
    return { ...piece, text: `${kept.replace(/[\s·:,;.–-]+$/u, "")}…`.padEnd(piece.text.length) };
  });
}

/** A sentence can be longer than the window: it goes on in the next row, behind a whole word. */
function wrapped(row: Row, columns: number, indent = "  "): readonly Row[] {
  const rows: Row[] = [];
  let line: Row[number][] = [];
  let used = 0;
  for (const piece of row)
    for (const word of piece.text.split(/(?<= )/u)) {
      if (used > 0 && used + cells(word.trimEnd()) > columns) {
        rows.push(line);
        [line, used] = [[{ text: indent }], indent.length];
      }
      const last = line.at(-1);
      if (last !== undefined && last.tone === piece.tone && last.bold === piece.bold)
        line[line.length - 1] = { ...last, text: last.text + word };
      else line.push({ ...piece, text: word });
      used += cells(word);
    }
  return [...rows, line];
}

function painted(row: Row, isColoured: boolean): string {
  return row
    .map(({ text, tone, bold }) => {
      const codes = [bold === true ? "1" : "", tone === undefined ? "" : COLOURS[tone]].filter(
        (code) => code !== "",
      );
      return !isColoured || codes.length === 0 || text.trim() === ""
        ? text
        : `\u001b[${codes.join(";")}m${text}\u001b[0m`;
    })
    .join("")
    .trimEnd();
}

const plain = (line: string): string => line.replace(/\u001b\[[0-9;]*m/gu, "");
