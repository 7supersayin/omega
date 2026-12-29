import { afterEach, describe, expect, it, vi } from "vitest";
import { CONSENT_SHORTCUT_ARM_MS } from "../consent-gesture.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { PassThrough } from "node:stream";
import { render as renderInk, Text } from "ink";
import { defaultTuiTheme, plainTuiTheme } from "../theme.js";
import type { MigrationPlan } from "../../../migrate/types.js";
import { FUTURE_AGI_PLANS } from "../../../auth/plans.js";
import { cellWidth } from "../../cell-width.js";
import { MigrateWizardOverlay } from "./MigrateWizardOverlay.js";
import { SessionPicker } from "./SessionPicker.js";
import { SubscribeCardOverlay } from "./SubscribeCardOverlay.js";
import { deleteLastWord, PickList, searchRows, type PickListProps, type PickRow } from "./PickList.js";
import { rowsInFrame } from "./list-frame.test-helper.js";
import { ListFrame, ListRow } from "./ListFrame.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

const DOWN = "\u001b[B";
const UP = "\u001b[A";
const ESC = "\u001b";
const FRUIT: readonly PickRow[] = ["Apple", "Banana", "Cherry"].map((words) => ({
  id: words.toLowerCase(),
  words,
}));

function list(props: Partial<PickListProps> = {}) {
  const onPick = vi.fn(() => "closed" as const);
  const onBack = vi.fn();
  const element = (more: Partial<PickListProps> = {}) => (
    <PickList
      theme={defaultTuiTheme}
      title="Which one?"
      rows={FRUIT}
      columns={80}
      terminalRows={30}
      onPick={onPick}
      onBack={onBack}
      {...props}
      {...more}
    />
  );
  const view = render(element());
  return {
    ...view,
    onPick,
    onBack,
    again: (more: Partial<PickListProps>) => view.rerender(element(more)),
    frame: () => view.lastFrame() ?? "",
  };
}
const marked = (frame: string): string =>
  rowsInFrame(frame)
    .find((line) => line.includes("❯"))
    ?.replace("❯", "")
    .trim() ?? "";

describe("Ctrl-W and Ctrl-U in a search", () => {
  it.each([
    ["one two", "one "],
    ["one two  ", "one "],
    ["one", ""],
    ["   ", ""],
    ["", ""],
    ["eins größe😀", "eins "],
  ])("%j becomes %j", (before, after) => expect(deleteLastWord(before)).toBe(after));

  it("take the last word, and all of it, in a list", async () => {
    const { stdin, frame } = list();
    stdin.write("ban ana");
    await vi.waitFor(() => expect(frame()).toContain("ban ana"));
    stdin.write("\u0017");
    await vi.waitFor(() => expect(frame()).not.toContain("ana▏"));
    expect(frame()).toContain("ban");
    expect(frame()).toContain("Banana");
    expect(frame()).not.toContain("Cherry");
    stdin.write("\u0015");
    await vi.waitFor(() => expect(frame()).toContain("Cherry"));
  });

  it("do the same in the list of saved chats", async () => {
    const chat = (id: string, title: string) => ({ id, title, turns: 2, createdAt: "2026-06-22T09:00:00Z", current: false });
    const view = render(
      <SessionPicker
        theme={defaultTuiTheme}
        sessions={[chat("a1", "red apple"), chat("b2", "red cherry")]}
        now={Date.parse("2026-06-23T12:00:00Z")}
        onResume={() => {}}
        onCancel={() => {}}
      />,
    );
    const frame = () => view.lastFrame() ?? "";
    view.stdin.write("red app");
    await vi.waitFor(() => expect(frame()).not.toContain("red cherry"));
    view.stdin.write("\u0017");
    await vi.waitFor(() => expect(frame()).toContain("red cherry"));
    view.stdin.write("app");
    await vi.waitFor(() => expect(frame()).not.toContain("red cherry"));
    view.stdin.write("\u0015");
    await vi.waitFor(() => expect(frame()).toContain("red cherry"));
  });
});

describe("the tables of /subscribe and /migrate use the width of the window", () => {
  const open: { unmount(): void }[] = [];
  afterEach(() => open.splice(0).forEach((view) => view.unmount()));
  /** The testing library draws on 100 columns whatever the window has. */
  const drawn = (screen: Parameters<typeof render>[0], columns: number): string => {
    let frame = "";
    const stdout = Object.assign(new PassThrough(), { columns, rows: 60, isTTY: true });
    stdout.write = (text: unknown) => ((frame = String(text)), true);
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin, ref: () => stdin, unref: () => stdin });
    open.push(renderInk(screen, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, patchConsole: false, exitOnCtrlC: false }));
    return withoutLinks(frame);
  };
  const withoutLinks = (frame: string): string => frame.replace(/\u001b\]8;[^\u0007\u001b]*(?:\u0007|\u001b\\)/gu, "");
  const fits = (frame: string, columns: number): void => {
    const rows = frame.split("\n").filter((line) => line.includes("│"));
    // Nothing is drawn over the right edge of the frame.
    expect(new Set(rows.map((line) => cellWidth(line.trimEnd())))).toHaveProperty("size", 1);
    for (const line of frame.split("\n")) expect(cellWidth(line), line).toBeLessThanOrEqual(columns);
  };
  /** All words of the frame, whatever row they stand in. */
  const words = (frame: string): string => frame.replace(/[│\s]+/gu, " ");
  const plans = (activePlan: string, columns: number): string =>
    drawn(
      <SubscribeCardOverlay
        theme={plainTuiTheme}
        columns={columns}
        data={{ authenticated: true, activePlan, subscribeUrl: "https://a.example/plans", topUpUrl: "https://a.example/credit" }}
      />,
      columns,
    );

  it.each([110, 80, 60, 40].flatMap((columns) => FUTURE_AGI_PLANS.map((plan) => [columns, plan.id] as const)))(
    "at %i columns /subscribe says whole what every plan includes, with %s in use",
    (columns, active) => {
      const frame = plans(active, columns);
      fits(frame, columns);
      for (const plan of FUTURE_AGI_PLANS)
        expect(words(frame)).toContain(`${plan.id === active ? "your plan · " : ""}${plan.includedSummary}`);
    },
  );

  it("a plan whose words fit beside its price stays one row", () => {
    const row = plans("team", 160).split("\n").find((line) => line.includes("Enterprise"));
    expect(row).toContain("dedicated SLA · VPC/BYOC");
  });

  const row = (fromDisplay: string, toTarget: string, detail: string) =>
    ({ sourceId: "claude-code", sourceLabel: "Claude Code", category: "instructions", fromDisplay, toTarget, detail }) as const;
  const migrate = (rows: MigrationPlan["rows"], columns: number): string =>
    drawn(
      <MigrateWizardOverlay
        theme={plainTuiTheme}
        columns={columns}
        plan={{ workspaceRoot: "/w", selectedSources: ["claude-code"], rows, targetFiles: [], instructions: [], mcpServers: [], rulesAndHooks: [], frameworkConfigs: [] }}
      />,
      columns,
    );

  it("at 110 columns /migrate shows a path of more than 32 cells whole, where the others leave room", () => {
    const from = ".claude/commands/release/check-the-packages.md"; // 46 cells
    const frame = migrate([row(from, "AGENTS.md", "12 lines (340 chars)")], 110);
    fits(frame, 110);
    expect(frame).toContain(`${from} → AGENTS.md  12 lines (340 chars)`);
    const other = migrate([row("CLAUDE.md", `.omega/${from}`, "12 lines (340 chars)")], 110);
    expect(other).toContain(`CLAUDE.md → .omega/${from}  12 lines (340 chars)`);
  });

  it.each([110, 80, 40])("at %i columns two long names share the room, and the arrows stand below each other", (columns) => {
    const frame = migrate([row("a".repeat(90), "b".repeat(90), "x".repeat(200)), row("short", "small", "y")], columns);
    fits(frame, columns);
    const arrows = frame.split("\n").filter((line) => line.includes("→"));
    expect(arrows).toHaveLength(2);
    expect(arrows[0]!.indexOf("→")).toBe(arrows[1]!.indexOf("→"));
    const [a, b, x] = ["a", "b", "x"].map((sign) => arrows[0]!.split(sign).length - 1);
    expect(Math.abs(a! - b!)).toBeLessThanOrEqual(1);
    if (columns === 110) {
      expect(a).toBeGreaterThan(31); // it was cut to 31 and an ellipsis in every window
      expect(x).toBeGreaterThan(10);
    }
  });
});

describe("PickList", () => {
  it("has a title, its lines and one hint", () => {
    const { frame } = list();
    expect(frame()).toContain("Which one?");
    expect(marked(frame())).toBe("Apple");
    expect(frame()).toContain("Enter chooses · Esc back");
    expect(rowsInFrame(frame()).slice(1)).toEqual(["Which one?", "❯ Apple", "Banana", "Cherry", "Up and Down choose · Enter chooses · Esc back"]);
    expect(frame()).not.toMatch(/\b1\./u);
  });

  it("behind the Enter that opened it, an Enter takes nothing until the list has stood for a moment", async () => {
    const { stdin, frame, onPick } = list({ afterEnter: true });
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("this had only just opened"));
    expect(onPick).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, CONSENT_SHORTCUT_ARM_MS + 50));
    stdin.write("\r");
    await vi.waitFor(() => expect(onPick).toHaveBeenCalledWith("apple", ""));
  });

  it("behind that Enter an arrow or a letter shows that the next one is meant for the list", async () => {
    for (const [key, id, typed] of [
      [DOWN, "banana", ""],
      ["ch", "cherry", "ch"],
    ] as const) {
      const { stdin, frame, onPick, unmount } = list({ afterEnter: true });
      stdin.write(key);
      await vi.waitFor(() => expect(marked(frame()).toLowerCase()).toBe(id));
      stdin.write("\r");
      await vi.waitFor(() => expect(onPick).toHaveBeenCalledWith(id, typed));
      unmount();
    }
  });

  it("Up and Down move, from the first line to the last one and back, and Enter takes the marked line", async () => {
    const { stdin, frame, onPick } = list();
    stdin.write(UP);
    await vi.waitFor(() => expect(marked(frame())).toBe("Cherry"));
    stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toBe("Apple"));
    stdin.write(DOWN);
    stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toBe("Cherry"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onPick).toHaveBeenCalledWith("cherry", ""));
  });

  it("typing leaves the lines that hold it; Esc takes the text away first and goes back second", async () => {
    const { stdin, frame, onBack, onPick } = list();
    stdin.write("an");
    await vi.waitFor(() => expect(frame()).toContain("Search: an"));
    expect(marked(frame())).toBe("Banana");
    expect(frame()).not.toContain("Cherry");
    stdin.write(ESC);
    await vi.waitFor(() => expect(frame()).toContain("Cherry"));
    expect(onBack).not.toHaveBeenCalled();
    stdin.write("cherry\r"); // typed ahead in one read: Enter takes what the text found
    await vi.waitFor(() => expect(onPick).toHaveBeenCalledWith("cherry", "cherry"));
  });

  it("Esc without typed text goes back", async () => {
    const { stdin, onBack } = list();
    stdin.write(ESC);
    await vi.waitFor(() => expect(onBack).toHaveBeenCalledOnce());
  });

  it("digits are text: a name can begin with one, and no line is taken by a number nobody sees", async () => {
    const { stdin, frame, onPick } = list({ rows: [...FRUIT, { id: "4o", words: "gpt-4o" }] });
    stdin.write("4");
    await vi.waitFor(() => expect(marked(frame())).toBe("gpt-4o"));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("never shows a pasted key", async () => {
    const { stdin, frame } = list();
    stdin.write("\u001b[200~sk-ant-api03-FAKEfakeFAKEfakeFAKEfake\u001b[201~");
    await vi.waitFor(() => expect(frame()).toContain("looks like a key"));
    expect(frame()).not.toContain("FAKEfake");
    expect(frame()).toContain("Cherry");
  });

  it("shows nothing of a key that comes letter by letter, or in pieces", async () => {
    for (const pieces of [[..."sk-ant-api03-FAKEfake"], ["sk-ant-", "api03-FAKE", "fakeFAKE"]]) {
      const { stdin, frame, frames, unmount } = list();
      for (const piece of pieces) stdin.write(piece);
      await vi.waitFor(() => expect(frame()).toContain("looks like a key"));
      await new Promise((done) => setTimeout(done, 60));
      expect(frames.join("\n")).not.toMatch(/ant|api03|FAKE/u);
      unmount();
    }
  });

  it("keeps the mark on its line when another one comes above it", async () => {
    const { stdin, frame, again, onPick } = list();
    stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toBe("Banana"));
    again({ rows: [{ id: "new", words: "New one" }, ...FRUIT] });
    await vi.waitFor(() => expect(frame()).toContain("New one"));
    expect(marked(frame())).toBe("Banana");
    stdin.write("\r");
    await vi.waitFor(() => expect(onPick).toHaveBeenCalledWith("banana", ""));
  });

  it("shows as many lines as fit, with the mark always among them and the last lines below", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: `${i}`, words: `Line ${i}.` }));
    const { stdin, frame } = list({
      rows,
      terminalRows: 24,
      lastRows: [{ id: "more", words: "Something else" }],
    });
    expect(frame().split("\n").length).toBeLessThanOrEqual(18);
    expect(frame()).toContain("Something else");
    for (let i = 0; i < 30; i += 1) stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toBe("Line 30."));
    expect(frame().split("\n").length).toBeLessThanOrEqual(18);
  });

  it.each([
    [12, 3, 3],
    [12, 4, 2],
    [24, 9, 9],
    [24, 13, 13],
    [24, 14, 12],
  ])("in %s rows, %s lines: %s of them are on the screen", (terminalRows, all, seen) => {
    const rows = Array.from({ length: all }, (_, i) => ({ id: `${i}`, words: `Line ${i}.` }));
    const { frame } = list({ rows, terminalRows });
    expect(frame().match(/Line \d/gu)).toHaveLength(seen);
    expect(/ \d+ more/u.test(frame())).toBe(seen < all);
    expect(frame().split("\n").length).toBeLessThanOrEqual(terminalRows - (terminalRows < 16 ? 4 : 6));
  });

  it("says how many more it has and that typing finds one, wherever the mark stands, and not while something is typed", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: `${i}`, words: `Line ${i}.` }));
    const { stdin, frame } = list({ rows, terminalRows: 24 });
    const shown = frame().split("\n").filter((line) => /Line \d/u.test(line)).length;
    const more = `${60 - shown} more · type a name to find one`;
    expect(frame()).toContain(more);
    expect(frame()).not.toContain("Type to search");
    for (let i = 0; i < 59; i += 1) stdin.write(DOWN);
    await vi.waitFor(() => expect(marked(frame())).toBe("Line 59."));
    expect(frame()).toContain(more);
    stdin.write("line 5");
    await vi.waitFor(() => expect(frame()).toContain("Search: line 5"));
    expect(frame()).not.toContain("type a name");
    expect(marked(frame())).toBe("Line 5.");
  });

  it("says that typing searches it when all of a long list is on the screen", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, words: `Line ${i}.` }));
    const { frame } = list({ rows, terminalRows: 60 });
    expect(frame()).toContain("Type to search");
    expect(frame()).not.toContain("more");
  });

  it("a step back shows it as it was left: with the typed text", async () => {
    const onTyped = vi.fn();
    const { frame, stdin } = list({ typed: "ch", onTyped });
    expect(frame()).toContain("Search: ch");
    expect(marked(frame())).toBe("Cherry");
    stdin.write("e");
    await vi.waitFor(() => expect(onTyped).toHaveBeenLastCalledWith("che"));
  });

  it("a click takes no line, because where it falls is not known", async () => {
    const { stdin, onPick } = list();
    stdin.write("\u001b[<0;1;1M");
    await new Promise((done) => setTimeout(done, 60));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("starts at the line it is told to", () => {
    expect(marked(list({ startAt: "cherry" }).frame())).toBe("Cherry");
  });

  it("opened by itself, it takes no Enter that comes with other typing", async () => {
    const { stdin, frame, onPick } = list({ openedItself: true });
    stdin.write("\r");
    await vi.waitFor(() => expect(frame()).not.toContain("Enter chooses · Esc back"));
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("searchRows", () => {
  it("takes every word, in any order, those that begin with it first", () => {
    const rows = [
      { id: "1", words: "openai/gpt-6", more: "OpenRouter" },
      { id: "2", words: "gpt-6", more: "OpenAI" },
    ];
    expect(searchRows(rows, "gpt").map(({ id }) => id)).toEqual(["2", "1"]);
    expect(searchRows(rows, "router gpt").map(({ id }) => id)).toEqual(["1"]);
    expect(searchRows(rows, "  ")).toBe(rows);
  });
});

describe("a line with samples of colours beside its words", () => {
  it("leaves both sides of the frame, and stands under the words of the others", () => {
    const { lastFrame } = render(
      <ListFrame theme={plainTuiTheme} title="Colours" columns={60} rows={24} foot={<Text>Esc back</Text>}>
        <ListRow theme={plainTuiTheme} isMarked={false} words="ice" more={<Text>███ silver</Text>} />
        <ListRow theme={plainTuiTheme} isMarked words="plain" more={<Text>no colours</Text>} />
        <ListRow theme={plainTuiTheme} isMarked={false} words="words only" />
      </ListFrame>,
    );
    const rows = (lastFrame() ?? "").split("\n").filter((row) => /ice|no colours|words only/u.test(row));
    expect(rows.map((row) => /^│❯?/u.exec(row.trimStart())?.[0])).toEqual(["│", "│❯", "│"]);
    expect(rows.map((row) => row.trimEnd().at(-1))).toEqual(["│", "│", "│"]);
    expect(new Set([rows[0]!.indexOf("ice"), rows[1]!.indexOf("plain"), rows[2]!.indexOf("words only")]).size).toBe(1);
  });
});
