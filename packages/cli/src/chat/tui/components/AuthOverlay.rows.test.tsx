import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReusableLoginEntry } from "../../reusable-login.js";
import { noKeyLine, WAYS_WITHOUT_KEY } from "../../ways-without-key.js";
import { OAUTH_PROVIDER_MENU_ENTRIES } from "../auth-menu-offers.js";
import { connectMethods, OTHER_METHODS, PLAN_METHODS } from "../connect-rows.js";
import { CONSENT_SHORTCUT_ARM_MS } from "../consent-gesture.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { defaultTuiTheme } from "../theme.js";
import { AuthOverlay, type AuthOverlayProps } from "./AuthOverlay.js";

const { render, cleanup } = createTrackedInkRenderer();
afterEach(cleanup);
const [DOWN, ENTER, ESC] = ["\u001b[B", "\r", "\u001b"];
const FOUND: readonly ReusableLoginEntry[] = [
  { vendor: "codex", source: "file" },
  { vendor: "claude-code", source: "binary-unchecked" },
  { vendor: "github-copilot", source: "file" },
];
const SERVERS = [
  { vendor: "ollama", label: "Ollama (local)" },
  { vendor: "lmstudio", label: "LM Studio (local)" },
];
const SEVEN = [
  "ChatGPT",
  "Claude",
  "GitHub Copilot",
  "API key",
  "Future AGI",
  "I have no key yet",
  "Something else",
];
/** Put together here, so that no search for keys takes it for a real one. */
const KEY = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz0123456789"].join("-");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function open(props: Partial<AuthOverlayProps> = {}) {
  const calls = { onChoose: vi.fn(), onCancel: vi.fn(), onKeyText: vi.fn(), onStrayInput: vi.fn() };
  const element = (more: Partial<AuthOverlayProps> = {}) => (
    <AuthOverlay
      theme={defaultTuiTheme}
      columns={100}
      terminalRows={40}
      {...calls}
      {...props}
      {...more}
    />
  );
  const view = render(element());
  const frame = () => view.lastFrame() ?? "";
  const lines = () =>
    frame()
      .split("\n")
      .map((line) => line.replace(/[▄▀]/gu, " "));
  /** The marked line and the others, by the words before the gap. */
  const nameOf = (line: string): string => line.replace("❯", " ").trim().split(/ {2,}/u)[0]!;
  const marked = () => nameOf(lines().find((line) => line.includes("❯")) ?? "");
  /** The lines between what stands under the title and the row with the keys. */
  const names = () => {
    const rows = lines();
    const isAbove = (line: string): boolean =>
      /One of these is enough|Type a name to find one|Connect a model/u.test(line);
    const above = rows.reduce((last, line, at) => (isAbove(line) ? at : last), -1);
    return rows
      .slice(
        above + 1,
        rows.findIndex((line) => line.includes("Enter chooses")),
      )
      .filter((line) => line.trim() !== "")
      .map(nameOf);
  };
  const sees = (text: string | RegExp) => vi.waitFor(() => expect(frame()).toMatch(text));
  const press = async (key: string, sign?: string | RegExp) => {
    view.stdin.write(key);
    if (sign !== undefined) await sees(sign);
  };
  const goTo = async (name: string) => {
    for (let at = 0; at < 30 && marked() !== name; at += 1) {
      view.stdin.write(DOWN);
      await pause(15);
    }
    expect(marked()).toBe(name);
  };
  return {
    ...calls,
    frame,
    marked,
    names,
    sees,
    press,
    goTo,
    write: (text: string) => view.stdin.write(text),
    again: (more: Partial<AuthOverlayProps>) => view.rerender(element(more)),
  };
}

describe.each([
  ["opened by itself", true],
  ["opened with /login", false],
])("the card to connect a model, %s", (_name, openedItself) => {
  it("has seven rows, each with who pays, and the mark on ChatGPT", () => {
    const card = open({ openedItself });
    expect(card.names()).toEqual(SEVEN);
    expect(card.marked()).toBe("ChatGPT");
    for (const words of [
      "with your plan: Plus, Pro, Business",
      "you pay for what you use",
      "your company's gateway",
      "start without paying",
      "more accounts, your own server",
    ])
      expect(card.frame()).toContain(words);
    expect(card.frame()).not.toMatch(/connect\.json|0600|OAuth|provider|omega /u);
    expect(card.frame()).not.toMatch(/[╭│╰]/u); // on the one surface of every list, without a frame
  });

  it("what was found on this computer stands on top and is marked; Enter takes it", async () => {
    const card = open({ openedItself, detectedReusables: FOUND, localServers: SERVERS });
    expect(card.names()).toEqual([
      "Codex login",
      "Claude Code login",
      "GitHub Copilot login",
      "Ollama",
      "LM Studio",
      ...SEVEN,
    ]);
    expect(card.marked()).toBe("Codex login");
    expect(card.frame()).toContain("found on this computer: your ChatGPT plan");
    await pause(CONSENT_SHORTCUT_ARM_MS + 200);
    await card.press(ENTER);
    await vi.waitFor(() => expect(card.onChoose.mock.calls).toEqual([["reuse-codex"]]), {
      timeout: 2_000,
    });
  });

  it("a server that answers late adds its row and leaves the mark where it is", async () => {
    const card = open({ openedItself });
    await card.goTo("API key");
    card.again({ localServers: SERVERS });
    await card.sees("Ollama");
    expect(card.marked()).toBe("API key");
  });

  it("each row is taken with the arrows and Enter", async () => {
    for (const { method, label } of connectMethods(FOUND, SERVERS)) {
      const card = open({ openedItself, detectedReusables: FOUND, localServers: SERVERS });
      await pause(CONSENT_SHORTCUT_ARM_MS + 400);
      await card.goTo(label);
      await pause(120);
      card.write(ENTER);
      if (method === "oauth") await card.sees("Another service with its own address");
      else if (method === "free") await card.sees("Ways to a model without paying");
      else
        await vi.waitFor(() => expect(card.onChoose.mock.calls).toEqual([[method]]), {
          timeout: 2_000,
        });
      cleanup();
    }
  }, 60_000);

  it("a digit takes the row in its place", async () => {
    const card = open({ openedItself });
    await pause(CONSENT_SHORTCUT_ARM_MS + 200);
    card.write("4");
    await vi.waitFor(() => expect(card.onChoose.mock.calls).toEqual([["apikey"]]), {
      timeout: 2_000,
    });
  });

  it("a key that is pasted here goes to the hidden field, whole, and is not shown", async () => {
    for (const pasted of [[`\u001b[200~${KEY}\u001b[201~`], [KEY.slice(0, 20), KEY.slice(20)]]) {
      const card = open({ openedItself });
      await pause(CONSENT_SHORTCUT_ARM_MS + 400);
      for (const piece of pasted) card.write(piece);
      await vi.waitFor(() =>
        expect(card.onKeyText.mock.calls.map(([text]) => text).join("")).toBe(KEY),
      );
      expect(card.onChoose.mock.calls).toEqual([["apikey"]]);
      expect(card.onStrayInput).not.toHaveBeenCalled();
      expect(card.frame()).not.toContain("abcdef");
      cleanup();
    }
  });

  it("Esc leaves the card, and from a list behind it leads back to its row", async () => {
    const card = open({ openedItself });
    await pause(CONSENT_SHORTCUT_ARM_MS + 400);
    await card.goTo("Something else");
    await pause(120);
    await card.press(ENTER, "Another service with its own address");
    await pause(60);
    await card.press(ESC, "Connect a model");
    expect(card.marked()).toBe("Something else");
    expect(card.onCancel).not.toHaveBeenCalled();
    card.write(ESC);
    await vi.waitFor(() => expect(card.onCancel).toHaveBeenCalledTimes(1));
  });

  it("a step back marks the way that was chosen, also behind Something else", async () => {
    expect(open({ openedItself, startAt: "apikey" }).marked()).toBe("API key");
    expect(open({ openedItself, startAt: "oauth-github-copilot" }).marked()).toBe("GitHub Copilot");
    expect(open({ openedItself, startAt: "oauth-poe" }).marked()).toBe("Poe");
    const own = open({ openedItself, startAt: "own-address" });
    expect(own.marked()).toBe("Another service with its own address");
    await pause(60);
    await own.press(ESC, "Connect a model");
    expect(own.marked()).toBe("Something else");
  });
});

describe("letters on the card", () => {
  it("are a message when it opened by itself, and Enter behind them chooses nothing", async () => {
    const card = open({ openedItself: true });
    await pause(CONSENT_SHORTCUT_ARM_MS + 400);
    await card.press("fix the sum", "What you type goes into your message.");
    card.write(ENTER);
    await pause(150);
    expect(card.onStrayInput).toHaveBeenCalledWith("fix the sum");
    expect(card.onChoose).not.toHaveBeenCalled();
  });

  it("find a way when it was opened with /login, also one behind Something else and one by its company", async () => {
    for (const [typed, name] of [
      ["clau", "Claude"],
      ["anthropic", "Claude"],
      ["openai", "ChatGPT"],
      ["hugg", "Hugging Face"],
      ["own address", "Another service with its own address"],
      ["lm studio", "Another service with its own address"],
    ] as const) {
      const card = open();
      await card.press(typed, "Search:");
      expect(card.marked()).toBe(name);
      cleanup();
    }
  });
});

describe("nothing that could be chosen before is gone", () => {
  it("every sign-in, the Anthropic Console, a server of one's own, the gateway, a key and what was found", () => {
    const reached = new Set(
      [...connectMethods(FOUND, SERVERS), ...OTHER_METHODS].map(({ method }) => method),
    );
    for (const { method } of OAUTH_PROVIDER_MENU_ENTRIES) expect(reached).toContain(method);
    for (const method of [
      "apikey",
      "gateway",
      "own-address",
      "free",
      "browser-anthropic",
      "claude-code",
      "reuse-codex",
      "reuse-claude-code",
      "reuse-github-copilot",
      "local:ollama",
      "local:lmstudio",
    ] as const)
      expect(reached).toContain(method);
    const all = [...connectMethods(), ...OTHER_METHODS].map(({ method }) => method);
    expect(new Set(all).size).toBe(all.length); // and nothing twice
  });

  it("each account is found by its name and taken with Enter", async () => {
    for (const { method, label } of PLAN_METHODS) {
      const card = open();
      await card.press(label, "Search:");
      card.write(ENTER);
      await vi.waitFor(() => expect(card.onChoose.mock.calls).toEqual([[method]]));
      cleanup();
    }
  }, 60_000);

  it("says what has to be there first", () => {
    expect(open({ startAt: "claude-code", columns: 120 }).frame()).toContain(
      "needs the claude program on this computer",
    );
  });
});

describe("who has no key yet", () => {
  it("chooses a way by its place, each with one sentence, and Esc is one step back", async () => {
    const card = open({ openedItself: true });
    await card.goTo("I have no key yet");
    await pause(CONSENT_SHORTCUT_ARM_MS + 400);
    await card.press(ENTER, "Ways to a model without paying");
    for (const { name, says } of WAYS_WITHOUT_KEY)
      expect(card.frame().replace(/ {2,}/gu, " ")).toContain(`${name} ${says}`);
    await pause(60);
    await card.press(ESC, "Connect a model");
    expect(card.marked()).toBe("I have no key yet");
    await card.press(ENTER, "Ways to a model without paying");
    await pause(CONSENT_SHORTCUT_ARM_MS + 400);
    card.write(ENTER);
    await vi.waitFor(() =>
      expect(card.onChoose.mock.calls).toEqual([[`free:${WAYS_WITHOUT_KEY[0]!.id}`]]),
    );
  });

  it("comes back from the key field to the way that was chosen", () => {
    expect(open({ startAt: "free:openrouter" }).marked()).toBe("OpenRouter");
  });

  it("sees the page and the command of a program before it is used", async () => {
    const card = open({ startAt: "free:ollama" });
    await pause(CONSENT_SHORTCUT_ARM_MS + 400);
    await card.press(ENTER, "Ollama runs a model on this computer");
    expect(card.frame()).toContain("https://ollama.com/download");
    expect(card.frame()).toContain(
      `Install it. In a terminal: ${WAYS_WITHOUT_KEY.at(-1)!.command}`,
    );
    await card.press(DOWN);
    await pause(CONSENT_SHORTCUT_ARM_MS + 400);
    card.write(ENTER);
    await vi.waitFor(() => expect(card.onChoose.mock.calls).toEqual([["free:ollama"]]));
  });

  it("the list is data: another order, or none, needs no other change", () => {
    const [google, ...others] = WAYS_WITHOUT_KEY;
    expect(connectMethods([], [], []).map(({ label }) => label)).toEqual(
      SEVEN.filter((name) => name !== "I have no key yet"),
    );
    expect(noKeyLine([...others, google!])).toContain(others[0]!.page);
    expect(noKeyLine([])).toBe("");
  });
});

it.each([
  [12, 4],
  [14, 7],
])(
  "in %s rows it shows %s of its rows, always with the marked one, and leaves the bottom row its place",
  async (terminalRows, seen) => {
    const card = open({ columns: 40, terminalRows, openedItself: true });
    const fits = () =>
      expect(card.frame().split("\n").length).toBeLessThanOrEqual(terminalRows - 2);
    expect(card.names().filter((name) => SEVEN.includes(name))).toEqual(SEVEN.slice(0, seen));
    if (seen < 7) expect(card.frame()).toContain(`${7 - seen} more`);
    fits();
    await card.goTo("Something else");
    fits();
    await card.press("hello", "What you type");
    fits();
  },
);

it("stands whole in a small window", () => {
  const card = open({ columns: 60, terminalRows: 20, openedItself: true });
  expect(card.names()).toEqual(SEVEN);
  expect(
    Math.max(
      ...card
        .frame()
        .split("\n")
        .map((line) => line.length),
    ),
  ).toBeLessThanOrEqual(60);
  expect(card.frame().split("\n").length).toBeLessThanOrEqual(16);
});
