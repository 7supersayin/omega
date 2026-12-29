import { describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { TranscriptPager } from "./TranscriptPager.js";
import { defaultTuiTheme } from "../theme.js";
import {
  buildTranscriptEntries,
  pagerFooterHint,
  pagerPositionLine,
  quoteAnswerText,
  quoteReceiptLine,
  type TranscriptSource,
} from "../transcript-source.js";
import type { TuiMessage } from "../types.js";

let seq = 0;
function msg(role: TuiMessage["role"], text: string, tool?: TuiMessage["tool"]): TuiMessage {
  seq += 1;
  return { id: `p${seq}`, role, text, ...(tool !== undefined ? { tool } : {}) };
}

function sourceOf(live: readonly TuiMessage[], durable?: readonly TuiMessage[]): TranscriptSource {
  return buildTranscriptEntries(live, durable);
}

const noop = (): void => {};

describe("TranscriptPager (Ctrl-T overlay)", () => {
  it("renders numbered entries with the FULL tool output (retro-expand) + honest provenance", () => {
    const output = Array.from({ length: 12 }, (_, i) => `tool out ${i + 1}`).join("\n");
    const source = sourceOf([
      msg("user", "run it"),
      msg("tool", "", { name: "bash", state: "ok", detail: "pnpm test", output, elapsedMs: 2100 }),
      msg("assistant", "done"),
    ]);
    const { lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={false}
        rows={40}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("transcript · 3 entries");
    expect(frame).toContain("nothing in the saved record yet"); // no durable record — never claimed
    expect(frame).toContain("1 · user");
    expect(frame).toContain("2 · tool ✓ bash");
    for (let i = 1; i <= 12; i += 1) {
      expect(frame).toContain(`tool out ${i}`); // the scrollback card truncates; the pager never does
    }
    expect(frame).toContain("/copy <n>");
  });

  it("claims the saved record only when it contributed, and marks RAW mode in the header", () => {
    const source = sourceOf([msg("user", "hi")], [msg("user", "hi")]);
    const { lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={10}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("from the saved session record");
    expect(frame).toContain("· RAW");
    expect(frame).toContain("· saved");
  });

  it("wraps long lines by default and lets no-wrap mode scroll to the tail", async () => {
    const text = `${"x".repeat(56)} tail-visible`;
    const source = sourceOf([msg("assistant", text)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        columns={24}
        rows={20}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("tail-visible"));

    stdin.write("w");
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain("tail-visible"));

    for (let i = 0; i < 4; i += 1) stdin.write("\u001b[C");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("tail-visible"));
  });

  it("j/G/g scroll the line window", async () => {
    const body = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n");
    const source = sourceOf([msg("assistant", body)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={5}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–5 of 31"));
    expect(lastFrame() ?? "").not.toContain("line-30");
    stdin.write("G"); // jump to the bottom
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("line-30"));
    expect(lastFrame() ?? "").toContain("lines 27–31 of 31");
    stdin.write("g"); // back to the top
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–5 of 31"));
    stdin.write("j"); // one line down
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 2–6 of 31"));
    stdin.write("k"); // one line back up
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–5 of 31"));
  });

  it("`/` search jumps to the match and shows the match counter; n steps through", async () => {
    const body = [
      ...Array.from({ length: 20 }, (_, i) => `filler ${i + 1}`),
      "needle one",
      "more filler",
      "needle two",
    ].join("\n");
    const source = sourceOf([msg("assistant", body)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={5}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filler 1"));
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Type what you look for"));
    stdin.write("needle");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Find in this chat: needle▏"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("needle · 1 of 2 · n and N go on"));
    expect(lastFrame() ?? "").toContain("needle one");
    stdin.write("n");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("needle · 2 of 2"));
    expect(lastFrame() ?? "").toContain("needle two");
  });

  it("finds a query that the wrap column cuts in two", async () => {
    // Content is 36 cells wide at 40 columns: "ERROR: boom" starts at cell 31 and wraps after "ERROR".
    const body = [
      ...Array.from({ length: 12 }, (_, i) => `filler ${i + 1}`),
      `${"x".repeat(31)}ERROR: boom happened`,
    ].join("\n");
    const source = sourceOf([msg("assistant", body)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        columns={40}
        rows={4}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filler 1"));
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Type what you look for"));
    stdin.write("ERROR: boom");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Find: ERROR: boom▏"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("ERROR: boom · 1 of 1"));
    expect(lastFrame() ?? "").toContain("ERROR");
  });

  it("a search typed in one read, with a corrected typo and its Enter, finds the match", async () => {
    const source = sourceOf([msg("assistant", ["needle one", "filler", "needle two"].join("\n"))]);
    const { lastFrame, stdin } = render(
      <TranscriptPager theme={defaultTuiTheme} source={source} raw={true} rows={5} onClose={noop} onToggleRaw={noop} />
    );
    stdin.write("/needlx\x7fe\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("needle · 1 of 2 · n and N go on"));
  });

  it("opened with Ctrl+F it is the search: what was typed on the way, the nearest place, Up and Enter further up, Esc back to the chat", async () => {
    const onClose = vi.fn();
    const body = Array.from({ length: 30 }, (_, i) => `line-${i + 1}${i % 10 === 0 ? " shop" : ""}`);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={sourceOf([msg("assistant", body.join("\n"))])}
        raw={true}
        rows={5}
        startsAtEnd
        finds={() => "sho"}
        onClose={onClose}
        onToggleRaw={noop}
      />,
    );
    const sees = (text: string) => vi.waitFor(() => expect(lastFrame() ?? "").toContain(text));
    await sees("Find in this chat: sho▏ · 3 of 3");
    expect(lastFrame() ?? "").toContain("line-21 shop");
    expect(lastFrame() ?? "").toContain("Up: further up · Down: further down · Esc back");
    stdin.write("p");
    await sees("shop▏ · 3 of 3");
    stdin.write("\u001b[A");
    await sees("shop▏ · 2 of 3");
    stdin.write("\r");
    await sees("shop▏ · 1 of 3");
    expect(lastFrame() ?? "").toContain("line-1 shop");
    stdin.write("\u001b[A");
    await sees("Nothing further up · Down: further down · Esc back");
    stdin.write("zz");
    await sees('Nothing found for "shopzz". Try other words. · Esc back');
    stdin.write("\u001b");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("e selects the user entry under the cursor", async () => {
    const onEdit = vi.fn();
    const source = sourceOf([msg("user", "fix this"), msg("assistant", "done")]);
    const { stdin, lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={false}
        rows={10}
        onClose={noop}
        onToggleRaw={noop}
        onEdit={onEdit}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("fix this"));
    stdin.write("e");
    await vi.waitFor(() =>
      expect(onEdit).toHaveBeenCalledWith(
        expect.objectContaining({ rawText: "fix this", turn: 1 }),
      ),
    );
  });

  it("e edits the message on screen below a line that wraps", async () => {
    const onEdit = vi.fn();
    const source = sourceOf([
      msg("user", "x".repeat(200)),
      msg("assistant", "done"),
      msg("user", "second ask"),
      msg("assistant", `${"tail\n".repeat(12)}end`),
    ]);
    const { stdin, lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={false}
        columns={40}
        rows={4}
        onClose={noop}
        onToggleRaw={noop}
        onEdit={onEdit}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("xxxx"));
    // Half a row of air, the title and an empty row stand above the body.
    const firstBodyRow = (): string => (lastFrame() ?? "").split("\n")[3] ?? "";
    for (let step = 0; step < 30 && !firstBodyRow().includes("second ask"); step += 1) {
      const before = lastFrame();
      stdin.write("j");
      await vi.waitFor(() => expect(lastFrame()).not.toBe(before));
    }
    expect(firstBodyRow()).toContain("second ask");
    stdin.write("e");
    await vi.waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1));
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ rawText: "second ask", turn: 2 }),
    );
  });

  it("the footer takes at most two rows at 80 columns, position included", () => {
    for (const [wrapMode, diffView] of [
      [true, undefined],
      [false, undefined],
      [true, "split"],
      [false, "inline"],
    ] as const) {
      const footer = `${pagerPositionLine(98_765, 40, 123_456)} · ${pagerFooterHint(wrapMode, diffView)}`;
      expect(footer.length).toBeLessThanOrEqual(2 * 76 - 12);
      for (const key of ["/ search", "e edit", "r raw", "/copy <n>", "Esc closes"])
        expect(footer).toContain(key);
    }
    expect(pagerFooterHint(true)).toContain("w no-wrap");
    expect(pagerFooterHint(false)).toContain("w wrap ←/→");
  });

  it("stands on the surface of every list, and says where the words come from uncut in a narrow window", () => {
    const source = { ...sourceOf([msg("assistant", "done")]), durableBacked: true };
    const shown = (columns: number): string =>
      render(
        <TranscriptPager theme={defaultTuiTheme} source={source} raw={false} columns={columns} rows={6} onClose={noop} onToggleRaw={noop} />,
      ).lastFrame() ?? "";
    for (const columns of [40, 60, 80, 120]) {
      expect(shown(columns)).not.toMatch(/[╭│]/u);
      expect(shown(columns)).toContain("Esc closes");
    }
    expect(shown(80)).toContain("transcript · 1 entry · from the saved session record");
    expect(shown(50)).toMatch(/transcript · 1 entry · from the saved record$/mu);
  });

  it("q closes and r toggles raw mode", async () => {
    const onClose = vi.fn();
    const onToggleRaw = vi.fn();
    const source = sourceOf([msg("assistant", "hello")]);
    const { stdin, lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={false}
        rows={10}
        onClose={onClose}
        onToggleRaw={onToggleRaw}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("hello"));
    stdin.write("r");
    await vi.waitFor(() => expect(onToggleRaw).toHaveBeenCalledTimes(1));
    stdin.write("q");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  // Persona sim (power-slash-tour): q and Esc close it, so the FIRST q — and the first Esc —
  // must close the viewer, with no earlier key needed to "wake" it.
  it.each([
    ["q", "q"],
    ["Esc", "\u001b"],
  ])("the first %s closes the viewer, with no key before it", async (_label, keys) => {
    const onClose = vi.fn();
    const source = sourceOf([msg("assistant", "hello")]);
    const { stdin, lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={false}
        rows={10}
        onClose={onClose}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("hello"));
    stdin.write(keys);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("the mouse wheel scrolls the line window a few lines at a time (W4-03)", async () => {
    const body = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n");
    const source = sourceOf([msg("assistant", body)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={5}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–5 of 31"));
    stdin.write("\x1b[<65;1;1M"); // wheel down one notch → +3 lines
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 4–8 of 31"));
    stdin.write("\x1b[<64;1;1M"); // wheel up one notch → back to the top
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–5 of 31"));
  });

  it("wheel scrolling works mid-search and never leaks the escape into the search draft (W4-03)", async () => {
    const body = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n");
    const source = sourceOf([msg("assistant", body)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={5}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–5 of 31"));
    stdin.write("/"); // open the search draft
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Type what you look for"));
    stdin.write("\x1b[<65;1;1M"); // wheel down while the search draft is open
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 4–7 of 31"));
    // nothing was typed into the search by the raw sequence
    expect(lastFrame() ?? "").toContain("Find in this chat: ▏");
  });

  it("opens at the last line in the chat, goes up from there, and searches back", async () => {
    const body = Array.from({ length: 30 }, (_, i) => `line-${i + 1}${i % 10 === 0 ? " shop" : ""}`);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={sourceOf([msg("assistant", body.join("\n"))])}
        raw={true}
        rows={5}
        startsAtEnd
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 27–31 of 31"));
    stdin.write("k");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 26–30 of 31"));
    stdin.write("G");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 27–31 of 31"));
    stdin.write("/shop\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("shop · 3 of 3"));
    expect(lastFrame() ?? "").toContain("line-21 shop");
  });

  it("names as many keys as stand in one row, and always the way out", () => {
    expect(pagerFooterHint(true, undefined, 56)).toContain("r raw · /copy <n> · Esc closes");
    expect(pagerFooterHint(true, undefined, 56)).not.toContain("no-wrap");
    expect(pagerFooterHint(true, "split", 30)).toBe("↑↓ · / search · Esc closes");
    expect(pagerFooterHint(true, undefined, 5)).toBe("Esc closes");
    const lines = Array.from({ length: 1_500 }, (_, i) => `line ${i}`).join("\n");
    for (const columns of [40, 80, 120]) {
      const { lastFrame } = render(
        <TranscriptPager
          theme={defaultTuiTheme}
          source={sourceOf([msg("assistant", lines)])}
          raw={false}
          rows={16}
          columns={columns}
          startsAtEnd
          onClose={noop}
          onToggleRaw={noop}
        />,
      );
      // Two rows of the border, the first row, 16 lines, the keys, and an empty row above and below the lines.
      expect((lastFrame() ?? "").split("\n")).toHaveLength(22);
    }
  });

  it("advertises the edit shortcut", () => {
    expect(pagerFooterHint()).toContain("e edit");
  });

  it("automatically opens split diffs on a wide terminal and toggles with s", async () => {
    const source = sourceOf([msg("assistant", "@@ -1,2 +1,2 @@\n-old\n+new")]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={10}
        columns={120}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("SPLIT"));
    expect(lastFrame() ?? "").toContain("old");
    expect(lastFrame() ?? "").toContain("new");
    stdin.write("s");
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain("SPLIT"));
    stdin.write("s");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("SPLIT"));
  });

  it("jumps to the next and previous hunk with bracket keys", async () => {
    const source = sourceOf([
      msg("assistant", "@@ -1,1 +1,1 @@\n-first\n+first-new\n@@ -30,1 +30,1 @@\n-last\n+last-new"),
    ]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={4}
        columns={80}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("lines 1–4"));
    stdin.write("]");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("last-new"));
    stdin.write("[");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("first-new"));
  });

  it("wraps a long line in the split view, so search and scrolling still count terminal rows", async () => {
    const long = `${"word ".repeat(60)}tail-of-the-line`;
    const source = sourceOf([msg("assistant", `${long}\n@@ -1,1 +1,1 @@\n-old\n+new-side`)]);
    const { lastFrame, stdin } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={3}
        columns={100}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    // The header, the long line on four rows, the hunk header and one row of two cells.
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/SPLIT[\s\S]*lines 1–3 of 7/u));
    const height = (lastFrame() ?? "").split("\n").length;
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Type what you look for"));
    stdin.write("new-side");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Find in this chat: new-side▏"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/old[^\n]*│[^\n]*new-side/u));
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("s inline"));
    expect(lastFrame() ?? "").toContain("lines 5–7 of 7");
    expect((lastFrame() ?? "").split("\n").length).toBe(height + 1); // plus the search line, because three rows stay in any case
    expect(lastFrame() ?? "").toContain("s inline");
    expect(lastFrame() ?? "").not.toContain("w no-wrap");
  });

  it("falls back to inline on a narrow terminal", async () => {
    const source = sourceOf([msg("assistant", "@@ -1,2 +1,2 @@\n-old\n+new")]);
    const { lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={source}
        raw={true}
        rows={10}
        columns={80}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain("SPLIT"));
  });

  it("shows the empty-state line when there is nothing to page", () => {
    const { lastFrame } = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={sourceOf([])}
        raw={false}
        rows={10}
        onClose={noop}
        onToggleRaw={noop}
      />,
    );
    expect(lastFrame() ?? "").toContain("nothing here yet — say something first.");
  });
});

describe("TranscriptPager: quote an answer", () => {
  const answers = ["alpha one", "beta two", "gamma three", "delta four", "epsilon five"];
  const chat = answers.flatMap((text) => [msg("user", `ask ${text}`), msg("assistant", text)]);
  const SHIFT_TAB = "\u001b[Z";

  function open(live: readonly TuiMessage[], size: { rows: number; columns?: number; raw?: boolean }) {
    const copied: string[] = [];
    const view = render(
      <TranscriptPager
        theme={defaultTuiTheme}
        source={sourceOf(live)}
        raw={size.raw ?? false}
        rows={size.rows}
        columns={size.columns ?? 80}
        onClose={noop}
        onToggleRaw={noop}
        onCopyQuote={(entry) => {
          copied.push(entry.rawText);
          return `copied ${entry.n}`;
        }}
      />,
    );
    const frame = (): string => view.lastFrame() ?? "";
    const press = async (key: string, seen: string): Promise<void> => {
      await new Promise((resolve) => setImmediate(resolve));
      view.stdin.write(key);
      await vi.waitFor(() => expect(frame()).toContain(seen));
    };
    return { ...view, copied, frame, press };
  }

  it("the quote has a sign before every line, and the receipt says where it went", () => {
    expect(quoteAnswerText("first line\r\n\nlast line\n\n")).toBe("> first line\n>\n> last line");
    const [entry] = sourceOf([msg("assistant", "x")]).entries;
    expect(quoteReceiptLine(entry!, "clipboard")).toBe("✓ Copied answer 1 as a quote to the clipboard.");
    expect(quoteReceiptLine(entry!, "osc52")).toContain("Sent answer 1 as a quote to your terminal's clipboard");
    expect(quoteReceiptLine(entry!, "none")).toContain("Could not copy answer 1 as a quote");
  });

  it.each([
    ["all of them fit on the screen", { rows: 40 }],
    ["a small window", { rows: 6, columns: 60 }],
    ["raw source", { rows: 8, raw: true }],
  ])("Tab and Shift-Tab reach every answer: %s", async (_, size) => {
    const { copied, frame, press, unmount } = open(chat, size);
    await press("G", "▸─ 10 · assistant");
    for (const n of [8, 6, 4, 2]) {
      await press(SHIFT_TAB, `▸─ ${n} · assistant`);
      expect(frame()).toContain(`c quote ${n} ·`);
      await press("c", `copied ${n}`);
    }
    await press(SHIFT_TAB, "▸─ 10 · assistant"); // past the first one: the last one
    await press("\t", "▸─ 2 · assistant");
    await press("\t", "▸─ 4 · assistant");
    await press("c", "copied 4");
    expect(copied).toEqual(["delta four", "gamma three", "beta two", "alpha one", "beta two"]);
    expect(frame().match(/▸/gu)).toHaveLength(1);
    unmount();
  });

  it("never copies an answer that is not on the screen: scrolling and a search choose what is", async () => {
    const { copied, press, unmount } = open(chat, { rows: 6 });
    await press("c", "copied 2");
    await press("G", "▸─ 10 · assistant");
    await press("c", "copied 10");
    await press("g", "▸─ 2 · assistant");
    await press("/", "Type what you look for");
    await press("gamma", "gamma▏");
    await press("\r", "n and N go on");
    await press("n", "▸─ 6 · assistant");
    await press("c", "copied 6");
    expect(copied).toEqual(["alpha one", "epsilon five", "gamma three"]);
    unmount();
  });

  it("keys that arrive in one read act on what the keys before them chose", async () => {
    const { stdin, copied, unmount } = open(chat, { rows: 6 });
    await new Promise((resolve) => setImmediate(resolve));
    for (const key of ["G", "c", SHIFT_TAB, "c"]) stdin.write(key);
    await vi.waitFor(() => expect(copied).toEqual(["epsilon five", "delta four"]));
    unmount();
  });

  it.each([30, 40, 60, 80, 100, 120])("is as high as without the quote keys in %i columns", (columns) => {
    const { frame, unmount } = open(chat, { rows: 8, columns });
    const plain = render(
      <TranscriptPager theme={defaultTuiTheme} source={sourceOf(chat)} raw={false} rows={8} columns={columns} onClose={noop} onToggleRaw={noop} />,
    );
    expect(frame().split("\n")).toHaveLength(plain.lastFrame()!.split("\n").length);
    expect(plain.lastFrame()).not.toMatch(/▸|c quote/u);
    unmount();
    plain.unmount();
  });

  it("says what to do when no answer is on the screen, and when there is none", async () => {
    const long = msg("user", "word\n".repeat(30));
    const { copied, press, unmount } = open([long, msg("assistant", "answer")], { rows: 6 });
    await press("c", "No answer on this screen to quote. Tab goes to the next one.");
    await press("\t", "▸─ 2 · assistant");
    unmount();
    const none = open([long, msg("assistant", " ")], { rows: 40 });
    expect(none.frame()).not.toContain("c quote");
    await none.press("c", "There is no answer to quote yet.");
    expect([...copied, ...none.copied]).toEqual([]);
    none.unmount();
  });
});
