/** What a yes covers stands whole on the card, in every window that takes the yes, and no page of a card is higher than its place. */
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTrustCeremony } from "../../directory-trust.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { noAnswerBefore, ownPromptTime } from "../prompt-ready.test-helper.js";
import { defaultTuiTheme, plainTuiTheme } from "../theme.js";
import type { TuiApprovalRequest } from "../types.js";
import { ApprovalOverlay } from "./ApprovalOverlay.js";
import { approvalCardRowBudget } from "./approval-card-layout.js";
import { cardsOfTheGate } from "./approval-small-window.test-helper.js";
import { TRUST_MEANS, TrustPrompt } from "./TrustPrompt.js";

vi.setConfig({ testTimeout: 60_000 });
const { render, cleanup } = createTrackedInkRenderer();
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const rowsOf = (frame: string | undefined): string[] => (frame ?? "").replace(ANSI, "").split("\n");
const flat = (frame: string | undefined): string =>
  rowsOf(frame)
    .join(" ")
    .replace(/[│╭╮╰╯─▄▀]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the question about a folder", () => {
  const FOLDER = "/home/another/work/for-customers/of-this-year/the-large-shop-of-the-north/shop";
  const MEANINGS = Object.values(TRUST_MEANS).map((rows) => rows.join(" "));
  const SIZES = [40, 46, 60].flatMap((columns) =>
    [12, 13, 14, 16].map((rows) => [columns, rows] as const),
  );
  it.each(SIZES)(
    "says all that a yes means, and whose folder it is, at %i by %i",
    async (columns, rows) => {
      const view = render(
        <TrustPrompt
          theme={defaultTuiTheme}
          ceremony={buildTrustCeremony({ workspaceRoot: FOLDER, homeDir: "/home/another" })}
          columns={columns}
          rows={rows}
          onDecide={() => undefined}
        />,
      );
      await pause(60); // drawn again with the rows that it measured
      const frame = flat(view.lastFrame());
      expect(frame).toContain("❯ Yes");
      expect(
        MEANINGS.some((words) => frame.includes(words)),
        frame,
      ).toBe(true);
      expect(frame.replace(/[↳ ]/gu, "")).toMatch(/\/home.*\/shop/u);
    },
  );
});

describe("a card", () => {
  let cards: Awaited<ReturnType<typeof cardsOfTheGate>>;
  beforeAll(async () => {
    cards = await cardsOfTheGate();
  });
  beforeEach(() => {
    ownPromptTime();
    noAnswerBefore();
  });

  it("keeps the whole words of its answers where shorter ones save no row", async () => {
    const view = render(
      <ApprovalOverlay
        theme={defaultTuiTheme}
        onDecide={vi.fn()}
        motion="off"
        request={cards["many lines"]}
        columns={120}
        rows={34}
      />,
    );
    await pause(20);
    expect(flat(view.lastFrame())).toContain(
      "Yes, and all edits in shop in this chat, also of what npm test runs",
    );
  });

  it.each([
    ["with a surface", defaultTuiTheme],
    ["with a frame", plainTuiTheme],
  ])("of a script opens its text in no more rows than it has, %s", async (_name, theme) => {
    const request: TuiApprovalRequest = {
      id: "script",
      command: "orchestration script (60 lines)",
      kind: "orchestration-script",
      risk: "moderate",
      fromLocalGate: true,
      allowedDecisions: ["deny", "once"],
      detail: Array.from({ length: 60 }, (_, line) => `await agent("step ${line + 1}")`).join("\n"),
    };
    for (const rows of [24, 30, 34, 40]) {
      const view = render(
        <ApprovalOverlay
          theme={theme}
          onDecide={vi.fn()}
          motion="off"
          request={request}
          columns={120}
          rows={rows}
        />,
      );
      await pause(20);
      vi.advanceTimersByTime(2_500);
      view.stdin.write("v");
      await vi.waitFor(() => expect(flat(view.lastFrame())).toMatch(/lines 1–\d+ of \d+/u));
      expect(rowsOf(view.lastFrame()).length, `${rows}`).toBeLessThanOrEqual(
        approvalCardRowBudget(rows),
      );
      cleanup();
    }
  });
});
