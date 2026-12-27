/** A hint about a call names it by what identifies it: no request holds the arguments of a long call a second time. */
import { describe, expect, it } from "vitest";
import { briefArguments, briefStep } from "./brief-step.js";
import { ProviderRegistry } from "./models.js";
import { RuntimeContextManager } from "./runtime-context-manager.js";
import { RuntimeCuriosity } from "./runtime-curiosity.js";
import { RuntimeToolSkill } from "./runtime-tool-skill.js";
import { OmegaRuntime, type OmegaRuntimeOptions } from "./runtime.js";
import { ToolRegistry } from "./tools.js";
import type { JsonObject, Message, ToolCall } from "./types.js";

const call = (name: string, args: JsonObject): ToolCall => ({ id: name, name, arguments: args });
const named = (...calls: ToolCall[]): string => {
  const args = (value: unknown): string => JSON.stringify(value);
  return briefStep(calls.map((one) => `${one.name}:${args(one.arguments)}`).join("|"), calls, args);
};
const long = "some words of a long file\n".repeat(4_000);

describe("the name of a step", () => {
  it("is the step itself when it is short", () => {
    expect(named(call("file_read", { path: "a.txt" }), call("file_list", {}))).toBe(
      'file_read:{"path":"a.txt"}|file_list:{}',
    );
    expect(briefArguments('{"path":"a.txt"}', { path: "a.txt" })).toBe('{"path":"a.txt"}');
  });

  it.each<[ToolCall, string]>([
    [call("file_write", { content: long, path: "docs/a.md" }), "file_write docs/a.md"],
    [call("edit_file", { file_path: "src/b.ts", oldString: long }), "edit_file src/b.ts"],
    [call("shell", { command: `python3 - "a b"\n${long}` }), 'shell python3 - "a b"'],
    [
      call("shell", { command: "bash", args: ["-c", `echo one\n${long}`] }),
      "shell bash -c echo one",
    ],
    [call("shell", { command: "word ".repeat(1_000) }), `shell ${"word ".repeat(24).trimEnd()} …`],
    [call("remember", { text: long }), "remember some words of a long file"],
    [call("send", { body: { text: long } }), "send"],
  ])("names a long call by its file, the first line of its command or the like", (one, name) => {
    const { length } = JSON.stringify(one.arguments);
    expect(named(one)).toBe(`${name} (${length} characters)`);
  });

  it("holds no part of a word that is too long", () => {
    const word = `made-up-${"x".repeat(400)}`;
    for (const args of [
      { command: `curl -H ${word}` },
      { command: word },
      { query: word },
      { path: word },
    ])
      expect(named(call("tool", args))).not.toContain("made-up");
  });

  it("names five calls of a step and counts the others", () => {
    const step = Array.from({ length: 12 }, (_, at) =>
      call("file_read", { path: `file-${at}.txt` }),
    );
    expect(named(...step)).toBe(
      `${[0, 1, 2, 3, 4].map((at) => `file_read:{"path":"file-${at}.txt"}`).join("|")}|7 more`,
    );
  });
});

describe("arguments that are left out", () => {
  const made = "madeUp4711x";
  const name = "send (left out: they can hold a secret)";
  const rest = "word ".repeat(100);

  it.each<[string, JsonObject]>([
    ["behind a name", { command: `export DB_PASSWORD=${made}; npm start` }],
    ["behind an option", { command: `deploy --password ${made}` }],
    ["behind an option of its own", { command: "deploy", args: ["--password", made] }],
    [
      "where a program takes one",
      { args: ["-u", `anna:${made}`, "https://a.example"], command: "curl" },
    ],
    ["in quotes behind a name", { command: `DB_PASSWORD="two ${made} words" npm start` }],
    ["in quotes behind any name", { command: "sudo PASS='two words' python app.py" }],
    ["in quotes behind an option", { command: 'deploy --password "two words"' }],
    ["with blanks, as a word", { command: "deploy", args: ["--password", "two words"] }],
    ["of a login", { command: "docker login -u anna -p short" }],
    ["piped into sudo", { command: "echo short | sudo -u root -S apt update" }],
    ["piped into a program that takes it", { command: "echo short | passwd --stdin anna" }],
    ["piped into a login", { command: "echo short | docker login -u anna --password-stdin" }],
    ["given as a line", { command: "su-exec anna <<< short" }],
    ["in a field with such a name", { user: "anna", password: made }],
    ["in a field further in", { login: { user: "anna", password: made } }],
    ["in an address", { url: `https://anna:${made}@a.example/list` }],
    ["in a long command", { command: `PGPASSWORD=${made} psql -c "${rest}"` }],
    ["in a long command, a word long", { command: "curl", args: ["-u", `anna:${made}`, rest] }],
  ])("are not said, %s", (_, args) => {
    expect(named(call("send", args))).toBe(name);
    expect(briefArguments(JSON.stringify(args), args)).toBe(name.slice("send ".length));
  });

  it("are not said beside the other calls of the step", () => {
    const step = [call("file_read", { path: "a.txt" }), call("send", { password: made })];
    expect(named(...step)).toBe(`file_read:{"path":"a.txt"}|${name}`);
  });

  it.each<[string, JsonObject]>([
    ["a variable", { command: "curl -u $NAME:$PASSWORD https://a.example" }],
    ["a variable in an option", { command: 'deploy --token "$TOKEN" --password $PASSWORD' }],
    ["a count of tokens", { maxTokens: 400, text: "a" }],
    ["an option of another program", { command: "sudo pacman -S vim && cat /etc/passwd" }],
    ["a text in quotes", { command: 'git commit -m "count the tokens"' }],
    ["a search for the word", { command: 'grep -rn "password" src/login.ts' }],
    ["a word about a password", { query: "how to change a password" }],
    ["the name of a file", { path: "docs/password-reset.md" }],
  ])("are said when they only seem to hold one: %s", (_, args) => {
    expect(briefArguments(JSON.stringify(args), args)).toBe(JSON.stringify(args));
  });

  it("a file is named, whatever is written into it", () => {
    const args = { content: `PASSWORD=${made}\n${long}`, path: "docs/a.md" };
    expect(named(call("file_write", args))).toMatch(/^file_write docs\/a\.md \(\d+ characters\)$/u);
  });
});

/** The requests of a run whose model makes these calls, one in each step. A write below `docs/` fails. */
async function requestsOf(
  steps: readonly ToolCall[],
  hints: Partial<OmegaRuntimeOptions>,
): Promise<string[]> {
  const requests: string[] = [];
  const tool = (name: string, execute: (input: JsonObject) => Promise<JsonObject>) => ({
    name,
    description: name,
    inputSchema: { type: "object", properties: {} } as const,
    execute,
  });
  const runtime = new OmegaRuntime({
    maxTurns: 30,
    ...hints,
    providers: new ProviderRegistry().register({
      id: "scripted",
      supports: ["text"],
      async generate({ messages }: { readonly messages: readonly Message[] }) {
        requests.push(JSON.stringify(messages));
        const next = steps[requests.length - 1];
        if (next === undefined) return { content: "done" };
        return { content: "", toolCalls: [{ ...next, id: `call-${requests.length}` }] };
      },
    }),
    tools: new ToolRegistry()
      .register(
        tool("file_write", async (input) => {
          if (String(input.path).startsWith("docs/")) throw new Error("no such folder");
          return { written: true };
        }),
      )
      .register(tool("file_read", async (input) => ({ read: String(input.path) }))),
  });
  await runtime.run(
    {
      id: "hint",
      name: "Hint",
      model: "scripted",
      instructions: "Do it.",
      tools: ["file_write", "file_read"],
      sandbox: { mode: "none" },
    },
    { input: "Write the file." },
  );
  return requests;
}

describe("a hint about such a call", () => {
  const made = "madeUp4711x";
  const write = (path: string): ToolCall => call("file_write", { path, password: made });
  const hintsIn = (requests: readonly string[], sign: string): string[] =>
    requests.flatMap((request) =>
      (JSON.parse(request) as Message[]).flatMap(({ role, content }) =>
        role === "system" && typeof content === "string" && content.startsWith(sign)
          ? [content]
          : [],
      ),
    );

  it.each<[string, string, Partial<OmegaRuntimeOptions>, string]>([
    ["that failed", "[TOOL-SKILL]", { toolSkill: new RuntimeToolSkill() }, "docs/a.md"],
    ["that worked", "[TOOL-SKILL]", { toolSkill: new RuntimeToolSkill() }, "a.md"],
    [
      "made again and again",
      "[CURIOSITY]",
      { curiosity: new RuntimeCuriosity({ baseSeed: 1 }) },
      "docs/a.md",
    ],
  ])("%s holds none of its arguments (%s)", async (_, sign, maker, path) => {
    const steps = Array.from({ length: 8 }, () => write(path));
    const hints = hintsIn(await requestsOf(steps, maker), sign);
    expect(hints.length).toBeGreaterThan(0);
    expect(hints.some((hint) => hint.includes("(left out: they can hold a secret)"))).toBe(true);
    for (const hint of hints) expect(hint).not.toContain(made);
  });

  it("the note after an attempt that went round in a circle holds none of its arguments", async () => {
    const thresholds = {
      ...{ compactAtTokenFraction: 0.9, consolidateAtEpisodicPressure: 1_000, stuckRepeatCount: 3 },
      ...{ stallTurns: 1_000, maxFreshStarts: 1 },
    };
    const contextManager = new RuntimeContextManager({ thresholds, windowMax: 200_000 });
    const steps = Array.from({ length: 4 }, () => write("docs/a.md"));
    const requests = await requestsOf(steps, { contextManager });
    const noted = requests.filter((request) => request.includes("previous attempt stuck"));
    expect(noted.length).toBeGreaterThan(0);
    expect(noted[0]).toContain(
      "Tool 'file_write (left out: they can hold a secret)' repeated 3 times",
    );
    expect(noted[0]).not.toContain(made);
  });
});

describe("a hint about commands", () => {
  /** The last hint of a run in which each command ends with the exit code that it names. */
  async function lastHint(commands: readonly string[], asText: boolean): Promise<string> {
    const requests: (readonly Message[])[] = [];
    const runtime = new OmegaRuntime({
      maxTurns: 30,
      toolSkill: new RuntimeToolSkill(),
      providers: new ProviderRegistry().register({
        id: "scripted",
        supports: ["text"],
        async generate({ messages }: { readonly messages: readonly Message[] }) {
          requests.push([...messages]);
          const command = commands[requests.length - 1];
          if (command === undefined) return { content: "done" };
          const id = `call-${requests.length}`;
          return { content: "", toolCalls: [{ id, name: "shell", arguments: { command } }] };
        },
      }),
      tools: new ToolRegistry().register({
        name: "shell",
        description: "shell",
        inputSchema: { type: "object", properties: {} } as const,
        async execute({ command }: JsonObject) {
          const [code, end] = String(command).split("# ")[1]!.split(" ");
          const exitCode = Number(code);
          const timedOut = end === "late";
          if (asText) return `exitCode=${exitCode}${timedOut ? " timedOut=true" : ""}\nprinted`;
          return {
            exitCode,
            stdout: "printed",
            timedOut,
            ...(end === "stopped" ? { signal: "SIGTERM" } : {}),
          };
        },
      }),
    });
    const agent = { id: "hint", name: "Hint", model: "scripted", instructions: "Do it." };
    await runtime.run(
      { ...agent, tools: ["shell"], sandbox: { mode: "none" } },
      { input: "Run them." },
    );
    const texts = requests.at(-1)!.map(({ content }) => String(content));
    return texts.findLast((text) => text.startsWith("[TOOL-SKILL]")) ?? "";
  }

  it.each([true, false])(
    "names one that went well, not the last one (as a text: %s)",
    async (asText) => {
      const hint = await lastHint(
        [0, 0, 0, 0, 0, 0, 6, 6, 6].map((code, at) => `build ${at} # ${code}`),
        asText,
      );
      expect(hint).toContain("is RELIABLE");
      expect(hint).toContain("over 6 calls");
      expect(hint).toContain("build 5 # 0");
    },
  );

  it.each([true, false])(
    "does not call the tool one that fails when tests are red (as a text: %s)",
    async (asText) => {
      expect(
        await lastHint(
          Array.from({ length: 6 }, () => "npm test # 1"),
          asText,
        ),
      ).toBe("");
    },
  );

  it.each<[string, boolean]>([
    ["late", true],
    ["late", false],
    ["stopped", false],
  ])(
    "learns nothing from a search that did not end by itself: %s (as a text: %s)",
    async (end, asText) => {
      const commands = Array.from({ length: 6 }, () => `grep word a.txt # 1 ${end}`);
      expect(await lastHint(commands, asText)).toBe("");
    },
  );

  it.each<[string, string | undefined]>([
    ["grep word a.txt # 1", "grep word a.txt # 1"],
    ["grep word a.txt # 2", undefined],
    ["npm test | tail # 0", undefined],
    ["npm test; echo done # 0", undefined],
    ["npm ci && npm test # 0", "npm ci && npm test # 0"],
  ])("learns from %j: %s", async (command, told) => {
    const hint = await lastHint(
      Array.from({ length: 6 }, () => command),
      false,
    );
    if (told === undefined) expect(hint).toBe("");
    else expect(hint).toContain(told);
  });
});

describe("a request behind a long call that failed", () => {
  const write = (path: string): ToolCall => call("file_write", { content: long, path });
  const reads = [1, 2, 3].map((at) => call("file_read", { path: `${at}.txt` }));
  const line = JSON.stringify(long).slice(1, 60);

  it.each<[string, Partial<OmegaRuntimeOptions>, string]>([
    ["[CURIOSITY]", { curiosity: new RuntimeCuriosity({ baseSeed: 1 }) }, "file_write docs/a.md ("],
    ["[TOOL-SKILL]", { toolSkill: new RuntimeToolSkill() }, "on args `docs/a.md ("],
  ])(
    "%s names the file, and the text stands there once for each call",
    async (hint, maker, name) => {
      const steps = [
        write("docs/a.md"),
        write("docs/a.md"),
        write("docs/a.md"),
        write("a.md"),
        ...reads,
      ];
      const requests = await requestsOf([...steps, write("docs/a.md"), ...reads], maker);
      expect(requests.length).toBeGreaterThan(8);
      expect(requests.some((request) => request.includes(hint))).toBe(true);
      expect(requests.some((request) => request.includes(name))).toBe(true);
      for (const request of requests) {
        const calls = request.split('"name":"file_write"').length - 1;
        expect(request.length).toBeLessThan((calls + 0.2) * JSON.stringify(long).length + 20_000);
        if (calls === 0) expect(request).not.toContain(line);
      }
    },
  );
});
