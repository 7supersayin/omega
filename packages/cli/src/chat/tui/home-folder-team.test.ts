/**
 * "create me a game, use many agents", said in a chat that was started in the home folder: through the real full-screen chat, its
 * own gate and its own file tools, with a scripted model. A real folder stands for the home folder.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiApprovalRequest, TuiEventHandlers } from "./types.js";

vi.setConfig({ testTimeout: 90_000 });
const GAME = "create me a game, use many agents";

/** The chat starts one team, whose agents write their files. */
class Builders implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  readonly results: string[] = [];
  agents = 0;
  constructor(private readonly team: JsonObject) {}
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const all = JSON.stringify(request.messages);
    const results = request.messages.filter(({ role }) => role === "tool");
    if (request.agent.id === "chat-society-member") {
      if (results.length > 0) return { content: "It is written." };
      this.agents += 1;
      const file = /Your files are ([\w./-]+)\. No other/u.exec(all)?.[1] ?? "lost.js";
      return {
        content: "",
        toolCalls: [
          {
            id: `w-${file}`,
            name: "file_write",
            arguments: { path: file, content: `// ${file}\n` },
          },
        ],
      };
    }
    if (request.agent.id !== "omega-chat" || !all.includes("many agents"))
      return { content: "VERDICT: CORRECT" };
    if (all.includes("Swarms that worked beside the chat and have ended.")) {
      this.results.push(all);
      return { content: "The game stands." };
    }
    if (results.length > 0) {
      const last = JSON.stringify(results.at(-1)!.content);
      if (last.includes("started") && last.includes("works beside the chat")) {
        return { content: "Started the team beside the chat." };
      }
      this.results.push(last);
      return { content: "The game stands." };
    }
    return {
      content: "",
      toolCalls: [{ id: "team-1", name: "delegate_to_society", arguments: this.team }],
    };
  }
  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.generate(request);
    for (const toolCall of response.toolCalls ?? [])
      yield { kind: "model.stream.tool_call", toolCall };
    if (response.content !== "")
      yield { kind: "model.stream.delta", content: String(response.content) };
    yield { kind: "model.stream.completed", response };
  }
}

const team = (count: number, more: JsonObject = { newFolder: "space-game" }): JsonObject => ({
  task: "Build a small space game that runs in the browser",
  children: Array.from({ length: count }, (_, at) => ({
    goal: `Write part ${at + 1}`,
    files: [`src/part${at + 1}.js`],
  })),
  ...more,
});

describe("many agents, asked for in the home folder", () => {
  let home = "";
  let controller: ChatTuiController | undefined;
  beforeEach(() => {
    home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-own-home-")));
    vi.spyOn(process, "cwd").mockReturnValue(home);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("OMEGA_HOME", path.join(home, ".omega"));
    vi.stubEnv("OMEGA_BRAIN_DIR", path.join(home, ".omega", "brain"));
    writeFileSync(path.join(home, ".zshrc"), "own\n");
    mkdirSync(path.join(home, "Documents"));
    writeFileSync(path.join(home, "Documents/letter.txt"), "own\n");
  });
  afterEach(async () => {
    await (controller?.shutdown?.() ?? controller?.stop());
    controller = undefined;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const play = async (
    given: JsonObject,
    {
      trusted = false,
      level = "default",
      says = () => true,
      text = GAME,
    }: {
      readonly trusted?: boolean;
      readonly level?: "default" | "auto-edit";
      readonly says?: (request: TuiApprovalRequest) => boolean;
      readonly text?: string;
    } = {},
  ) => {
    recordDirectoryTrustDecision({
      workspaceRoot: home,
      decision: trusted ? "trusted" : "reduced",
      sessionId: "fixture",
      env: process.env,
    });
    const provider = new Builders(given);
    const cards: { readonly title: string; readonly warns: string; readonly agents: number }[] = [];
    const said: string[] = [];
    let words = "";
    const handlers: TuiEventHandlers = {
      onMessage: ({ id, text: line }) => {
        if (id.startsWith("team-files-")) said.push(line);
      },
      onStreamDelta: (delta) => {
        words += delta;
      },
      onStreamEnd: () => {},
      onTool: () => {},
      onThinking: () => {},
      onStatus: () => {},
      onModelOptions: () => {},
      onSocietyTree: () => {},
      onExit: () => {},
      onApproval: (request) => {
        cards.push({
          title: request.yes?.title ?? request.command,
          warns: request.yes?.warns ?? "",
          agents: provider.agents,
        });
        void controller?.resolveApproval(request.id, says(request) ? "once" : "deny");
      },
    };
    controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace: home },
      args: ["--model", "fixture"],
      workspaceRoot: home,
    });
    await controller.start(handlers);
    controller.setPermissionMode?.(level);
    controller.submit(text);
    await vi.waitFor(() => expect(words).toContain("The game stands."), { timeout: 80_000 });
    return { provider, cards, said, result: provider.results[0] ?? "" };
  };
  const inGame = (name = "space-game"): string[] =>
    readdirSync(path.join(home, name, "src")).sort();
  const parts = (count: number): string[] =>
    Array.from({ length: count }, (_, at) => `part${at + 1}.js`).sort();
  const isHomeAsItWas = (): void => {
    expect(readFileSync(path.join(home, ".zshrc"), "utf8")).toBe("own\n");
    expect(readdirSync(path.join(home, "Documents"))).toEqual(["letter.txt"]);
    expect(existsSync(path.join(home, "src"))).toBe(false);
  };
  const FILES = "put 12 new files into space-game";

  it.each([
    [false, "default"],
    [true, "default"],
    [false, "auto-edit"],
    [true, "auto-edit"],
  ] as const)(
    "trusted %s, level %s: one question names the folder, and the game stands there",
    async (trusted, level) => {
      const { provider, cards, said, result } = await play(team(12), { trusted, level });
      const asks = level === "default";
      expect(cards.map(({ title }) => title)).toEqual([
        "start 12 agents for this, all at the same time",
        ...(asks ? [FILES] : []),
      ]);
      expect(cards[0]).toMatchObject({
        agents: 0,
        warns: asks
          ? "They work in ~/space-game, a new folder. You see their changes before they come into it."
          : "They write straight into ~/space-game, a new folder.",
      });
      expect(provider.agents).toBe(12);
      expect(inGame()).toEqual(parts(12));
      expect(readdirSync(path.join(home, "space-game"))).toEqual(["src"]);
      // The question said it before; one line tells where it is now.
      expect(said).toEqual(["It is in ~/space-game."]);
      expect(result).toContain("~/space-game");
      expect(result).not.toMatch(/protected path|anti-leak/u);
      isHomeAsItWas();
    },
  );

  it("four agents: the folder stands on the card, or in the chat where there is none", async () => {
    const { cards, said } = await play(team(4), { trusted: false });
    const where = "They work in ~/space-game, a new folder";
    expect([...cards.map(({ warns }) => warns), ...said].join("\n")).toContain(where);
    expect(inGame()).toEqual(parts(4));
    isHomeAsItWas();
  });

  it("says in the chat what they do when no card comes, because the person asked for agents or allowed them before", async () => {
    const quiet = await play(team(4), {
      trusted: true,
      level: "auto-edit",
      text: "use 4 agents to create me a game, many agents",
    });
    expect(quiet.cards).toEqual([]);
    expect(quiet.said).toEqual([
      "They write straight into ~/space-game, a new folder.",
      "It is in ~/space-game.",
    ]);
    expect(inGame()).toEqual(parts(4));
  });

  it("a folder of the person that they did not name is asked about at every level, and one that they named is not", async () => {
    mkdirSync(path.join(home, "shop"));
    writeFileSync(path.join(home, "shop/package.json"), "{}\n");
    const given = team(4, { folder: "shop" });
    const { cards } = await play(given, { trusted: true, level: "auto-edit" });
    expect(cards).toEqual([
      {
        title: "let 4 agents write in your folder ~/shop",
        warns: "They write straight into your folder ~/shop.",
        agents: 0,
      },
    ]);
    expect(inGame("shop")).toEqual(parts(4));
    await (controller?.shutdown?.() ?? controller?.stop());
    rmSync(path.join(home, "shop/src"), { recursive: true });
    const named = await play(given, {
      trusted: true,
      level: "auto-edit",
      text: "make my shop faster, use many agents",
    });
    expect(named.cards.map(({ title }) => title)).not.toContain(
      "let 4 agents write in your folder ~/shop",
    );
    expect(inGame("shop")).toEqual(parts(4));
  });

  it("one question before the start, whatever the number, the kind and the folder", async () => {
    // The owner's request, word for word: a folder that is there, and files named in the message.
    mkdirSync(path.join(home, "neon-district"));
    writeFileSync(path.join(home, "neon-district/game.js"), "// the game\n");
    const text =
      "Create realistic physics in it neon-district/game.js use as many agents as possble, many agents";
    for (const [count, more, words, level] of [
      [16, { folder: "neon-district" }, text, "default"],
      [4, { folder: "neon-district" }, "go on, many agents", "default"],
      [16, { folder: "neon-district" }, "go on, many agents", "auto-edit"],
    ] as const) {
      rmSync(path.join(home, "neon-district/src"), { recursive: true, force: true });
      const { cards } = await play(team(count, more), { level, text: words });
      expect(
        cards.filter(({ agents }) => agents === 0),
        words,
      ).toHaveLength(1);
      expect(cards[0]!.warns).toBe(
        level === "default"
          ? "They work in a copy of your folder ~/neon-district. You see their changes before they come into it."
          : "They write straight into your folder ~/neon-district.",
      );
      expect(inGame("neon-district")).toEqual(parts(count));
      expect(readFileSync(path.join(home, "neon-district/game.js"), "utf8")).toBe("// the game\n");
      await (controller?.shutdown?.() ?? controller?.stop());
      controller = undefined;
    }
  });

  it("a no starts nobody and makes no folder", async () => {
    const { provider, cards } = await play(team(12), { says: () => false });
    expect(cards).toHaveLength(1);
    expect(provider.agents).toBe(0);
    expect(existsSync(path.join(home, "space-game"))).toBe(false);
  });

  it("the home folder itself is refused without a question, with a sentence for the person", async () => {
    const { provider, cards, result } = await play(team(12, { folder: "." }));
    expect(cards).toEqual([]);
    expect(provider.agents).toBe(0);
    expect(result).toMatch(/a folder of its own is needed/u);
    isHomeAsItWas();
  });
});
