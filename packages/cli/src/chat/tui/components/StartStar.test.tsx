import { cleanup, render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Box, Text } from "ink";
import { STAR_CELLS, type StarSize } from "../start-star.js";
import { forgetStar, StartStar, type StarPhase, type StartStarProps } from "./StartStar.js";

/** Colours are drawn here too: chalk asks for them once, when it is loaded. */
vi.hoisted(() => {
  process.env["FORCE_COLOR"] = "3";
});

const LOOK = { isLight: false, signs: "quarters", colours: "all", ground: [28, 28, 28] } as const;
type Look = StartStarProps["look"];
const start = (
  more: { readonly phase?: StarPhase; readonly look?: Look } = {},
  { columns = 80, size = "small" }: { readonly columns?: number; readonly size?: StarSize } = {},
) => (
  <Box width={columns}>
    <StartStar look={more.look ?? LOOK} size={size} phase={more.phase ?? "moves"} isAtTop wordRows={1} words={() => <Text>Omega</Text>} />
  </Box>
);
const rowsOf = (frame: string | undefined): readonly string[] =>
  (frame ?? "").replace(/\u001b\[[\d;]*m/gu, "").split("\n");
const star = (frame: string | undefined): string =>
  rowsOf(frame)
    .map((row) => row.slice(0, 29))
    .join("\n");
const tick = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
/** React does part of its work between two timers: long enough for that and for the picture that follows. */
const settle = async (): Promise<void> => {
  for (let step = 0; step < 6; step++) await tick(20);
};

beforeEach(() => {
  forgetStar();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the star beside the first words", () => {
  it("is away while a card needs its rows, and the words beside it stay where they are", async () => {
    const ui = render(start({ phase: "printed" }));
    await settle();
    const at = rowsOf(ui.lastFrame()).findIndex((row) => row.includes("Omega"));
    expect(star(ui.lastFrame()).trim()).not.toBe("");
    ui.rerender(start({ phase: "away" }));
    await settle();
    expect(star(ui.lastFrame()).trim()).toBe("");
    expect(rowsOf(ui.lastFrame()).findIndex((row) => row.includes("Omega"))).toBe(at);
  });

  it("moves, rests after seven seconds, and arms no timer afterwards", async () => {
    const ui = render(start());
    await tick(1000);
    const early = star(ui.lastFrame());
    await tick(1500);
    expect(star(ui.lastFrame())).not.toBe(early);
    await tick(6000);
    await settle();
    const rest = star(ui.lastFrame());
    expect(vi.getTimerCount()).toBe(0);
    const count = ui.frames.length;
    await tick(60_000);
    expect(ui.frames).toHaveLength(count);
    expect(star(ui.lastFrame())).toBe(rest);
  });

  it("stands still at once when a key is pressed, in its place of rest", async () => {
    const still = render(start({ phase: "rests" }));
    await tick(100);
    const rest = star(still.lastFrame());
    still.unmount();
    forgetStar();
    const ui = render(start());
    await tick(900);
    expect(star(ui.lastFrame())).not.toBe(rest);
    ui.stdin.write("h");
    await settle();
    expect(star(ui.lastFrame())).toBe(rest);
    expect(vi.getTimerCount()).toBe(0);
    // The chat that takes the place of the first screen does not begin again.
    ui.unmount();
    const next = render(start());
    await tick(900);
    expect(star(next.lastFrame())).toBe(rest);
  });

  it("stands still at once when the window changes its size, whole and without a piece of the larger star beside it", async () => {
    const small = render(start({ phase: "rests" }, { columns: 90 }));
    await tick(100);
    const expected = rowsOf(small.lastFrame());
    small.unmount();
    forgetStar();
    const ui = render(start({}, { columns: 140, size: "large" }));
    await tick(2500);
    expect(rowsOf(ui.lastFrame())).toHaveLength(STAR_CELLS.large.rows);
    ui.stdout.emit("resize");
    ui.rerender(start({}, { columns: 90 }));
    await tick(400); // Ink waits a moment too, before it draws for the new size
    expect(vi.getTimerCount()).toBe(0);
    expect(rowsOf(ui.lastFrame())).toEqual(expected);
  });

  it("waits on the first screen without a timer, and goes on from there in the chat", async () => {
    const first = render(start({ phase: "waits" }));
    await tick(100);
    const waiting = star(first.lastFrame());
    expect(vi.getTimerCount()).toBe(0);
    first.unmount();
    const chat = render(start());
    expect(star(chat.frames[0])).toBe(waiting);
  });

  it("is printed whole and at rest for the scrollback, whatever it did before", async () => {
    const still = render(start({ phase: "rests" }));
    await tick(100);
    const rest = star(still.lastFrame());
    still.unmount();
    forgetStar();
    render(start()).unmount();
    expect(star(render(start({ phase: "printed" })).frames[0])).toBe(rest);
  });

  it("is a line drawing without colour", async () => {
    const ui = render(start({ look: "drawing", phase: "rests" }));
    await tick(100);
    expect(ui.lastFrame()).not.toContain("\u001b[48;");
    expect(star(ui.lastFrame())).toMatch(/[\u2801-\u28ff]/u);
  });
});
