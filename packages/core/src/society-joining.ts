/**
 * Members that join a society while it works.
 *
 * A host calls `SocietyTreeControl.addMembers` on the control of a running tree. Each new part gets a new member of its own,
 * and begins as soon as a place is free and the parts that it depends on are done: beside the members that work already, not
 * after them. The society ends when all parts are done, those that joined included.
 *
 * What joins is checked before it is taken, all of it or nothing. The model cannot reach the control; what it may ask for is
 * for the host to decide.
 */
import { SUBTASK_ROLES, type OrderedSubtask, type SubtaskRole } from "./tb-task-decomposition.js";

/** A part that joins a running society, with a new member for it. */
export interface SocietyAddedMember {
  /** Unique among all the parts of the society, at most 128 characters. */
  readonly id: string;
  /** What the member must do. */
  readonly goal: string;
  readonly role: SubtaskRole;
  /** Files, resources or areas that it may affect, told to the member. */
  readonly scope?: readonly string[];
  /** As a planned part's. Without one the member has only to answer. */
  readonly successCriterion?: string;
  /** Parts that have to be done before it begins: of the society, or named before it in the same call. */
  readonly dependsOn?: readonly string[];
}

/** What came of adding members: all of them joined, or none, with the reason. */
export type SocietyAddMembersResult =
  | { readonly ok: true; readonly ids: readonly string[] }
  | {
      readonly ok: false;
      readonly reason: string;
      /** The society has ended, or puts its parts together: nobody can join it any more, so more work needs a society of its own. */
      readonly isOver?: true;
    };

/** How a society goes on with the members that join it. */
export interface SocietyAddMembersOptions {
  /**
   * How many members may work at once from now on, when that is more than before. A society that runs its members one after the
   * other goes on doing so, and a limit for the whole run (`runLimiter`) holds.
   */
  readonly atOnce?: number;
}

/** How a host's parts are told to their members, and whether they come on top of the run's limits. */
export interface SocietyJoiningRules {
  readonly objectiveOf?: (member: SocietyAddedMember) => string;
  /** The host has set no limit of its own for how many parts may run: each part that joins raises the usual one. */
  readonly raisesLimits?: boolean;
}

/** By the control of a run. The host never sees them: whoever starts the run sets them. */
const rulesByControl = new WeakMap<object, SocietyJoiningRules>();
export const setJoiningRules = (control: object, rules: SocietyJoiningRules): void => {
  rulesByControl.set(control, rules);
};
export const joiningRulesOf = (control: object): SocietyJoiningRules =>
  rulesByControl.get(control) ?? {};

const MOST_ID_CHARS = 128;
const MOST_GOAL_CHARS = 8_192;
const MOST_IN_ONE_CALL = 10_000;
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The door of one run: what stands before it, and what has come in. */
export class SocietyJoining {
  rules: SocietyJoiningRules = {};
  private state: "before" | "open" | "closed" = "before";
  private readonly known = new Set<string>();
  /** Taken, and waiting for the parts they depend on. */
  private waiting: OrderedSubtask[] = [];
  private width = 0;
  private wake: (() => void)[] = [];

  /** The society has its plan and begins to work. */
  open(ids: Iterable<string>): void {
    for (const id of ids) this.known.add(id);
    if (this.state === "before") this.state = "open";
  }

  close(): void {
    this.state = "closed";
  }

  get isOpen(): boolean {
    return this.state === "open";
  }

  add(
    members: readonly SocietyAddedMember[],
    options: SocietyAddMembersOptions = {},
  ): SocietyAddMembersResult {
    if (this.state !== "open") {
      return this.state === "before"
        ? { ok: false, reason: "the society has not begun to work yet" }
        : { ok: false, reason: "the society is over, or puts its parts together", isOver: true };
    }
    const taken = new Set(this.known);
    const parts: OrderedSubtask[] = [];
    if (!Array.isArray(members) || members.length === 0)
      return { ok: false, reason: "no member was named" };
    if (members.length > MOST_IN_ONE_CALL)
      return { ok: false, reason: `one call adds up to ${MOST_IN_ONE_CALL} members` };
    if (
      options.atOnce !== undefined &&
      (!Number.isSafeInteger(options.atOnce) || options.atOnce < 1)
    ) {
      return { ok: false, reason: "atOnce must be a whole number of at least 1" };
    }
    for (const [index, member] of (members as readonly SocietyAddedMember[]).entries()) {
      const id = text(member?.id),
        goal = text(member?.goal);
      const no = (why: string): SocietyAddMembersResult => ({
        ok: false,
        reason: `member ${index + 1}${id === "" ? "" : ` (${id.slice(0, MOST_ID_CHARS)})`} ${why}`,
      });
      if (id === "" || id.length > MOST_ID_CHARS)
        return no(`needs an id of at most ${MOST_ID_CHARS} characters`);
      if (goal === "" || goal.length > MOST_GOAL_CHARS)
        return no(`needs a goal of at most ${MOST_GOAL_CHARS} characters`);
      if (!SUBTASK_ROLES.includes(member.role))
        return no(`needs a role: ${SUBTASK_ROLES.join(", ")}`);
      if (taken.has(id)) return no("has the id of another part");
      const dependsOn = [...new Set(member.dependsOn ?? [])];
      const unknown = dependsOn.find((other) => !taken.has(other));
      if (unknown !== undefined)
        return no(`depends on ${JSON.stringify(unknown)}, which is no part named before it`);
      taken.add(id);
      parts.push({
        id,
        objective: this.rules.objectiveOf?.({ ...member, id, goal }) ?? goal,
        role: member.role,
        dependsOn,
        successCriterion: text(member.successCriterion) || "answered",
      });
    }
    for (const { id } of parts) this.known.add(id);
    this.waiting.push(...parts);
    this.width = Math.max(this.width, options.atOnce ?? 0);
    for (const wake of this.wake.splice(0)) wake();
    return { ok: true, ids: parts.map(({ id }) => id) };
  }

  /** Parts that can begin now: `isSettled` says whether a part has ended, in whatever way. */
  ready(isSettled: (id: string) => boolean): readonly OrderedSubtask[] {
    if (this.waiting.length === 0) return [];
    const now = this.waiting.filter(({ dependsOn }) => dependsOn.every(isSettled));
    if (now.length > 0) this.waiting = this.waiting.filter((part) => !now.includes(part));
    return now;
  }

  /** Parts that never began, for the report of a society that was stopped. */
  left(): readonly OrderedSubtask[] {
    return this.waiting.splice(0);
  }

  /** Resolves when more parts join. */
  arrival(): Promise<void> {
    return new Promise((resolve) => this.wake.push(resolve));
  }

  /** How many work at once: never more than one where the society runs its members one after the other. */
  widthFrom(width: number): number {
    return width <= 1 ? width : Math.max(width, this.width);
  }
}
