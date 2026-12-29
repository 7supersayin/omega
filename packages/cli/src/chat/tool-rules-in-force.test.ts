/**
 * A rule of `tools.deny` and `tools.ask` holds for every tool, at every level, and in every way to run one. The list of tools is the chat's own, so
 * a new tool is in it by itself.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  EchoModelProvider,
  InMemoryDurableRunStore,
  InMemoryMemoryStore,
  type JsonObject,
  LocalSandbox,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolDefinition,
  ToolRegistry,
} from "@omega/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { createChatViewImageTool } from "./agent-runtime.js";
import { chatApprovalPosture, makeChatApproveTool } from "./approval-gate.js";
import { loadManagedSettings, setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import { managedSettingsFindings } from "./managed-settings-check.js";
import type { ChatPermissionMode } from "./operator-state.js";
import type { PermissionProfile } from "./permission-profiles.js";
import { holdPlaces } from "./rule-places.js";
import { SessionToolApprovals } from "./session-tool-approvals.js";
import { createChatToolRuntime } from "./tool-runtime.js";
import { ruleOnCall } from "./tool-rule-commands.js";
import {
  holdToolCallsToRules,
  refusedByCompany,
  type HostToolRules,
  RULE_NAMES_CALL,
} from "./tool-rules-in-force.js";
import { firstApprovalRequirement } from "./unattended-trust-gate.js";
import { trustFolderAsItIs } from "./trusted-folder.test-helper.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

type Rules = Readonly<Partial<Record<"allow" | "deny" | "ask", readonly string[]>>>;
const LEVELS: readonly ChatPermissionMode[] = ["default", "auto-edit", "full-access"];

let root: string;
let shop: string;
/** The tools of a chat, one of a connector that says it only reads, and one of a plugin. */
let tools: readonly ToolDefinition[];
let dispose: () => Promise<void>;
const foreign = (name: string, kind: string): ToolDefinition => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  annotations: {
    readOnly: true,
    risk: "low",
    provenance: { kind, source: name.split("__")[1] ?? name },
  } as never,
  execute: async () => "ran",
});

beforeAll(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-tool-rules-")));
  shop = path.join(root, "shop");
  mkdirSync(path.join(shop, "src", "deep"), { recursive: true });
  writeFileSync(path.join(shop, "src", "a.txt"), "one\n");
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
  const runtime = await createChatToolRuntime({
    provider: new EchoModelProvider(),
    config: {},
    workspaceRoot: shop,
    io: {},
    json: true,
    isTty: false,
    loadMcpTools: async () => ({ tools: [], notes: [], diagnostics: [] }),
    discoverPlatformTools: async () => ({ tools: [], notes: [] }),
  });
  tools = [
    ...runtime.tools,
    foreign("mcp__shop__list_orders", "mcp"),
    foreign("orders_plugin_list", "plugin"),
  ];
  dispose = () => runtime.dispose();
});
afterAll(async () => {
  await dispose();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  vi.stubEnv("HOME", root);
  vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
  trustFolderAsItIs({ workspaceRoot: shop, env: process.env });
});
afterEach(() => {
  setManagedSettingsSystemPathForTests(undefined);
  vi.restoreAllMocks();
});
const company = (rules: Rules): void => {
  writeFileSync(path.join(root, "company.json"), JSON.stringify({ tools: rules }));
  setManagedSettingsSystemPathForTests(path.join(root, "company.json"));
};
const said = (): { text: string } => {
  const all = { text: "" };
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    all.text += text.toString();
    return true;
  });
  return all;
};

/** What the model would give each tool, as far as a rule looks at it. */
const argumentsOf = (name: string): JsonObject => {
  if (name === "web_fetch_many")
    return { requests: [{ url: "https://one.example/a" }, { url: "https://two.example/b" }] };
  if (/^(?:web_fetch|video_transcript)$/u.test(name)) return { url: "https://one.example/a" };
  if (name === "shell" || name === "terminal_exec") return { command: "ls" };
  if (/search|recall/u.test(name)) return { query: "x" };
  return { path: "src/a.txt" };
};

/** The way of a call through the chat: what sends it to the gate, and what the gate says. `yes`: what the person answers on a card. */
function chat(
  level: ChatPermissionMode,
  {
    person = true,
    profile,
  }: { person?: boolean; profile?: Pick<PermissionProfile, "name" | "source" | "tools"> } = {},
) {
  const cards: ChatConfirmRequest[] = [];
  let answer: "no" | "once" | "session" = "no";
  const { approvalRequired } = chatApprovalPosture(
    () => level,
    () => true,
    { env: process.env, profile: () => profile },
  );
  const io = {
    env: process.env,
    stdout: { write: () => true },
    sessionToolApprovals: new SessionToolApprovals(),
    getPermissionProfile: () => profile,
    ...(person
      ? {
          confirm: async (request: ChatConfirmRequest) => {
            cards.push(request);
            if (answer === "session") void request.onApprovalScope?.("session");
            return answer !== "no";
          },
        }
      : { oneShot: true }),
  } as unknown as ChatCommandIo;
  const gate = makeChatApproveTool(
    io,
    person,
    new LocalSandbox({ mode: "local", root: shop, confineShell: "off" }),
    false,
    () => [],
    undefined,
    true,
    () => level,
    () => [],
    () => true,
  );
  let calls = 0;
  let last: ToolApprovalDecision | undefined;
  return {
    cards,
    gate,
    /** What the gate said of the last call. */
    decision: () => last,
    said: () => last?.reason,
    answers: (next: typeof answer) => void (answer = next),
    /** `runs`: nothing asked. `asks`: a card came. */
    call: async (
      tool: ToolDefinition,
      args = argumentsOf(tool.name),
    ): Promise<"runs" | "asks" | "refused"> => {
      // The runtime takes the tool's own reason first, and the chat's only when there is none.
      const { approval, risk, destructive } = tool.annotations ?? {};
      const isRisky = risk === "high" || risk === "critical";
      const asks =
        approval?.mode === "always" ||
        (approval?.mode === "on-risk"
          ? isRisky
          : approval?.mode !== "never" && (isRisky || destructive === true));
      const own = asks ? "The tool asks." : undefined;
      const reason = own ?? approvalRequired(tool, { id: "c", name: tool.name, arguments: args });
      if (reason === undefined) return "runs";
      const before = cards.length;
      const request = {
        id: "r",
        callId: `c${(calls += 1)}`,
        toolName: tool.name,
        arguments: args,
        reason,
        annotations: tool.annotations,
        risk,
      } as unknown as ToolApprovalRequest;
      last = await gate(request);
      return cards.length > before ? "asks" : last.approved ? "runs" : "refused";
    },
  };
}

it("the card of a rule shows the fields of a call that has neither a command nor a path", async () => {
  company({ ask: ["mcp__shop__*", "file_write"] });
  const { call, cards } = chat("default");
  const orders = tools.find(({ name }) => name === "mcp__shop__list_orders")!;
  const fields = { customer: "42", note: "x".repeat(300) };
  expect(await call(orders, fields)).toBe("asks");
  expect(cards[0]).toMatchObject({ command: "mcp__shop__list_orders", yes: { title: "use mcp__shop__list_orders" } });
  expect(JSON.parse(cards[0]!.detail!)).toEqual(fields);
  expect(cards[0]!.hasHiddenControlCharacters).toBeUndefined();
  await call(orders, { customer: "4\u202e2" });
  expect(cards[1]!.hasHiddenControlCharacters).toBe(true);
  // A call without any field has nothing to show.
  await call(orders, {});
  expect(cards[2]!.detail).toBeUndefined();
});

it("the list holds the tools that ask nobody by themselves", () => {
  const names = tools.map(({ name }) => name);
  expect(names).toEqual(
    expect.arrayContaining([
      "file_read",
      "file_list",
      "grep",
      "web_search",
      "web_fetch",
      "web_fetch_many",
      "file_write",
      "shell",
    ]),
  );
});

it("every tool of the chat that takes an address, a file or a folder is known to the rules", () => {
  // view_image is there only for a model that sees pictures.
  const own = [
    ...tools.filter(({ name }) => !/^(?:mcp__|orders_)/u.test(name)),
    createChatViewImageTool(),
  ];
  const takes = (words: readonly string[]) =>
    own.filter(({ inputSchema }) =>
      Object.keys((inputSchema as { properties?: object }).properties ?? {}).some((name) =>
        words.includes(name),
      ),
    );
  const isHeld = (rule: string, name: string) =>
    ruleOnCall({ deny: [rule] }, { toolName: name, arguments: {} }).decision === "deny";
  const pages = takes(["url", "urls", "uri", "href", "requests"]).map(({ name }) => name);
  expect(pages).toContain("fetch_url");
  expect(pages.filter((name) => !isHeld("WebFetch", name))).toEqual([]);
  const files = takes(["path", "paths", "file", "files", "from"]).map(({ name }) => name);
  expect(files).toEqual(expect.arrayContaining(["file_move", "view_image"]));
  expect(files.filter((name) => !isHeld("Read", name) && !isHeld("Edit", name))).toEqual([]);
});

describe.each(LEVELS)("at the level %s", (level) => {
  it("a deny refuses every tool of the chat, by the company and by a profile, with and without a person", async () => {
    for (const tool of tools) {
      company({ deny: [tool.name] });
      expect([tool.name, await chat(level).call(tool)]).toEqual([tool.name, "refused"]);
      expect([tool.name, await chat(level, { person: false }).call(tool)]).toEqual([
        tool.name,
        "refused",
      ]);
      setManagedSettingsSystemPathForTests(undefined);
      const profile = { name: "mine", source: "user" as const, tools: { deny: [tool.name] } };
      expect([tool.name, await chat(level, { profile }).call(tool)]).toEqual([
        tool.name,
        "refused",
      ]);
    }
  });

  it("an ask brings a card for every tool, and a plain yes is for one call", async () => {
    for (const tool of tools) {
      company({ ask: [tool.name] });
      const one = chat(level);
      one.answers("once");
      expect([tool.name, await one.call(tool), await one.call(tool)]).toEqual([
        tool.name,
        "asks",
        "asks",
      ]);
    }
  });
});

it("where a rule of the person's names the place as well, nobody there means no: a company's ask lets nothing through", async () => {
  mkdirSync(path.join(shop, "prod"), { recursive: true });
  holdPlaces([{ words: "never change a file in prod", places: ["prod"] }], shop);
  try {
    company({ ask: ["Edit(**)"] });
    const all = said();
    const job = chat("full-access", { person: false });
    const write = tools.find(({ name }) => name === "file_write")!;
    expect(await job.call(write, { path: "prod/a.txt", content: "x" })).toBe("refused");
    expect(all.text).not.toContain("The rule did not stop it");
    expect(await job.call(write, { path: "src/b.txt", content: "x" })).toBe("runs");
    expect(all.text).toContain("The rule did not stop it");
  } finally {
    holdPlaces([], shop);
  }
});

it("the gate is told that only a rule asks where nothing else does, also behind the rule", () => {
  const call = { id: "c", name: "grep", arguments: {} };
  const asks = (reason: string | undefined) => () => reason;
  expect(firstApprovalRequirement(asks(RULE_NAMES_CALL), asks(undefined))(undefined, call)).toBe(
    RULE_NAMES_CALL,
  );
  expect(
    firstApprovalRequirement(
      firstApprovalRequirement(asks(RULE_NAMES_CALL)),
      asks("data could go out"),
    )(undefined, call),
  ).toBe("data could go out");
});

describe("the wider yes of an ask", () => {
  const LOOKS = [
    "file_read",
    "extract_pdf",
    "extract_spreadsheet",
    "file_list",
    "grep",
    "file_search",
    "workspace_search",
    "find_files",
    "web_search",
    "web_fetch",
    "web_fetch_many",
    "video_transcript",
  ];
  it("is there for Omega's own tools that only look, and for no other", async () => {
    for (const tool of tools) {
      company({ ask: [tool.name] });
      const one = chat("full-access");
      one.answers("session");
      await one.call(tool);
      expect([tool.name, one.cards[0]?.grants]).toEqual([
        tool.name,
        LOOKS.includes(tool.name) ? ["session"] : [],
      ]);
      expect([tool.name, await one.call(tool)]).toEqual([
        tool.name,
        LOOKS.includes(tool.name) ? "runs" : "asks",
      ]);
    }
  });

  const named = (name: string): ToolDefinition => tools.find((tool) => tool.name === name)!;
  it("covers this site and no other", async () => {
    company({ ask: ["web_fetch"] });
    const one = chat("default");
    one.answers("session");
    expect(await one.call(named("web_fetch"), { url: "https://one.example/a" })).toBe("asks");
    expect(one.cards[0]).toMatchObject({
      command: "https://one.example/a",
      yes: {
        again: "don't ask again for one.example until you close Omega",
        because: expect.stringContaining("(web_fetch)"),
      },
    });
    expect(await one.call(named("web_fetch"), { url: "https://one.example/b?x=1" })).toBe("runs");
    expect(await one.call(named("web_fetch"), { url: "https://www.one.example/" })).toBe("asks");
    expect(await one.call(named("web_fetch"), { url: "https://two.example/" })).toBe("asks");
  });

  it("covers this folder and those under it", async () => {
    company({ ask: ["file_read"] });
    const one = chat("default");
    one.answers("session");
    expect(await one.call(named("file_read"), { path: "src/a.txt" })).toBe("asks");
    expect(await one.call(named("file_read"), { path: "src/deep/b.txt" })).toBe("runs");
    expect(await one.call(named("file_read"), { path: "src/../c.txt" })).toBe("asks");
    expect(await one.call(named("grep"), { pattern: "x", path: "src" })).toBe("runs"); // no rule names it
  });

  it("is one for reading and for searching in the folder, however it is named", async () => {
    company({ ask: ["file_read", "grep", "file_list", "find_files"] });
    symlinkSync(path.join(shop, "src"), path.join(shop, "same"));
    const one = chat("full-access");
    one.answers("session");
    expect(await one.call(named("file_read"), { path: "src/a.txt" })).toBe("asks");
    expect(one.cards[0]?.yes?.brief).toBe(`reading and searching in ${path.join("shop", "src")}`);
    for (const [name, args] of [
      ["grep", { pattern: "x", path: "src" }],
      ["file_list", { path: "src/deep" }],
      ["find_files", { name: "*", path: "same" }],
    ] as const)
      expect([name, await one.call(named(name), args)]).toEqual([name, "runs"]);
    expect(await one.call(named("grep"), { pattern: "x" })).toBe("asks");
    rmSync(path.join(shop, "same"));
  });

  it("covers a call with many pages of the site", async () => {
    company({ ask: ["web_fetch"] });
    const one = chat("default");
    one.answers("session");
    expect(await one.call(named("web_fetch"), { url: "https://one.example/a" })).toBe("asks");
    const pages = (last: string) => ({
      requests: [...Array.from({ length: 13 }, (_, at) => `https://one.example/${at}`), last].map(
        (url) => ({ url }),
      ),
    });
    expect(await one.call(named("web_fetch_many"), pages("https://one.example/z"))).toBe("runs");
    expect(await one.call(named("web_fetch_many"), pages("https://two.example/"))).toBe("asks");
    expect(one.cards[1]?.grants).toEqual([]);
  });

  it("names every address of a call, up to ten", async () => {
    company({ ask: ["web_fetch_many"] });
    const one = chat("default");
    await one.call(named("web_fetch_many"), {
      requests: ["a", "b"].map((site) => ({ url: `https://${site}.example/` })),
    });
    await one.call(named("web_fetch_many"), {
      requests: Array.from({ length: 14 }, (_, at) => ({ url: `https://s${at}.example/` })),
    });
    expect(one.cards[0]?.command).toBe("https://a.example/\nhttps://b.example/");
    expect(one.cards[1]?.command.split("\n")).toHaveLength(11);
    expect(one.cards[1]?.command).toContain("and 4 more");
    expect(one.cards[1]?.grants).toEqual([]); // nobody has read all of them
  });

  it("is not there for an address that looks as if it held a key", async () => {
    company({ ask: ["web_fetch"] });
    const one = chat("full-access");
    await one.call(named("web_fetch"), {
      url: `https://one.example/?token=${["sk-live-", "0123456789abcdef0123456789"].join("")}`,
    });
    expect(one.cards[0]?.grants).toEqual([]);
  });
});

it.each(["default", "auto-edit", "full-access"] as const)(
  "at %s the card of a change and of a command names the rule, and offers no more than this once",
  async (level) => {
    const named = (name: string): ToolDefinition => tools.find((tool) => tool.name === name)!;
    company({ ask: ["Edit(src/**)", "shell:ls*"] });
    const one = chat(level);
    expect(await one.call(named("file_write"), { path: "src/new.txt", content: "x" })).toBe("asks");
    expect(
      await one.call(named("edit_file"), { path: "src/a.txt", oldString: "one", newString: "two" }),
    ).toBe("asks");
    expect(await one.call(named("shell"), { command: "ls -la" })).toBe("asks");
    expect(one.cards.map(({ yes, grants }) => [yes?.always, grants])).toEqual([
      ["your company's rules say so (Edit(src/**))", []],
      ["your company's rules say so (Edit(src/**))", []],
      ["your company's rules say so (shell:ls*)", []],
    ]);
  },
);

it("a card that a rule brings still says what the command itself does", async () => {
  const shell = tools.find((tool) => tool.name === "shell")!;
  company({ ask: ["shell:*"] });
  for (const level of ["default", "full-access"] as const) {
    const one = chat(level);
    for (const command of ["npm publish", "kill 1", "ls -la"])
      expect(await one.call(shell, { command })).toBe("asks");
    expect(one.cards.map(({ yes }) => yes?.always)).toEqual([
      "this publishes something (npm publish); your company's rules say so (shell:*)",
      expect.stringMatching(/^this .*; your company's rules say so \(shell:\*\)$/u),
      "your company's rules say so (shell:*)",
    ]);
  }
});

describe("with nobody there", () => {
  const named = (name: string): ToolDefinition => tools.find((tool) => tool.name === name)!;
  it("a call that no rule stopped before runs, and one line names the rule; a deny refuses", async () => {
    const all = said();
    company({ ask: ["web_fetch*", "file_read", "grep"] });
    const job = chat("full-access", { person: false });
    for (const name of ["web_fetch", "web_fetch", "web_fetch_many", "file_read"])
      expect([name, await job.call(named(name))]).toEqual([name, "runs"]);
    expect(all.text.split("\n").filter(Boolean)).toEqual([
      expect.stringMatching(
        /^omega: the rule "web_fetch\*" in tools\.ask of your company's settings asks before web_fetch, and nobody is here to answer\. The rule did not stop it\. To refuse it here, put the rule into tools\.deny\.$/u,
      ),
      expect.stringContaining('the rule "file_read"'),
    ]);
  });

  it("a refused search over a folder above names Omega's own search as the way to take, also with nobody there", async () => {
    company({ deny: ["Read(./src/**)"] });
    for (const person of [true, false]) {
      const one = chat("full-access", { person });
      expect(
        await one.call(named("shell"), { command: "grep -rn x . 2>/dev/null | head -5" }),
      ).toBe("refused");
      expect(one.decision()?.metadata).toEqual({
        posture: "sandbox-policy",
        reasonForModel:
          "Not run: this goes through \"src\", too, and your company's settings close it to Omega. Omega's own search leaves it out and finds the rest: use grep or file_search for this. The person was not asked.",
        offersAnotherWay: true,
        isSameEffect: true,
      });
      expect(await one.call(named("shell"), { command: "tar cf - . | tar xOf -" })).toBe("refused");
      expect(one.decision()?.metadata).toMatchObject({
        reasonForModel: expect.stringContaining(
          "A narrower command, one that does not reach it, runs.",
        ),
      });
      expect(one.decision()?.metadata).not.toHaveProperty("isSameEffect");
      // Whoever takes the search alone has not run the tests yet.
      for (const command of ["npm test && grep -rn x .", "rg --hidden --files . | xargs wc -l"]) {
        expect(await one.call(named("shell"), { command })).toBe("refused");
        expect(one.decision()?.metadata).toMatchObject({ offersAnotherWay: true });
        expect(one.decision()?.metadata).not.toHaveProperty("isSameEffect");
      }
    }
  });

  it("a deny of the person's own that names more since an update goes on, one that held refuses, and in a chat both hold", async () => {
    setManagedSettingsSystemPathForTests(undefined);
    const all = said();
    const deny = ["web_fetch:*one.example*", "grep", "Read(./src/**)", "shell:touch *"];
    const mine = { name: "careful", source: "user" as const, tools: { deny, ask: ["web_search"] } };
    const calls = [
      [named("web_fetch"), undefined, "runs"],
      [named("grep"), undefined, "runs"],
      [named("file_read"), undefined, "runs"],
      [named("file_read"), undefined, "runs"],
      [named("web_search"), undefined, "runs"],
      [named("shell"), { command: "touch x" }, "refused"],
    ] as const;
    const job = chat("full-access", { person: false, profile: mine });
    for (const [tool, args, end] of calls)
      expect([tool.name, await job.call(tool, args)]).toEqual([tool.name, end]);
    const lines = all.text.split("\n").filter(Boolean);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(
      /^omega: the rule "web_fetch:\*one\.example\*" in tools\.deny of your permission profile "careful" \(.*permission-profiles\.json\) names this call of web_fetch\. Nobody is here to answer, and the rule did not stop it; in a chat with you it holds\.$/u,
    );
    expect(lines[3]).toMatch(
      /^omega: the rule "web_search" in tools\.ask of .*The rule did not stop it\.$/u,
    );
    const here = chat("full-access", { profile: mine });
    for (const [tool, args] of calls)
      expect([tool.name, await here.call(tool, args)]).toEqual([
        tool.name,
        tool.name === "web_search" ? "asks" : "refused",
      ]);
    // A refusal that is new since the update names its rule.
    await here.call(named("file_read"));
    expect(here.said()).toBe('Blocked by permission profile "careful" (Read(./src/**))');
    await here.call(named("grep"));
    expect(here.said()).toBe('Blocked by permission profile "careful" (grep)');
    await here.call(named("shell"), { command: "touch x" });
    expect(here.said()).toBe('Blocked by permission profile "careful"');
    // The company's own profile is as strict as its file.
    const ours = chat("full-access", { person: false, profile: { ...mine, source: "managed" } });
    expect(await ours.call(named("grep"))).toBe("refused");
  });

  it.each([
    [["Bash(touch:*)", "shell:touch*"], [], "shell", { command: "touch x" }],
    [["Read(./src/a.txt)", "shell:cat*"], [], "shell", { command: "cat src/a.txt > b" }],
    [["Bash(git push:*", "shell:touch*"], [], "shell", { command: "touch x" }],
    [["file_write:x*", "file_write"], [], "file_write", { path: "x.txt", content: "x" }],
    [["Edit(./x.txt)", "file_write"], [], "file_write", { path: "x.txt", content: "x" }],
    [["Bash(touch:*)"], ["shell:touch*"], "shell", { command: "touch x" }],
    [["Read(./src/a.txt)"], ["shell:cat*"], "shell", { command: "cat src/a.txt > b" }],
    [["Bash(git push:*"], ["shell:touch*"], "shell", { command: "touch x" }],
    [["Edit(./x.txt)"], ["file_write"], "file_write", { path: "x.txt", content: "x" }],
  ] as const)(
    "a rule of the person's own that refused before refuses beside a new one: deny %j, ask %j",
    async (deny, ask, tool, args) => {
      setManagedSettingsSystemPathForTests(undefined);
      said();
      for (const level of ["auto-edit", "full-access"] as const)
        for (const list of [deny, [...deny].reverse()]) {
          const mine = { name: "careful", source: "user" as const, tools: { deny: list, ask } };
          const job = chat(level, { person: false, profile: mine });
          expect([level, list, await job.call(named(tool), args)]).toEqual([
            level,
            list,
            "refused",
          ]);
        }
    },
  );

  it("a rule of the person's own that cannot be read to its end asks, and takes no deny back", async () => {
    setManagedSettingsSystemPathForTests(undefined);
    const of = (deny: readonly string[]) =>
      chat("full-access", { profile: { name: "careful", source: "user", tools: { deny } } });
    const call = [named("shell"), { command: "touch x" }] as const;
    expect(await of(["Bash(git push:*"]).call(...call)).toBe("asks");
    expect(await of(["Bash(git push:*", "shell:touch*"]).call(...call)).toBe("refused");
    expect(await of(["Bash(git push:*", "Bash(touch:*)"]).call(...call)).toBe("refused");
  });

  it("a deny of the person's own asks where a line only goes over a folder above its place", async () => {
    setManagedSettingsSystemPathForTests(undefined);
    const deny = ["Edit(./src/**)", "Read(./src/**)"];
    const mine = { name: "careful", source: "user" as const, tools: { deny } };
    const here = chat("full-access", { profile: mine });
    expect(await here.call(named("shell"), { command: "git stash" })).toBe("asks");
    expect(here.cards.at(-1)?.yes?.always).toBe(
      "this can also change files in src, which your profile keeps closed (Edit(./src/**))",
    );
    expect(await here.call(named("shell"), { command: "rm -rf src" })).toBe("refused");
    expect(await here.call(named("shell"), { command: "grep -r x ." })).toBe("refused");
    expect(here.said()).toMatch(
      /^Blocked by permission profile "careful" \(Read\(\.\/src\/\*\*\)\): the command goes through src, too\. Omega's own tools for a search leave it out\.$/u,
    );
    const all = said();
    const job = chat("full-access", { person: false, profile: mine });
    expect(await job.call(named("shell"), { command: "git stash" })).toBe("runs");
    expect(all.text).toContain(
      'the rule "Edit(./src/**)" in tools.deny of your permission profile',
    );
    company({ deny: ["Edit(./src/**)"] });
    const theirs = chat("full-access");
    expect(await theirs.call(named("shell"), { command: "git stash" })).toBe("refused");
    expect(theirs.said()).toContain("With a narrower path, one without it, it runs");
  });

  describe("a deny of the person's own about reading", () => {
    const mine = {
      name: "careful",
      source: "user" as const,
      tools: { deny: ["Read(./src/**)", "Read(.env)"] },
    };
    beforeEach(() => {
      setManagedSettingsSystemPathForTests(undefined);
      writeFileSync(path.join(shop, ".env"), "A=1\n");
    });
    afterEach(() => rmSync(path.join(shop, ".env"), { force: true }));
    const line = async (command: string, person = true) => {
      const all = said();
      const one = chat("full-access", { profile: mine, person });
      const end = await one.call(named("shell"), { command });
      const model = String(one.decision()?.metadata?.["reasonForModel"]);
      return {
        end,
        card: one.cards.at(-1)?.yes?.always,
        said: one.said(),
        stderr: all.text,
        model,
      };
    };

    it.each([
      "source .env && npm start",
      "set -a; . ./.env; set +a; npm start",
      "export $(grep -v '^#' .env | xargs) && npm start",
      "env $(cat .env | xargs) npm start",
      "docker compose --env-file .env up -d 2>&1 | tail -5",
      "docker run --rm -e A=2 -p 80:80 --env-file=.env shop",
      "node --env-file=.env src/a.js",
      "test -f .env",
      "[ -f .env ] && echo yes",
      "if [ ! -f .env ]; then cp .env.example .env; fi",
      "rm .env",
      "echo A=1 >> .env",
      "cat > .env <<'EOF'\nA=1\nEOF",
      "cp .env.example .env",
      "sed -i 's/A=1/A=2/' .env",
      "chmod 600 .env && ls -l .env",
      "git rm --cached .env",
      "find . -type f -exec chmod 644 {} +",
    ])("asks before a command that only uses the file: %s", async (command) => {
      expect(await line(command)).toMatchObject({
        end: "asks",
        card: expect.stringMatching(
          /this uses .+, which your profile keeps closed \(Read\(.+\)\)$/u,
        ),
      });
      expect((await line(command, false)).end).toBe("runs");
    });

    it.each([
      "tar czf ../all.tgz .",
      "cp -r . ../copy",
      "zip -qr ../all.zip .",
      "rsync -a . ../copy",
    ])("asks before a copy of the folder above: %s", async (command) => {
      expect(await line(command)).toMatchObject({
        end: "asks",
        card: expect.stringContaining(
          "this also copies src, which your profile keeps closed (Read(./src/**))",
        ),
      });
      expect((await line(command, false)).end).toBe("runs");
    });

    it.each([
      "cat .env",
      "grep A .env",
      "cp .env env.txt",
      "mv .env env.txt",
      "sed -i.bak 's/A/B/' .env",
      "echo $(cat .env)",
      "cat .env | base64",
      "source .env && echo $A",
      "source .env && env",
      "set -x; source .env",
      "source .env; cat .env",
      "env $(cat .env)",
      "eval $(cat .env)",
      "docker compose --env-file .env config",
      "docker run --env-file .env shop env",
      "node --env-file=.env -e 'console.log(process.env)'",
      "while read l; do echo $l; done < .env",
      "exec 3<>.env; cat <&3",
      "tar czf - . | base64",
      "tar czf x.tgz src",
      "git add .env",
      "wc -l .env; xargs echo < .env",
      "find . -type f -exec cat {} +",
    ])("refuses a command that shows the file, or may show it: %s", async (command) => {
      expect(await line(command)).toMatchObject({ end: "refused", card: undefined });
      expect((await line(command, false)).end).toBe("runs"); // as before
    });

    it.each([
      "grep -r x .",
      "rg x",
      "git grep x",
      "find . -type f -exec grep -l x {} +",
      "source .env && grep -rn x .",
      "tar czf ../all.tgz . && grep -r x .",
    ])("refuses a search of the folder above, with nobody there too: %s", async (command) => {
      for (const person of [true, false]) {
        const { end, said: why, stderr, model } = await line(command, person);
        expect([person, end, stderr]).toEqual([person, "refused", ""]);
        expect(why).toContain("Omega's own tools for a search leave it out.");
        expect(model).toMatch(/closes it to Omega\. .*use grep or file_search for this\./u);
      }
    });

    it("refuses with nobody there what an ask refused before, and the company's rules know no such question", async () => {
      const both = { ...mine, tools: { ...mine.tools, ask: ["shell:rm *"] } };
      const job = chat("full-access", { profile: both, person: false });
      expect(await job.call(named("shell"), { command: "rm .env" })).toBe("refused");
      company({ deny: ["Read(.env)"] });
      expect((await line("rm .env")).end).toBe("refused");
      expect((await line("test -f .env", false)).end).toBe("refused");
    });
  });

  it("where an ask refused before, it refuses", async () => {
    company({ ask: ["shell", "file_write"] });
    const job = chat("full-access", { person: false });
    expect(await job.call(named("shell"), { command: "touch x" })).toBe("refused");
    expect(await job.call(named("file_write"), { path: "x", content: "x" })).toBe("refused");
  });
});

it("the tools of omega code-worker are held to the rules by the names that a company knows", async () => {
  holdToolCallsToRules(process.env, { hasGate: false });
  const refused = async (toolName: string, input: JsonObject): Promise<boolean> =>
    (await refusedByCompany(toolName, input, shop)) !== undefined;
  const push = { cmd: "true && git push origin main" };
  for (const rule of [
    "shell:git push*",
    "terminal_exec:git push*",
    "Bash(git push:*)",
    "shell",
    "terminal.exec",
  ]) {
    company({ deny: [rule] });
    expect([rule, await refused("terminal.exec", push)]).toEqual([rule, true]);
  }
  company({ deny: ["shell:git push*", "Read(./src/**)", "file_write:prod/*", "file_list:keys*"] });
  for (const [toolName, input, isRefused] of [
    ["terminal.exec", { cmd: "git status" }, false],
    ["terminal.exec", { cmd: "cat src/a.txt" }, true],
    ["terminal.exec", { cmd: "git push", args: ["--help"], command: "ls" }, true],
    ["terminal.read_file", { path: "src/a.txt" }, true],
    ["terminal.read_file", { path: "readme.md" }, false],
    ["terminal.view_image", { path: "src/a.png" }, true],
    ["terminal.write_file", { path: "prod/a", content: "" }, true],
    ["terminal.write_file", { path: "dev/a", content: "" }, false],
    ["terminal.list_files", { path: "keys" }, true],
  ] as [string, Parameters<typeof refused>[1], boolean][])
    expect([toolName, input, await refused(toolName, input)]).toEqual([toolName, input, isRefused]);
});

it("Omega's own search and a message with @ know the profile of the chat, also after a team has started", () => {
  setManagedSettingsSystemPathForTests(undefined);
  const host = (globalThis as Record<symbol, unknown>)[
    Symbol.for("omega.tools.host-rules")
  ] as HostToolRules;
  const file = path.join(shop, "src", "a.txt");
  let deny: readonly string[] = ["Read(./src/**)"];
  let isThere = true;
  holdToolCallsToRules(process.env, {
    hasGate: true,
    profile: () => ({ source: "user", tools: { deny } }),
    canAsk: () => isThere,
  });
  holdToolCallsToRules(process.env, { hasGate: true }); // as a team does
  const kept = () => host.keepsFrom?.(shop);
  expect([kept()?.keeps(file), kept()?.closedTo?.(file)]).toEqual([true, "profile"]);
  expect(kept()).toMatchObject({ paths: [], names: [] });
  isThere = false;
  expect([kept()?.keeps(file), kept()?.closedTo?.(file)]).toEqual([true, undefined]);
  company({ deny: ["Read(./src/**)"] });
  expect(kept()?.closedTo?.(file)).toBe("company");
  setManagedSettingsSystemPathForTests(undefined);
  deny = [];
  expect(kept()).toBeUndefined();
  holdToolCallsToRules(process.env, { hasGate: false, profile: () => undefined });
});

it("a call that no rule names goes no other way than without rules, and costs next to nothing", () => {
  const { approvalRequired } = chatApprovalPosture(
    () => "default",
    () => true,
    { env: process.env, profile: () => undefined },
  );
  const read = tools.find(({ name }) => name === "file_read");
  const time = (): number => {
    const from = performance.now();
    for (let n = 0; n < 10_000; n += 1)
      approvalRequired(read, { id: "c", name: "file_read", arguments: { path: `src/${n}.ts` } });
    return performance.now() - from;
  };
  expect(
    approvalRequired(read, { id: "c", name: "file_read", arguments: { path: "a" } }),
  ).toBeUndefined();
  const without = time();
  company({ deny: ["shell:*curl*"], ask: ["web_fetch"] });
  expect(
    approvalRequired(read, { id: "c", name: "file_read", arguments: { path: "a" } }),
  ).toBeUndefined();
  const withRules = time();
  company({ deny: ["file_read"] });
  expect(approvalRequired(read, { id: "c", name: "file_read", arguments: { path: "a" } })).toBe(
    RULE_NAMES_CALL,
  );
  console.log(
    `10,000 calls: ${without.toFixed(0)} ms without rules, ${withRules.toFixed(0)} ms with two rules for other tools`,
  );
  expect(without).toBeLessThan(2_000);
  expect(withRules).toBeLessThan(3_000);
});

describe("outside of a chat", () => {
  it("a deny holds for whatever runs a tool, and an ask is said once", async () => {
    const all = said();
    company({ deny: ["file_read"], ask: ["grep"] });
    holdToolCallsToRules(process.env, { hasGate: false });
    const registry = tools.reduce((into, tool) => into.register(tool), new ToolRegistry());
    const context = {
      sandbox: new LocalSandbox({ mode: "local", root: shop, confineShell: "off" }),
      runId: "r",
      agentId: "a",
      turn: 1,
    } as never;
    expect(await registry.execute("file_read", { path: "src/a.txt" }, context)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Blocked by managed settings"),
    });
    for (let times = 0; times < 2; times += 1)
      expect(
        await registry.execute("grep", { pattern: "one", path: "src" }, context),
      ).toMatchObject({ ok: true });
    expect(all.text.match(/this command cannot ask about it/gu)).toHaveLength(1);
    company({});
    expect(await registry.execute("file_read", { path: "src/a.txt" }, context)).toMatchObject({
      ok: true,
    }); // a change of the file holds at once
    // The path starts in the folder of the call, wherever this process stands.
    company({ deny: [`Read(/${shop.replaceAll("\\", "/")}/src/**)`] });
    expect(await registry.execute("file_read", { path: "src/a.txt" }, context)).toMatchObject({
      ok: false,
    });
  });

  it("a file of the company that cannot be read stops every tool, and stderr names it once", async () => {
    const all = said();
    const file = path.join(root, "company.json");
    writeFileSync(file, '{ "tools": ');
    setManagedSettingsSystemPathForTests(file);
    holdToolCallsToRules(process.env, { hasGate: false });
    const registry = tools.reduce((into, tool) => into.register(tool), new ToolRegistry());
    const context = {
      sandbox: new LocalSandbox({ mode: "local", root: shop, confineShell: "off" }),
      runId: "r",
      agentId: "a",
      turn: 1,
    } as never;
    for (const name of ["file_read", "file_read", "grep"]) {
      const { ok, error } = await registry.execute(name, argumentsOf(name) as never, context);
      expect([name, ok, error]).toEqual([
        name,
        false,
        "Blocked by managed settings: the company's settings cannot be read, and no tool runs until they are corrected. The command says on stderr which file it is.",
      ]);
    }
    expect(all.text.split("\n").filter(Boolean)).toEqual([
      expect.stringContaining(`omega: the company's settings (${file}) cannot be read`),
    ]);
    company({});
    expect(await registry.execute("file_read", { path: "src/a.txt" }, context)).toMatchObject({
      ok: true,
    });
  });

  it("every command of the program holds its tools to the rules, whichever it is", {
    timeout: 120_000,
  }, async () => {
    const host = (globalThis as Record<symbol, unknown>)[
      Symbol.for("omega.tools.host-rules")
    ] as HostToolRules;
    Reflect.deleteProperty(host, "refusesCall");
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const { main } = await import("../cli-main.js");
    await main(["--version"]);
    company({ deny: ["file_read", "web_fetch:*far.example*"] });
    expect(
      await host.refusesRedirect?.("https://far.example/a", "https://near.example/"),
    ).toContain("a rule of your company's settings forbids that");
    expect(await host.refusesCall?.("file_read", { path: "a" })).toContain(
      "Blocked by managed settings",
    );
    // A chat that puts its gate there before the first call keeps it.
    await main(["--version"]);
    const first = host.refusesCall;
    const answer = first?.("grep", { pattern: "a" });
    const ofChat = (): undefined => undefined;
    host.refusesCall = ofChat;
    expect([await answer, host.refusesCall === ofChat]).toEqual([undefined, true]);
  });
});

describe("in the real chat, with a page that leads to another", () => {
  let server: Server;
  let base = "";
  const asked: string[] = [];
  beforeAll(async () => {
    server = createServer((request, response) => {
      asked.push(request.url ?? "");
      if (request.url === "/leads")
        return void response.writeHead(302, { location: "/forbidden" }).end();
      response.writeHead(200, { "content-type": "text/html" }).end(`<p>page ${request.url}</p>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  /** What the server was asked for, and what the model got. */
  async function play(
    rules: Rules,
    name: string,
    args: JsonObject,
    level: readonly string[],
  ): Promise<{ readonly pages: readonly string[]; readonly got: string }> {
    company(rules);
    vi.stubEnv("OMEGA_CHAT_VERIFY", "0");
    vi.stubEnv("OMEGA_WEB_FETCH_ALLOW_CIDRS", "127.0.0.1/32");
    vi.stubEnv("OMEGA_WEB_FETCH_ALLOWED_DOMAINS", "127.0.0.1");
    asked.splice(0);
    let got = "";
    const provider: ModelProvider = {
      id: "fixture",
      supports: ["text"],
      generate: async (request: ModelRequest): Promise<ModelResponse> => {
        const result = request.messages.find(({ role }) => role === "tool");
        if (result === undefined)
          return { content: "", toolCalls: [{ id: "one", name, arguments: args }] };
        got = JSON.stringify(result.content);
        return { content: "done" };
      },
    };
    await chatCommand(["-p", "look", "--model", "fixture", "--max-retries", "0", ...level], {
      stdout: { write: () => true },
      isTty: false,
      provider,
      memory: new InMemoryMemoryStore(),
      sessionStore: new InMemoryDurableRunStore(),
      workspace: shop,
      env: process.env,
    });
    return { pages: [...asked], got };
  }

  it.each([
    ["asks first", []],
    ["full access", ["--dangerously-allow-all-tools"]],
  ] as const)(
    "%s: nothing is sent to a forbidden address",
    { timeout: 60_000 },
    async (_name, level) => {
      said();
      for (const rule of ["web_fetch", "web_fetch:*/forbidden*"]) {
        const one = await play({ deny: [rule] }, "web_fetch", { url: `${base}/forbidden` }, level);
        expect([rule, one.pages]).toEqual([rule, []]);
        expect(one.got).toContain("Blocked by managed settings");
        const many = await play(
          { deny: [rule] },
          "web_fetch_many",
          { requests: [{ url: `${base}/fine` }, { url: `${base}/forbidden` }] },
          level,
        );
        expect([rule, many.pages]).toEqual([rule, []]);
      }
      const led = await play(
        { deny: ["web_fetch:*/forbidden*"] },
        "web_fetch",
        { url: `${base}/leads` },
        level,
      );
      expect(led.pages).toEqual(["/leads"]);
      expect(led.got).toContain(
        "a rule of your company's settings forbids that (web_fetch:*/forbidden*)",
      );
      expect(
        (
          await play(
            { deny: ["WebFetch(domain:127.0.0.1)"] },
            "web_fetch",
            { url: `${base}/fine` },
            level,
          )
        ).pages,
      ).toEqual([]);
      expect(
        (
          await play(
            { deny: ["WebFetch(domain:other.example)"] },
            "web_fetch",
            { url: `${base}/leads` },
            level,
          )
        ).pages,
      ).toEqual(["/leads", "/forbidden"]);
    },
  );

  it("a job of yesterday goes on under a rule that asks", { timeout: 60_000 }, async () => {
    const all = said();
    const led = await play(
      { ask: ["web_fetch:*/forbidden*"] },
      "web_fetch",
      { url: `${base}/leads` },
      ["--dangerously-allow-all-tools"],
    );
    expect(led.pages).toEqual(["/leads", "/forbidden"]);
    expect(all.text.match(/The rule did not stop it/gu)).toHaveLength(1);
  });
});

it("a rule that cannot be read is named at the start and by the doctor, and by no refusal of another rule", () => {
  const found = () =>
    managedSettingsFindings(loadManagedSettings(process.env)).map(({ text }) => text);
  company({ deny: ["WebFetch(url:x)", "file_read"] });
  expect(found()).toEqual([
    expect.stringContaining(
      'tools.deny has the rule "WebFetch(url:x)", which Omega cannot read to its end',
    ),
  ]);
  const refusal = (name: string) =>
    ruleOnCall(loadManagedSettings(process.env).settings.tools, {
      toolName: name,
      arguments: argumentsOf(name),
    });
  expect(refusal("file_read")).toMatchObject({ decision: "deny" });
  expect(JSON.stringify(refusal("file_read"))).not.toContain("WebFetch(url:x)");
  expect(JSON.stringify(refusal("web_fetch"))).toContain("WebFetch(url:x)");
  company({ deny: ["web_fetch"] });
  expect(found()).toEqual([]);
});

describe("a command that cannot be read against the rules", () => {
  const HYPHEN =
    "Omega could not read this command, so it did not run it. Write the text to a file with a file step, or use an end word without a hyphen.";
  const OTHER =
    "Omega could not check this step against your rules, so it did not run it. Try it in a simpler form.";
  const long = "E".repeat(200_000);
  /** What the shell would run of each leaves a file. */
  const UNREAD: readonly (readonly [name: string, command: string, says: string])[] = [
    ["<<END-OF", "touch ran.txt\nbash <<END-OF\ntouch ran.txt\nEND-OF", HYPHEN],
    ["<<'END-OF'", "cat > n.txt <<'END-OF'\nhello\nEND-OF\ntouch ran.txt", HYPHEN],
    ["<<-a-b.c", "touch ran.txt; cat <<-a-b.c\nhello\na-b.c", HYPHEN],
    ["another error", `touch ran.txt; cat <<${long}\nhello\n${long}`, OTHER],
  ];
  const RULES = { deny: ["Read(.env)"] };
  const mine = { name: "careful", source: "user" as const, tools: RULES };
  const tool = (name: string): ToolDefinition => tools.find((one) => one.name === name)!;

  describe.each(LEVELS)("at the level %s", (level) => {
    it.each(UNREAD)(
      "is refused with a sentence, and the next one runs: %s",
      async (_name, command, says) => {
        said();
        for (const own of [false, true])
          for (const person of [true, false]) {
            if (own) setManagedSettingsSystemPathForTests(undefined);
            else company(RULES);
            const one = chat(level, { person, ...(own ? { profile: mine } : {}) });
            expect(await one.call(tool("shell"), { command })).toBe("refused");
            expect(one.said()).toBe(says);
            expect(one.cards).toEqual([]);
            expect(await one.call(tool("file_read"), { path: "src/a.txt" })).toBe("runs");
          }
      },
    );
  });

  it.each(UNREAD)(
    "the file step it offers runs in the same message: %s",
    async (_name, command, says) => {
      company(RULES);
      const closed: string[] = [];
      const { gate, cards } = chat("auto-edit");
      const ask = enforceDeclinedWrites({
        workspaceRoot: shop,
        declinedWritePaths: closed,
        approveTool: gate,
        permissionMode: () => "auto-edit",
      });
      const call = (toolName: string, args: ToolApprovalRequest["arguments"]) =>
        asBuiltInCall({ id: "r", callId: "c", toolName, arguments: args, reason: "It asks." });
      expect(await ask(call("shell", { command }), undefined)).toMatchObject({
        approved: false,
        reason: says,
        metadata: { posture: "sandbox-policy", reasonForModel: says, offersAnotherWay: true },
      });
      expect(closed).toEqual([]);
      for (const file of ["n.txt", "ran.txt"])
        expect(
          await ask(call("file_write", { path: file, content: "hello" }), undefined),
        ).toMatchObject({
          approved: true,
        });
      expect(
        await ask(call("shell", { command: "echo hello > ran.txt" }), undefined),
      ).toMatchObject({
        approved: false,
      });
      expect(cards.length).toBe(1); // that command is asked about like any other
    },
  );

  it("the person reads why, in a sentence and in a few words", () => {
    for (const [says, words] of [
      [HYPHEN, "Omega could not read it"],
      [OTHER, "Omega could not check it"],
    ] as const) {
      const card = formatTuiToolNotRun("shell", says) ?? "";
      expect(card.split("\n")[1]).toBe(says);
      expect(whyToolDidNotRun(card)).toBe(words);
      const result = { id: "c", name: "shell", ok: false, content: null, error: says };
      const plain = (text: string) => text.replace(/[│↳\s]+/gu, " ").trim();
      expect(plain(renderToolResultCard(result))).toBe(`shell was not run ${says}`);
      expect(plain(renderToolResultCard(result, { person: true }))).toBe(
        `Not run (${words}) ${says}`,
      );
    }
  });

  it.each(UNREAD)("is refused wherever else a rule is asked: %s", async (_name, command, says) => {
    company(RULES);
    holdToolCallsToRules(process.env, { hasGate: false });
    expect(await refusedByCompany("shell", { command }, shop)).toBe(says);
    const call = { toolName: "shell", arguments: { command } };
    expect(await companysWord(call, { root: shop })).toEqual({ decision: "deny", reason: says });
    expect(await toolRulesForSchedule(command, {}, shop, process.env, undefined)).toEqual({
      denied: says,
    });
  });

  it.each(UNREAD)(
    "does not end the message: %s",
    { timeout: 60_000 },
    async (_name, command, says) => {
      company(RULES);
      said();
      const got: string[] = [];
      const provider: ModelProvider = {
        id: "fixture",
        supports: ["text"],
        generate: async (request: ModelRequest): Promise<ModelResponse> => {
          const results = request.messages.filter(({ role }) => role === "tool");
          const next = [command, "touch next.txt"][results.length];
          if (next !== undefined)
            return {
              content: "",
              toolCalls: [
                { id: `call-${results.length}`, name: "shell", arguments: { command: next } },
              ],
            };
          got.push(...results.map(({ content }) => JSON.stringify(content)));
          return { content: "All done." };
        },
      };
      let answer = "";
      const code = await chatCommand(
        ["-p", "go", "--model", "fixture", "--max-retries", "0", "--dangerously-allow-all-tools"],
        {
          stdout: { write: (text: string) => ((answer += text), true) },
          isTty: false,
          provider,
          memory: new InMemoryMemoryStore(),
          sessionStore: new InMemoryDurableRunStore(),
          workspace: shop,
          env: process.env,
        },
      );
      expect([code, answer.includes("All done.")]).toEqual([0, true]);
      expect(got[0]).toContain(says);
      expect(existsSync(path.join(shop, "ran.txt"))).toBe(false);
      expect(existsSync(path.join(shop, "next.txt"))).toBe(true);
      rmSync(path.join(shop, "next.txt"));
    },
  );
});
import { existsSync } from "node:fs";
import { companysWord } from "./company-rules.js";
import { toolRulesForSchedule } from "./tool-rule-commands.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { enforceDeclinedWrites } from "./declined-write-gate.js";
import { renderToolResultCard } from "./stream-records.js";
import { formatTuiToolNotRun, whyToolDidNotRun } from "./tui/turn-error-copy.js";
