/** The name of Omega stands once in a turn, above the first thing that is really drawn, while it is written as well as afterwards. */
import { Box, renderToString } from "ink";
import { cleanup, render } from "ink-testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { MessageLine, hasNoRow } from "./components/MessageLine.js";
import { StreamingAssistant } from "./components/StreamingAssistant.js";
import { plainTuiTheme } from "./theme.js";
import type { TuiMessage } from "./types.js";
import { omegaBegins, omegaIsNext, timeSaid } from "./who-speaks.js";

afterEach(cleanup);

let made = 0;
const row = (
  role: TuiMessage["role"],
  text: string,
  more: Partial<TuiMessage> = {},
): TuiMessage => ({ id: `m${(made += 1)}`, role, text, ...more });
const TOOL = { name: "read_file", state: "ok", detail: "src/cart.js" } as const;
const isDrawn = (message: TuiMessage): boolean => !hasNoRow(message);
const drawChat = (messages: readonly TuiMessage[], columns = 100): string => {
  const begins = omegaBegins(messages, isDrawn);
  return renderToString(
    <Box flexDirection="column">
      {messages.map((message) => (
        <MessageLine
          key={message.id}
          theme={plainTuiTheme}
          message={message}
          columns={columns}
          beginsOmega={begins.has(message)}
        />
      ))}
    </Box>,
    { columns },
  );
};

describe("the name of Omega", () => {
  it("stands once in a turn, above the first step or answer, and again after the person spoke", () => {
    const messages = [
      row("system", "a notice of the start"),
      row("user", "why is it slow?"),
      row("tool", "", { tool: TOOL }),
      row("assistant", "Because of the cart."),
      row("user", "and the mail?"),
      row("assistant", "It can wait."),
      row("assistant", "Shall I?"),
    ];
    expect([...omegaBegins(messages, isDrawn)]).toEqual([messages[2], messages[5]]);
    expect(drawChat(messages).match(/◆/gu)).toHaveLength(2);
  });

  it("waits for a row that is drawn", () => {
    const hidden = row("system", "nothing of this is said", { id: "start-safety-1" });
    const messages = [row("user", "hi"), hidden, row("assistant", "Hello.")];
    expect(hasNoRow(hidden)).toBe(true);
    expect([...omegaBegins(messages, isDrawn)]).toEqual([messages[2]]);
    expect(omegaIsNext(messages.slice(0, 2), isDrawn)).toBe(true);
    expect(omegaIsNext(messages, isDrawn)).toBe(false);
  });

  it("also stands above an answer that nobody asked for, and not above a notice", () => {
    const [notice, answer] = [row("system", "a notice"), row("assistant", "Welcome back.")];
    expect([...omegaBegins([notice, answer], isDrawn)]).toEqual([answer]);
    expect(omegaIsNext([notice], isDrawn)).toBe(true);
    expect(omegaIsNext([row("user", "hi"), notice], isDrawn)).toBe(false);
  });

  it("in an ordinary window its star stands beside the first row, of a sentence, of steps and of code, and takes no row", () => {
    const rowsOf = (message: TuiMessage): string[] =>
      drawChat([row("user", "go"), message], 80)
        .split("\n")
        .slice(2)
        .map((line) => line.trimEnd());
    expect(rowsOf(row("assistant", "Done."))).toEqual(["", "  ◆ Done."]);
    expect(rowsOf(row("tool", "", { tool: TOOL })).slice(0, 2)).toEqual(["", expect.stringMatching(/^ {2}◆ \S/u)]);
    expect(rowsOf(row("assistant", "```\nnpm test\n```"))).toEqual(["", "  ◆ npm test"]);
  });

  it("never stands beside an empty row, whatever Omega says first", () => {
    const first: readonly TuiMessage[] = [
      row("assistant", "Done."),
      row("system", "Omega asks before it edits files. Commands can also change files outside this folder.", { id: "start-safety-2" }),
      row("system", "A sentence of the start.", { id: "before-chat-1" }),
      row("tool", "", { tool: { name: "shell", state: "failed", detail: "npm test", output: "one\ntwo" } }),
      row("tool", "", { toolGroup: [TOOL, { ...TOOL, state: "failed", output: "no such file" }] }),
    ];
    for (const columns of [60, 80, 100, 160])
      for (const message of first) {
        const picture = renderToString(
          <MessageLine theme={plainTuiTheme} message={message} columns={columns} fullscreen beginsOmega />,
          { columns },
        );
        const star = picture.split("\n").find((line) => line.includes("◆"));
        expect(star, `${columns} ${message.id}\n${picture}`).toMatch(/◆ +(?:Omega +)?[^\s]/u);
      }
  });

  it("in a wide window its star stands in the margin beside the first row of a sentence, and takes no row", () => {
    expect(
      drawChat([row("user", "go"), row("assistant", "Done.")])
        .split("\n")
        .slice(2)
        .map((line) => line.trimEnd()),
    ).toEqual(["", "  ◆     Done."]);
  });

  it.each([100, 60, 40])(
    "%i columns: while it is written the answer stands where it will stand",
    (columns) => {
      const text = "The order is saved before the mail goes out, so the mail can wait.\n";
      const { lastFrame } = render(
        <StreamingAssistant
          theme={plainTuiTheme}
          streamingText={text}
          tools={[]}
          columns={columns}
          activityLine
          beginsOmega
        />,
      );
      const settled = renderToString(
        <MessageLine
          theme={plainTuiTheme}
          message={row("assistant", text)}
          columns={columns}
          beginsOmega
        />,
        { columns },
      );
      const lines = (frame: string): string[] =>
        frame
          .trimEnd()
          .split("\n")
          .map((line) => line.trimEnd());
      // Only the star is missing: while Omega works it is beside the live row.
      expect(lines(lastFrame() ?? "").slice(0, lines(settled).length)).toEqual(
        lines(settled.replace("◆", " ")),
      );
      expect(settled).toContain("◆");
      expect(lastFrame()).not.toContain("◆");
    },
  );

  it("the name counts among the rows that the running answer may take", () => {
    const text = `${Array.from({ length: 40 }, (_, line) => `line ${line}`).join("\n\n")}\n`;
    for (const maxRows of [3, 5, 6, 8, 12, 20]) {
      const { lastFrame, unmount } = render(
        <StreamingAssistant
          theme={plainTuiTheme}
          streamingText={text}
          tools={[]}
          columns={60}
          maxRows={maxRows}
          activityLine
          beginsOmega
        />,
      );
      expect((lastFrame() ?? "").split("\n").length, `${maxRows} rows`).toBeLessThanOrEqual(
        maxRows,
      );
      unmount();
    }
  });
});

describe("when something was said", () => {
  const at = (...day: Parameters<typeof Date.UTC>): number =>
    new Date(...(day as [number, number, number, number, number])).getTime();
  it("is the hour today, with the day before that", () => {
    const now = at(2026, 11, 27, 9, 0);
    expect(timeSaid(at(2026, 11, 27, 8, 5), now)).toBe("08:05");
    expect(timeSaid(at(2026, 11, 26, 21, 37), now)).toBe("26 Dec, 21:37");
    expect(timeSaid(at(2025, 0, 2, 0, 0), now)).toBe("2 Jan 2025, 00:00");
    expect(timeSaid(undefined, now)).toBeUndefined();
    expect(timeSaid(Number.NaN, now)).toBeUndefined();
  });
});
