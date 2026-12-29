import { cleanup, render } from "ink-testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { MessageLine } from "./components/MessageLine.js";
import { defaultTuiTheme } from "./theme.js";
import { rowsInFrame } from "./components/list-frame.test-helper.js";
import type { TuiStatus } from "./types.js";
import { type BottomListSeams, BottomLists, useBottomList } from "./use-bottom-list.js";

/** A chat that cannot be saved: one yellow sentence, and the way out is a line in the list under Down. */
afterEach(cleanup);
const DOWN = "\u001b[B";
const ESC = "\u001b";
const ENTER = "\r";
const NEWS = "This chat cannot be saved: the disk is full. You can go on.";

const row = (text: string): string => {
  const view = render(
    <MessageLine
      theme={defaultTuiTheme}
      message={{ id: "sys-chat-saves-1", role: "system", text }}
      columns={100}
    />,
  );
  return view.lastFrame() ?? "";
};

function list(unsaved: BottomListSeams["unsaved"]) {
  const did: string[] = [];
  const seams = {
    theme: defaultTuiTheme,
    columns: 70,
    rows: 30,
    status: { mode: "default", model: "gpt-6-luna" } as TuiStatus,
    motion: "none",
    running: { helpers: 0, works: [], needsYou: 0 },
    tray: { entries: [] },
    team: { boards: { boards: [] } },
    unsaved,
    copyTo: (file: string) => void did.push(`to ${file}`),
    copyElsewhere: () => void did.push("elsewhere"),
  } as unknown as BottomListSeams;
  function List() {
    const [page = { kind: "all" }, turnTo] = useBottomList();
    if (page.kind === "find") return null; // the search has a row of its own
    return <BottomLists {...seams} page={page} turnTo={turnTo} />;
  }
  const view = render(<List />);
  const press = async (...keys: string[]): Promise<void> => {
    for (const key of keys) {
      view.stdin.write(key);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  };
  // eslint-disable-next-line no-control-regex
  return {
    did,
    press,
    screen: () =>
      rowsInFrame((view.lastFrame() ?? "").replace(/\u001b\[[0-9;]*m/gu, "")).join("\n"),
  };
}

describe("a chat that cannot be saved", () => {
  it("says so in the colour of a warning, and that it is saved again like any other row", () => {
    expect(row(NEWS)).toContain(NEWS);
    const saved = "This chat is saved again, with everything in it.";
    expect(row(saved)).toContain(saved);
    if (row("x").includes("\u001b[")) {
      const colour = /\u001b\[38;2;\d+;\d+;\d+m/u;
      expect(colour.exec(row(NEWS))?.[0]).not.toBe(colour.exec(row(saved))?.[0]);
    }
  });

  it("has the way out as the first line under Down", async () => {
    const { screen, press, did } = list({ file: "/mnt/stick/omega-chat.md" });
    expect(screen()).toMatch(/❯ Save a copy elsewhere\n *All steps of this chat/u);
    await press(ENTER);
    expect(screen()).toMatch(
      /Save a copy elsewhere\n *\/mnt\/stick\/omega-chat\.md\n\s*❯ Save it there\n *Name another place\n *Go on without a copy/u,
    );
    await press(ESC);
    expect(screen()).toMatch(/❯ Save a copy elsewhere\n *All steps/u);
    await press(ENTER, ENTER);
    expect(did).toEqual(["to /mnt/stick/omega-chat.md"]);
  });

  it("asks for a place when Omega knows none", async () => {
    const { screen, press, did } = list({});
    await press(ENTER);
    expect(screen()).toMatch(
      /Omega knows no place on another disk\. Name a folder there\.\n\s*❯ Name another place/u,
    );
    await press(ENTER);
    expect(did).toEqual(["elsewhere"]);
  });

  it("has no such line while the chat is saved", async () => {
    const { screen, press } = list(undefined);
    await press(DOWN);
    expect(screen()).not.toContain("Save a copy");
  });
});
