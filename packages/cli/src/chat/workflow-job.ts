/**
 * What the screen hears of work that has steps: a saved workflow, a plan of Omega, a script that starts agents. All steps are
 * told by name when the work begins, and later only those that changed. Telling only: nothing here starts, stops or answers
 * anything, and a screen that cannot hear changes nothing about the work.
 */
import { enterHelper, memberStepHooks, PLAN_JOB } from "../society/member-watch.js";
import type {
  JobStepIs,
  MemberStepHooks,
  TeamWatch,
  TeamWatchEvent,
  ToldStep,
  WatchedHelper,
} from "../society/member-watch.js";
import type { AgentWorkflowStreamEvent, WorkflowStepHooks } from "@omega/core";
import { ownField, regExpTest } from "../own-fields.js";
import type { ChatBackgroundTask } from "./background-tasks.js";
import type {
  ChatBackgroundWorkflowRunRef,
  ChatWorkflowLaneStep,
} from "./background-workflow-ref.js";
import type { OrchestrationRunRegistry } from "./orchestration-script-registry.js";
import type { ChatTaskPlan, ChatTaskPlanNode } from "./task-tree-tool.js";
import { workflowLaneApprovalCommand } from "./workflow-lane-approval-label.js";

type JobEvent = Extract<TeamWatchEvent, { readonly kind: "job" }>;
type AgentStep = Parameters<NonNullable<WorkflowStepHooks["agentRunOptions"]>>[0];

/** The screen misses it, the work goes on. */
function told(watch: TeamWatch | undefined, event: () => TeamWatchEvent): void {
  try {
    watch?.(event());
  } catch {
    /* nobody hears it */
  }
}

/** `4 steps`, and that each waits for the one before, when it does. `after`: the steps that each of them waits for. */
export function stepsInWords(
  after: readonly (readonly string[])[],
  ids: readonly string[],
): string {
  const count = `${ids.length} ${ids.length === 1 ? "step" : "steps"}`;
  const isLine =
    ids.length > 1 &&
    after.every((one, at) =>
      at === 0 ? one.length === 0 : one.length === 1 && one[0] === ids[at - 1],
    );
  return isLine ? `${count}, one after the other` : count;
}

// ---- A saved workflow

/** `/release-check` → `release check`: the words the person typed. */
export const workflowName = (command: string): string =>
  command
    .replace(/^\//u, "")
    .replace(/[-_\s]+/gu, " ")
    .trim();

/** What a workflow takes in and hands on is no step of it, unless somebody gave it a name. */
const isStep = ({ kind, label }: Pick<ChatWorkflowLaneStep, "kind" | "label">): boolean =>
  kind !== "input" && (kind !== "output" || label !== undefined);

const STEP_IS: Readonly<Record<ChatWorkflowLaneStep["state"], JobStepIs>> = {
  pending: "waiting",
  running: "working",
  retrying: "working",
  waiting: "waiting",
  done: "done",
  skipped: "done",
  failed: "failed",
};
export const NOT_NEEDED = "Not needed this time";
/** An agent that ends well and says nothing is no failure here: the step has what it needs. */
const NO_WORDS = "It is done";
const NEEDS_YES = "Needs your yes before it goes on";

/** What came out of a step, or what the person answered. */
function foundIn(output: unknown): string | undefined {
  if (typeof output === "string") return output;
  if (output === null || typeof output !== "object" || Array.isArray(output)) return undefined;
  const approved = ownField(output, "approved");
  if (typeof approved === "boolean") {
    const reason = ownField(output, "reason");
    return approved
      ? "You said yes"
      : `You said no${typeof reason === "string" && reason.trim() !== "" ? `: ${reason.trim()}` : ""}`;
  }
  const content = ownField(output, "content");
  return typeof content === "string" ? content : undefined;
}

interface StepAgent {
  readonly id: string;
  readonly name: string;
  readonly node: string | undefined;
  readonly task: string;
}

/** Tells the steps of one run of a saved workflow, and the agents that do them. */
export class WorkflowReports {
  private readonly was = new Map<string, string>();
  private readonly found = new Map<string, string>();
  /** The agents at work, by the run and the step they do; a step can have several. */
  private readonly open = new Map<string, StepAgent[]>();
  /** An agent whose step is tried again keeps its row. */
  private readonly again = new Map<string, StepAgent>();
  private readonly used = new Map<string, number>();
  private ref: ChatBackgroundWorkflowRunRef;

  constructor(
    private readonly watch: TeamWatch,
    private readonly task: Pick<ChatBackgroundTask, "id" | "startedAt">,
    ref: ChatBackgroundWorkflowRunRef,
    /** Aborted when somebody stops it: what fails from then on was stopped. */
    private readonly stop: AbortSignal,
  ) {
    this.ref = ref;
  }

  private get name(): string {
    return workflowName(this.ref.command);
  }

  private tell(more: Partial<JobEvent>, steps: readonly ToldStep[]): void {
    told(this.watch, () => ({ kind: "job", at: Date.now(), id: this.task.id, steps, ...more }));
  }

  /** `after`: for each step those that it waits for. */
  began(after: ReadonlyMap<string, readonly string[]> = new Map()): void {
    const steps = (this.ref.progress?.steps ?? []).filter(isStep);
    const ids = steps.map(({ nodeId }) => nodeId);
    const began = Date.parse(this.task.startedAt);
    for (const step of steps) this.was.set(step.nodeId, "waiting\n");
    this.tell(
      {
        ...(Number.isFinite(began) ? { at: began } : {}),
        what: "workflow",
        name: this.name,
        about: stepsInWords(
          ids.map((id) => (after.get(id) ?? []).filter((one) => ids.includes(one))),
          ids,
        ),
      },
      steps.map(({ nodeId, label, kind }) => ({
        id: nodeId,
        name: label ?? nodeId,
        is: "waiting",
        ...(kind === "agent" ? { byAgent: true } : {}),
      })),
    );
  }

  /** The state of the run, whole: only the steps that changed are told. */
  changed(ref: ChatBackgroundWorkflowRunRef): void {
    const { progress, approvals } = this.ref;
    this.ref = ref;
    if (this.stop.aborted) return;
    // Every result of a tool comes by here: most of them change no step.
    if (ref.progress === progress && ref.approvals === approvals && this.found.size === 0) return;
    const steps: ToldStep[] = [];
    for (const step of ref.progress?.steps ?? []) {
      if (!isStep(step)) continue;
      const { nodeId, state } = step;
      const approval = ref.approvals?.find((one) => one.nodeId === nodeId);
      const is = approval !== undefined ? "needs you" : STEP_IS[state];
      const found = this.found.get(nodeId) ?? (state === "skipped" ? NOT_NEEDED : undefined);
      const now = `${is}\n${found ?? ""}`;
      if (
        this.was.get(nodeId) === now ||
        (found === undefined && this.was.get(nodeId)?.startsWith(`${is}\n`))
      )
        continue;
      this.was.set(nodeId, now);
      steps.push({
        id: nodeId,
        is,
        ...(found === undefined ? {} : { found }),
        ...(approval === undefined
          ? {}
          : {
              asks: {
                text: approval.reason ?? NEEDS_YES,
                command: workflowLaneApprovalCommand(this.task.id, ref.approvals?.length ?? 1),
              },
            }),
      });
    }
    this.found.clear();
    if (steps.length > 0) this.tell({}, steps);
  }

  /** The options for the run of an agent that does a step: its own steps are heard, and what it uses is counted as its own. */
  agentBegins({ node, workflowRunId, runInput }: AgentStep): MemberStepHooks {
    const key = `${workflowRunId} ${node.id}`;
    const isOwn = this.ref.runId === undefined || workflowRunId === this.ref.runId;
    const before = this.again.get(key);
    this.again.delete(key);
    const label = node.label ?? node.id;
    const agent: StepAgent = before ?? {
      id: this.freeId(node.id),
      name: label,
      node: isOwn ? node.id : this.stepAround(),
      task: typeof runInput.input === "string" ? runInput.input : label,
    };
    this.open.set(key, [...(this.open.get(key) ?? []), agent]);
    const at = Date.now();
    told(this.watch, () => ({
      kind: "lane",
      at,
      id: agent.id,
      role: agent.name,
      task: agent.task,
      by: "you",
      name: agent.name,
      group: { id: this.task.id, kind: "workflow", name: this.name },
      within: this.task.id,
      ...(agent.node === undefined ? {} : { node: agent.node }),
    }));
    told(this.watch, () => ({ kind: "lane-turn", at, id: agent.id }));
    const of: WatchedHelper = { memberId: agent.id, task: agent.task, lane: this.task.id };
    enterHelper(of);
    return memberStepHooks(this.watch, of);
  }

  /** Each event of the run, those of a workflow inside a step too. Called before {@link changed}. */
  heard(event: AgentWorkflowStreamEvent, note?: string): void {
    const { kind, nodeId, step } = event;
    if (nodeId === undefined || this.stop.aborted) return;
    const isEnd = kind === "workflow.step.finished" || kind === "workflow.step.failed";
    if (!isEnd && kind !== "workflow.step.retrying") return;
    const failed = kind !== "workflow.step.finished" || step?.status === "failed";
    const text = failed
      ? (event.error ?? step?.error ?? "")
      : (foundIn(event.output ?? step?.output) ?? "");
    const isOwn = event.path === undefined || event.path.length === 0;
    if (isOwn && isEnd) {
      const found = [note ?? "", text.trim()].filter((one) => one !== "").join(". ");
      if (found !== "") this.found.set(nodeId, found);
    }
    const key = `${event.workflowRunId} ${nodeId}`;
    const agents = this.open.get(key);
    const agent = agents?.shift();
    if (agent === undefined) return;
    if (kind === "workflow.step.retrying") this.again.set(key, agent);
    this.agentEnds(agent, failed ? "failed" : "done", failed ? text : text || NO_WORDS);
  }

  /** The run is over: `done`, or why it failed, or that somebody stopped it. */
  ended(how: "done" | "failed" | "stopped", text: string): void {
    for (const agents of this.open.values())
      for (const agent of agents) this.agentEnds(agent, how, how === "done" ? NO_WORDS : text);
    this.open.clear();
    this.tell({ end: { how, text } }, []);
  }

  private agentEnds({ id }: StepAgent, how: "done" | "failed" | "stopped", text: string): void {
    told(this.watch, () => ({ kind: "lane-end", at: Date.now(), id, how, text }));
  }

  private freeId(node: string): string {
    const count = (this.used.get(node) ?? 0) + 1;
    this.used.set(node, count);
    return `${this.task.id}/${node}${count === 1 ? "" : `/${count}`}`;
  }

  /** The step in which another workflow runs; undefined when several do, because then nobody says which. */
  private stepAround(): string | undefined {
    const around = (this.ref.progress?.steps ?? []).filter(
      ({ kind, state }) => (kind === "workflow" || kind === "map") && STEP_IS[state] === "working",
    );
    return around.length === 1 ? around[0]!.nodeId : undefined;
  }
}

// ---- A plan of Omega

/** All steps of a plan by name. What Omega does itself on the way is a step too, but no agent will come for it. */
export function tellPlanJob(watch: TeamWatch, plan: ChatTaskPlan): void {
  if (plan.mode !== "tree") return;
  const { nodes } = plan;
  told(watch, () => ({
    kind: "job",
    at: Date.now(),
    id: PLAN_JOB,
    what: "plan",
    about: stepsInWords(
      nodes.map(({ dependsOn }) => dependsOn),
      nodes.map(({ id }) => id),
    ),
    steps: nodes.map(({ id, title, lane }) => ({
      id,
      name: title,
      is: "waiting",
      ...(lane === "direct" ? {} : { byAgent: true }),
    })),
  }));
}

/** How a step of the plan stands, when it is not a team or a background task that says so. */
export function tellPlanStep(
  watch: TeamWatch | undefined,
  node: Pick<ChatTaskPlanNode, "id">,
  is: JobStepIs,
  found = "",
): void {
  told(watch, () => {
    const text = plainFound(found);
    return {
      kind: "job",
      at: Date.now(),
      id: PLAN_JOB,
      steps: [{ id: node.id, is, ...(text === "" ? {} : { found: text }) }],
    };
  });
}

/** What came out of a step, for a person: of a decision in JSON its words, and no code of the engine such as `invalid_decision`. */
function plainFound(found: string): string {
  const text = found.trim();
  if (regExpTest(/^[a-z]+(?:_[a-z]+)+(?::.*)?$/u, text))
    return "It gave no answer that Omega can use";
  if (!text.startsWith("{")) return text;
  try {
    const decision = ownField(JSON.parse(text) as object, "decision");
    return typeof decision === "string" ? decision.trim() : "";
  } catch {
    return "";
  }
}

// ---- A script that starts agents

/** Tells each script of the chat as a workflow, with the stage it is in. Its agents are background tasks with its id as their group. */
export function tellScripts(
  watch: TeamWatch | undefined,
  runs: Pick<OrchestrationRunRegistry, "subscribe">,
): void {
  if (watch === undefined) return;
  const stages = new Map<string, string | undefined>();
  runs.subscribe(({ kind, run }) => {
    const { runId, phase, startedAtMs, snapshot } = run;
    const id = runId;
    if (kind === "started") {
      stages.set(id, phase);
      told(watch, () => ({
        kind: "job",
        at: startedAtMs,
        id,
        what: "workflow",
        about: "a script that starts agents",
        steps: [],
      }));
      return;
    }
    // It reports four times a second: only another stage is something new.
    if (kind === "progress") {
      if (phase === undefined || stages.get(id) === phase) return;
      stages.set(id, phase);
      told(watch, () => ({ kind: "job", at: Date.now(), id, stage: phase, steps: [] }));
      return;
    }
    stages.delete(id);
    const how =
      snapshot.status === "done"
        ? "done"
        : snapshot.reason === "cancelled" || snapshot.reason === "aborted"
          ? "stopped"
          : "failed";
    told(watch, () => ({
      kind: "job",
      at: Date.now(),
      id,
      steps: [],
      end: { how, text: snapshot.error ?? snapshot.reason ?? "" },
    }));
  });
}
