/** The pages of the made-up scenes and of recorded runs, as text, for the tests. */
import {
  jobAt,
  jobsNow,
  jobsOf,
  MADE_UP_AT,
  madeUpJobs,
  type Job,
  type JobsNow,
  type MadeUpScene,
} from "./agent-groups.js";
import { drawJobPage, type PageJobs, type PageScreen } from "./job-page.js";
import { pageFor, type JobView, type PageAt } from "./job-view.js";
import { TeamBoards } from "./team-boards.js";
import type { Row } from "./team-cells.js";
import { FIRST_VIEW } from "./team-draw.js";

/** The window, and the rows of the page in it: the message box, the rows of the agents and the two bottom rows stand below. */
export const SIZES = { small: [80, 24, 15], middle: [120, 34, 22], large: [200, 50, 37] } as const;
export type Size = keyof typeof SIZES;

export const textOf = (row: Row): string =>
  row
    .map(({ text }) => text)
    .join("")
    .trimEnd();

/** Jobs without a team behind them. */
export function pagesOf(now: JobsNow, earlier: readonly Job[] = []): PageJobs {
  return {
    now: () => now,
    earlier: () => earlier,
    job: (page) => jobAt(now, page),
    board: () => undefined,
    lane: () => undefined,
    omegaAsks: () => false,
  };
}

export function screenOf(
  jobs: PageJobs,
  page: JobView,
  size: Size = "middle",
  more: Partial<PageScreen> = {},
): PageScreen {
  const [columns, rows, height] = SIZES[size];
  return {
    view: { ...FIRST_VIEW, page },
    jobs,
    columns,
    rows,
    height,
    now: MADE_UP_AT,
    model: "Opus 5.6",
    controls: false,
    takesWords: true,
    ...more,
  };
}

/** The page of the job called `name`. */
export function madeUpPage(
  scene: MadeUpScene,
  name: string,
  size: Size = "middle",
  more: Partial<PageScreen> = {},
): PageScreen {
  const now = madeUpJobs(scene);
  const job = now.jobs.find((one) => one.name === name)!;
  return screenOf(pagesOf(now), pageFor({ is: "job", of: job.open } as PageAt), size, more);
}

export const linesOf = (screen: PageScreen): readonly string[] =>
  drawJobPage(screen).rows.map(textOf);

/** The jobs of teams that really came to be on a board. */
export function pagesOnBoards(boards: TeamBoards): PageJobs {
  const board = (page: Parameters<PageJobs["board"]>[0]) =>
    "task" in page ? undefined : boards.boards.find(({ startedAt }) => startedAt === page.board);
  return {
    now: () => jobsNow(boards, [], 0),
    earlier: () => [],
    job: (page) => {
      const own = board(page);
      return own === undefined ? undefined : jobAt({ jobs: jobsOf(own) }, page);
    },
    board,
    lane: () => undefined,
    omegaAsks: () => boards.boards.some(({ omegaAsks }) => omegaAsks !== undefined),
  };
}

const RUN = { protocol: "omega-society-tree-event/v0", runId: "r", nodeId: "root" } as const;

interface TeamPart {
  readonly name: string;
  readonly task: string;
  /** Without it the part still works. */
  readonly end?: { readonly ok: boolean; readonly says: string };
  /** The files it has read, each with what stood in it; the last one is read now when nothing is given. */
  readonly read?: readonly (readonly [file: string, output?: string])[];
}

/** A team of one message, as the engine tells it. */
export function teamOf(parts: readonly TeamPart[], at = Date.UTC(2026, 11, 27, 12)): TeamBoards {
  const boards = new TeamBoards(() => ({ text: "look at the shop", at }));
  boards.messageBegan();
  let sequence = 0;
  const event = (kind: string, name: string, more: object): void =>
    boards.event({
      ...RUN,
      sequence: sequence++,
      timestamp: new Date(at + sequence).toISOString(),
      kind,
      metadata: { memberId: name, subtaskId: name, taskId: `task-${name}`, ...more },
    } as Parameters<TeamBoards["event"]>[0]);
  for (const { name, task } of parts) event("agent.task.delegated", name, { objective: task });
  for (const { name, task, read = [] } of parts)
    read.forEach(([file, output], index) => {
      const step = {
        of: { teamId: "root", memberId: name, partId: name, task },
        id: `${name}-${index}`,
        words: { doing: "reading", did: "read", subject: file },
      };
      boards.watch({ kind: "step", at: at + 1_000 * index + 100, ...step });
      if (output !== undefined)
        boards.watch({ kind: "step-end", at: at + 1_000 * index + 900, ok: true, output, ...step });
    });
  for (const { name, end } of parts)
    if (end !== undefined) event("agent.task.completed", name, { ok: end.ok, summary: end.says });
  return boards;
}
