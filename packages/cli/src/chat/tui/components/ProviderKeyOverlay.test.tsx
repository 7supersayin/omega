import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyOverlay } from "./ApiKeyOverlay.js";
import { ProviderKeyOverlay } from "./ProviderKeyOverlay.js";
import { defaultTuiTheme } from "../theme.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);

describe("ProviderKeyOverlay", () => {
  it("keeps the key masked and strips bracketed-paste markers", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(
      <ProviderKeyOverlay theme={defaultTuiTheme} provider="my-provider" onSubmit={onSubmit} />,
    );
    stdin.write("\x1b[200~");
    stdin.write("sk-custom-secret\n");
    stdin.write("\x1b[201~");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•"));
    expect(lastFrame() ?? "").not.toContain("sk-custom-secret");
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("sk-custom-secret"));
  });

  it("cancels with Ctrl-C", async () => {
    const onCancel = vi.fn();
    const { stdin } = render(
      <ProviderKeyOverlay
        theme={defaultTuiTheme}
        provider="my-provider"
        onSubmit={vi.fn()}
        onCancel={onCancel}
      />,
    );
    stdin.write("\x03");
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.each([
  [
    "the field for a key that a command asks for",
    (onSubmit: (...given: readonly string[]) => void) => (
      <ProviderKeyOverlay
        theme={defaultTuiTheme}
        provider="shop"
        columns={130}
        onSubmit={onSubmit}
      />
    ),
  ],
  [
    "the field for the key of a company, as after /model",
    (onSubmit: (...given: readonly string[]) => void) => (
      <ApiKeyOverlay
        theme={defaultTuiTheme}
        vendor="openrouter"
        columns={130}
        onSubmit={onSubmit}
      />
    ),
  ],
])("%s", (_name, element) => {
  const field = () => {
    const onSubmit = vi.fn();
    const view = render(element(onSubmit));
    return {
      ...view,
      onSubmit,
      sees: (text: string) =>
        vi.waitFor(() => expect((view.lastFrame() ?? "").replace(/\s+/gu, " ")).toContain(text)),
    };
  };

  it.each([
    ["typed", [..."q1 hello there"]],
    ["pasted", ["\x1b[200~q1 hello there\x1b[201~"]],
    ["typed behind a key", ["sk-or-v1-made-up-0001", ..." please"]],
    ["pasted before a key", ["Bearer made-up-key-0001"]],
  ])(
    "words that are %s where a key is asked for are not saved, and never shown",
    async (_how, pieces) => {
      const { stdin, frames, onSubmit, sees } = field();
      for (const piece of pieces) stdin.write(piece);
      await pause(400);
      stdin.write("\r");
      await sees(
        "A key has no spaces, so this was not saved. Paste only the key, or press Esc to go back and write your message.",
      );
      expect(onSubmit).not.toHaveBeenCalled();
      expect(frames.join("\n")).not.toMatch(/hello|there|please|q1|made-up/u);
      // The field is empty again: the right key goes in alone.
      stdin.write("made-up-key-0002");
      await pause(400);
      stdin.write("\r");
      await vi.waitFor(() => expect(onSubmit.mock.calls.flat().at(-1)).toBe("made-up-key-0002"));
    },
  );

  it.each([
    ["with spaces around it", ["  made-up-key-0001 "]],
    ["over two lines", ["made-up-\nkey-0001"]],
    ["over two lines of an indented block", ["  made-up-  \r\n    key-0001\n"]],
    [
      "over two lines of an indented block, with a carriage return",
      ["\x1b[200~  made-up-\r    key-0001\r\x1b[201~"],
    ],
    ["over two lines, without the marks of a paste", ["made-up-\r    key-0001"]],
    ["over two lines, in pieces", ["\x1b[200~made-up-", "\n  ", "key-0001", "\x1b[201~"]],
  ])(
    "a key that is pasted %s is whole, also one that no company is known by",
    async (_how, pieces) => {
      const { stdin, frames, onSubmit, sees } = field();
      for (const piece of pieces) stdin.write(piece);
      await sees("•");
      await pause(400);
      stdin.write("\r");
      await vi.waitFor(() => expect(onSubmit.mock.calls.flat().at(-1)).toBe("made-up-key-0001"));
      expect(frames.join("\n")).not.toContain("made-up");
    },
  );

  it("a sentence that was pasted first, of which the field shows nothing, does not stand before the next key", async () => {
    const { stdin, onSubmit } = field();
    stdin.write("\x1b[200~this is not a key\x1b[201~");
    await pause(400);
    stdin.write("\x1b[200~made-up-key-0001\x1b[201~");
    await pause(400);
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit.mock.calls.flat().at(-1)).toBe("made-up-key-0001"));
  });

  it.each([
    ["400 ms, with the marks of a paste", 400, ["\x1b[200~not a ", "key-0001\x1b[201~"]],
    ["1.5 s, with the marks of a paste", 1_500, ["\x1b[200~not a ", "key-0001\x1b[201~"]],
    ["400 ms, without the marks", 400, ["not a ", "key-0001"]],
    ["1.5 s, without the marks", 1_500, ["not a ", "key-0001"]],
  ])(
    "the end of a sentence that comes in pieces is no key: %s between them",
    async (_how, apart, [first, last]) => {
      const { stdin, onSubmit, sees } = field();
      stdin.write(first!);
      await pause(apart);
      stdin.write(last!);
      await pause(400);
      stdin.write("\r");
      await sees("A key has no spaces");
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("words that were taken back with Backspace do not stand behind the next key", async () => {
    const { stdin, onSubmit } = field();
    for (const sign of "a b c") stdin.write(sign);
    for (let left = 0; left < 3; left += 1) stdin.write("\x7f");
    stdin.write("made-up-key-0001");
    await pause(400);
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit.mock.calls.flat().at(-1)).toBe("made-up-key-0001"));
  });
});
