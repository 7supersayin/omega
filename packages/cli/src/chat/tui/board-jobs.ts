/**
 * The workflows, plans and scripts of one team board: their steps by name, and who does them (pure). A step that an agent does
 * stands as its agent stands; of any other step, and of one that is over, stands what was told. Nothing is counted here:
 * `agent-groups.ts` counts, from the same agents that stand on the board.
 */
import {
  type JobStepIs,
  PLAN_JOB,
  type TeamWatchEvent,
  type ToldStep,
} from "../../society/member-watch.js";
import { teamRow } from "./error-safety.js";
import type { TeamParty } from "./team-feed.js";
import { isReservedName } from "./team-names.js";
import type { TeamHelper } from "./team-rows.js";

type JobEvent = Extract<TeamWatchEvent, { readonly kind: "job" }>;

/** What a step asks you: its words, and the command that answers it. */
export interface StepQuestion {
  readonly text: string;
  readonly command: string;
  /** Since when it waits for you. */
  readonly at: number;
}

export interface BoardStep {
  readonly id: string;
  readonly name: string;
  /** An agent does it. */
  readonly byAgent: boolean;
  is: JobStepIs;
  since?: number;
  endedAt?: number;
  /** What came out of it, or why it failed. */
  found?: string;
  asks?: StepQuestion;
  /** The agents of the background that do it. */
  readonly helpers: TeamHelper[];
  /** Its teams by their announcement: true while one is put together or works. */
  readonly teams: Map<string, boolean>;
}

export interface BoardJob {
  /** The background task, the plan or the script. */
  readonly id: string;
  readonly what: "workflow" | "plan";
  readonly name: string;
  about: string;
  readonly startedAt: number;
  /** False while only its agents are known: then it is over when they are. */
  isTold: boolean;
  readonly steps: Map<string, BoardStep>;
  /** All its agents of the background, also those of no step. */
  readonly helpers: Set<TeamHelper>;
  /** 1 for the first try. */
  tryNumber: number;
  /** The person asked to stop it, and it has not ended yet. */
  isStopping?: boolean;
  end?: { readonly at: number; readonly how: "done" | "failed" | "stopped"; readonly text: string };
}

/** Steps of one job: a workflow of more stands whole in its file. */
const STEPS_KEPT = 200;
const NAME_CHARS = 120;
const FOUND_CHARS = 200;
const QUESTION_CHARS = 400;

const isOver = (is: JobStepIs): boolean => is === "done" || is === "failed" || is === "stopped";
const goesOn = ({ end }: TeamHelper): boolean => end === undefined;

/** A name is foreign text: one that reads like a state, or like Omega itself, is none. */
function nameOf(wanted: string | undefined, otherwise: readonly string[]): string {
  for (const one of [wanted ?? "", ...otherwise]) {
    const name = teamRow(one, NAME_CHARS);
    if (name !== "" && !isReservedName(name)) return name;
  }
  return "";
}

export class BoardJobs {
  private readonly jobs = new Map<string, BoardJob>();

  /** `called` makes the name of a job: no two on one board have the same, and none reads like a state. */
  constructor(private readonly called: (what: BoardJob["what"], name: string) => string) {}

  get size(): number {
    return this.jobs.size;
  }

  all(): Iterable<BoardJob> {
    return this.jobs.values();
  }

  get(id: string): BoardJob | undefined {
    return this.jobs.get(id);
  }

  /** A workflow or a script that has not ended: the board goes on with it, also while no agent works. A plan ends with its message. */
  get goOn(): boolean {
    for (const job of this.jobs.values())
      if (job.end === undefined && job.what === "workflow" && job.isTold) return true;
    return false;
  }

  /** Whether the background task `id` is a workflow of which nobody works now: no row of an agent speaks of it then. */
  isAlone(id: string): boolean {
    const job = this.jobs.get(id);
    return job !== undefined && ![...job.helpers].some(goesOn);
  }

  /** The plan of the message, when it has the step `node`. */
  private planWith(node: string | undefined): BoardJob | undefined {
    const plan = this.jobs.get(PLAN_JOB);
    return node !== undefined && plan?.steps.has(node) === true ? plan : undefined;
  }

  tell(event: JobEvent): void {
    const { at, id, what, name, about, stage, steps, end } = event;
    const known = this.jobs.get(id);
    if (known === undefined && what === undefined) return;
    const job = known ?? this.begin(id, what!, this.called(what!, name ?? ""), at);
    if (what !== undefined) {
      job.isTold = true;
      if (known?.end !== undefined) {
        // It begins again: what the first try had done is done again too.
        job.tryNumber += 1;
        delete job.end;
        delete job.isStopping;
      }
      // A new plan of the same message takes the place of the one before.
      job.steps.clear();
      job.about = teamRow(about ?? "", FOUND_CHARS);
    }
    if (stage !== undefined) job.about = teamRow(stage, FOUND_CHARS);
    for (const step of steps) this.step(job, step, at);
    if (end !== undefined && job.end === undefined) this.finish(job, at, end.how, end.text);
  }

  private begin(id: string, what: BoardJob["what"], name: string, at: number): BoardJob {
    const job: BoardJob = {
      id,
      what,
      name,
      about: "",
      startedAt: at,
      isTold: false,
      steps: new Map(),
      helpers: new Set(),
      tryNumber: 1,
    };
    this.jobs.set(id, job);
    return job;
  }

  private step(job: BoardJob, told: ToldStep, at: number): void {
    const { id, name, is, found, asks, byAgent } = told;
    let step = job.steps.get(id);
    if (step === undefined) {
      if (name === undefined || job.steps.size >= STEPS_KEPT) return;
      const number = job.steps.size + 1;
      step = {
        id,
        name: nameOf(name, [id, `Step ${number}`]),
        byAgent: byAgent === true,
        is: "waiting",
        helpers: [],
        teams: new Map(),
      };
      job.steps.set(id, step);
    }
    // What was told of a step is over when it runs again.
    if (is === "working" && isOver(step.is)) {
      delete step.endedAt;
      delete step.found;
      delete step.since;
    }
    step.is = is;
    if (found !== undefined) step.found = teamRow(found, FOUND_CHARS);
    if (is === "working" || is === "needs you") step.since ??= at;
    if (isOver(is)) step.endedAt ??= at;
    if (asks === undefined) delete step.asks;
    else {
      const text = teamRow(asks.text, QUESTION_CHARS);
      step.asks = { text, command: teamRow(asks.command, QUESTION_CHARS), at: step.asks?.at ?? at };
    }
  }

  /** An agent of the background begins: whose it is, and which step it does. */
  joins(helper: TeamHelper, event: Extract<TeamWatchEvent, { readonly kind: "lane" }>): void {
    const { group, node, at } = event;
    let job = this.jobs.get(group?.id ?? "") ?? this.planWith(node);
    // A script can start its first agent before it is told itself.
    if (job === undefined && group?.kind === "workflow") {
      job = this.begin(group.id, "workflow", helper.team.name, at);
    }
    if (job === undefined) return;
    job.helpers.add(helper);
    const step = node === undefined ? undefined : job.steps.get(node);
    if (step !== undefined && !step.helpers.includes(helper)) step.helpers.push(helper);
    if (step !== undefined && job.what === "plan" && isOver(step.is))
      this.step(job, { id: step.id, is: "working" }, at);
  }

  /** A team is put together for the step `node` of the plan. */
  teamBegins(way: string | undefined, node: string | undefined, at: number): void {
    const plan = this.planWith(node);
    const step = plan?.steps.get(node!);
    if (plan === undefined || step === undefined || way === undefined) return;
    this.step(plan, { id: step.id, is: "working" }, at);
    step.teams.set(way, true);
  }

  /** The work on that team is over: from here on its agents say how it went, until the step is told. */
  teamOver(way: string): void {
    const step = this.jobs.get(PLAN_JOB)?.steps.get(this.stepOfTeam(way) ?? "");
    step?.teams.set(way, false);
  }

  /** The step of the plan that the team announced as `way` works on, by its id. */
  stepOfTeam(way: string | undefined): string | undefined {
    if (way !== undefined)
      for (const step of this.jobs.get(PLAN_JOB)?.steps.values() ?? [])
        if (step.teams.has(way)) return step.id;
    return undefined;
  }

  /** The person has asked to stop it: until its end it is being stopped. */
  stopping(id: string): void {
    const job = this.jobs.get(id);
    if (job !== undefined && job.end === undefined) job.isStopping = true;
  }

  /** The message is over. A plan of which nobody has begun anything was laid aside; the others end with it. */
  messageEnded(at: number, how: "ended" | "stopped by you" | "failed" | "closed"): void {
    for (const job of [...this.jobs.values()]) {
      if (job.what !== "plan" || job.end !== undefined) continue;
      if ([...job.steps.values()].every((step) => stepNow(step) === "waiting"))
        this.jobs.delete(job.id);
      else
        this.finish(
          job,
          at,
          how === "ended" ? "done" : how === "failed" ? "failed" : "stopped",
          "",
        );
    }
  }

  /** Omega was closed: nothing goes on. */
  close(at: number): void {
    for (const job of this.jobs.values())
      if (job.end === undefined && job.isTold) this.finish(job, at, "stopped", "Omega was closed");
  }

  private finish(
    job: BoardJob,
    at: number,
    how: NonNullable<BoardJob["end"]>["how"],
    text: string,
  ): void {
    job.end = { at, how, text: teamRow(text, FOUND_CHARS) };
    delete job.isStopping;
    for (const step of job.steps.values()) {
      if (isOver(step.is)) continue;
      delete step.asks;
      // Its agent says how it ended, or goes on.
      if (step.helpers.length + step.teams.size > 0 && job.what === "plan") continue;
      const wasBegun = step.is !== "waiting";
      if (!wasBegun) {
        // Of a workflow that went well this step was on a way that was not taken. Of a plan Omega answered without it.
        const isLeftOut = how === "done" && job.what === "workflow";
        step.is = isLeftOut ? "done" : "stopped";
        step.found = isLeftOut
          ? "Not needed this time"
          : how === "done"
            ? "Omega answered without this step"
            : "It was not begun";
      } else {
        step.is = how;
        if (how !== "done") step.found ??= job.end.text;
      }
      step.endedAt = at;
    }
  }
}

/** How a step stands: as its agents do, as long as nobody told that it is over. `teams`: the agents of its teams. */
export function stepNow(step: BoardStep, teams: readonly TeamHelper[] = []): JobStepIs {
  if (isOver(step.is) || step.is === "needs you") return step.is;
  const agents = [...step.helpers, ...teams];
  const open = agents.filter(goesOn);
  if (open.some(({ needs }) => needs !== undefined)) return "needs you";
  if (open.some(({ queued }) => queued !== true) || [...step.teams.values()].includes(true))
    return "working";
  if (open.length > 0) return "waiting";
  if (agents.length === 0) return step.is;
  if (agents.some(({ end }) => end === "done" || end === "unconfirmed")) return "done";
  return agents.some(({ end }) => end === "failed" || end === "could not") ? "failed" : "stopped";
}

/** The agent that a step is opened with: the one at work, else the last one. */
export function agentOfStep(agents: readonly TeamHelper[]): TeamParty | undefined {
  return (agents.find(goesOn) ?? agents.at(-1))?.id;
}
