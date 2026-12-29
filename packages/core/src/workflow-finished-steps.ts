// The finished steps in a run's checkpoints: one concern. Every checkpoint holds all steps so far, so with copies of its own
// each one costs as much as the whole run before it: at 2,000 small steps a run took 1.4 GB for them, and each next step longer
// than the one before. Here a step is copied once, for the first checkpoint after it, and the run keeps that copy for itself. A
// checkpoint's `state.steps` is made when somebody reads it, of copies of its own: whoever gets an event or a result may change
// or freeze it, and neither the run nor another checkpoint notices.
import type { JsonObject, JsonValue } from "./types.js";
import type { AgentWorkflowCheckpoint, AgentWorkflowStepResult } from "./workflow.js";

/** One run's copies. `copies` only grows: a checkpoint keeps the list and how many of it were there. */
const FINISHED_STEPS = Symbol("omega.finishedSteps");
interface FinishedStepsView { readonly copies: readonly JsonObject[]; readonly count: number }

interface Finished {
  copies: JsonObject[];
  of: AgentWorkflowStepResult[];
}

const finishedOf = new WeakMap<object, Finished>();
/** Lists of steps in which one was replaced since their copies were looked through. */
const replaced = new WeakSet<object>();
/**
 * Says that a step in a run's `steps` is another one now, or went. Steps that are added at the end show by themselves; one that
 * is taken from the list does not: the round it belongs to is put in again, and its last step can stand where it stood.
 */
export function stepReplaced(steps: readonly AgentWorkflowStepResult[]): void {
  replaced.add(steps);
}
/** The state of a checkpoint whose steps nobody has read yet: where they are. */
const unread = new WeakMap<
  object,
  { readonly copies: readonly JsonObject[]; readonly count: number }
>();
/** The steps of a state that somebody froze before they were read. */
const ofFrozen = new WeakMap<object, unknown>();

/**
 * `root` with `steps` as of now. `run` is what the copies are kept for (the run's execution state); `copy` makes the copy of a step
 * that has none yet.
 */
export function withFinishedSteps(
  root: JsonObject,
  run: object,
  steps: readonly AgentWorkflowStepResult[],
  copy: (step: AgentWorkflowStepResult) => JsonObject,
): JsonObject {
  const finished = finishedOf.get(run) ?? { copies: [], of: [] };
  finishedOf.set(run, finished);
  // Nothing said to be replaced, and the last known step in its old place: so a long run is not looked through at every step.
  const known = finished.of.length;
  let same =
    !replaced.has(steps) && known <= steps.length && finished.of[known - 1] === steps[known - 1]
      ? known
      : 0;
  while (same < known && finished.of[same] === steps[same]) same += 1;
  replaced.delete(steps);
  if (same < known) {
    // A step was taken back or replaced (a resume runs the waiting one again): earlier checkpoints keep the list they have.
    const kept = new Map(
      finished.of.slice(same).map((step, at) => [step, finished.copies[same + at]!]),
    );
    finished.copies = finished.copies.slice(0, same);
    finished.of = finished.of.slice(0, same);
    for (const step of steps.slice(same)) {
      const made = kept.get(step);
      if (made === undefined) break;
      finished.copies.push(made);
      finished.of.push(step);
    }
  }
  for (let at = finished.of.length; at < steps.length; at += 1) {
    finished.copies.push(copy(steps[at]!));
    finished.of.push(steps[at]!);
  }
  const { copies } = finished,
    count = steps.length;
  unread.set(root, { copies, count });
  return madeWhenRead(root, () => ownSteps(copies, count));
}

/** `root` whose `steps` are `made()`, from the first time somebody reads them on. */
function madeWhenRead(root: JsonObject, made: () => JsonValue): JsonObject {
  return Object.defineProperty(root, "steps", {
    enumerable: true,
    configurable: true,
    get(this: object) {
      if (ofFrozen.has(this)) return ofFrozen.get(this);
      const steps = made();
      if (!settle(this, steps)) ofFrozen.set(this, steps);
      unread.delete(this);
      return steps;
    },
    set(this: object, value: unknown) {
      if (!settle(this, value))
        throw new TypeError("Cannot assign to read only property 'steps' of object");
      unread.delete(this);
    },
  });
}

/** Makes `steps` an ordinary property; false for a state that somebody froze. */
function settle(state: object, steps: unknown): boolean {
  return Reflect.defineProperty(state, "steps", {
    value: steps,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function ownSteps(copies: readonly JsonObject[], count: number): JsonObject[] {
  const steps: JsonObject[] = [];
  for (let at = 0; at < count; at += 1) steps.push(ownCopy(copies[at]!) as JsonObject);
  Object.defineProperty(steps, FINISHED_STEPS, { value: { copies, count }, enumerable: false });
  return steps;
}

/** An append-only view of two lazy checkpoint states, without forcing either state's steps getter. */
export function appendOnlyStateSteps(previous: unknown, next: unknown): { readonly a: number; readonly t: readonly JsonValue[] } | undefined {
  const before = unread.get(previous as object);
  const after = unread.get(next as object);
  if (before === undefined || after === undefined || before.copies !== after.copies || after.count < before.count) return undefined;
  return { a: before.count, t: after.copies.slice(before.count, after.count) };
}

/** A JSON serializer view of a checkpoint state. Its step copies are private and are never returned to callers. */
export function stateForJson(state: JsonObject): JsonObject {
  const steps = unread.get(state);
  if (steps === undefined) return state;
  const list = steps.copies.slice(0, steps.count);
  Object.defineProperty(list, FINISHED_STEPS, { value: { copies: steps.copies, count: steps.count }, enumerable: false });
  return withSteps(state, list);
}

export function copyAppendOnlyStepsMetadata(source: unknown, target: unknown): void {
  if (!Array.isArray(source) || !Array.isArray(target)) return;
  const value = Object.getOwnPropertyDescriptor(source, FINISHED_STEPS)?.value as FinishedStepsView | undefined;
  if (value === undefined) return;
  Object.defineProperty(target, FINISHED_STEPS, { value, enumerable: false });
}

export function appendOnlySteps(previous: unknown, next: unknown): { readonly a: number; readonly t: readonly JsonValue[] } | undefined {
  if (!Array.isArray(previous) || !Array.isArray(next)) return undefined;
  const before = (Object.getOwnPropertyDescriptor(previous, FINISHED_STEPS)?.value as FinishedStepsView | undefined);
  const after = (Object.getOwnPropertyDescriptor(next, FINISHED_STEPS)?.value as FinishedStepsView | undefined);
  if (before === undefined || after === undefined || before.copies !== after.copies || after.count < before.count) return undefined;
  return { a: before.count, t: after.copies.slice(before.count, after.count) };
}

/** The copies hold JSON, made by the run's own rules, so this one only takes them apart. */
function ownCopy(value: JsonValue): JsonValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(ownCopy);
  if (Object.isFrozen(value) && isRawJson(value)) return value;
  const made: Record<string, JsonValue> = {};
  for (const key of Object.keys(value)) {
    const own = ownCopy(value[key]!);
    if (key !== "__proto__") made[key] = own;
    else
      Object.defineProperty(made, key, {
        value: own,
        enumerable: true,
        configurable: true,
        writable: true,
      });
  }
  return made;
}

function isRawJson(value: object): boolean {
  const { isRawJSON } = JSON as { readonly isRawJSON?: (value: unknown) => boolean };
  return isRawJSON?.(value) === true;
}

/** `state` for the engine itself: its steps are the run's own copies, so nothing of this may be changed or handed on. */
export function readState(state: JsonObject): JsonObject {
  const steps = unread.get(state);
  return steps === undefined ? state : withSteps(state, steps.copies.slice(0, steps.count));
}

/** The root that templates read from. They copy each value they take, so they read the run's own copies. */
export function forTemplates(root: JsonObject): JsonObject {
  const steps = unread.get(root);
  if (steps === undefined) return root;
  unread.delete(root);
  return madeWhenRead(root, () => steps.copies.slice(0, steps.count));
}

/** The same root once its steps are read: an ordinary object, for a copy that takes data only. */
export function withPlainSteps(root: JsonObject): JsonObject {
  void root.steps;
  return root;
}

/** `state` to be handed on: its steps are copies of its own, and the checkpoint does not keep them. */
export function ownState(state: JsonObject): JsonObject {
  const steps = unread.get(state);
  return steps === undefined ? state : withSteps(state, ownSteps(steps.copies, steps.count));
}

/** The fields of a state whose steps nobody has read, in their order, with these steps; the state's own are not made. */
function withSteps(state: JsonObject, steps: JsonValue): JsonObject {
  return Object.fromEntries(
    Object.keys(state).map((key) => [key, key === "steps" ? steps : state[key]!]),
  );
}

/** How many steps the checkpoints of a returned run may hold together to be plain data: a run of about 450 steps, 70 MB. */
const RETURNED_PLACES_MAX = 100_000;

/** The checkpoints of a run as it is returned: plain data, or, in a run too long for that, with steps that are made when they are read. */
export function withStepsRead(checkpoints: AgentWorkflowCheckpoint[]): AgentWorkflowCheckpoint[] {
  let places = 0;
  for (const { state } of checkpoints) places += unread.get(state)?.count ?? 0;
  if (places <= RETURNED_PLACES_MAX) for (const { state } of checkpoints) void state.steps;
  return checkpoints;
}

/** The number of supersteps of a run with these steps: `Math.max(...)` takes no list of more than about 120,000. */
export function superstepsOf(steps: readonly AgentWorkflowStepResult[]): number {
  let most = 0;
  for (const step of steps) if (step.superstep >= most) most = step.superstep + 1;
  return most;
}
