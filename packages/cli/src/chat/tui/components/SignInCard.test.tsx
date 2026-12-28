/** The card of a sign-in: a code for another device, and a hidden field for a code or a key. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import type { SignInCardView } from "../use-sign-in-card.js";
import { rowsInFrame } from "./list-frame.test-helper.js";
import { SignInCard } from "./SignInCard.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);
const [UP, DOWN, ENTER, ESC] = ["\u001b[A", "\u001b[B", "\r", "\u001b"];
const NOW = 1_000_000;
const CODE: SignInCardView = {
  kind: "code",
  name: "GitHub Copilot",
  userCode: "WDJB-MJHT",
  page: "https://github.com/login/device",
  typed: "https://github.com/login/device",
  until: NOW + 14 * 60_000,
};
const PASTE: SignInCardView = {
  kind: "paste",
  name: "Claude",
  page: "https://claude.ai/oauth/authorize?state=abc",
  isChecked: false,
  asked: 0,
};

function open(view: SignInCardView, withKey = false) {
  const calls = {
    onCopy: vi.fn(() => "Copied."),
    onOpenPage: vi.fn(),
    onPaste: vi.fn(),
    onStop: vi.fn(),
    onText: vi.fn(),
    onKey: vi.fn(),
  };
  const card = (shown: SignInCardView) => (
    <SignInCard
      theme={defaultTuiTheme}
      view={shown}
      columns={100}
      rows={40}
      now={() => NOW}
      {...calls}
      onKey={withKey ? calls.onKey : undefined}
    />
  );
  const { lastFrame, stdin, rerender } = render(card(view));
  /** Without the marks around a link, which the terminal keeps to itself. */
  const frame = (): string =>
    rowsInFrame((lastFrame() ?? "").replace(/\u001b\]8;;[^\u0007]*\u0007/gu, "")).join("\n");
  const press = async (keys: string, shows: string | RegExp): Promise<void> => {
    stdin.write(keys);
    await vi.waitFor(() => expect(frame()).toMatch(shows));
  };
  return {
    ...calls,
    frame,
    press,
    write: (text: string) => stdin.write(text),
    show: (next: SignInCardView) => rerender(card(next)),
  };
}

describe("a code for another device", () => {
  it("shows where it is typed, how long it is good, and copies it with Enter", async () => {
    const view = open(CODE);
    expect(view.frame()).toContain("Open   github.com/login/device");
    expect(view.frame()).toMatch(/Type {3}WDJB-MJHT/u);
    expect(view.frame()).toContain(
      "Waiting for you there · 14 min left · Enter chooses · Esc stops",
    );
    expect(view.frame()).not.toContain("key instead");
    await view.press(ENTER, "Copied.");
    expect(view.onCopy).toHaveBeenCalledExactlyOnceWith("WDJB-MJHT");
    await view.press(DOWN, "❯ Open the page in your browser");
    await view.press(ENTER, "Asked your browser");
    expect(view.onOpenPage).toHaveBeenCalledExactlyOnceWith(CODE.kind === "code" ? CODE.page : "");
    view.write(ESC);
    await vi.waitFor(() => expect(view.onStop).toHaveBeenCalledTimes(1));
  });

  it("typed words are the message, the Enter behind them only copies the code, and the arrows go on working", async () => {
    const view = open(CODE, true);
    view.write("fix the sum");
    await vi.waitFor(() => expect(view.onText).toHaveBeenCalledWith("fix the sum", false));
    view.write(ENTER);
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const never of [view.onStop, view.onKey, view.onOpenPage])
      expect(never).not.toHaveBeenCalled();
    await view.press(DOWN, "❯ Open the page");
    await view.press(DOWN, "❯ Paste a key instead");
    view.write(ENTER);
    await vi.waitFor(() => expect(view.onKey).toHaveBeenCalledTimes(1));
  });
});

describe("a code to paste", () => {
  it("never shows what is pasted, and hands it on with an Enter of its own", async () => {
    const view = open(PASTE);
    view.write("\u001b[200~secret-code#abc\n\u001b[201~");
    await vi.waitFor(() => expect(view.frame()).toContain("•".repeat("secret-code#abc".length)));
    expect(view.onPaste).not.toHaveBeenCalled();
    view.write(ENTER);
    await vi.waitFor(() => expect(view.onPaste).toHaveBeenCalledExactlyOnceWith("secret-code#abc"));
    expect(view.frame()).not.toContain("secret-code");
    expect(view.onText).not.toHaveBeenCalled();
  });

  it("an empty field is not sent; a code that is not known leaves an empty field and says why", async () => {
    const view = open(PASTE);
    await view.press(ENTER, "Paste the code first.");
    view.write("wrong");
    await vi.waitFor(() => expect(view.frame()).toContain("•••••"));
    view.show({ ...PASTE, isChecked: true } as SignInCardView);
    await vi.waitFor(() => expect(view.frame()).toContain("Asking Claude"));
    view.show({ ...PASTE, again: "refused", asked: 1 } as SignInCardView);
    await vi.waitFor(() =>
      expect(view.frame()).toContain(
        "Claude does not know this code. Copy all of it and paste it again.",
      ),
    );
    expect(view.frame()).not.toContain("•");
    expect(view.onPaste).not.toHaveBeenCalled();
  });

  it("copies the address, shows it alone, and what is typed is for the field again", async () => {
    const view = open(PASTE);
    await view.press(DOWN, "❯ Copy the address");
    await view.press(ENTER, "Copied.");
    expect(view.onCopy).toHaveBeenCalledExactlyOnceWith(
      "https://claude.ai/oauth/authorize?state=abc",
    );
    await view.press(DOWN, "❯ Show the address alone");
    await view.press(ENTER, /Enter goes back/u);
    await view.press(ESC, "❯ Show the address alone");
    expect(view.onStop).not.toHaveBeenCalled();
    await view.press("x", /❯ •/u);
    await view.press(UP, /❯ •/u);
    view.write(ESC);
    await vi.waitFor(() => expect(view.onStop).toHaveBeenCalledTimes(1));
  });
});

it("a key that is pasted on the card with the code goes to the field for it, and no key goes to the message", async () => {
  const gateway = open(CODE, true);
  gateway.write("\u001b[200~one-made-up-word-17\u001b[201~");
  await vi.waitFor(() =>
    expect(gateway.onKey).toHaveBeenCalledExactlyOnceWith("one-made-up-word-17"),
  );
  const other = open(CODE);
  await other.press(
    ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz0123456789"].join("-"),
    "That looks like a key, so it was not kept.",
  );
  for (const { onText } of [gateway, other]) expect(onText).not.toHaveBeenCalled();
  const field = open({
    kind: "key",
    name: "Future AGI",
    goesTo: "https://gateway.example",
    given: "one-made-up-word-17",
    isChecked: false,
    asked: 0,
  });
  expect(field.frame()).toContain("•".repeat("one-made-up-word-17".length));
});

it("a refused key is asked for again, and says where a key goes", async () => {
  const key: SignInCardView = {
    kind: "key",
    name: "Future AGI",
    goesTo: "https://gateway.example",
    isChecked: false,
    asked: 0,
  };
  const view = open(key);
  expect(view.frame()).toContain("It is sent to https://gateway.example.");
  await view.press(ENTER, "Paste the key first.");
  view.show({
    ...key,
    refused: "Future AGI does not accept this key. Nothing was saved. Paste it again.",
    asked: 1,
  });
  await vi.waitFor(() => expect(view.frame()).toContain("does not accept this key"));
});
