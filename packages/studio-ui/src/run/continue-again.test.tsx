// @vitest-environment jsdom
// The question before a cut-off run goes on: nothing runs until it is answered, whichever Continue was pressed.
import type { StudioGraphDocument, StudioRunView } from "@omega/studio-protocol/client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { againWords, useContinueGuard } from "./ContinueAgain.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ server: "omega dev", entry: {} as object, getRun: vi.fn() }));
vi.mock("../connection/ConnectionProvider.js", () => {
  const connection = {
    get info() {
      return { server: { name: h.server } };
    },
    call: (work: (api: unknown) => Promise<unknown>) => work({ getRun: h.getRun }),
  };
  return { useConnection: () => ({ connection }) };
});

const graph = {
  nodes: [
    { id: "ben", kind: "tool", label: "Pay Ben" },
    { id: "route", kind: "decision", label: "Route" },
    { id: "mail", kind: "agent", label: "Write mail" },
  ],
} as unknown as StudioGraphDocument;
const view = (id: string, next: string[], status = "interrupted") =>
  ({
    id,
    status,
    steps: [],
    checkpoints: [{ id: "c1", nextNodeIds: next }],
  }) as unknown as StudioRunView;

const go = vi.fn();
const look = vi.fn();
let root: Root;
let host: HTMLDivElement;
let ask: (runId: string, view?: StudioRunView) => void;

function Page({ shown }: { readonly shown: StudioRunView | undefined }) {
  const guard = useContinueGuard({
    shown: shown && { runId: shown.id, status: shown.status, view: shown },
    entry: h.entry,
    graph,
    go,
    look,
  });
  ask = guard.ask;
  return <main>{guard.sheet}</main>;
}
const draw = (shown: StudioRunView | undefined) =>
  act(async () => root.render(<Page shown={shown} />));
const press = (id: string) =>
  act(async () => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
const sheet = () => host.querySelector('[data-testid="continue-again"]');

beforeEach(() => {
  h.server = "omega dev";
  h.entry = {};
  h.getRun.mockReset();
  go.mockReset();
  look.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
});

describe("Continue of a run that was cut off", () => {
  it("says it of several steps, and of one that could not be read", () => {
    expect(againWords([{ name: "Pay Ben" }, { name: "Pay Cleo" }])).toBe(
      "The steps Pay Ben and Pay Cleo start again from their beginning; what they already did outside the graph can happen a second time.",
    );
    expect(againWords([])).toContain("The step that was at work starts again from its beginning;");
  });

  it("names the step that runs again and what that can mean, and runs nothing before the answer", async () => {
    await draw(view("run_1", ["ben"]));
    await act(async () => ask("run_1"));
    expect(sheet()?.textContent).toContain("Run Pay Ben again?");
    expect(sheet()?.textContent).toContain(
      "The step Pay Ben starts again from its beginning; what it already did outside the graph can happen a second time. A payment or a mail would go out twice; a step that only reads does no harm.",
    );
    expect(document.activeElement?.getAttribute("data-testid")).toBe("continue-again-keep");
    expect(go).not.toHaveBeenCalled();
    await press("continue-again-confirm");
    expect(go.mock.calls).toEqual([["run_1"]]);
    expect(sheet()).toBeNull();
  });

  const at = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  const FIRST = { clientX: 700, clientY: 600 };
  const event = (type: string, target: EventTarget, where = FIRST, pointerType = "mouse") =>
    act(async () => {
      const made = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        detail: 1,
        ...where,
      });
      target.dispatchEvent(Object.assign(made, { pointerType }));
    });
  const click = async (id: string, where = FIRST, pointerType = "mouse") => {
    await event("pointerdown", at(id), where, pointerType);
    await event("click", at(id), where, pointerType);
  };
  /** Continue is pressed at `FIRST`, and the question comes. */
  const pressed = async (pointerType = "mouse") => {
    await event("pointerdown", host, FIRST, pointerType);
    await act(async () => ask("run_1"));
  };

  it("takes the second press of a double click for no answer, a slow one too, and closes only for a press beside it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await draw(view("run_1", ["ben"]));
    for (const between of [60, 120, 220, 350, 600, 900]) {
      for (const under of ["continue-again-backdrop", "continue-again-confirm"]) {
        await pressed();
        vi.setSystemTime(Date.now() + between);
        await click(under, { clientX: 704, clientY: 597 });
        expect(sheet(), `${under} after ${String(between)} ms`).not.toBeNull();
        vi.setSystemTime(Date.now() + 1_100);
        // Text that is marked with the mouse and let go beside the question.
        await event("pointerdown", at("continue-again"));
        await event("click", at("continue-again-backdrop"));
        expect(sheet()).not.toBeNull();
        await click("continue-again-backdrop");
        expect(sheet()).toBeNull();
      }
    }
    expect(go).not.toHaveBeenCalled();
    await pressed();
    vi.setSystemTime(Date.now() + 1_100);
    await click("continue-again-confirm");
    expect(go.mock.calls).toEqual([["run_1"]]);
  });

  it.each(["mouse", "touch"])("hears a quick answer elsewhere at once, by %s", async (pointer) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await draw(view("run_1", ["ben"]));
    await pressed(pointer);
    vi.setSystemTime(Date.now() + 150);
    await click("continue-again-confirm", { clientX: 640, clientY: 420 }, pointer);
    expect(go.mock.calls).toEqual([["run_1"]]);
    await pressed(pointer);
    vi.setSystemTime(Date.now() + 150);
    await click("continue-again-backdrop", { clientX: 4, clientY: 4 }, pointer);
    expect(sheet()).toBeNull();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("takes a second Enter, or one that is held, for no answer, and Tab and Enter for one at once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const key = (key: string, repeat = false) =>
      act(async () => {
        const target = document.activeElement!;
        const made = new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true });
        // The browser presses the button for a key that nobody took.
        if (target.dispatchEvent(made) && key === "Enter") (target as HTMLElement).click();
      });
    const byKey = async () => {
      await act(async () => {
        host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        ask("run_1");
      });
      expect(document.activeElement).toBe(at("continue-again-keep"));
    };
    await draw(view("run_1", ["ben"]));
    await byKey();
    vi.setSystemTime(Date.now() + 120);
    await key("Enter");
    expect(sheet()).not.toBeNull();
    vi.setSystemTime(Date.now() + 2_000);
    await key("Enter", true);
    expect(sheet()).not.toBeNull();
    await key("Enter");
    expect(sheet()).toBeNull();
    await byKey();
    vi.setSystemTime(Date.now() + 120);
    await key("Control");
    await key("Enter");
    expect(sheet()).not.toBeNull();
    await key("Tab");
    await act(async () => at("continue-again-confirm").focus());
    await key("Enter");
    expect(go.mock.calls).toEqual([["run_1"]]);
  });

  it("goes away without a run on Not now, on Esc and with another turn, and shows the step on demand", async () => {
    await draw(view("run_1", ["ben"]));
    await act(async () => ask("run_1"));
    await press("continue-again-keep");
    expect(sheet()).toBeNull();
    await act(async () => ask("run_1"));
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(sheet()).toBeNull();
    await act(async () => ask("run_1"));
    await press("continue-again-look");
    expect(look).toHaveBeenCalledWith("ben");
    await act(async () => ask("run_1"));
    await draw(view("run_2", ["ben"]));
    expect(sheet()).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });

  it("does not ask about an agent's step where a journal keeps its calls, and always about any other step", async () => {
    await draw(view("run_1", ["mail"]));
    await act(async () => ask("run_1"));
    expect(sheet()?.textContent).toContain("Run Write mail again?");
    await press("continue-again-keep");
    h.entry = { toolJournal: "default" };
    await draw(view("run_1", ["mail"]));
    await act(async () => ask("run_1"));
    expect(go).toHaveBeenCalledTimes(1);
    await draw(view("run_1", ["mail", "ben"]));
    await act(async () => ask("run_1"));
    expect(sheet()?.textContent).toContain("Run Pay Ben again?");
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("does not ask where nothing outside can happen twice: a paused run, a step inside the run, an agent under omega serve", async () => {
    await draw(view("run_1", ["ben"], "paused"));
    await act(async () => ask("run_1"));
    await draw(view("run_1", ["route"]));
    await act(async () => ask("run_1"));
    h.server = "omega serve";
    await draw(view("run_1", ["mail"]));
    await act(async () => ask("run_1"));
    expect(go).toHaveBeenCalledTimes(3);
    expect(sheet()).toBeNull();
  });

  it("reads a run again whose reading is from before its stop, and asks in general words when it cannot", async () => {
    await draw(view("run_2", []));
    await act(async () => ask("run_1", view("run_1", ["ben"])));
    expect(sheet()?.textContent).toContain("Run Pay Ben again?");
    expect(h.getRun).not.toHaveBeenCalled();
    await press("continue-again-keep");
    h.getRun.mockResolvedValueOnce(view("run_1", ["ben"]));
    await act(async () => ask("run_1", view("run_1", ["route"], "running")));
    expect(h.getRun).toHaveBeenCalledWith("run_1");
    expect(sheet()?.textContent).toContain("Run Pay Ben again?");
    await press("continue-again-keep");
    h.getRun.mockRejectedValueOnce(new Error("offline"));
    await act(async () => ask("run_1"));
    expect(sheet()?.textContent).toContain("Continue this run?");
    expect(go).not.toHaveBeenCalled();
    await press("continue-again-confirm");
    expect(go.mock.calls).toEqual([["run_1"]]);
  });
});

describe("while a run is read again before its question", () => {
  const readings = () => {
    const waiting: {
      readonly answer: (value: StudioRunView) => void;
      readonly fail: (error: Error) => void;
    }[] = [];
    h.getRun.mockImplementation(
      () => new Promise((answer, fail) => void waiting.push({ answer, fail })),
    );
    return waiting;
  };
  const twice = (runId: string) =>
    act(async () => {
      ask(runId);
      ask(runId);
    });

  it("asks once when Continue is pressed twice, and not again after either answer", async () => {
    for (const [answer, runs] of [
      ["continue-again-confirm", 1],
      ["continue-again-keep", 1],
    ] as const) {
      const waiting = readings();
      await draw(view("run_1", ["ben"], "running"));
      await twice("run_1");
      expect(waiting).toHaveLength(1);
      await act(async () => waiting[0]!.answer(view("run_1", ["ben"])));
      expect(sheet()?.textContent).toContain("Run Pay Ben again?");
      await press(answer);
      expect(sheet()).toBeNull();
      expect(go).toHaveBeenCalledTimes(runs);
    }
  });

  it("continues once when Continue is pressed twice and there is nothing to ask", async () => {
    const waiting = readings();
    await draw(view("run_1", ["route"], "running"));
    await twice("run_1");
    for (const { answer } of waiting) await act(async () => answer(view("run_1", ["route"])));
    expect(go.mock.calls).toEqual([["run_1"]]);
  });

  it("does nothing for a run that is no longer on screen when its reading comes, or fails", async () => {
    const waiting = readings();
    for (const next of [["ben"], ["route"]]) {
      await draw(view("run_1", [], "running"));
      await act(async () => ask("run_1"));
      await draw(view("run_2", [], "succeeded"));
      await act(async () => waiting.at(-1)!.answer(view("run_1", next)));
    }
    await draw(view("run_1", [], "running"));
    await act(async () => ask("run_1"));
    await draw(view("run_2", [], "succeeded"));
    await act(async () => waiting.at(-1)!.fail(new Error("offline")));
    expect(waiting).toHaveLength(3);
    expect(sheet()).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });

  it("does nothing when the page itself is left meanwhile", async () => {
    const waiting = readings();
    await draw(view("run_1", [], "running"));
    await act(async () => ask("run_1"));
    await act(async () => root.render(null));
    await act(async () => waiting[0]!.answer(view("run_1", ["route"])));
    expect(go).not.toHaveBeenCalled();
  });

  it("asks at once when the page has the newer reading by itself, and leaves the slow one", async () => {
    const waiting = readings();
    await draw(view("run_1", [], "running"));
    await act(async () => ask("run_1"));
    await draw(view("run_1", ["ben"]));
    await act(async () => ask("run_1"));
    await press("continue-again-keep");
    await act(async () => waiting[0]!.answer(view("run_1", ["ben"])));
    expect(sheet()).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });

  it("keeps the question about an earlier turn when that turn is the one that comes on screen", async () => {
    const waiting = readings();
    await draw(view("run_2", [], "succeeded"));
    await act(async () => ask("run_1"));
    await draw(view("run_1", [], "running"));
    await act(async () => waiting[0]!.answer(view("run_1", ["ben"])));
    expect(sheet()?.textContent).toContain("Run Pay Ben again?");
  });

  it("reads another run that is asked about meanwhile, and only that one counts", async () => {
    const waiting = readings();
    await draw(view("run_3", [], "succeeded"));
    await act(async () => ask("run_1"));
    await act(async () => ask("run_2"));
    await act(async () => waiting[0]!.answer(view("run_1", ["route"])));
    expect(go).not.toHaveBeenCalled();
    await act(async () => waiting[1]!.answer(view("run_2", ["ben"])));
    await press("continue-again-confirm");
    expect(go.mock.calls).toEqual([["run_2"]]);
  });
});
