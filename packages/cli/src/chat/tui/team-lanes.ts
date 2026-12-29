/**
 * What the team board hears of the background tasks of a chat: that one begins, and how it ended. Their steps, questions
 * and tokens come from their own runs (`society/member-watch.ts`). Watching only: nothing here starts or stops a task.
 */
import { SWARM_TASK } from "../swarm-results.js";
import {
  type LaneGroup,
  PLAN_JOB,
  PLAN_RUN,
  type TeamWatch,
  type TeamWatchEvent,
  type WatchedHelper,
} from "../../society/member-watch.js";
import type { ChatBackgroundTask } from "../background-tasks.js";
import type { ChatTaskPlan } from "../task-tree-tool.js";
import { tellPlanJob } from "../workflow-job.js";
import { theThingIn } from "./team-names.js";

type Lane = Pick<
  ChatBackgroundTask,
  | "id"
  | "target"
  | "task"
  | "status"
  | "startedAt"
  | "result"
  | "error"
  | "origin"
  | "scriptLane"
  | "workflowRun"
>;

/** The script or the plan that has started a task; a task that stands for itself has none. */
function groupOf({
  origin,
  scriptLane,
}: Pick<Lane, "origin" | "scriptLane">): LaneGroup | undefined {
  // Which script it is, its tasks do not know: only that they are of one.
  if (scriptLane !== undefined) return { id: scriptLane.runId, kind: "workflow" };
  if (origin === undefined) return undefined;
  const { rootTask } = origin;
  return { id: PLAN_JOB, kind: "plan", ...(rootTask !== undefined ? { name: rootTask } : {}) };
}

/** Omega's own words around the job of a planned task (`Root task: ... Node look-1: ... Success criteria: ...`) are left out. */
function jobOf({ task, origin }: Pick<Lane, "task" | "origin">): string {
  if (origin === undefined) return task;
  const planned = /\nNode [^\n]*\n\n([\s\S]*?)(?:\n\n(?:Success criteria|Expected evidence):|$)/u
    .exec(task)?.[1]
    ?.trim();
  return planned === undefined || planned === "" ? origin.node.title : planned;
}

/** How many tasks of a plan somebody gets; what Omega does itself on the way is nobody's. */
export function tellPlan(tell: TeamWatch, plan: ChatTaskPlan): void {
  if (plan.mode !== "tree") return;
  const tasks = plan.nodes.filter(({ lane }) => lane !== "direct").length;
  tell({ kind: "tasks", at: Date.now(), runId: PLAN_RUN, tasks });
  tellPlanJob(tell, plan);
}

/** Whose run it is, for everything that happens in the run of a background task. */
export function laneHelper(task: Pick<Lane, "id" | "task" | "origin">): WatchedHelper {
  return { memberId: task.id, lane: task.id, task: jobOf(task) };
}

/** The step of the plan that it does, or what the script calls it. */
function stepOf({ scriptLane, origin }: Pick<Lane, "scriptLane" | "origin">) {
  if (scriptLane !== undefined)
    return scriptLane.label === undefined ? {} : { name: scriptLane.label };
  if (origin === undefined) return {};
  const { id, title } = origin.node;
  const thing = theThingIn(title);
  return { node: id, name: ONLY_POINTS.test(thing) ? title : thing };
}
/** `Check it` is not called `it`. */
const ONLY_POINTS = /^(?:it|them|this|that|these|those|all|everything)$/iu;

/** A team is put together, or a step that no background task does begins. */
const beginsWork = (event: TeamWatchEvent): boolean =>
  event.kind === "forming" ||
  (event.kind === "job" && event.steps.some(({ is }) => is === "working"));

export class LaneReports {
  private readonly open = new Set<string>();

  /** `tasks` are all background tasks of the chat as they are now. */
  constructor(
    private readonly tell: TeamWatch,
    private readonly tasks: () => readonly Lane[],
  ) {}

  /**
   * `event` as the board hears it. A task that has ended is saved before its own end is told, and what waited for it can begin
   * meanwhile: so its end is told first, and no step of a plan stands as working beside the one that waited for it.
   */
  readonly inOrder: TeamWatch = (event) => {
    if (beginsWork(event)) this.ended(({ status }) => status === "done" || status === "failed");
    this.say(event);
  };

  began(task: Lane, by: "you" | "omega"): void {
    // A saved workflow is a job with steps and no agent: its own run tells it (workflow-job.ts).
    if (task.workflowRun !== undefined) return;
    // What holds a swarm beside the chat is no agent: its agents stand there themselves.
    if (task.target === SWARM_TASK) return;
    this.ended(({ status }) => status === "done" || status === "failed");
    this.open.add(task.id);
    const at = Date.parse(task.startedAt);
    const group = groupOf(task);
    this.say({
      kind: "lane",
      at: Number.isFinite(at) ? at : Date.now(),
      id: task.id,
      role: task.target,
      task: jobOf(task),
      by,
      ...(group !== undefined ? { group } : {}),
      ...stepOf(task),
    });
  }

  /** Something has ended: whoever was told as begun and does not run any more has ended too, also when it has no event of its own. */
  settled(): void {
    this.ended(({ status }) => status !== "running");
  }

  private ended(isOver: (task: Lane) => boolean): void {
    if (this.open.size === 0) return;
    for (const task of this.tasks()) {
      if (!isOver(task) || !this.open.delete(task.id)) continue;
      const how =
        task.status === "done" || task.status === "failed"
          ? task.status
          : /shutdown/u.test(task.error ?? "")
            ? "closed"
            : "stopped";
      this.say({
        kind: "lane-end",
        at: Date.now(),
        id: task.id,
        how,
        text: (how === "done" ? task.result : task.error) ?? "",
      });
    }
  }

  private say(event: TeamWatchEvent): void {
    try {
      this.tell(event);
    } catch {
      /* the screen misses it, the task goes on */
    }
  }
}
