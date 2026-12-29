/**
 * Which keys are handed on in the turn of the event loop in which they arrive.
 *
 * Our Ink hands every key on two turns later. The reason holds: when a stopped process goes on, Node hands over the keys typed
 * meanwhile first and the signal that it was stopped up to a turn later, and a question must know of the stop before it takes such a
 * key for an answer. While many agents work a turn is long, and each letter waits for two of them.
 *
 * So this says yes only where a key can answer nothing, and in every doubt no:
 * - the message box itself has the keys ({@link boxHasKeys}), and no question stands on the screen, comes up or has just gone;
 * - the read holds nothing but text, Backspace, arrows and the wheel. Enter, Esc, Tab, Ctrl, Alt and a paste go the usual way;
 * - many agents work ({@link agentStep}), and the program has not stood still.
 * Our Ink adds: nothing overtakes a key that still waits, and nothing right after another program had the terminal.
 */
import { lastQuestionAt, questionIsOnScreen } from "./terminal-input-guard.js";

/** So long after a question came up or went away the usual way holds. */
const AROUND_A_QUESTION_MS = 1_000;
/** With so many steps within so long, many agents work. */
const MANY_STEPS = 5;
const WITHIN_MS = 5_000;
/** Longer than this without any turn that we know of: it may have been stopped. */
const STOOD_STILL_MS = 250;

/** Text, Backspace, an arrow without another key, the wheel. */
const HARMLESS =
  /^(?:[\p{L}\p{M}\p{N}\p{P}\p{S} \x7f]|\x1b\[[ABCD]|\x1b\[<6[45];\d{1,4};\d{1,4}M)+$/u;

let boxes = 0;
let usualUntil = Number.NEGATIVE_INFINITY;
let steps: readonly number[] = [];
let turnAt = Number.NEGATIVE_INFINITY;

/** A question is about to come up. Whoever asks calls it at that moment, before anything is drawn. */
export function aroundAQuestion(): void {
  usualUntil = performance.now() + AROUND_A_QUESTION_MS;
}

/** The message box has the keys, until the function this returns is called. */
export function boxHasKeys(): () => void {
  boxes += 1;
  aroundAQuestion(); // what stood there before may have been a question
  return () => {
    boxes -= 1;
    aroundAQuestion();
  };
}

/** An agent took a step. */
export function agentStep(): void {
  turnAt = performance.now();
  steps = [...steps.slice(1 - MANY_STEPS), turnAt];
}

/** Whether `read`, which has just come from the terminal, may be handed on now. Asked right before it is. */
export function mayHandOnNow(read: string): boolean {
  const now = performance.now();
  const stoodStill = now - turnAt > STOOD_STILL_MS;
  turnAt = now;
  const manyWork = steps.length === MANY_STEPS && now - steps[0]! < WITHIN_MS;
  return (
    boxes === 1 &&
    !questionIsOnScreen() &&
    now > usualUntil &&
    now - lastQuestionAt() > AROUND_A_QUESTION_MS &&
    manyWork &&
    !stoodStill &&
    HARMLESS.test(read)
  );
}
