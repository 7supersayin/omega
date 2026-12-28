import { setTimeout as pause } from "node:timers/promises";
import { expect, vi } from "vitest";
import { FIRST_REPEAT_MS } from "./held-key.js";
import { createReadingClock } from "./reading-clock.js";
import { answeredWithKey } from "./terminal-input-guard.js";
import { KEY_ALONE_MS } from "./typing-pause.js";

/**
 * Waits until a prompt that is on screen now takes an Enter that grants, also when an Enter opened it. It counts time as the prompt does, so a machine too busy to read keys makes both wait longer.
 */
export async function promptTakesEnter(): Promise<void> {
  const clock = createReadingClock(FIRST_REPEAT_MS + 100);
  clock.restart();
  while (clock.counting()) await pause(20);
}

/**
 * For a prompt that is mounted next: this test owns the time the prompt counts.
 * `vi.advanceTimersByTime(2_000)` makes it ready for a key; end with `vi.useRealTimers()`.
 */
export function ownPromptTime(): void {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
}

/**
 * After `ownPromptTime`: waits until the prompt on the screen counts its time, which it begins a few turns of the event loop after it was
 * drawn. Time that is moved on before that is lost, and with it the next key, because the prompt still finds it too early. It waits by
 * turns: on a busy machine a pause of some milliseconds can be over before the prompt had its turn.
 */
export async function promptCounts(): Promise<void> {
  for (let turn = 0, same = 0, before = -1; same < 5 && turn < 1_000; turn += 1) {
    await pause(5);
    const timers = vi.getTimerCount();
    same = timers > 0 && timers === before ? same + 1 : 0;
    before = timers;
  }
  expect(vi.getTimerCount(), "the prompt counts its time").toBeGreaterThan(0);
}

/** The next question is not the next one of a row: every key counts as soon as it can be read. */
export function noAnswerBefore(): void {
  answeredWithKey("\u001b");
}

/** The plain yes is marked on the card. The wider ones begin with "Yes," */
export const YES_MARKED = /❯ Yes *│? *$/mu;
/** The no is marked on the card. */
export const NO_MARKED = /❯ No *│? *$/mu;

/** Moves the mark of a card that opened on "No" up to the plain "Yes", its first choice. */
export async function markYes(stdin: { readonly write: (keys: string) => void }, lastFrame: () => string | undefined): Promise<void> {
  for (let up = 0; up < 4 && !YES_MARKED.test(lastFrame() ?? ""); up += 1) {
    stdin.write("\u001b[A");
    await pause(50);
  }
  await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(YES_MARKED));
}

/** Waits until the key that was just pressed at a question counts: nothing has followed it. */
export async function keyAlone(): Promise<void> {
  await pause(KEY_ALONE_MS + 60);
}
