import { afterEach, describe, expect, it, vi } from "vitest";
import {
  API_KEY_OVERLAY_VENDORS,
  ApiKeyOverlay,
  apiKeyOverlayAction
} from "./ApiKeyOverlay.js";
import { McpSecretOverlay } from "./McpSecretOverlay.js";
import { OwnServiceScreen } from "./OwnServiceScreen.js";
import { CONNECT_VENDORS, VENDOR_PROFILES } from "../../../connect/backend.js";
import { defaultTuiTheme } from "../theme.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";

const opened = vi.hoisted((): string[] => []);
vi.mock("../../../open-browser.js", async (original) => ({
  ...(await original<typeof import("../../../open-browser.js")>()),
  defaultOpenBrowser: (url: string) => { opened.push(url); },
}));
const { render, cleanup: cleanupInkRenders } = createTrackedInkRenderer();
afterEach(cleanupInkRenders);

describe("apiKeyOverlayAction (pure reducer)", () => {
  it("appends printable runs (incl. hyphens — API keys use them)", () => {
    expect(apiKeyOverlayAction("sk-ant-abc", {})).toEqual({ kind: "append", ch: "sk-ant-abc" });
    expect(apiKeyOverlayAction("x", {})).toEqual({ kind: "append", ch: "x" });
  });
  it("Enter submits, Esc cancels, backspace deletes, arrows/tab move vendor", () => {
    expect(apiKeyOverlayAction("", { return: true })).toEqual({ kind: "submit" });
    expect(apiKeyOverlayAction("", { escape: true })).toEqual({ kind: "cancel" });
    expect(apiKeyOverlayAction("", { backspace: true })).toEqual({ kind: "backspace" });
    expect(apiKeyOverlayAction("", { downArrow: true })).toEqual({ kind: "moveVendor", delta: 1 });
    expect(apiKeyOverlayAction("", { upArrow: true })).toEqual({ kind: "moveVendor", delta: -1 });
    expect(apiKeyOverlayAction("", { tab: true })).toEqual({ kind: "moveVendor", delta: 1 });
  });
  it("ignores ctrl/meta combos (not part of the key) — except Ctrl-C, which cancels like Esc", () => {
    expect(apiKeyOverlayAction("a", { ctrl: true })).toEqual({ kind: "noop" });
    expect(apiKeyOverlayAction("v", { meta: true })).toEqual({ kind: "noop" });
    expect(apiKeyOverlayAction("c", { ctrl: true })).toEqual({ kind: "cancel" });
  });
  it("never lets a bracketed-paste marker or a copied line break into the secret", () => {
    // Ink hands the markers over as their own printable chunks with the ESC stripped.
    expect(apiKeyOverlayAction("[200~", {})).toEqual({ kind: "noop" });
    expect(apiKeyOverlayAction("[201~", {})).toEqual({ kind: "noop" });
    expect(apiKeyOverlayAction("\x1b[200~", {})).toEqual({ kind: "noop" });
    // A key copied with its trailing newline used to be rejected whole (the run held a control byte).
    expect(apiKeyOverlayAction("sk-ant-abc123\n", {})).toEqual({ kind: "append", ch: "sk-ant-abc123" });
    expect(apiKeyOverlayAction("sk-ant-abc123\r\n", {})).toEqual({ kind: "append", ch: "sk-ant-abc123" });
  });
  it("drops the spaces copied around a key instead of rejecting the whole paste", () => {
    expect(apiKeyOverlayAction(" sk-ant-abc123 ", {})).toEqual({ kind: "append", ch: "sk-ant-abc123" });
    expect(apiKeyOverlayAction(" sk-ant-abc123 \n", {})).toEqual({ kind: "append", ch: "sk-ant-abc123" });
    expect(apiKeyOverlayAction(" ", {})).toEqual({ kind: "noop" });
  });
  it("digits 1-9 are always typed into the key, never hijacked as vendor quick-picks (BUG-005)", () => {
    expect(apiKeyOverlayAction("1", {}, true)).toEqual({ kind: "append", ch: "1" });
    expect(apiKeyOverlayAction("2", {}, true)).toEqual({ kind: "append", ch: "2" });
    expect(apiKeyOverlayAction("9", {}, true)).toEqual({ kind: "append", ch: "9" });
    expect(apiKeyOverlayAction("2", {}, false)).toEqual({ kind: "append", ch: "2" });
  });
});

describe("Ctrl-U and Ctrl-W in the fields for a key", () => {
  const CLEAR = "\u0015";
  const WORD = "\u0017";
  const bullets = (frame: string | undefined): number => (frame ?? "").split("•").length - 1;

  it.each([
    ["Ctrl-U", CLEAR],
    ["Ctrl-W", WORD],
  ])("%s empties the API key field, and only what is typed after it is saved", async (_name, press) => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} />);
    stdin.write("sk-ant-wrong");
    await vi.waitFor(() => expect(bullets(lastFrame())).toBeGreaterThan(0));
    stdin.write(press);
    await vi.waitFor(() => expect(bullets(lastFrame())).toBe(0));
    stdin.write("gsk_right");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Groq"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("groq", "gsk_right"));
  });

  it.each([
    ["Ctrl-U", CLEAR],
    ["Ctrl-W", WORD],
  ])("%s empties the field for a tool server secret", async (_name, press) => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<McpSecretOverlay theme={defaultTuiTheme} envVarName="NOTION_TOKEN" onSubmit={onSubmit} />);
    stdin.write("wrong");
    await vi.waitFor(() => expect(bullets(lastFrame())).toBe(5));
    stdin.write(press);
    await vi.waitFor(() => expect(bullets(lastFrame())).toBe(0));
    stdin.write("right-one");
    await vi.waitFor(() => expect(bullets(lastFrame())).toBe(9));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("right-one"));
  });

  it.each([
    ["Ctrl-U", CLEAR],
    ["Ctrl-W", WORD],
  ])("%s empties the address and the key of an own service", async (_name, press) => {
    const { stdin, lastFrame } = render(
      <OwnServiceScreen theme={defaultTuiTheme} columns={100} host={{ env: {}, cwd: "/" }} onConnected={vi.fn()} onBack={vi.fn()} />,
    );
    stdin.write("wrong.example");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("wrong.example▏"));
    stdin.write(press);
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain("wrong.example"));
    stdin.write("127.0.0.1:9\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("The key for 127.0.0.1:9"));
    stdin.write("wrong");
    await vi.waitFor(() => expect(bullets(lastFrame())).toBe(5));
    stdin.write(press);
    await vi.waitFor(() => expect(bullets(lastFrame())).toBe(0));
  });
});

describe("ApiKeyOverlay (render + masking)", () => {
  it("keeps every rendered row within narrow terminals", () => {
    for (const columns of [40, 20, 16]) {
      const frame = render(<ApiKeyOverlay theme={defaultTuiTheme} columns={columns} onSubmit={() => {}} />).lastFrame() ?? "";
      for (const line of frame.split("\n")) expect(line.length, line).toBeLessThanOrEqual(columns);
    }
  });

  it("a bracketed paste stores the key itself, not `[200~<key>[201~`", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} />);
    stdin.write("\x1b[200~");
    stdin.write("sk-ant-abc123");
    stdin.write("\x1b[201~");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("anthropic", "sk-ant-abc123"));
  });

  it("a key pasted right behind a wrong paste, of which the field shows nothing, is taken at the first Enter", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} />);
    stdin.write("\x1b[200~this is not a key\x1b[201~");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(lastFrame() ?? "").not.toContain("•");
    stdin.write("\x1b[200~gsk_test\x1b[201~");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Groq"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("groq", "gsk_test"));
  });

  it("a key whose first letters name its company asks nothing more, and says which one it is", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} />);
    stdin.write("gsk_test");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Groq"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("groq", "gsk_test"));
  });

  it("asks for the company of any other key, by name; typing finds it", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} terminalRows={30} onSubmit={onSubmit} />);
    stdin.write("zz-0000-key");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Which company is this key from?"));
    expect(onSubmit).not.toHaveBeenCalled(); // nothing was sent anywhere
    const names = (lastFrame() ?? "").split("\n").slice(4, 12).map((line) => line.replace("❯", "").trim());
    expect(names).toEqual([...names].sort((one, other) => one.localeCompare(other, "en")));
    stdin.write("mistr");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("❯ Mistral"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("mistral", "zz-0000-key"));
  });

  it("Esc in that list goes back to the field, which still holds the key; Esc there leaves", async () => {
    const onCancel = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={vi.fn()} onCancel={onCancel} />);
    stdin.write("zz-0000-key");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Which company"));
    stdin.write("\u001b");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat("zz-0000-key".length)));
    expect(onCancel).not.toHaveBeenCalled();
    stdin.write("\u001b");
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  });

  it("keeps a long key and its company in one row of a narrow window", async () => {
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} columns={60} terminalRows={30} onSubmit={vi.fn()} />);
    stdin.write(`sk-ant-api03-${"a".repeat(90)}`);
    await vi.waitFor(() => expect(lastFrame() ?? "").toMatch(/^ *•+▏ {2}Anthropic \(Claude\)/mu));
    expect((lastFrame() ?? "").split("\n").filter((row) => row.includes("•"))).toHaveLength(1);
  });

  it("a key of another company is not taken for the one that was asked for without a word", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} vendor="openai" onSubmit={onSubmit} />);
    stdin.write("sk-ant-test");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("This looks like a key of Anthropic (Claude), not of OpenAI."));
    expect(onSubmit).not.toHaveBeenCalled();
    stdin.write("\u001b");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat("sk-ant-test".length)));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("❯ Use it for Anthropic (Claude)"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("anthropic", "sk-ant-test"));
  });

  it("a second paste takes the place of the key that came before the field, and other text goes behind it", async () => {
    const onSubmit = vi.fn();
    const early = ["sk-ant", "early", "0001"].join("-");
    const again = ["sk-ant", "again", "0002-longer"].join("-");
    const { stdin, lastFrame, unmount } = render(<ApiKeyOverlay theme={defaultTuiTheme} takeEarlyText={() => early} onSubmit={onSubmit} />);
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat(early.length)));
    stdin.write(`\u001b[200~${again}\u001b[201~`);
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain(`${"•".repeat(again.length)}▏`));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("anthropic", again));
    unmount();
    const second = render(<ApiKeyOverlay theme={defaultTuiTheme} takeEarlyText={() => early} onSubmit={onSubmit} />);
    await vi.waitFor(() => expect(second.lastFrame() ?? "").toContain("•".repeat(early.length)));
    second.stdin.write("2");
    await vi.waitFor(() => expect(second.lastFrame() ?? "").toContain(`${"•".repeat(early.length + 1)}▏`));
  });

  it("a paste that is cut in two around the opening of the field stays whole", async () => {
    const onSubmit = vi.fn();
    const key = ["sk-ant", "api03", "aB3".repeat(8)].join("-");
    for (const cut of [10, 20, 30]) {
      const { stdin, lastFrame, unmount } = render(<ApiKeyOverlay theme={defaultTuiTheme} takeEarlyText={() => key.slice(0, cut)} onSubmit={onSubmit} />);
      await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat(cut)));
      stdin.write(key.slice(cut));
      await vi.waitFor(() => expect(lastFrame() ?? "").toContain(`${"•".repeat(key.length)}▏`));
      unmount();
    }
  });

  it("a key that was typed into a message asks for its company at once; Esc leads to the field that holds it", async () => {
    const onSubmit = vi.fn();
    const field = () => <ApiKeyOverlay theme={defaultTuiTheme} asksCompany takeEarlyText={() => "zz-0000-key"} onSubmit={onSubmit} />;
    const { stdin, lastFrame, unmount } = render(field());
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Which company is this key from?"));
    stdin.write("\u001b");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat("zz-0000-key".length)));
    unmount();
    const second = render(field());
    await vi.waitFor(() => expect(second.lastFrame() ?? "").toContain("Which company"));
    second.stdin.write("mistr");
    await vi.waitFor(() => expect(second.lastFrame() ?? "").toContain("❯ Mistral"));
    second.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("mistral", "zz-0000-key"));
  });

  it("a refused key is asked for again, with its company marked in the question for it", async () => {
    const onSubmit = vi.fn();
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} startVendor="mistral" onSubmit={onSubmit} />);
    stdin.write("zz-0000-key");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•"));
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("❯ Mistral"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("mistral", "zz-0000-key"));
  });

  it("Ctrl-C closes the overlay (it is never typed into the key)", async () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const { stdin } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} onCancel={onCancel} />);
    stdin.write("\x03");
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    stdin.write("\r");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("is one field, and the typed key is NEVER echoed", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} />);
    expect((lastFrame() ?? "").split("\n").filter((line) => /\p{L}/u.test(line))).toHaveLength(4);
    expect(lastFrame() ?? "").toContain("Paste an API key");
    stdin.write("sk-ant-supersecret");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•")); // masked dots appear
    expect(lastFrame() ?? "").not.toContain("supersecret"); // the real key is never shown
    stdin.write("\r"); // submit
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("anthropic", "sk-ant-supersecret"));
  });

  it("an Enter written right behind the key's last character still submits the key", async () => {
    // The handler read the key from the last render, so an Enter in the same tick met an empty key and was dropped.
    const onSubmit = vi.fn();
    const { stdin } = render(<ApiKeyOverlay theme={defaultTuiTheme} vendor="anthropic" onSubmit={onSubmit} />);
    const key = ["abc", "def", "0000"].join("-");
    stdin.write(key);
    stdin.write("\r"); // no wait for the mask in between
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("anthropic", key), { timeout: 2000 });
  });
});

/**
 * TUI-B06 (audit FR-03): the field offered 8 vendors while `/model` lists 34 providers. The question for the company
 * offers every vendor that takes a key, and a `/model` pick opens the field for the picked vendor alone.
 */
describe("ApiKeyOverlay — every key vendor, and one vendor's field (FR-03)", () => {
  // Not secret-shaped: a test value, built from parts.
  const testKey = ["tg", "test", "0000", "key"].join("");

  it("lists every Connect vendor that takes a key, labelled from VENDOR_PROFILES", () => {
    expect(API_KEY_OVERLAY_VENDORS.map((v) => v.id)).toEqual(CONNECT_VENDORS.filter((v) => VENDOR_PROFILES[v].keyless !== true));
    expect(API_KEY_OVERLAY_VENDORS.find((v) => v.id === "doubleword")?.label).toBe("Doubleword");
  });

  it("opened for one vendor: names it and the model, shows no list, and a leading digit is part of the key", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin } = render(
      <ApiKeyOverlay theme={defaultTuiTheme} vendor="together" switchTo="meta-llama/Llama-3.3-70B-Instruct-Turbo" onSubmit={onSubmit} />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Paste an API key");
    expect(frame.replace(/\s+/gu, " ")).toContain("A key of Together AI, for meta-llama/Llama-3.3-70B-Instruct-Turbo.");
    expect(frame).toContain("Enter saves · Esc back");
    expect(frame).not.toContain("Anthropic");
    stdin.write("\x1b[B"); // no list: ↓ changes nothing
    stdin.write("2");
    stdin.write(testKey);
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat(testKey.length + 1)));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("together", `2${testKey}`));
  });

  it("a key that starts with a digit is kept whole (BUG-005)", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin } = render(<ApiKeyOverlay theme={defaultTuiTheme} vendor="anthropic" onSubmit={onSubmit} />);
    stdin.write("2");
    stdin.write("abc9def");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("•".repeat(8)));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("anthropic", "2abc9def"));
  });

  it("pressing Enter with an empty key shows a clear warning instead of silently doing nothing (BUG-005)", async () => {
    const onSubmit = vi.fn();
    const { lastFrame, stdin } = render(<ApiKeyOverlay theme={defaultTuiTheme} onSubmit={onSubmit} />);
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("Paste the key first."));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("the key field of a person who has no key yet", () => {
  it("says where the key is made and what it costs; Enter opens the page only while the field is empty", async () => {
    const onSubmit = vi.fn();
    const makeAt = { name: "Google AI Studio", page: "https://aistudio.google.com/apikey", says: "Free with a Google account." };
    const { stdin, lastFrame } = render(<ApiKeyOverlay theme={defaultTuiTheme} columns={80} vendor="google" makeAt={makeAt} onSubmit={onSubmit} />);
    expect((lastFrame() ?? "").replace(/[│\s]+/gu, " ")).toContain("Google AI Studio makes one: Enter opens https://aistudio.google.com/apikey in your browser.");
    expect(lastFrame()).toContain("Free with a Google account.");
    stdin.write("\r");
    await vi.waitFor(() => expect(opened).toEqual([makeAt.page]));
    await vi.waitFor(() => expect(lastFrame()).toContain("Opened in your browser. Nothing there? Copy the address above."));
    expect(lastFrame()).toContain("Enter opens the page · Esc back");
    expect(onSubmit).not.toHaveBeenCalled();
    stdin.write("AQ.made-up");
    await vi.waitFor(() => expect(lastFrame()).toContain("•"));
    expect(lastFrame()).toContain("Enter saves · Esc back");
    expect(lastFrame()).not.toContain("Opened in your browser.");
    stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("google", "AQ.made-up"));
    expect(opened).toHaveLength(1);
  });
});
