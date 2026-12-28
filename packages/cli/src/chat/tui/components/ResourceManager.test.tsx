import { afterEach, describe, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { promptTakesEnter } from "../prompt-ready.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import {
  ResourceManager,
  filterResourceManagerItems,
  resourceManagerKeyAction,
  type ResourceManagerTab,
} from "./ResourceManager.js";
import { rowsInFrame } from "./list-frame.test-helper.js";

const { render, cleanup: cleanupInkRenders } = createTrackedInkRenderer();
afterEach(cleanupInkRenders);

const tabs: readonly ResourceManagerTab[] = [
  {
    id: "agents",
    label: "agents",
    items: [{ id: "researcher", label: "Researcher", detail: "searches and compares" }],
  },
  {
    id: "schedules",
    label: "schedules",
    canDelete: true,
    items: [{ id: "task-1", label: "task-1", detail: "in 5m — check inbox", status: "pending" }],
  },
  { id: "memory", label: "memory", items: [] },
];

describe("ResourceManager", () => {
  it("filters by the visible label, detail, status, or id", () => {
    expect(filterResourceManagerItems(tabs[1]!.items, "inbox")).toHaveLength(1);
    expect(filterResourceManagerItems(tabs[1]!.items, "pending")).toHaveLength(1);
    expect(filterResourceManagerItems(tabs[1]!.items, "missing")).toHaveLength(0);
  });

  it("uses one key grammar for navigation, opening, deletion, and closing", () => {
    expect(resourceManagerKeyAction("", { downArrow: true })).toEqual({ kind: "move", delta: 1 });
    expect(resourceManagerKeyAction("", { rightArrow: true })).toEqual({ kind: "tab", delta: 1 });
    expect(resourceManagerKeyAction("", { return: true })).toEqual({ kind: "open" });
    // A letter is the begin of a message, so none of them opens, moves or deletes something.
    for (const letter of "abcdefghijklmnopqrstuvwxyz") expect(resourceManagerKeyAction(letter, {}), letter).toEqual({ kind: "noop" });
    expect(resourceManagerKeyAction("", { escape: true })).toEqual({ kind: "cancel" });
  });

  it("asks what to look at first, then lists the things of that kind, and Enter on one opens it", async () => {
    const onAction = vi.fn();
    const onClose = vi.fn();
    const view = render(
      <ResourceManager
        theme={defaultTuiTheme}
        tabs={tabs}
        columns={100}
        rows={24}
        onAction={onAction}
        onClose={onClose}
      />,
    );
    const rows = (): readonly string[] => rowsInFrame(view.lastFrame());
    expect(rows()).toEqual(["", "What do you want to look at?", "❯ agents     1", "schedules  1", "memory     none", "Up and Down choose · Enter chooses · Esc back"]);

    view.stdin.write("\r");
    await vi.waitFor(() => expect(rows()).toEqual(["", "agents", "❯ Researcher  searches and compares", "Up and Down choose · Enter chooses · Esc back"]));
    view.stdin.write("\u001b");
    await vi.waitFor(() => expect(rows()).toContain("❯ agents     1"));
    expect(onClose).not.toHaveBeenCalled();
    view.stdin.write("\r");
    await vi.waitFor(() => expect(rows()).toContain("❯ Researcher  searches and compares"));
    view.stdin.write("\r");
    await vi.waitFor(() =>
      expect(onAction).toHaveBeenCalledWith("agents", tabs[0]!.items[0], "open"),
    );
  });

  it("what can be done with a thing are lines, and deleting asks first", async () => {
    const onAction = vi.fn();
    const planned: ResourceManagerTab = { ...tabs[1]!, canCreate: true, createLabel: "Plan something new", deleteLabel: "Stop it" };
    const view = render(
      <ResourceManager theme={defaultTuiTheme} tabs={[planned]} columns={100} rows={24} onAction={onAction} onClose={() => {}} />,
    );
    const marked = (): string | undefined => rowsInFrame(view.lastFrame()).find((line) => line.includes("❯"))?.trim();
    expect(view.lastFrame() ?? "").toContain("Plan something new");
    view.stdin.write("\r");
    await vi.waitFor(() => expect(marked()).toBe("❯ Show it"));
    expect(view.lastFrame() ?? "").toContain("in 5m — check inbox");
    view.stdin.write("\u001b[B");
    await vi.waitFor(() => expect(marked()).toBe("❯ Stop it"));
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("No, leave it as it is"));
    expect(onAction).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(marked()).toBe("❯ No, leave it as it is"));
    await promptTakesEnter();
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("Show it"));
    expect(onAction).not.toHaveBeenCalled();
    view.stdin.write("\u001b[B");
    await vi.waitFor(() => expect(marked()).toBe("❯ Stop it"));
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("No, leave it as it is"));
    await promptTakesEnter();
    view.stdin.write("\x1b[A\r");
    await vi.waitFor(() => expect(onAction.mock.calls).toEqual([["schedules", planned.items[0], "delete"]]));
  });

  it("the last line of a list adds something, also to an empty one", async () => {
    const onAction = vi.fn();
    const memory: ResourceManagerTab = { id: "memory", label: "What Omega remembers", items: [], canCreate: true, createLabel: "Remember something new", emptyLabel: "Nothing yet." };
    const view = render(<ResourceManager theme={defaultTuiTheme} tabs={[memory]} columns={100} rows={24} onAction={onAction} onClose={() => {}} />);
    expect(rowsInFrame(view.lastFrame())).toEqual(["", "What Omega remembers", "Nothing yet.", "❯ Remember something new", "Up and Down choose · Enter chooses · Esc back"]);
    view.stdin.write("\r");
    await vi.waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith("memory", { id: "new", label: "new" }, "create"));
  });

  it("its line asks before it deletes, and only Enter confirms", async () => {
    const onAction = vi.fn();
    const view = render(
      <ResourceManager
        theme={defaultTuiTheme}
        tabs={tabs}
        columns={100}
        rows={24}
        onAction={onAction}
        onClose={() => {}}
      />,
    );
    view.stdin.write("\x1b[C"); // right arrow → schedules
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("task-1"));
    view.stdin.write("\r");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("❯ Show it"));
    view.stdin.write("\x1b[B\r");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("No, leave it as it is"));
    expect(onAction).not.toHaveBeenCalled();
    await promptTakesEnter();
    view.stdin.write("\x1b[A\r");
    await vi.waitFor(() =>
      expect(onAction).toHaveBeenCalledWith("schedules", tabs[1]!.items[0], "delete"),
    );
  });

  // An Enter that came before the question was on the screen must never be the confirming step.
  it.each([
    ["its line and Enter", "\r\x1b[B\r\r"],
    ["its line and two Enters", "\r\x1b[B\r\r\r"],
  ])("%s in one read ask, and delete nothing", async (_name, keys) => {
    const onAction = vi.fn();
    const view = render(
      <ResourceManager theme={defaultTuiTheme} tabs={tabs} onAction={onAction} onClose={vi.fn()} />,
    );
    view.stdin.write("\x1b[C");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("task-1"));
    view.stdin.write(keys);
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("No, leave it as it is"));
    expect(onAction).not.toHaveBeenCalled();
    await promptTakesEnter();
    view.stdin.write("\x1b[A\r");
    await vi.waitFor(() =>
      expect(onAction).toHaveBeenCalledWith("schedules", tabs[1]!.items[0], "delete"),
    );
  });

  it("Enter held down on the line that deletes something deletes nothing", async () => {
    const onAction = vi.fn();
    const planned: ResourceManagerTab = { ...tabs[1]!, deleteLabel: "Stop it" };
    const view = render(<ResourceManager theme={defaultTuiTheme} tabs={[planned]} columns={100} rows={24} onAction={onAction} onClose={() => {}} />);
    view.stdin.write("\r\x1b[B");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("❯ Stop it"));
    view.stdin.write("\r");
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (let at = 0; at < 40; at += 1) {
      view.stdin.write("\r");
      await new Promise((resolve) => setTimeout(resolve, 35));
    }
    expect(onAction.mock.calls.filter(([, , action]) => action === "delete")).toEqual([]);
  });

  it("Tab and Enter in one read open the thing of the next kind", async () => {
    const onAction = vi.fn();
    const view = render(
      <ResourceManager theme={defaultTuiTheme} tabs={tabs} onAction={onAction} onClose={vi.fn()} />,
    );
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("What do you want to look at?"));
    view.stdin.write("\t\r\r");
    await vi.waitFor(() =>
      expect(onAction).toHaveBeenCalledWith("schedules", tabs[1]!.items[0], "open"),
    );
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a d, once or many times, is the message and deletes nothing", async () => {
    const onAction = vi.fn();
    const onText = vi.fn();
    const view = render(
      <ResourceManager
        theme={defaultTuiTheme}
        tabs={tabs}
        columns={100}
        rows={24}
        onAction={onAction}
        onClose={() => {}}
        onText={onText}
      />,
    );
    view.stdin.write("\x1b[C");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("task-1"));
    for (const _ of [1, 2, 3, 4]) view.stdin.write("d");
    view.stdin.write("dd\r");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onAction).not.toHaveBeenCalled();
    expect(view.lastFrame() ?? "").not.toContain("No, leave it as it is");
    expect(onText.mock.calls.map(([text]) => text).join("")).toBe("dddddd");
  });

  it("shows the tab's delete wording and leaves rows that opt out alone", async () => {
    const onAction = vi.fn();
    const sessionTabs: readonly ResourceManagerTab[] = [
      {
        id: "sessions",
        label: "sessions",
        canDelete: true,
        deleteLabel: "clear this session's transcript",
        items: [
          { id: "s-old", label: "older session", canDelete: false },
          { id: "s-now", label: "open session", status: "current" },
        ],
      },
    ];
    const view = render(
      <ResourceManager
        theme={defaultTuiTheme}
        tabs={sessionTabs}
        columns={100}
        rows={24}
        onAction={onAction}
        onClose={() => {}}
      />,
    );
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("older session"));
    view.stdin.write("\r"); // there is one thing to do with it, so nothing is asked
    await vi.waitFor(() =>
      expect(onAction).toHaveBeenCalledWith("sessions", sessionTabs[0]!.items[0], "open"),
    );
    expect(onAction).not.toHaveBeenCalledWith("sessions", expect.anything(), "delete");

    view.stdin.write("\x1b[B");
    await vi.waitFor(() => expect(view.lastFrame() ?? "").toContain("❯ open session"));
    view.stdin.write("\r\x1b[B\r");
    await vi.waitFor(() =>
      expect(view.lastFrame() ?? "").toContain("❯ No, leave it as it is"),
    );
    await promptTakesEnter();
    view.stdin.write("\x1b[A\r");
    await vi.waitFor(() =>
      expect(onAction).toHaveBeenCalledWith("sessions", sessionTabs[0]!.items[1], "delete"),
    );
  });
});
