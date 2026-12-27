import { describe, expect, it, vi } from "vitest";
import type { LimitWaitOptions, WaitChoice } from "../limit-wait.js";
import { createLimitWaiting, PROJECT_CHANGED } from "./limit-waiting.js";

const UNTIL = Date.now() + 7_200_000;
const onPlan: WaitChoice = {
  kind: "wait",
  label: "Go on by itself at 14:30",
  until: UNTIL,
  marked: true,
  byItself: true,
};
const onKey: WaitChoice = {
  kind: "wait",
  label: "Go on by itself at 14:30",
  until: UNTIL,
  marked: true,
};

function chat(states: (string | undefined)[] = ["main 1a2b"]) {
  const said = { showWait: vi.fn(), goOn: vi.fn(), askAgain: vi.fn(), note: vi.fn() };
  const chatIds = ["one"];
  let clock: LimitWaitOptions | undefined;
  const stopped = vi.fn();
  const waiting = createLimitWaiting(
    {
      ...said,
      chatId: () => chatIds.at(-1)!,
      notedEnd: () => undefined,
      projectState: async () => (states.length > 1 ? states.shift() : states[0]),
    },
    (options) => {
      clock = options;
      return { until: options.until, stop: stopped };
    },
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const time = async (woke: { sleptUntil?: number } = {}) => {
    clock?.onTime(woke);
    await settle();
  };
  return { ...said, waiting, stopped, time, settle, chatIds, waits: () => clock !== undefined };
}

describe("a chat whose plan is used up", () => {
  it("goes on with the refused message when nobody has touched the question", async () => {
    const { waiting, showWait, goOn, time } = chat();
    waiting.offered(onPlan, "Write the test");
    expect(showWait).toHaveBeenLastCalledWith(UNTIL);
    expect(waiting.wentOnAlone).toBe(false);
    await time();
    expect(showWait).toHaveBeenLastCalledWith(undefined);
    expect(goOn).toHaveBeenCalledExactlyOnceWith(
      "Write the test",
      expect.stringMatching(/^Going on at \d\d:\d\d\.$/u),
    );
    expect(waiting.wentOnAlone).toBe(true);
    waiting.personIsHere();
    expect(waiting.wentOnAlone).toBe(false);
  });

  it("waits with a key only when the person chose it", async () => {
    const { waiting, waits, goOn, time } = chat();
    waiting.offered(onKey, undefined);
    expect(waits()).toBe(false);
    waiting.chosen(onKey);
    expect(waits()).toBe(true);
    await time();
    expect(goOn).toHaveBeenCalledExactlyOnceWith(undefined, expect.any(String));
  });

  it("begins one wait when the person chooses what already waits", () => {
    const { waiting, showWait } = chat();
    waiting.offered(onPlan, "a");
    waiting.chosen(onPlan);
    expect(showWait).toHaveBeenCalledTimes(1);
  });

  it("does nothing more once the person has stopped it or sent something", async () => {
    const { waiting, stopped, goOn, askAgain, time, showWait } = chat();
    expect(waiting.stop()).toBe(false);
    waiting.offered(onPlan, "a");
    expect(waiting.stop()).toBe(true);
    expect(stopped).toHaveBeenCalled();
    expect(showWait).toHaveBeenLastCalledWith(undefined);
    await time();
    expect(goOn).not.toHaveBeenCalled();
    expect(askAgain).not.toHaveBeenCalled();
  });

  it("asks when the project has moved on", async () => {
    const { waiting, goOn, askAgain, time } = chat(["main 1a2b", "main 3c4d"]);
    waiting.offered(onPlan, "a");
    await time();
    expect(goOn).not.toHaveBeenCalled();
    expect(askAgain).toHaveBeenCalledExactlyOnceWith(PROJECT_CHANGED);
    expect(waiting.wentOnAlone).toBe(false);
    // The question that comes now has nothing that happens by itself, until somebody is there.
    expect(waiting.needsPerson).toBe(true);
    waiting.personIsHere();
    expect(waiting.needsPerson).toBe(false);
  });

  it("goes on at once when the person says so after the time", () => {
    const { waiting, goOn, waits } = chat(["main 1a2b", "main 3c4d"]);
    const over: WaitChoice = {
      kind: "wait",
      label: "Go on now",
      until: Date.now() - 1,
      marked: true,
    };
    waiting.offered(over, "a");
    waiting.chosen(over);
    expect(waits()).toBe(false);
    expect(goOn).toHaveBeenCalledExactlyOnceWith("a", expect.any(String));
    expect(waiting.isChosen).toBe(false);
  });

  it("stays when a key is pressed while it looks at the project", async () => {
    const { waiting, goOn, askAgain, time, settle } = chat();
    waiting.offered(onPlan, "a");
    const looking = time();
    waiting.hold();
    await looking;
    await settle();
    expect(goOn).not.toHaveBeenCalled();
    expect(askAgain).not.toHaveBeenCalled();
    expect(waiting.isOffered).toBe(true);
  });

  it("is noted for the next start until it goes on or is stopped, and stays noted when Omega ends", async () => {
    const { waiting, note, stopped, time } = chat();
    waiting.offered(onKey, "a");
    expect(note).toHaveBeenLastCalledWith({ since: expect.any(Number), until: UNTIL });
    waiting.chosen(onKey);
    await time();
    expect(note).toHaveBeenLastCalledWith(undefined);
    waiting.offered(onPlan, "a");
    waiting.close();
    expect(stopped).toHaveBeenCalled();
    expect(note).toHaveBeenLastCalledWith({ since: expect.any(Number), until: UNTIL });
  });

  it("leaves another chat alone", async () => {
    const { waiting, goOn, askAgain, showWait, time, chatIds } = chat();
    waiting.offered(onPlan, "a");
    chatIds.push("two");
    await time();
    expect(goOn).not.toHaveBeenCalled();
    expect(askAgain).not.toHaveBeenCalled();
    expect(showWait).toHaveBeenLastCalledWith(undefined);
  });

  it("goes on in a folder that is no project", async () => {
    const { waiting, goOn, time } = chat([undefined]);
    waiting.offered(onPlan, "a");
    await time();
    expect(goOn).toHaveBeenCalledTimes(1);
  });
});
