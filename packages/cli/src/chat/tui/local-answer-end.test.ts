/** A chat with a model of one's own whose answer has no end: what the person sees, what runs, and how often the model is asked. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiStatus } from "./types.js";

interface Asked {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
}
interface Said {
  readonly content?: string;
  readonly call?: { readonly name: string; readonly arguments: object };
}
interface Answer {
  readonly parts: readonly Said[];
  readonly reason: "stop" | "length";
}
const LINE = "Then I check the folder src again.\n";

let root = "";
let server: http.Server;
let address = "";
let asked: Asked[] = [];
let answers: Answer[] = [];
let controller: ChatTuiController | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "omega-answer-end-"));
  await mkdir(path.join(root, "shop"));
  await mkdir(path.join(root, "home"));
  await writeFile(path.join(root, "shop", "notes.txt"), "Open from nine to five.\n");
  asked = [];
  server = http.createServer((request, response) => {
    let text = "";
    request.on("data", (piece: Buffer) => (text += piece.toString()));
    request.on("end", () => {
      const json = (value: unknown, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      const url = request.url ?? "",
        isOllama = kind === "ollama";
      if (isOllama && url === "/api/ps")
        return json({ models: [{ name: "tiny:1b", model: "tiny:1b", context_length: 65_536 }] });
      if (isOllama && url === "/api/show")
        return json({
          capabilities: ["completion", "tools"],
          model_info: { "tiny.context_length": 65_536 },
        });
      if (!isOllama && url === "/props")
        return json({ default_generation_settings: { n_ctx: 65_536 } });
      if (url.endsWith("/models") && !url.startsWith("/api/"))
        return json({ data: [{ id: "tiny:1b" }] });
      if (url !== "/api/chat" && !url.endsWith("/chat/completions")) return json({}, 404);
      asked.push(JSON.parse(text) as Asked);
      const { parts, reason } = answers[asked.length - 1] ?? {
        parts: [{ content: "All right." }],
        reason: "stop",
      };
      const isNative = url === "/api/chat";
      response.writeHead(200, {
        "content-type": isNative ? "application/x-ndjson" : "text/event-stream",
      });
      for (const [nth, { content = "", call }] of parts.entries()) {
        const calls =
          call === undefined
            ? {}
            : {
                tool_calls: [
                  {
                    index: nth,
                    id: `c${asked.length}${nth}`,
                    type: "function",
                    function: isNative
                      ? call
                      : { ...call, arguments: JSON.stringify(call.arguments) },
                  },
                ],
              };
        const message = { role: "assistant", content, ...calls };
        response.write(
          isNative
            ? `${JSON.stringify({ message, done: false })}\n`
            : `data: ${JSON.stringify({ choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`,
        );
      }
      const last = {
        message: { role: "assistant", content: "" },
        done: true,
        done_reason: reason,
        prompt_eval_count: 10,
        eval_count: 2,
      };
      response.end(
        isNative
          ? `${JSON.stringify(last)}\n`
          : `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reason === "stop" && parts.some(({ call }) => call !== undefined) ? "tool_calls" : reason }] })}\n\ndata: [DONE]\n\n`,
      );
      return undefined;
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

let kind: "ollama" | "own" = "ollama";
async function chat(at: typeof kind) {
  kind = at;
  const home = path.join(root, "home"),
    workspace = path.join(root, "shop");
  await writeFile(
    path.join(home, "models.json"),
    JSON.stringify({
      version: 1,
      providers: {
        own: { baseUrl: `http://${address}/v1`, auth: { none: true }, defaultModel: "tiny:1b" },
      },
    }),
  );
  const live = createLiveTuiController({
    io: {
      env: {
        HOME: home,
        OMEGA_HOME: home,
        OMEGA_BRAIN_DIR: path.join(home, "brain"),
        OLLAMA_HOST: address,
        OMEGA_TELEMETRY: "0",
      } as NodeJS.ProcessEnv,
      workspace,
      memory: new InMemoryMemoryStore(),
    },
    args: ["--backend", at, "--model", "tiny:1b", "--no-onboarding"],
    workspaceRoot: workspace,
  });
  controller = live;
  let settled = 0,
    streamed = "";
  const shown: string[] = [],
    nothing = () => undefined;
  await live.start({
    onStatus: (next: Partial<TuiStatus>) => {
      if (next.settledTurn === true) settled += 1;
    },
    onMessage: ({ text }: { text: string }) => {
      shown.push(text);
    },
    onStreamDelta: (piece: string) => {
      streamed += piece;
    },
    ...{
      onApproval: nothing,
      onStreamEnd: nothing,
      onExit: nothing,
      onTool: nothing,
      onThinking: nothing,
    },
    ...{ onModelOptions: nothing, onSocietyTree: nothing, onAccessQuestion: nothing },
  });
  live.setPermissionMode?.("auto-edit");
  return {
    shown,
    streamed: () => streamed,
    async say(text: string) {
      const before = settled;
      live.submit(text);
      await vi.waitFor(() => expect(settled).toBeGreaterThan(before), { timeout: 20_000 });
    },
  };
}
/** A chat that has said something: a server that is not Ollama is asked what it is behind the first message. */
async function begun(at: typeof kind) {
  answers = [];
  const started = await chat(at);
  await started.say("Hello, what can you help me with today?");
  await new Promise((done) => setTimeout(done, 200));
  asked = [];
  return started;
}
const reads: Said = { call: { name: "file_read", arguments: { path: "notes.txt" } } };

describe.each(["ollama", "own"] as const)("an answer without an end (%s)", (at) => {
  it("whose calls are whole: they run, and the chat goes on", async () => {
    const { say, shown } = await begun(at);
    answers = [{ parts: [reads], reason: "length" }];
    await say("When is it open?");
    expect(asked).toHaveLength(2);
    expect(JSON.stringify(asked[1]!.messages)).toContain("Open from nine to five.");
    expect(shown.join("\n")).toContain("All right.");
    expect(shown.join("\n")).not.toContain("stopped it");
  }, 60_000);

  it("that says one thing over and over is stopped with plain words, and its text stays", async () => {
    const again = (LINE.repeat(600).match(/[^]{1,60}/gu) ?? []).map((content) => ({ content }));
    answers = [{ parts: [{ content: "Let me see.\n" }, ...again], reason: "stop" }];
    const { say, shown, streamed } = await chat(at);
    await say("What is in this folder?");
    expect(asked).toHaveLength(1);
    expect(shown.join("\n")).toContain(
      "The model kept repeating itself, so I stopped it. Try again or /model for another one.",
    );
    expect(`${streamed()}${shown.join("\n")}`).toContain("Let me see.");
    await say("And now?");
    expect(asked).toHaveLength(2);
    // The next request has the line once, or the model would go on with it.
    expect(JSON.stringify(asked[1]!.messages).split(LINE.trim()).length - 1).toBe(1);
  }, 60_000);

  it("of which nothing can be shown is asked for once and not three times", async () => {
    const { say, shown } = await begun(at);
    answers = [{ parts: [], reason: "length" }];
    await say("Do six small checks.");
    expect(asked).toHaveLength(1);
    expect(shown.join("\n")).toContain(
      "The model came to no end with this answer, so I stopped it. Try again or /model for another one.",
    );
  }, 60_000);

  it("does not touch a long file", async () => {
    const content = Array.from(
      { length: 1_500 },
      (_, nth) => `line ${nth}: the same words and another number`,
    ).join("\n");
    answers = [
      {
        parts: [{ call: { name: "file_write", arguments: { path: "long.txt", content } } }],
        reason: "stop",
      },
    ];
    const { say } = await chat(at);
    await say("Write a long file.");
    expect(asked).toHaveLength(2);
    expect(await readFile(path.join(root, "shop", "long.txt"), "utf8")).toBe(content);
  }, 60_000);
});
