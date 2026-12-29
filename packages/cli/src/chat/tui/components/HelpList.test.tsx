import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cellWidth } from "../../cell-width.js";
import { defaultTuiTheme } from "../theme.js";
import { HelpList } from "./HelpList.js";

const DOWN = "\u001b[B";
const ESC = "\u001b";
const open: ReturnType<typeof render>[] = [];
afterEach(() => {
  for (const view of open.splice(0)) view.unmount();
});

function show(columns: number, rows: number) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <HelpList
      theme={defaultTuiTheme}
      commands={[]}
      columns={columns}
      rows={rows}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  open.push(view);
  const screen = (): string => view.lastFrame() ?? "";
  const press = async (key: string, until: () => void): Promise<void> => {
    view.stdin.write(key);
    await vi.waitFor(until);
  };
  return { onSelect, onClose, screen, press };
}

describe("/help on the full screen", () => {
  it("shows all of it in a tall window: the wish, and its command beside it", () => {
    const { screen } = show(120, 60);
    for (const words of ["Work with agents", "Files & undo", "Model & speed", "Permissions"])
      expect(screen()).toContain(words);
    expect(screen()).toMatch(/❯ See your agents +\/agents/u);
    expect(screen()).toMatch(/See all commands +\/help all/u);
  });

  it.each([
    [80, 24],
    [60, 20],
    [40, 20],
  ])("fits a window of %i by %i", (columns, rows) => {
    const lines = show(columns, rows).screen().split("\n");
    expect(lines.length).toBeLessThanOrEqual(rows);
    for (const line of lines) expect(cellWidth(line)).toBeLessThanOrEqual(columns);
  });

  it("needs only Down, Enter and Esc", async () => {
    const { onSelect, onClose, screen, press } = show(80, 24);
    await press(DOWN, () => expect(screen()).toMatch(/❯ Stop what Omega is doing/u));
    await press(DOWN, () => expect(screen()).toMatch(/❯ Undo the last changes/u));
    await press("\r", () => expect(onSelect).toHaveBeenCalledWith("/undo"));
    const again = show(80, 24);
    await again.press(ESC, () => expect(again.onClose).toHaveBeenCalledOnce());
    expect(onClose).not.toHaveBeenCalled();
  });
});
