import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { defaultTuiTheme } from "../theme.js";
import { EffortPicker } from "./EffortPicker.js";
import { SpeedPicker } from "./SpeedPicker.js";

const settle = () => new Promise((done) => setTimeout(done, 40));
const plain = { on: false, says: "About 1.5x faster.", short: "about 1.5x faster" };
const open = (speed: Parameters<typeof SpeedPicker>[0]["speed"]) => {
  const calls = { onSpeed: vi.fn(), onModels: vi.fn(), onCancel: vi.fn() };
  return { ...render(<SpeedPicker theme={defaultTuiTheme} speed={speed} {...calls} />), ...calls };
};

describe("the card of /fast", () => {
  it("has the two speeds, marks the one of now, and says what Fast does here", async () => {
    const card = open(plain);
    await settle();
    expect(card.lastFrame()).toMatch(
      /Speed\s+About 1\.5x faster\.[^]*Standard +the usual speed and price +now\n[^]*Fast +about 1\.5x faster/u,
    );
    card.stdin.write("\r");
    await settle();
    expect(card.onCancel).toHaveBeenCalledOnce();
    expect(card.onSpeed).not.toHaveBeenCalled();
  });

  it("Down and Enter turn Fast on, Up and Enter turn it off", async () => {
    const off = open(plain);
    await settle();
    off.stdin.write("\u001B[B");
    await settle();
    off.stdin.write("\r");
    await settle();
    expect(off.onSpeed).toHaveBeenCalledWith(true);
    const on = open({ ...plain, on: true });
    await settle();
    on.stdin.write("\u001B[A");
    await settle();
    on.stdin.write("\r");
    await settle();
    expect(on.onSpeed).toHaveBeenCalledWith(false);
  });

  it("names the models with a faster service where this one has none", async () => {
    const card = open({ ...plain, fasterModels: "claude-opus-5-5" });
    await settle();
    expect(card.lastFrame()).toContain("claude-opus-5-5");
    card.stdin.write("3");
    await settle();
    expect(card.onModels).toHaveBeenCalledOnce();
  });
});

describe("the card of /effort", () => {
  it("has only levels of thinking, marks the one of now, and takes another with Down and Enter", async () => {
    const onLevel = vi.fn();
    const levels = [
      { value: "medium", summary: "in use · balanced" },
      { value: "high", summary: "deeper" },
    ];
    const card = render(
      <EffortPicker
        theme={defaultTuiTheme}
        model="opus"
        levels={levels}
        current="medium"
        onLevel={onLevel}
        onCancel={() => {}}
      />,
    );
    await settle();
    expect(card.lastFrame()).toMatch(/Medium +balanced +now\n[^\n]*High +deeper/u);
    expect(card.lastFrame()).not.toMatch(/fast/iu);
    card.stdin.write("\u001B[B");
    await settle();
    card.stdin.write("\r");
    await settle();
    expect(onLevel).toHaveBeenCalledWith("high");
  });

  it("begins on what holds while nobody has picked a level: Enter changes nothing, and never turns thinking off", async () => {
    const [onLevel, onCancel] = [vi.fn(), vi.fn()];
    const levels = [
      { value: "off", summary: "" },
      { value: "xhigh", summary: "much more" },
    ];
    const card = render(
      <EffortPicker
        theme={defaultTuiTheme}
        model="gpt-6-sol"
        levels={levels}
        onLevel={onLevel}
        onCancel={onCancel}
      />,
    );
    await settle();
    expect(card.lastFrame()).toMatch(
      /❯ Automatic +the model decides itself {2,}now\s[^]*Off [^]*Extra high/u,
    );
    card.stdin.write("\r");
    await settle();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onLevel).not.toHaveBeenCalled();
  });
});
