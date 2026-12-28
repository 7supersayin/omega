import { beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { CommandPalette } from "./CommandPalette.js";
import { defaultTuiTheme } from "../theme.js";
import { allSlashCommandEntries, type TuiSlashCommandInfo } from "../slash.js";
import { SLASH_MENU_FIRST, slashMenuOffers } from "../slash-menu-words.js";
import { rowsInFrame } from "./list-frame.test-helper.js";

const CMDS: TuiSlashCommandInfo[] = [
  {
    name: "/review",
    summary: "code-review a diff",
    usage: "/review [--uncommitted|--staged|scope]",
    acceptsArgs: true,
    category: "workflow",
    categoryLabel: "Workflow and Code",
    effectLabel: "asks the AI",
    safetyLabel: "Starts a model turn",
    examples: ["/review --staged"],
    safeNext: ["/diff --json"],
  },
  { name: "/forge", summary: "agent builds its own tools" }
];

// The full command list loads its modules on first use. That is setup, not part of what a test here measures.
beforeAll(async () => {
  await allSlashCommandEntries();
}, 60_000);

describe("CommandPalette", () => {
  it("is a title, two columns and one hint; Enter gives back the marked command", async () => {
    const onSelect = vi.fn();
    const { lastFrame, stdin } = render(<CommandPalette theme={defaultTuiTheme} commands={CMDS} onSelect={onSelect} onCancel={() => {}} columns={80} />);
    expect(rowsInFrame(lastFrame()).slice(1)).toEqual([
      "Commands",
      "❯ /review   Code-review a diff",
      "/forge    Agent builds its own tools",
      "Up and Down choose · Enter chooses · Type to search · Esc back",
    ]);
    stdin.write("\x1B[B");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("❯ /forge"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith(CMDS[1]));
  });

  it("says when nothing is found", async () => {
    const { lastFrame, stdin } = render(<CommandPalette theme={defaultTuiTheme} commands={CMDS} onSelect={() => {}} onCancel={() => {}} columns={80} />);
    stdin.write("qqqqq");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain('Nothing found for "qqqqq".'));
    expect(lastFrame() ?? "").not.toContain("Enter chooses");
  });

  it("opens in the order of the menu of /, with one plain sentence a row", async () => {
    const commands = await allSlashCommandEntries();
    const frame = render(<CommandPalette theme={defaultTuiTheme} commands={commands} onSelect={() => {}} onCancel={() => {}} columns={100} rows={40} />).lastFrame() ?? "";
    const rows = [...frame.matchAll(/^ *(?:❯ )?\/([\w-]+) {2,}(.*?) *$/gmu)];
    expect(rows.map((row) => `/${row[1]}`)).toEqual(SLASH_MENU_FIRST.slice(0, 10));
    expect(rows[0]?.[2]).toBe("Choose the AI model");
  });

  it("never wraps a row: one line per command, gutter intact, at narrow widths", () => {
    const wordy: TuiSlashCommandInfo[] = [
      { name: "/actions-x", summary: "show after-turn copy, review, verify, and handoff shortcuts", category: "extension", categoryLabel: "Extensions" },
      { name: "/activity-x", summary: "show loading states, active-turn queue behavior, and interrupt commands", category: "extension", categoryLabel: "Extensions" },
      { name: "/ask-x", summary: "ask/read-only mode prompt", category: "extension", categoryLabel: "Extensions" },
    ];
    for (const columns of [56, 64, 72, 100]) {
      const frame = render(
        <CommandPalette theme={defaultTuiTheme} commands={wordy} onSelect={() => {}} onCancel={() => {}} columns={columns} />
      ).lastFrame() ?? "";
      const lines = frame.split("\n");
      const rowLines = lines.filter((line) => /^ *(?:❯ )?\/(actions|activity|ask)-x\b/u.test(line));
      // One line per command — a wrapped row would produce a second, gutter-less fragment.
      expect(rowLines.length, `columns=${columns}`).toBe(3);
      // No orphaned continuation: the tail words of the long summaries never appear alone on a line.
      for (const line of lines) {
        expect(line.trim(), `orphan at columns=${columns}`).not.toBe("handoff shortcuts");
        expect(line.trim(), `orphan at columns=${columns}`).not.toBe("commands");
      }
    }
  });

  // TUI-B09 (X19; audit p22-palette, PWR-06). The real command list, as the App passes it: at 60x20 the palette
  // was 21 lines and its search line scrolled off the top; Basics held 54 commands; "perm" listed /bug, /color
  // and /effort after the one name match.
  it("fits the terminal: at most rows - 2 lines, its title and its keys among them, at 60x20 and 80x24", async () => {
    const commands = await allSlashCommandEntries();
    for (const [columns, rows] of [[60, 20], [80, 24], [100, 30], [60, 12]] as const) {
      const frame = render(
        <CommandPalette theme={defaultTuiTheme} commands={commands} onSelect={() => {}} onCancel={() => {}} columns={columns} rows={rows} />
      ).lastFrame() ?? "";
      expect(frame.split("\n").length, `${columns}x${rows}:\n${frame}`).toBeLessThanOrEqual(rows - 2);
      const lines = rowsInFrame(frame);
      expect(lines[1], `${columns}x${rows}`).toMatch(/^Commands +1 to \d+ of \d+$/u);
      expect(lines.at(-1), `${columns}x${rows}`).toMatch(/Type to search · Esc back$/u);
    }
  });

  it("keeps every result reachable with ↓ when fewer rows fit", async () => {
    const commands = await allSlashCommandEntries();
    const { lastFrame, stdin } = render(
      <CommandPalette theme={defaultTuiTheme} commands={commands} onSelect={() => {}} onCancel={() => {}} columns={60} rows={12} />
    );
    const first = (lastFrame() ?? "").split("\n").filter((line) => /^ *(?:❯ )?\/\w/u.test(line));
    expect(first.length).toBeLessThan(10);
    for (let i = 0; i < 2 * first.length; i += 1) stdin.write("\x1B[B");
    await vi.waitFor(() => {
      const rowsNow = (lastFrame() ?? "").split("\n").filter((line) => /^ *(?:❯ )?\/\w/u.test(line));
      expect(rowsNow).toHaveLength(first.length);
      expect(rowsNow.filter((line) => line.trim().startsWith("❯ "))).toHaveLength(1);
      expect(rowsNow).not.toContain(first[0]);
    });
  });

  it("reaches every command with ↓, then Enter runs the last", async () => {
    const commands = await allSlashCommandEntries();
    const count = commands.filter((command) => command.isAlias !== true && slashMenuOffers(command)).length;
    const onSelect = vi.fn();
    const { lastFrame, stdin } = render(
      <CommandPalette theme={defaultTuiTheme} commands={commands} onSelect={onSelect} onCancel={() => {}} columns={100} rows={40} />
    );
    const marked = () => /^ *❯ \/([\w-]+)/mu.exec(lastFrame() ?? "")?.[1];
    const seen = [marked()];
    for (let press = 1; press < count; press += 1) {
      stdin.write("\x1B[B");
      await vi.waitFor(() => expect(marked()).not.toBe(seen.at(-1)));
      seen.push(marked());
    }
    expect(new Set(seen).size).toBe(count);
    const rowsOnScreen = (lastFrame() ?? "").split("\n").filter((line) => /^ *(?:❯ )?\/\w/u.test(line));
    expect(rowsOnScreen).toHaveLength(10);
    expect(rowsOnScreen.at(-1)).toMatch(/^ *❯ /u);
    stdin.write("\x1B[B");
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(onSelect.mock.calls[0]![0].name).toBe(`/${seen.at(-1)}`);
  }, 60_000);

  // TUI-B09 repair check, LOW R1: no cap on results. A search with more than twelve hits is walked past its
  // twelfth row; a 12-row cap (filteredResults.slice(0, 12)) would stop the selection there.
  it("reaches a search result past the twelfth with ↓: se has more than twelve hits", async () => {
    const commands = await allSlashCommandEntries();
    const { lastFrame, stdin } = render(
      <CommandPalette theme={defaultTuiTheme} commands={commands} onSelect={() => {}} onCancel={() => {}} columns={100} rows={40} />
    );
    const selectedName = () => /^ *❯ \/([\w-]+)/mu.exec(lastFrame() ?? "")?.[1];
    stdin.write("se");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Search: se▏"));
    const seen = [selectedName()];
    for (let press = 1; press <= 13; press += 1) {
      stdin.write("\x1B[B");
      await vi.waitFor(() => expect(selectedName()).not.toBe(seen.at(-1)));
      seen.push(selectedName());
    }
    expect(new Set(seen).size).toBe(14);
  });

  it("ranks a name match first when searching: perm → /permissions, /permission-profile, then the /permission-mode alias of /mode", async () => {
    const commands = await allSlashCommandEntries();
    const { lastFrame, stdin } = render(
      <CommandPalette theme={defaultTuiTheme} commands={commands} onSelect={() => {}} onCancel={() => {}} columns={100} rows={40} />
    );
    stdin.write("perm");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Search: perm▏"));
    const names = (lastFrame() ?? "").split("\n")
      .map((line) => /^ *(?:❯ )?\/([\w-]+)/u.exec(line)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(names.slice(0, 3)).toEqual(["permissions", "permission-profile", "mode"]);
    expect(names).not.toContain("experimental");
    expect(names).not.toContain("fewer-permission-prompts");
  });
});


describe("DX8-CORE-06 palette paste", () => {
  it.each(["combined", "split"])("consumes %s paste framing and leaves the command selectable", async (mode) => {
    const command: TuiSlashCommandInfo = { name: "/model", summary: "select a model" };
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const { stdin, lastFrame, unmount } = render(<CommandPalette theme={defaultTuiTheme} commands={[command]} onSelect={onSelect} onCancel={onCancel} />);
    try {
      if (mode === "combined") stdin.write("\x1b[200~model\x1b[201~");
      else { stdin.write("\x1b[200~"); stdin.write("model"); stdin.write("\x1b[201~"); }
      await vi.waitFor(() => {
        expect(lastFrame() ?? "").toContain("Search: model▏");
        expect(lastFrame() ?? "").not.toMatch(/20[01]~/);
        expect(lastFrame() ?? "").toContain("❯ /model");
      });
      expect(onSelect).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
      stdin.write("\r");
      await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith(command));
    } finally { unmount(); }
  });
  it("never treats pasted Enter or Ctrl-C as palette actions", async () => {
    const onSelect = vi.fn(); const onCancel = vi.fn();
    const { stdin, lastFrame, unmount } = render(<CommandPalette theme={defaultTuiTheme} commands={[{ name: "/model", summary: "select a model" }]} onSelect={onSelect} onCancel={onCancel} />);
    try {
      stdin.write("\x1b[200~"); stdin.write("model"); stdin.write("\r"); stdin.write("\u0003"); stdin.write("\x1b[201~");
      await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Search: model▏"));
      expect(onSelect).not.toHaveBeenCalled(); expect(onCancel).not.toHaveBeenCalled();
      stdin.write("\x1b"); // ends the search, as in every list
      await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain("Search: "));
      expect(onCancel).not.toHaveBeenCalled();
      stdin.write("\x1b");
      await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    } finally { unmount(); }
  });
});
