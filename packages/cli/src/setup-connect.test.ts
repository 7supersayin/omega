import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  chooseSetupWay,
  companyLines,
  isKeyNotAddress,
  planLines,
  serviceAddress,
  setupWayLines,
  withoutPlaces,
  type SetupWay,
  type SetupWaysHost,
} from "./setup-connect.js";
import { setManagedSettingsSystemPathForTests } from "./chat/managed-settings.js";
import { wayWithoutKey } from "./chat/ways-without-key.js";
import { linesFor, type Filled, type ListLine, type Picked } from "./setup-list.js";

const scratch = mkdtempSync(path.join(tmpdir(), "omega-setup-connect-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const BACK = Symbol("Esc");
/** An answer: the words of a line, a text for a field, or Esc. */
type Said = string | typeof BACK;

/** Answers the screens one after the other and writes down what each of them showed. */
async function ask(
  said: readonly Said[],
  host: Partial<SetupWaysHost> = {},
): Promise<{ readonly way: SetupWay; readonly shown: readonly string[] }> {
  const left = [...said];
  const shown: string[] = [];
  const next = (): Said => {
    const one = left.shift();
    if (one === undefined) throw new Error(`no answer left at: ${shown.at(-1)}`);
    return one;
  };
  const way = await chooseSetupWay({
    env: { OMEGA_HOME: path.join(scratch, "home"), HOME: scratch },
    workspaceRoot: scratch,
    found: [],
    local: [],
    knowsTerms: () => true,
    fetch: async () => {
      throw new Error("nobody may be asked here");
    },
    ...host,
    screens: {
      pick: async <T>(
        title: string,
        lines: readonly ListLine<T>[],
        options: { readonly note?: string } = {},
      ): Promise<Picked<T>> => {
        shown.push(
          [title, options.note, ...lines.map(({ words }) => words)]
            .filter((part) => part !== undefined)
            .join(" | "),
        );
        const one = next();
        if (one === BACK) return { kind: "back" };
        const line = lines.find(({ words }) => words === one);
        if (line === undefined) throw new Error(`${String(one)} is not in: ${shown.at(-1)}`);
        return { kind: "picked", value: line.value };
      },
      fill: async (title, options = {}): Promise<Filled> => {
        for (;;) {
          const one = next();
          const text = one === BACK ? "" : String(one).trim();
          const isHidden =
            typeof options.hidden === "function" ? options.hidden(text) : options.hidden === true;
          const wrong = one === BACK ? undefined : options.check?.(text);
          shown.push(
            [title, options.note, isHidden ? "(hidden)" : text, wrong]
              .filter((part) => part !== undefined)
              .join(" | "),
          );
          if (one === BACK) return { kind: "back" };
          if (wrong === undefined) return { kind: "filled", text };
        }
      },
    },
  });
  expect(left).toEqual([]);
  return { way, shown };
}

/** The row of the card that begins with this name, as it stands there with `width` cells for the names. */
const row = (name: string, more: string, width = 19): string => `${name.padEnd(width)}${more}`;
const PASTE = row("API key", "you pay for what you use");
const NO_KEY_ROW = row("I have no key yet", "start without paying");
const OTHERS = row("Something else", "more accounts, your own server");
const OWN = "Another service with its own address";
const modelList =
  (...ids: readonly string[]): typeof fetch =>
  async () =>
    new Response(JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) }));

describe("the ways to connect a model in omega setup", () => {
  it("shows only what can work here, with what was found by its name", () => {
    const seven = [
      "ChatGPT",
      "Claude",
      "GitHub Copilot",
      "API key",
      "Future AGI",
      "I have no key yet",
      "Something else",
    ];
    const names = (...given: Parameters<typeof setupWayLines>) =>
      setupWayLines(...given).map(({ words }) => words.split(/ {2,}/u)[0]);
    expect(names([], [])).toEqual(seven);
    expect(names(["codex", "claude-code"], ["ollama"])).toEqual([
      "Codex login",
      "Claude Code login",
      "Ollama",
      ...seven,
    ]);
    expect(names([], [], false)).toEqual(seven.filter((name) => name !== "Future AGI")); // the rules of a company forbid it
    expect(setupWayLines([], []).map(({ words }) => words)).toEqual(
      expect.arrayContaining([PASTE, NO_KEY_ROW, OTHERS]),
    );
  });

  it("who has no key yet gets the page where one is made, and what it costs", async () => {
    const google = "Google AI Studio: Free with a Google account. Google may use what you send.";
    const { way, shown } = await ask([NO_KEY_ROW, google, BACK, google, "AQ.made-up"]);
    expect(way).toEqual({ kind: "key", vendor: "google", key: "AQ.made-up" });
    expect(shown.at(-1)).toBe(
      "Paste your key of Google (Gemini) | Make a key at https://aistudio.google.com/apikey and copy it. Free with a Google account. Google may use what you send. | (hidden)",
    );
  });

  it("an account without credit starts with a free model", async () => {
    const { way } = await ask([
      NO_KEY_ROW,
      "OpenRouter: Free models with an account, 50 requests a day.",
      "sk-or-v1-made-up",
    ]);
    expect(way).toEqual({
      kind: "key",
      vendor: "openrouter",
      key: "sk-or-v1-made-up",
      model: "openrouter/free",
    });
  });

  it("a program for this computer needs no key", async () => {
    const ollama = wayWithoutKey("ollama")!;
    expect(ollama.says).toMatch(/^Free on your own computer\. [\d.]+ [GM]B to download\.$/u);
    const { way, shown } = await ask([
      NO_KEY_ROW,
      `Ollama: ${ollama.says}`,
      "Ollama runs now: use it",
    ]);
    expect(way).toEqual({ kind: "local", vendor: "ollama" });
    expect(shown.at(-1)).toContain("https://ollama.com/download");
    expect(shown.at(-1)).toContain(`In another terminal: ${ollama.command}`);
  });

  it("a key that shows whose it is asks nothing more", async () => {
    const { way, shown } = await ask([PASTE, "export ANTHROPIC_API_KEY=sk-ant-made-up"]);
    expect(way).toEqual({ kind: "key", vendor: "anthropic", key: "sk-ant-made-up" });
    expect(shown.at(-1)).toBe("Paste your API key | (hidden)");
  });

  it("any other key asks for the company, in the order of the alphabet, and Esc is one step back each time", async () => {
    const { way, shown } = await ask([PASTE, "made-up", BACK, BACK, PASTE, "made-up", "DeepSeek"]);
    expect(way).toEqual({ kind: "key", vendor: "deepseek", key: "made-up" });
    expect(shown.map((screen) => screen.split(" | ")[0])).toEqual([
      "Connect a model",
      "Paste your API key",
      "Whose key is it?",
      "Paste your API key",
      "Connect a model",
      "Paste your API key",
      "Whose key is it?",
    ]);
    const names = companyLines().map(({ words }) => words);
    expect(names).toEqual(
      [...names].sort((one, other) => one.localeCompare(other, "en", { sensitivity: "base" })),
    );
    expect(names.length).toBeGreaterThan(30);
    expect(linesFor(companyLines(), "openai")[0]?.value).toBe("openai");
  });

  it("Esc on the first list leaves, and an empty key is asked for again", async () => {
    expect((await ask([BACK])).way).toEqual({ kind: "leave" });
    const { shown } = await ask([PASTE, "", BACK, BACK]);
    expect(shown[1]).toContain("There is no key yet.");
  });

  it("a plan shows the terms of its company once, and No goes back to the card", async () => {
    const chatgpt = row("ChatGPT", "with your plan: Plus, Pro, Business");
    const { way, shown } = await ask([chatgpt, "No, go back", chatgpt, "Yes, go on"], {
      knowsTerms: () => false,
    });
    expect(way).toEqual({ kind: "plan", vendor: "openai", acceptsTerms: true });
    expect(shown[1]).toMatch(/^The terms of ChatGPT \(OpenAI\) \| .*ChatGPT/u);
    expect((await ask([chatgpt])).way).toEqual({
      kind: "plan",
      vendor: "openai",
      acceptsTerms: false,
    });
  });

  it("offers every plan that a typed answer reaches", async () => {
    const { oauthProviderVendors } = await import("./connect/providers.js");
    const plans = planLines({}).map(({ value }) => value.vendor);
    expect(plans).toContain("claude-code"); // `anthropic oauth` runs it too
    expect(
      oauthProviderVendors({}).filter(
        (vendor) => vendor !== "anthropic" && !plans.includes(vendor),
      ),
    ).toEqual([]);
  });

  it("uses a login that was found, each by its own row", async () => {
    const codex = row("Codex login", "found on this computer: your ChatGPT plan");
    expect((await ask([codex], { found: ["codex"] })).way).toEqual({
      kind: "found",
      login: "codex",
      acceptsTerms: false,
    });
    const claude = row("Claude Code login", "found on this computer: your Claude plan");
    expect((await ask([claude], { found: ["codex", "claude-code"] })).way).toEqual({
      kind: "found",
      login: "claude-code",
      acceptsTerms: false,
    });
  });

  it("Claude runs through Claude Code here, and every other account stands behind Something else", async () => {
    expect((await ask([row("Claude", "with your plan: Pro, Max")])).way).toEqual({
      kind: "plan",
      vendor: "claude-code",
      acceptsTerms: false,
    });
    const { way, shown } = await ask([OTHERS, BACK, OTHERS, "Poe"]);
    expect(way).toEqual({ kind: "plan", vendor: "poe", acceptsTerms: false });
    expect(shown.map((screen) => screen.split(" | ")[0])).toEqual([
      "Connect a model",
      "Something else",
      "Connect a model",
      "Something else",
    ]);
  });

  it("asks for the key of the same company again after it was refused", async () => {
    const { way, shown } = await ask(["gsk_made-up"], { begin: { keyOf: "groq" } });
    expect(shown[0]).toBe("Paste your key of Groq | (hidden)");
    expect(way).toEqual({ kind: "key", vendor: "groq", key: "gsk_made-up" });
  });
});

describe("a service with its own address in omega setup", () => {
  it("asks for the address, the key and the model, and nothing else", async () => {
    const asked: { readonly url: string; readonly key: string | null }[] = [];
    const { way, shown } = await ask(
      [OTHERS, OWN, "models.example.com/v1/chat/completions", "made-up", "gpt-6.3-astra"],
      {
        fetch: async (url, init) => {
          asked.push({ url: String(url), key: new Headers(init?.headers).get("authorization") });
          return await modelList("text-embedding-3-large", "gpt-6.3-astra")("");
        },
      },
    );
    expect(asked).toEqual([
      { url: "https://models.example.com/v1/models", key: "Bearer made-up" },
      { url: "https://models.example.com/v1/chat/completions", key: "Bearer made-up" }, // empty: whether it has that path
    ]);
    expect(way).toEqual({
      kind: "service",
      service: {
        id: "models-example",
        isKnown: false,
        hasList: true,
        address: "https://models.example.com/v1",
        key: "made-up",
        kind: "openai-compatible",
        model: "gpt-6.3-astra",
      },
    });
    expect(shown[3]).toBe(
      "The key for models.example.com | Press Enter if it needs none. | (hidden)",
    );
    expect(shown[4]).toBe(
      "Which model of models.example.com? | gpt-6.3-astra | text-embedding-3-large",
    );
  });

  it("words are no key: they are not taken, whosever key is asked for", async () => {
    const words = "q1 hello there";
    const NONE = "A key has no spaces, and this has one. Paste only the key.";
    for (const [before, back] of [
      [[PASTE], 2],
      [[OTHERS, OWN, "https://a.example.com"], 4],
      [[row("Future AGI", "your company's gateway"), "Paste its key"], 3],
    ] as const) {
      const { shown } = await ask([
        ...before,
        words,
        ...Array.from({ length: back }, (): typeof BACK => BACK),
      ]);
      expect(shown.join("\n"), before[0]).toContain(NONE);
      expect(shown.join("\n"), before[0]).not.toContain(words);
    }
  });

  it("never shows a key that is pasted where the address belongs", async () => {
    const { shown } = await ask([OTHERS, OWN, "sk-ant-api03-made-up", BACK, BACK, BACK]);
    expect(shown[2]).toContain("(hidden)");
    expect(shown[2]).toContain("That looks like a key. First the address");
    expect(shown.join("\n")).not.toContain("made-up");
  });

  it("a key that is not accepted is asked for again, and a service that does not answer asks for the address again", async () => {
    const wrong = await ask(
      [OTHERS, OWN, "https://a.example.com", "made-up", BACK, BACK, BACK, BACK],
      {
        fetch: async () => new Response("{}", { status: 401 }),
      },
    );
    expect(wrong.shown[4]).toBe(
      "The key for a.example.com | a.example.com did not accept this key. | (hidden)",
    );
    expect(wrong.way).toEqual({ kind: "leave" });
    const silent = await ask([OTHERS, OWN, "https://a.example.com", "", BACK, BACK, BACK]);
    expect(silent.shown[4]).toContain("a.example.com did not answer.");
  });

  it("a service without a list of models asks for the name of one", async () => {
    const { way } = await ask([OTHERS, OWN, "http://localhost:8000/v1", "", "my-model"], {
      fetch: async () => new Response("{}", { status: 404 }),
    });
    expect(way).toMatchObject({
      kind: "service",
      service: { id: "local-8000", hasList: false, key: "", model: "my-model" },
    });
  });

  it("sends no key to an address that the rules of the company do not name", async () => {
    const policy = path.join(scratch, "managed.json");
    writeFileSync(policy, JSON.stringify({ auth: { allowedProviders: ["custom"] } }));
    setManagedSettingsSystemPathForTests(policy);
    let asked = 0;
    try {
      const { shown } = await ask(
        [OTHERS, OWN, "https://models.example.com/v1", "made-up-key", BACK, BACK, BACK],
        {
          fetch: async () => {
            asked += 1;
            return Response.json({ object: "list", data: [{ id: "m" }] });
          },
        },
      );
      expect(asked, shown.join("\n")).toBe(0);
    } finally {
      setManagedSettingsSystemPathForTests(undefined);
    }
  });

  it("takes an address as people write it, and tells it from a key", () => {
    expect(serviceAddress("localhost:8000/v1/")).toBe("http://localhost:8000/v1");
    expect(serviceAddress(" api.example.com/v1 ")).toBe("https://api.example.com/v1");
    expect(serviceAddress("https://api.example.com/v1/models")).toBe("https://api.example.com/v1");
    expect(
      ["integrate.api.nvidia.com/v1", "https://api.example.com/v1", "10.0.0.1:8080"].filter(
        isKeyNotAddress,
      ),
    ).toEqual([]);
    expect(isKeyNotAddress("sk-made-up")).toBe(true);
  });
});

it("says what was saved without the places of Omega's own files", () => {
  const written: string[] = [];
  const out = withoutPlaces({ write: (text: string) => written.push(text) });
  out.write("Stored openai credential (sk-…) in /srv/a/.omega/connect.json.\n");
  out.write("Global default backend unchanged (pass --default to make openai the default).\n");
  out.write("Saved: `omega chat` now uses ollama/qwen3 (/srv/a/.omega/config.json).\n");
  out.write("  Credits : $1.00 available\n  Stored  : /srv/a/.omega/auth.json (mode 0600)\n");
  out.write("\n");
  out.write("Ready. Model: gpt-6.3-astra (change with /model). Next: omega chat\n");
  out.write("Ready. Model: qwen3 (change with /model). Next: omega chat --backend house\n");
  expect(written).toEqual([
    "✓ Signed in.\n",
    "Saved: `omega chat` now uses ollama/qwen3.\n",
    "  Credits : $1.00 available\n",
    "\n",
    "Ready. Model: gpt-6.3-astra (change with /model). Next: omega\n",
    "Ready. Model: qwen3 (change with /model). Next: omega chat --backend house\n",
  ]);
});
