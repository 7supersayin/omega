/** The list behind Down in a window with few rows left for it: nothing is left out without a word. */
import { cleanup, render } from "ink-testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { defaultTuiTheme } from "../theme.js";
import { BottomList } from "./BottomList.js";

afterEach(cleanup);

const DOWN = "\u001b[B";
const LINES = [
  "npm run dev",
  "All steps",
  "The whole chat",
  "Files",
  "Model",
  "What Omega may do",
  "Context",
  "Find words",
];

function open(rows: number) {
  const view = render(
    <BottomList
      theme={defaultTuiTheme}
      title="Running now"
      choices={LINES.map((text) => ({ id: text, text, onChoose: () => undefined }))}
      columns={80}
      rows={rows}
      onBack={() => undefined}
      paste={{ isOpen: () => false, push: () => undefined }}
    />,
  );
  // eslint-disable-next-line no-control-regex
  const screen = (): string => (view.lastFrame() ?? "").replace(/\u001b\[[0-9;]*m/gu, "");
  return {
    screen,
    stdin: view.stdin,
    shown: () => LINES.filter((text) => screen().includes(text)),
  };
}

it("shows every line where there is room, and counts none", () => {
  const { screen, shown } = open(15);
  expect(shown()).toEqual(LINES);
  expect(screen()).not.toMatch(/\d+ to \d+ of/u);
});

it("says that there are more, and Down reaches the last one", async () => {
  const { screen, stdin, shown } = open(13);
  expect(shown()).toEqual(LINES.slice(0, 6));
  expect(screen()).toContain("1 to 6 of 8");
  for (let at = 1; at < LINES.length; at += 1) {
    stdin.write(DOWN);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  await vi.waitFor(() => expect(screen()).toContain("3 to 8 of 8"));
  expect(shown()).toEqual(LINES.slice(2));
});

it("leaves the rows at the bottom and one row of the chat in the window", () => {
  for (let rows = 12; rows < 30; rows += 1) {
    const height = open(rows).screen().split("\n").length;
    // Two rows at the bottom, one of the chat.
    expect(height + 3, `${rows} rows`).toBeLessThanOrEqual(rows);
    cleanup();
  }
});
