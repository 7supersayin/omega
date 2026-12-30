/**
 * The team board in the chat: keeps the boards, knows when one is open, and does what its keys ask for. The App only
 * passes events in and draws what comes out.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { SocietyBoardEvent } from "@omega/studio-protocol";
import type { SocietyTree } from "../../society/contract.js";
import type { TeamWatchEvent } from "../../society/member-watch.js";
import { ownField } from "../../own-fields.js";
import { jobAt, jobsNow, jobsOf, type Job, type JobPage, type JobsNow } from "./agent-groups.js";
import type { TrayEntry } from "./background-tray.js";
import type { PageJobs } from "./job-page.js";
import { openedView, pageAt, pageFor, type PageAt } from "./job-view.js";
import { loadTeamPages } from "./components/TeamBoard.js";
import type { TuiSocietyControl } from "./society-control.js";
import { SOCIETY_TREE_THROTTLE_MS } from "./society-tree-throttle.js";
import { TeamBoards } from "./team-boards.js";
import type { TeamWord } from "./team-command.js";
import type { TeamLogPlace } from "./team-log.js";
import {
  FIRST_VIEW,
  isBackgroundTask,
  openElsewhere,
  openHelpers,
  teamInRun,
  type TeamWait,
} from "./team-now.js";
import type { TeamView } from "./team-draw.js";
import type { TeamInRun } from "./run-state.js";
import type { TeamEffect } from "./team-keys.js";
import type { TeamBoardModel, TeamCard, TeamHelper } from "./team-rows.js";
import { countOf } from "./team-words.js";
import type { TuiApprovalRequest, TuiMessage, TuiStatus } from "./types.js";

/** What `/team` says before a team exists. */
export const NO_TEAM_YET = [
  "No team in this chat yet. In a team several agents work at the same time; that uses more of your plan.",
  "Ask in your own words, for example: use a team to look for mistakes in src, one agent for each file",
].join("\n");
/** For a chat of a version that did not keep its teams. */
export const TEAMS_NOT_KEPT =
  "Nothing is kept of the team in this chat. Teams are kept from this version on.";

/** What `/team help` says. */
export const TEAM_HELP = [
  "On the team board you see who of your agents does what. /team opens it, /team stop ends them and asks first.",
  "For a new team ask in your own words, or put the job behind it, like /team look for mistakes in src",
].join("\n");
const BOARD_IS_CLOSED =
  "The board is closed, the agents go on. /team opens it, /team stop ends them.";
const NOBODY_WORKS = "No agent works now.";

/** What `/team <job>` asks Omega for. */
export function teamRequest(job: string): string {
  return `Use a team of helpers for this, several at the same time: ${job}`;
}

/** For a chat that was opened again and has no team in its folder: whether there was one is not known. */
export const NO_TEAM_KEPT = [
  "No team is kept in this chat. Teams are kept from this version on; of an older one only what came out stands above.",
  "For a new team ask in your own words, for example: use a team to look for mistakes in src, one agent for each file",
].join("\n");
/** Rows of a chat that was opened again have such ids. */
const FROM_BEFORE = /^(?:resumed-|tool-output-)/u;
/** Tools whose helpers are on the board. */
const TEAM_TOOLS: ReadonlySet<string> = new Set(["delegate_to_society", "wide_research"]);

/** What the controller of a chat on this machine offers beside its declared surface. */
export function teamLogPlaceOf(controller: unknown): TeamLogPlace | undefined {
  const place =
    typeof controller === "object" && controller !== null
      ? (controller as { readonly teamLog?: unknown }).teamLog
      : undefined;
  return typeof place === "object" &&
    place !== null &&
    typeof (place as Partial<TeamLogPlace>).directory === "function"
    ? (place as TeamLogPlace)
    : undefined;
}

export interface TeamBoardSeams {
  /** The chat that is open now: another one has other teams. */
  readonly chat: () => string | undefined;
  readonly place: TeamLogPlace | undefined;
  readonly messages: () => readonly TuiMessage[];
  readonly control: TuiSocietyControl | undefined;
  readonly say: (text: string) => void;
  /** Requests that the provider sent back and that are sent again. */
  readonly wait?: TeamWait | undefined;
  readonly copy: (text: string) => void;
  /** Stops the message that is being answered, and its helpers with it. */
  readonly stopAll: () => void;
  /** Stops one background task. */
  readonly stopLane: (id: string) => void;
  /** What runs in the chat, where somebody counts it already; else it is counted here, without the commands. */
  readonly jobs?:
    | {
        readonly current: () => JobsNow;
        /** Tells when it changes. */
        readonly subscribe: (changed: () => void) => () => void;
        /** Counts anew now: for a page that is just opened. */
        readonly tick: () => void;
      }
    | undefined;
  /** The limit of money that is set for the chat. */
  readonly limitUsd?: (() => number | undefined) | undefined;
  /** The open folder: there the messages of a team are saved. Without it the one in which Omega runs. */
  readonly folder?: string | undefined;
  /** The question that is shown next; without one the first that waits. */
  readonly openQuestion?: ((card: string | undefined) => void) | undefined;
  /** Shows what a command has printed. */
  readonly openTask?: ((id: string) => void) | undefined;
  /** The id under which the swarm of a run can be spoken to while it works. */
  readonly swarmIdOf?: ((runId: string) => string | undefined) | undefined;
}
const NO_COMMANDS: readonly TrayEntry[] = [];

/**
 * Writes what a team said into a new file of `folder`, by the rules of `/export`: no key that Omega holds stands in it, only its owner
 * reads it, and it never takes the place of another file. Gives back the sentence for the person.
 */
async function saveTalk(folder: string, text: string): Promise<string> {
  const [{ nameOfSavedChat, withoutKeys }, { whyNot }, { shownPlace }] = await Promise.all([
    import("../saved-chat-file.js"),
    import("../outside-file-yes.js"),
    import("../home-path.js"),
  ]);
  const name = nameOfSavedChat(folder, new Date(), () => false).replace(
    /^chat-(.+)\.md$/u,
    "team-$1",
  );
  for (let nth = 1; ; nth += 1) {
    const file = path.join(folder, `${name}${nth === 1 ? "" : `-${nth}`}.md`);
    try {
      await writeFile(file, withoutKeys(text), { encoding: "utf8", mode: 0o600, flag: "wx" });
      return `Saved as ${shownPlace(file)}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST" && nth < 1_000) continue;
      return `Not saved in ${shownPlace(folder)}: ${whyNot(error)}`;
    }
  }
}

/** Where the person is on the board, and where its pages find what they show. */
export interface TeamPlace {
  current: TeamView;
  readonly jobs: PageJobs;
  /** Local redraw subscription for TeamBoardScreen so quiet 1 Hz updates need not re-render ChatApp. */
  subscribe?: (draw: () => void) => () => void;
}

/** Steps, words and numbers that are no news change together, this far apart. */
const QUIET_DRAW_MS = 1_000;
/** After something on top of the chat has closed, Esc does nothing in the chat for this long, and each Esc begins it again. */
const ESC_QUIET_MS = 1_000;
/** The Esc that stops counts from this long after the question stands there, and no longer than that: a later one asks anew. */
const STOP_READ_MS = 600;
const STOP_ASKED_MS = 6_000;

export interface TeamBoardHandle {
  readonly boards: TeamBoards;
  readonly open: boolean;
  /** The board on the screen, or the one that would open. */
  readonly board: TeamBoardModel | undefined;
  readonly view: TeamPlace;
  /** The job whose page is open, or the page with all of them; undefined while none is. */
  readonly openPage: () => JobPage | "everything" | undefined;
  /** The newest message has a team: Ctrl+O opens it, and otherwise the steps. */
  readonly ownsKey: boolean;
  /** Called for each event of an agent, before anything is drawn for it. */
  readonly heard: { current: () => void };
  /** Called when the chat was deleted, and its teams with it. */
  readonly gone: { current: () => void };
  /** What the rows above the input say of that team while Omega works. */
  readonly inRun: TeamInRun | undefined;
  /** Opens the page of a job, of one of its agents or of everything; without `at` the one that `/team` means. */
  readonly openBoard: (at?: JobPage | "everything") => void;
  /** `/team` with a word about the team that is there. */
  readonly typed: (word: TeamWord | undefined) => void;
  readonly closeBoard: () => void;
  /** How much of the open team's file is read; undefined once it is whole. */
  readonly part: () => number | undefined;
  /** Helpers that work now and stand on other boards than the open one. */
  readonly elsewhere: () => number;
  readonly onEffect: (effect: TeamEffect) => void;
  readonly onEvent: (event: SocietyBoardEvent) => void;
  readonly onWatch: (event: TeamWatchEvent) => void;
  readonly onTree: (tree: SocietyTree | undefined) => void;
  readonly onStatus: (status: Partial<TuiStatus>) => void;
  readonly onMessage: (message: TuiMessage) => void;
  readonly onCards: (cards: readonly TeamCard[]) => void;
  /** What the person answered to a card. */
  readonly onAnswer: (id: string, decision: string) => void;
  /** Whether an Esc in the chat is used up here: helpers work, and it only asks whether to stop them. */
  readonly holdsEsc: (at: number) => boolean;
  /** Whether that question stands there. */
  readonly stopAsked: () => boolean;
  /** The answer of the message stands in the chat; that the message is over is told a moment later. */
  readonly hasAnswered: () => boolean;
  /** Another key was pressed: they go on. */
  readonly dropStop: () => void;
  readonly quietEsc: () => void;
}

export function useTeamBoard(seams: TeamBoardSeams): TeamBoardHandle {
  const latest = useRef(seams);
  latest.current = seams;
  const [, bump] = useReducer((drawn: number) => drawn + 1, 0);
  const [open, setOpen] = useState(false);
  const shown = useRef<TeamBoardModel | undefined>(undefined);
  const views = useRef(new WeakMap<TeamBoardModel, TeamView>());
  const [view] = useState(() => ({ current: FIRST_VIEW }) as TeamPlace & { jobs: PageJobs });
  /** The board went away for a question in the chat and comes back after it. */
  const comesBack = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const heard = useRef<() => void>(() => undefined);
  const gone = useRef<() => void>(() => undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const handle = useMemo(() => {
    let busySince = Date.now();
    const boards = new TeamBoards(
      () => ({
        text: (lastWish(latest.current.messages())?.text ?? "").replace(/^\/team\s+/u, ""),
        at: busySince,
      }),
      latest.current.place,
    );
    const boardListeners = new Set<() => void>();
    view.subscribe = (listener: () => void): (() => void) => {
      boardListeners.add(listener);
      return () => {
        boardListeners.delete(listener);
      };
    };
    let drawnAt = 0;
    let dueAt = 0;
    let pendingNeedsChat = false;
    /**
     * Many events come at once. Who needs you, a failure and the end of a team are drawn within an eighth of a second, all other steps and
     * numbers together once a second. While the board is open, quiet updates redraw TeamBoardScreen locally without re-rendering ChatApp.
     */
    const redraw = (isQuiet = false): void => {
      heard.current();
      if (!isOpen || !isQuiet || boardListeners.size === 0) pendingNeedsChat = true;
      const now = Date.now();
      const at = Math.max(now + SOCIETY_TREE_THROTTLE_MS, isQuiet ? drawnAt + QUIET_DRAW_MS : 0);
      if (timer.current !== undefined) {
        if (dueAt <= at) return;
        clearTimeout(timer.current);
      }
      dueAt = at;
      timer.current = setTimeout(() => {
        timer.current = undefined;
        drawnAt = Date.now();
        const shouldBumpChat = pendingNeedsChat;
        pendingNeedsChat = false;
        for (const listener of boardListeners) listener();
        if (shouldBumpChat) bump();
      }, at - now);
    };
    /** The pages are not a part of the start of the chat: they are there before somebody can open one. */
    let isLoaded = false;
    const loadPages = (): void => {
      if (isLoaded) return;
      isLoaded = true;
      loadTeamPages();
    };
    let isOpen = false;
    /** The board that was opened while its file was still read. */
    let halfRead: TeamBoardModel | undefined;
    /** Boards that were closed while their team worked: afterwards what came out is looked at first. */
    const worked = new WeakSet<TeamBoardModel>();
    const counted = new WeakMap<
      TeamBoardModel,
      { readonly version: number; readonly jobs: readonly Job[] }
    >();
    const jobsOn = (board: TeamBoardModel): readonly Job[] => {
      let known = counted.get(board);
      if (known?.version !== board.version)
        counted.set(board, (known = { version: board.version, jobs: jobsOf(board) }));
      return known.jobs;
    };
    const boardAt = (page: JobPage): TeamBoardModel | undefined =>
      "task" in page ? undefined : boards.boards.find(({ startedAt }) => startedAt === page.board);
    const jobs: PageJobs = {
      now: () => latest.current.jobs?.current() ?? jobsNow(boards, NO_COMMANDS, Date.now()),
      earlier: () => {
        const shown = new Set(
          jobs.now().jobs.map(({ open }) => ("task" in open ? undefined : open.board)),
        );
        return boards.boards
          .filter(({ startedAt }) => !shown.has(startedAt))
          .flatMap(jobsOn)
          .reverse();
      },
      job: (page) => {
        const found = jobAt(jobs.now(), page);
        const board = found === undefined ? boardAt(page) : undefined;
        return board === undefined ? found : jobAt({ jobs: jobsOn(board) }, page);
      },
      board: boardAt,
      lane: (page) => {
        if ("task" in page || page.group === undefined) return undefined;
        const { group } = page;
        const job = [...(boardAt(page)?.jobs.all() ?? [])].find(({ id }) => id === group);
        // A saved workflow is a background task itself, also while none of its agents works; a script belongs to the message.
        const isTask =
          boards.hasTask(group) ||
          (job !== undefined &&
            (group.startsWith("bg-") || [...job.helpers].some(({ lane }) => lane === group)));
        return isTask && job?.end === undefined ? group : undefined;
      },
      get watch() {
        return latest.current.jobs?.subscribe;
      },
      renew: () => latest.current.jobs?.tick(),
      limitUsd: () => latest.current.limitUsd?.(),
      omegaAsks: () => boards.boards.some(({ omegaAsks }) => omegaAsks !== undefined),
      swarmId: (job) => {
        const { swarmIdOf } = latest.current;
        if (swarmIdOf === undefined) return undefined;
        for (const { team } of job.agents()) {
          const id = swarmIdOf(team.runId);
          if (id !== undefined) return id;
        }
        return undefined;
      },
    };
    view.jobs = jobs;
    /** The board that the open page is about: from the page of everything one gets to others. */
    const onScreen = (): TeamBoardModel | undefined => {
      const at = view.current.page?.at;
      return at === undefined || at.is === "everything"
        ? shown.current
        : (boardAt(at.of) ?? shown.current);
    };
    /** What opens when nobody has said which job is meant: the only one there is, else all of them. */
    const pageOf = (board: TeamBoardModel): PageAt | undefined => {
      // Counted now: what stands on the screen may be a second old.
      const shown = new Set([board]);
      for (const { open } of jobs.now().jobs) {
        const one = boardAt(open);
        if (one !== undefined) shown.add(one);
      }
      const own = [...shown].flatMap(jobsOn);
      return own.length > 1
        ? { is: "everything" }
        : own[0] === undefined
          ? undefined
          : pageAt(own[0].open);
    };
    /** `at`: the page that was asked for; without it the board stands where it was, as after a question in the chat. */
    const show = (board: TeamBoardModel, at?: PageAt): void => {
      // While it is closed the place that hide() kept counts, not the one it was closed at.
      if (isOpen && shown.current !== undefined) views.current.set(shown.current, view.current);
      shown.current = board;
      halfRead = boards.reading?.board === board ? board : undefined;
      const before = views.current.get(board) ?? FIRST_VIEW;
      const { reader, ...kept } = before;
      const over = board.endedAt !== undefined && worked.delete(board);
      if (at !== undefined || (before.page !== undefined && halfRead === undefined)) {
        view.current =
          at === undefined ? before : { ...FIRST_VIEW, seen: before.seen, page: pageFor(at) };
        isOpen = true;
        setOpen(true);
        bump();
        return;
      }
      // Where it opens is decided once it is whole.
      view.current =
        halfRead !== undefined
          ? FIRST_VIEW
          : openedView(
              over
                ? { ...kept, half: "team", chosen: "omega" }
                : { ...kept, ...(reader !== undefined ? { reader } : {}) },
              { board },
            );
      isOpen = true;
      setOpen(true);
      bump();
    };
    const hide = (): void => {
      const board = shown.current;
      isOpen = false;
      halfRead = undefined;
      if (board !== undefined && board.endedAt === undefined) worked.add(board);
      if (board !== undefined) {
        // Opened again by the person it follows the newest message; after a question it stands exactly as before.
        const { top, message, ...rest } = view.current;
        views.current.set(board, {
          ...(comesBack.current
            ? {
                ...rest,
                ...(top !== undefined ? { top } : {}),
                ...(message !== undefined ? { message } : {}),
              }
            : rest),
          seen: board.feed.total,
        });
      }
      setOpen(false);
    };
    /** The run did not take a key: the row at the bottom must not say that it did. */
    const refused = (notice: string): void => {
      view.current = { ...view.current, notice };
      redraw();
    };
    let isSaving = false;
    let busy = false;
    let answer: string | undefined;
    /** That a message is answered and that it stands in the chat are told apart, and either can be first. */
    let isBegunUnseen = false;
    let isSeenAhead = false;
    let stopped = false;
    let cards = "";
    let quietUntil = 0;
    /** The question whether all helpers of one team stop. */
    let stopAsked: { readonly board: TeamBoardModel; readonly at: number } | undefined;
    const stopAskedAt = (now = Date.now()): number | undefined =>
      stopAsked !== undefined &&
      stopAsked.board === boards.message &&
      now - stopAsked.at < STOP_ASKED_MS &&
      openHelpers(stopAsked.board, "of the message") > 0
        ? stopAsked.at
        : undefined;
    /** The teams that work now: that of the message first, then the newest. */
    const atWork = (): readonly TeamBoardModel[] =>
      [
        ...(boards.message === undefined ? [] : [boards.message]),
        ...[...boards.behind].reverse(),
      ].filter((board) => openHelpers(board) > 0);
    /** Stops background tasks: all of a team, or one. */
    const stopLanes = (board: TeamBoardModel, only?: TeamHelper): void => {
      // The agents of a swarm beside the chat end with the one task that holds them.
      const tasks = new Set<string>();
      for (const helper of only === undefined ? [...board.current()] : [only]) {
        const task = isBackgroundTask(helper) ? helper.memberId : helper.beside;
        if (task === undefined || helper.end !== undefined) continue;
        board.stopping(helper);
        tasks.add(task);
      }
      for (const task of tasks) latest.current.stopLane(task);
      // The agents of a saved workflow are no tasks of their own: they end with it.
      if (only !== undefined) return;
      for (const job of board.jobs.all())
        if (job.end === undefined && [...job.helpers].some(({ lane }) => lane === job.id)) {
          board.stoppingJob(job.id);
          latest.current.stopLane(job.id);
        }
    };
    /** The team that was opened while its file was read is whole now: its page takes the place of what said so. */
    const wholeNow = (): void => {
      const board = halfRead;
      if (!isOpen || board === undefined || boards.reading?.board === board) return;
      if (boards.boards.includes(board)) {
        show(board, pageOf(board));
        return;
      }
      // Nobody worked in it: the one before it.
      hide();
      openBoard();
    };
    const readOn = (): void => {
      redraw();
      wholeNow();
    };
    const openBoard = (at?: JobPage | "everything"): void => {
      loadPages();
      if (at !== undefined && at !== "everything" && "task" in at) {
        latest.current.openTask?.(at.task);
        return;
      }
      boards.restore(readOn);
      const own = at === undefined || at === "everything" ? undefined : boardAt(at);
      const board = own ?? boards.toOpen;
      if (board !== undefined) {
        jobs.renew?.();
        // While its file is read nothing is known of it yet.
        const isRead = boards.reading?.board !== board;
        show(
          board,
          own !== undefined || at === "everything"
            ? pageAt(at!)
            : isRead
              ? pageOf(board)
              : undefined,
        );
        return;
      }
      const rows = latest.current.messages();
      latest.current.say(
        // A chat on this machine keeps every team, so one that was refused now never was one.
        rows.some(
          ({ id, tool }) =>
            tool !== undefined &&
            (latest.current.place === undefined || FROM_BEFORE.test(id)) &&
            (TEAM_TOOLS.has(tool.name) || tool.name.startsWith("society:")),
        )
          ? TEAMS_NOT_KEPT
          : // Rows of a chat that was opened again say nothing about its teams.
            rows.some(({ id }) => FROM_BEFORE.test(id))
            ? NO_TEAM_KEPT
            : NO_TEAM_YET,
      );
    };
    latest.current.place?.onDeleted?.(() => {
      gone.current();
      shown.current = halfRead = undefined;
      comesBack.current = false;
      isOpen = false;
      setOpen(false);
      bump();
    });
    return {
      boards,
      typed: (word: TeamWord | undefined): void => {
        const [working] = atWork();
        if (word === "help") latest.current.say(TEAM_HELP);
        else if (word === "close")
          latest.current.say(working !== undefined ? BOARD_IS_CLOSED : NOBODY_WORKS);
        else if (word !== "stop") openBoard();
        else if (working === undefined) latest.current.say(NOBODY_WORKS);
        else {
          show(working, pageOf(working));
          // The board asks before it stops: a helper that was stopped cannot go on.
          view.current = {
            ...view.current,
            half: "team",
            chosen: "omega",
            question: { at: Date.now() },
          };
        }
      },
      holdsEsc: (at: number): boolean => {
        const board = boards.message;
        // Background tasks go on when the message is stopped, so nobody is asked about them.
        const working = board === undefined ? 0 : openHelpers(board, "of the message");
        if (working > 0 && at < quietUntil) {
          quietUntil = at + ESC_QUIET_MS;
          return true;
        }
        const asked = stopAskedAt(at);
        if (working > 0 && asked !== undefined && at - asked < STOP_READ_MS) return true;
        const asks = working > 0 && asked === undefined;
        stopAsked = asks && board !== undefined ? { board, at } : undefined;
        // The question goes by itself when nobody answers it.
        if (asks) setTimeout(bump, STOP_ASKED_MS + 50).unref?.();
        bump();
        return asks;
      },
      stopAsked: (): boolean => stopAskedAt() !== undefined,
      hasAnswered: (): boolean => busy && answer !== undefined,
      dropStop: (): void => {
        if (stopAsked === undefined) return;
        stopAsked = undefined;
        bump();
      },
      quietEsc: (): void => {
        quietUntil = Date.now() + ESC_QUIET_MS;
      },
      openBoard,
      wholeNow,
      openPage: (): JobPage | "everything" | undefined => {
        const at = isOpen ? view.current.page?.at : undefined;
        return at === undefined ? undefined : at.is === "everything" ? "everything" : at.of;
      },
      closeBoard: hide,
      part: (): number | undefined =>
        shown.current !== undefined && boards.reading?.board === shown.current
          ? boards.reading.part
          : undefined,
      elsewhere: (): number =>
        shown.current === undefined ? 0 : openElsewhere(boards.boards, shown.current),
      onEffect: (effect: TeamEffect): void => {
        const { control, copy, stopAll } = latest.current;
        switch (effect.kind) {
          case "close":
            hide();
            return;
          case "question":
            latest.current.openQuestion?.(effect.card);
            comesBack.current = true;
            hide();
            return;
          case "page":
            bump();
            return;
          case "task":
            hide();
            latest.current.openTask?.(effect.id);
            return;
          case "again":
            hide();
            return;
          case "stop job": {
            for (const helper of effect.agents)
              if (helper.end === undefined)
                boards.boards.find((board) => board.helper(helper.id) === helper)?.stopping(helper);
            for (const lane of effect.lanes) {
              for (const board of boards.boards)
                if ([...board.jobs.all()].some(({ id }) => id === lane)) board.stoppingJob(lane);
              latest.current.stopLane(lane);
            }
            redraw();
            return;
          }
          case "stop all": {
            const board = onScreen();
            if (board === undefined) return;
            stopLanes(board);
            if (board === boards.message && openHelpers(board, "of the message") > 0) stopAll();
            return;
          }
          case "copy":
            copy(effect.text);
            return;
          case "save talk":
            if (isSaving) return;
            isSaving = true;
            void saveTalk(latest.current.folder ?? process.cwd(), effect.text)
              .catch(() => "The messages were not saved.")
              .then((said) => {
                isSaving = false;
                // Whoever has left the pages meanwhile reads it in the chat.
                if (isOpen) refused(said);
                else latest.current.say(said);
              });
            return;
          case "shorten talk": {
            const feed = onScreen()?.feed;
            if (feed === undefined) return;
            const before = feed.shortened;
            feed.shortenAll();
            const count = feed.shortened - before;
            refused(
              count === 0
                ? "They are short already"
                : `${countOf(count, "message")} shortened to the first line`,
            );
            return;
          }
          case "hold":
          case "release":
            if (control?.[effect.kind]() === false) refused("The team could not be held.");
            return;
          case "other team": {
            const at = shown.current === undefined ? 0 : boards.boards.indexOf(shown.current);
            const next = boards.boards[(at - 1 + boards.boards.length) % boards.boards.length];
            if (next !== undefined) show(next);
            return;
          }
          default: {
            if (effect.kind === "stop" && isBackgroundTask(effect.helper)) {
              const board = onScreen();
              if (board !== undefined) stopLanes(board, effect.helper);
              return;
            }
            const { taskId } = effect.helper;
            if (control === undefined || taskId === undefined) return;
            if (effect.kind === "write") {
              const restoreOnMiss = (): Partial<TeamView> =>
                effect.helper.end === undefined && view.current.input === undefined
                  ? { input: { mode: "write", text: effect.text, to: effect.helper.id } }
                  : {};
              void Promise.resolve(control.steer(taskId, effect.text)).then(
                (outcome) => {
                  const delivered =
                    typeof outcome === "object" &&
                    outcome !== null &&
                    ownField(outcome as { readonly status?: unknown }, "status") === "delivered";
                  if (delivered) boards.said(effect.helper, effect.text);
                  view.current = {
                    ...view.current,
                    ...(delivered ? {} : restoreOnMiss()),
                    notice: delivered
                      ? `${effect.helper.name} has read this`
                      : `Your words did not reach ${effect.helper.name}.`,
                  };
                  redraw();
                },
                () => {
                  view.current = {
                    ...view.current,
                    ...restoreOnMiss(),
                    notice: `Your words did not reach ${effect.helper.name}.`,
                  };
                  redraw();
                },
              );
            } else if (control[effect.kind](taskId) === false)
              refused(`${effect.helper.name} has no task any more.`);
          }
        }
      },
      onEvent: (event: SocietyBoardEvent): void => {
        loadPages();
        boards.event(event);
        const isEnd = event.kind === "agent.task.completed";
        const isLoud =
          isEnd && (ownField(event.metadata ?? {}, "ok") === false || atWork().length === 0);
        redraw(!isLoud);
      },
      onWatch: (event: TeamWatchEvent): void => {
        loadPages();
        boards.watch(event);
        const isLoudWatch =
          event.kind === "lane-end" && (isOpen || event.how !== "done" || atWork().length === 0);
        redraw(!isLoudWatch);
      },
      onTree: (tree: SocietyTree | undefined): void => {
        boards.tree(tree);
        redraw(true);
      },
      onMessage: (message: TuiMessage): void => {
        if (message.role === "assistant" && message.id.startsWith("a-final-")) {
          answer = message.text;
          // The rows of the team go in the same picture in which the answer comes.
          bump();
        }
        if (message.id.startsWith("interrupt-")) stopped = true;
      },
      /** A new message of the person stands in the chat. */
      sent: (): void => {
        boards.sent(isBegunUnseen);
        isSeenAhead = !busy;
        isBegunUnseen = false;
      },
      /** Another chat was opened: drop the old view and boards so nothing leaks across sessions. */
      resetForChat: (): void => {
        shown.current = undefined;
        halfRead = undefined;
        comesBack.current = false;
        stopAsked = undefined;
        view.current = FIRST_VIEW;
        if (isOpen) {
          isOpen = false;
          setOpen(false);
        }
        boards.forget();
      },
      onStatus: (status: Partial<TuiStatus>): void => {
        if (typeof status.busy !== "boolean" || status.busy === busy) return;
        busy = status.busy;
        isBegunUnseen = busy && !isSeenAhead;
        isSeenAhead = false;
        stopAsked = undefined;
        if (busy) {
          answer = undefined;
          stopped = false;
          busySince = Date.now();
          boards.messageBegan();
          return;
        }
        boards.messageEnded(
          stopped ? "stopped by you" : answer === undefined ? "failed" : "ended",
          answer,
        );
        redraw();
      },
      onAnswer: (id: string, decision: string): void => {
        boards.answered(id, ANSWER_WORDS.get(decision) ?? decision);
      },
      onCards: (open: readonly TeamCard[]): void => {
        const now = open.map((card) => card.id).join("\n");
        if (now === cards) return;
        cards = now;
        boards.asking(open);
        if (open.length === 0 && comesBack.current) {
          comesBack.current = false;
          if (shown.current !== undefined) show(shown.current);
        }
        redraw();
      },
    };
  }, []);
  useEffect(() => () => handle.boards.leaving(), [handle]);
  // Another chat was opened: it has its own teams. While a team works its chat cannot change.
  const chat = seams.chat();
  const lastChat = useRef(chat);
  const chatSwitched = lastChat.current !== chat && handle.boards.message === undefined;
  if (chatSwitched) {
    lastChat.current = chat;
    handle.resetForChat();
  }

  // The row about the last team stands until the next message is sent.
  const wish = lastWish(seams.messages())?.id;
  const lastSent = useRef(wish);
  if (lastSent.current !== wish) {
    lastSent.current = wish;
    // The messages of a chat that is opened again were not sent now: its last team stands until one is.
    // On a chat switch, lastSent syncs without calling sent(); in the same chat, /clear (wish === undefined) clears the old team.
    if (!chatSwitched && (wish === undefined || !FROM_BEFORE.test(wish))) handle.sent();
  }
  // A team can be read whole on the way of somebody else, too.
  useEffect(() => handle.wholeNow());
  const { boards } = handle;
  const board = boards.ofNewest?.exists === true ? boards.ofNewest : undefined;
  const { version } = board ?? {};
  const asked = handle.stopAsked();
  const { wait } = seams;
  // A new one only when it says something new: whoever is given it draws again.
  const inRun = useMemo(
    () =>
      board === undefined
        ? undefined
        : teamInRun(
            board,
            () => ({
              said: boards.sentence(board, Date.now()),
              others: openElsewhere(boards.boards, board),
              wait,
            }),
            asked,
          ),
    [boards, board, version, asked, wait],
  );
  return {
    ...handle,
    heard,
    gone,
    open,
    board: open ? shown.current : boards.inRow,
    ownsKey: board !== undefined,
    inRun,
    view,
  };
}

/** A person who presses Esc many times to get out of a board, a reader or a question stops nothing in the chat with it. */
export function useQuietEsc(team: TeamBoardHandle, covered: boolean): void {
  const was = useRef(covered);
  if (was.current && !covered) team.quietEsc();
  was.current = covered;
}

/** The person's newest message; a command is none. */
function lastWish(messages: readonly TuiMessage[]): TuiMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (
      message.role === "user" &&
      (!message.text.startsWith("/") || message.text.startsWith("/team "))
    )
      return message;
  }
  return undefined;
}

/**
 * Tells the board that a card waits. While the board is open no card opens by itself; only when the person has set a
 * time after which an unanswered card is a no does it take over at once, because that time is counted on the card.
 */
export function useTeamCards(
  team: TeamBoardHandle,
  approvals: readonly TuiApprovalRequest[],
  hasSetTime: boolean,
): void {
  useEffect(() => {
    team.onCards(
      approvals.map((card) => ({
        id: card.id,
        what: cardWords(card.command),
        ...(card.askedBy !== undefined ? { by: card.askedBy } : {}),
      })),
    );
    if (approvals.length > 0 && team.open && hasSetTime) team.onEffect({ kind: "question" });
  }, [approvals, team.open, hasSetTime]);
}

/**
 * Whether `card` comes up where the board, or the search in the chat, was a moment ago. It waited behind it, or came within a
 * second after it: the keys on their way were meant for that, so the card must not take them for an answer.
 */
export function useCardAfterBoard(isCovered: boolean, card: string | undefined): boolean {
  const left = useRef<{ open: boolean; at: number; card: string | undefined }>({
    open: false,
    at: Number.NEGATIVE_INFINITY,
    card: undefined,
  });
  if (isCovered) {
    left.current = { open: true, at: 0, card };
    return false;
  }
  if (left.current.open) left.current = { open: false, at: Date.now(), card };
  else if (card !== undefined && Date.now() - left.current.at < ESC_QUIET_MS)
    left.current.card ??= card;
  return card !== undefined && left.current.card === card;
}

/** `Web fetch (web_fetch) url="https://example.com/x"` → `https://example.com/x`: what it is about. */
function cardWords(command: string): string {
  return (
    /^[^"]*\((?:web_fetch|web_scrape|fetch_url)\) url="([^"]+)"$/u.exec(command)?.[1] ?? command
  );
}

const ANSWER_WORDS: ReadonlyMap<string, string> = new Map([
  ["once", "yes, once"],
  ["session", "yes, for this chat"],
  ["always", "yes, always"],
  ["deny", "no"],
]);

/** Who asks on a card, for somebody who has never heard of this helper; undefined for a question of Omega itself. */
export function whoAsks(team: TeamBoardHandle, card: TuiApprovalRequest): string | undefined {
  for (const board of team.boards.boards) {
    if (board.endedAt !== undefined) continue;
    const helper = [...board.helpers.values()].find(
      (one) =>
        one.needs?.id === card.id ||
        (card.askedBy?.lane !== undefined && one.memberId === card.askedBy.lane),
    );
    if (helper === undefined) continue;
    const all = board.counts().all;
    return all > 1 ? `${helper.name}, one of your ${all} agents` : `${helper.name}, your agent`;
  }
  return undefined;
}
