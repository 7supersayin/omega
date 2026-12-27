/** A server of one's own that takes the name of a model that sees pictures, and refuses every request with one: the chat goes on. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiStatus } from "./types.js";

const MODEL = "claude-sonnet-5-6";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PICTURE = "data:image/";

let root = "";
let server: http.Server;
let controller: ChatTuiController | undefined;
let refusal: { readonly status: number; readonly message: string };
/** Each request to the model, as text. */
let asked: string[] = [];
let hasOpened = false;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "omega-refused-picture-"));
  await mkdir(path.join(root, "shop"));
  await mkdir(path.join(root, "home"));
  await writeFile(path.join(root, "shop", "shot.png"), Buffer.from(PNG, "base64"));
  asked = [];
  hasOpened = false;
  server = http.createServer((request, response) => {
    let text = "";
    request.on("data", (piece: Buffer) => {
      text += piece.toString();
    });
    request.on("end", () => {
      const json = (value: unknown, status = 200): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      const url = request.url ?? "";
      if (url.endsWith("/models")) return json({ data: [{ id: MODEL }] });
      if (!url.endsWith("/chat/completions")) return json({}, 404);
      asked.push(text);
      if (text.includes(PICTURE))
        return json({ error: { message: refusal.message } }, refusal.status);
      const call = {
        index: 0,
        id: "c1",
        type: "function",
        function: { name: "view_image", arguments: JSON.stringify({ path: "shot.png" }) },
      };
      const delta = hasOpened ? { content: "All right." } : { tool_calls: [call] };
      const reason = hasOpened ? "stop" : "tool_calls";
      hasOpened = true;
      const chunk = (choice: object): string =>
        `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ delta: { role: "assistant", ...delta }, finish_reason: null }));
      response.end(`${chunk({ delta: {}, finish_reason: reason })}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

async function chat() {
  const [home, workspace] = [path.join(root, "home"), path.join(root, "shop")];
  const { port } = server.address() as AddressInfo;
  const own = {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    auth: { none: true },
    defaultModel: MODEL,
  };
  await writeFile(
    path.join(home, "models.json"),
    JSON.stringify({ version: 1, providers: { own } }),
  );
  const env = {
    HOME: home,
    OMEGA_HOME: home,
    OMEGA_BRAIN_DIR: path.join(home, "brain"),
    OMEGA_TELEMETRY: "0",
  } as NodeJS.ProcessEnv;
  const live = createLiveTuiController({
    io: { env, workspace, memory: new InMemoryMemoryStore() },
    args: ["--backend", "own", "--model", MODEL, "--no-onboarding"],
    workspaceRoot: workspace,
  });
  controller = live;
  let settled = 0;
  const shown: string[] = [];
  const nothing = (): undefined => undefined;
  await live.start({
    onStatus: (next: Partial<TuiStatus>) => {
      if (next.settledTurn === true) settled += 1;
    },
    onMessage: ({ text }: { text: string }) => {
      shown.push(text);
    },
    ...{ onStreamDelta: nothing, onApproval: nothing, onStreamEnd: nothing, onExit: nothing },
    ...{ onTool: nothing, onThinking: nothing, onModelOptions: nothing, onSocietyTree: nothing },
    onAccessQuestion: nothing,
  });
  return {
    shown,
    async say(text: string): Promise<void> {
      const before = settled;
      live.submit(text);
      await vi.waitFor(() => expect(settled).toBeGreaterThan(before), { timeout: 40_000 });
    },
  };
}

it.each([
  [400, "unknown variant `image_url`, expected `text`"],
  [404, "No endpoints found that support image input"],
  [422, "Input should be a valid string"],
  [500, "image input is not supported - hint: you may need to provide the mmproj"],
])(
  "a picture refused with %i spoils neither its own message nor a later one",
  async (status, message) => {
    refusal = { status, message };
    const { say, shown } = await chat();
    await say("What is on shot.png?");
    expect(asked.some((text) => text.includes(PICTURE))).toBe(true);
    expect(shown.join("\n")).toContain("All right.");
    const first = asked.length;
    await say("Thank you.");
    expect(asked.length).toBeGreaterThan(first);
    expect(asked.slice(first).filter((text) => text.includes(PICTURE))).toEqual([]);
    expect(shown.filter((text) => text.includes("All right."))).toHaveLength(2);
    expect(shown.filter((text) => text.includes("does not take the picture"))).toHaveLength(1);
  },
  90_000,
);
