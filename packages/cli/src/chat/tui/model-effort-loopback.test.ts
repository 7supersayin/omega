import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { loadModelRegistry } from "../../connect/model-registry-overlay.js";
import { modelOnScreen, statusEffortTag } from "./components/StatusBar.js";
import { createLiveTuiController } from "./live-controller.js";
import { runModelRegistryArgv } from "./model-registry-slash.js";
import { resolveTuiSlash } from "./slash.js";
import type { TuiStatus } from "./types.js";

it("discovers a proxy, switches without losing history and sends only that model's effort", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-effort-switch-"));
  const home = path.join(root, "home");
  mkdirSync(home);
  const env = {
    HOME: home,
    OMEGA_HOME: home,
    OMEGA_NO_UPDATE_CHECK: "1",
    PROXY_TEST_KEY: "loopback",
  };
  const posts: Record<string, unknown>[] = [];
  let reads = 0;
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer loopback") return res.writeHead(401).end();
    if (req.url === "/v1/models" && req.method === "GET") {
      reads++;
      return res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "alpha" }] }));
    }
    if (req.url !== "/v1/chat/completions" || req.method !== "POST")
      return res.writeHead(404).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    posts.push(body);
    const reply = { role: "assistant", content: "proxy-reply-" + posts.length };
    const event = {
      id: "chatcmpl-loopback",
      model: body.model,
      choices: [
        {
          index: 0,
          ...(body.stream ? { delta: reply } : { message: reply }),
          finish_reason: "stop",
        },
      ],
    };
    if (body.stream)
      return res
        .writeHead(200, { "content-type": "text/event-stream" })
        .end("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n");
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(event));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1";
  writeFileSync(
    path.join(home, "models.json"),
    JSON.stringify({ providers: { cliproxy: { baseUrl, auth: { env: "PROXY_TEST_KEY" } } } }),
  );
  const command = (line: string) => {
    const action = resolveTuiSlash("/model " + line);
    if (action.kind !== "modelRegistry") throw new Error("Not a registry command: " + line);
    return runModelRegistryArgv(action.argv, { env, cwd: root });
  };
  const localFetch: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(baseUrl + "/")) throw new Error("unexpected address");
    return fetch(input, init);
  };
  let controller: ReturnType<typeof createLiveTuiController> | undefined;
  try {
    expect(await command("refresh cliproxy")).toContain("Loaded 1 models from cliproxy");
    expect(reads).toBe(1);
    expect(
      await command("edit cliproxy/alpha --reasoning minimal,high,max --default-effort high"),
    ).toContain("Updated");
    expect(await command("add cliproxy/beta --reasoning low,medium")).toContain("Added");
    expect(
      await command("edit cliproxy/beta --reasoning none,minimal,low --default-effort low"),
    ).toContain("Updated");
    expect(await command("pin cliproxy/alpha")).toContain("Pinned");
    expect(await command("default cliproxy/alpha")).toContain("Default");
    const config = () => JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"));
    expect(config()).toMatchObject({ backend: "cliproxy", model: "alpha" });
    controller = createLiveTuiController({
      workspaceRoot: root,
      io: { env: { ...env, OMEGA_MODELS_DEV_REFRESH: "0" }, fetch: localFetch },
      args: [
        "--no-society-auto",
        "--backend",
        "cliproxy",
        "--model",
        "alpha",
        "--brain-dir",
        path.join(home, "brain"),
      ],
    });
    const status: Partial<TuiStatus> = {};
    const messages: string[] = [];
    await controller.start({
      onMessage: (m) => messages.push(m.text),
      onStreamDelta: (text) => messages.push(text),
      onStatus: (next) => Object.assign(status, next),
      onStreamEnd: () => {},
      onTool: () => {},
      onThinking: () => {},
      onApproval: () => {},
      onModelOptions: () => {},
      onExit: () => {},
    });
    const turn = async (text: string, n: number) => {
      controller?.submit(text);
      await vi.waitFor(() => expect(messages.join("")).toContain("proxy-reply-" + n), 12000);
    };
    controller.dispatchSlash?.("/status");
    await vi.waitFor(() => expect(messages.join("\n")).toContain("alpha, high effort"), 5000);
    await turn("say a greeting", 1);
    expect(posts[0]).toMatchObject({ model: "alpha", reasoning_effort: "high" });
    expect(await controller.switchModel?.("cliproxy", "beta")).toMatchObject({
      ok: true,
      model: "beta",
    });
    expect(status).toMatchObject({
      model: "beta",
      effort: "low",
      effortLevels: ["minimal", "low"],
    });
    controller.dispatchSlash?.("/effort minimal");
    await vi.waitFor(() => expect(status.effort).toBe("minimal"), 5000);
    await turn("say a farewell", 2);
    expect(posts[1]).toMatchObject({ model: "beta", reasoning_effort: "minimal" });
    expect(JSON.stringify(posts[1]?.messages)).toContain("proxy-reply-1");
    controller.dispatchSlash?.("/effort none");
    await vi.waitFor(() => expect(status.effort).toBe("off"), 5000);
    await turn("say goodnight", 3);
    expect(posts[2]).toMatchObject({ model: "beta", reasoning_effort: "none" });
    expect(await command("remove cliproxy/alpha")).toContain("Removed");
    expect(config()).not.toHaveProperty("model");
    const registry = loadModelRegistry({ env, projectRoot: root });
    expect(registry.providers[0]?.defaultModel).toBeUndefined();
    expect(registry.models.map((m) => m.id)).toEqual(["beta"]);
    expect(await command("remove cliproxy/beta")).toContain("Removed");
    expect(loadModelRegistry({ env, projectRoot: root }).models).toEqual([]);
  } finally {
    await controller?.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

it("keeps /status and StatusBar effort synced across no-effort model switches, sends custom proxy effort, and avoids loopback probe noise", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-ch07-polish-"));
  const home = path.join(root, "home");
  mkdirSync(home);
  const oaiRequests: string[] = [];
  const oaiBodies: Record<string, unknown>[] = [];
  const oaiServer = createServer(async (req, res) => {
    oaiRequests.push(`${req.method} ${req.url}`);
    if (req.headers.authorization !== "Bearer oai-loopback") return res.writeHead(401).end();
    if (req.url === "/v1/models" && req.method === "GET") {
      return res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "local-coder-70b", owned_by: "custom" }] }));
    }
    if (req.url !== "/v1/chat/completions" || req.method !== "POST")
      return res.writeHead(404).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as Record<string, unknown>;
    oaiBodies.push(body);
    const reply = { role: "assistant", content: "oai-reply-" + oaiBodies.length };
    const event = {
      id: "chatcmpl-ch07",
      model: body.model,
      choices: [
        {
          index: 0,
          ...(body.stream ? { delta: reply } : { message: reply }),
          finish_reason: "stop",
        },
      ],
    };
    if (body.stream) {
      return res
        .writeHead(200, { "content-type": "text/event-stream" })
        .end("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n");
    }
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(event));
  });

  const antRequests: string[] = [];
  const antBodies: Record<string, unknown>[] = [];
  const antServer = createServer(async (req, res) => {
    antRequests.push(`${req.method} ${req.url}`);
    if (req.headers["x-api-key"] !== "ant-loopback") return res.writeHead(401).end();
    if (req.url !== "/v1/messages" || req.method !== "POST") return res.writeHead(404).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as Record<string, unknown>;
    antBodies.push(body);
    const text = "ant-reply-" + antBodies.length;
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        [
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], usage: { input_tokens: 10, output_tokens: 1 } } })}`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } })}`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
        ].join("\n\n") + "\n\n",
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    );
  });

  await Promise.all([
    new Promise<void>((resolve) => oaiServer.listen(0, "127.0.0.1", resolve)),
    new Promise<void>((resolve) => antServer.listen(0, "127.0.0.1", resolve)),
  ]);
  const oaiPort = (oaiServer.address() as AddressInfo).port;
  const antPort = (antServer.address() as AddressInfo).port;
  writeFileSync(
    path.join(home, "providers.json"),
    JSON.stringify({
      providers: [
        {
          id: "oai-proxy",
          label: "OAI Proxy",
          kind: "openai-compatible",
          baseUrl: `http://127.0.0.1:${oaiPort}/v1`,
          apiKeyEnv: "OAI_LOOPBACK_KEY",
          defaultModel: "local-coder-70b",
          models: ["local-coder-70b", "custom-pro-1"],
        },
        {
          id: "ant-proxy",
          label: "Anthropic Proxy",
          kind: "anthropic",
          baseUrl: `http://127.0.0.1:${antPort}`,
          apiKeyEnv: "ANT_LOOPBACK_KEY",
          defaultModel: "claude-proxy-opus",
          models: ["claude-proxy-opus"],
        },
      ],
    }),
  );
  const env = {
    HOME: home,
    OMEGA_HOME: home,
    OMEGA_NO_UPDATE_CHECK: "1",
    OMEGA_MODELS_DEV_REFRESH: "0",
    ANTHROPIC_API_KEY: "sk-ant-fixture-key",
    OAI_LOOPBACK_KEY: "oai-loopback",
    ANT_LOOPBACK_KEY: "ant-loopback",
  };
  let controller: ReturnType<typeof createLiveTuiController> | undefined;
  try {
    controller = createLiveTuiController({
      workspaceRoot: root,
      io: { env },
      args: [
        "--no-society-auto",
        "--backend",
        "anthropic",
        "--model",
        "claude-opus-5-6",
        "--brain-dir",
        path.join(home, "brain"),
      ],
    });
    const status: Partial<TuiStatus> = {};
    const messages: string[] = [];
    await controller.start({
      onMessage: (m) => messages.push(m.text),
      onStreamDelta: (text) => messages.push(text),
      onStatus: (next) => Object.assign(status, next),
      onStreamEnd: () => {},
      onTool: () => {},
      onThinking: () => {},
      onApproval: () => {},
      onModelOptions: () => {},
      onExit: () => {},
    });

    const latestStatus = async (needle: string): Promise<string> => {
      const before = messages.length;
      controller?.dispatchSlash?.("/status");
      let found = "";
      await vi.waitFor(() => {
        found = messages.slice(before).find((text) => text.includes(needle)) ?? "";
        expect(found).toContain(needle);
      }, 5000);
      return found;
    };

    // 1. /status vs StatusBar effort sync repro:
    // claude-opus-5-6 -> /effort max -> claude-haiku-4-5 (no effort) -> /effort high -> claude-opus-5-6
    controller.dispatchSlash?.("/effort max");
    await vi.waitFor(() => expect(statusEffortTag(status)).toBe("max"), 5000);
    expect(await latestStatus("Opus 5.6, max effort")).toContain(
      "3 connected accounts (2 proxies)",
    );

    expect(await controller.switchModel?.("anthropic", "claude-haiku-4-5")).toMatchObject({
      ok: true,
      model: "claude-haiku-4-5",
    });
    expect(statusEffortTag(status)).toBeUndefined();
    controller.dispatchSlash?.("/effort high");
    await vi.waitFor(() => expect(messages.join("\n")).toContain("claude-haiku-4-5"), 5000);

    expect(await controller.switchModel?.("anthropic", "claude-opus-5-6")).toMatchObject({
      ok: true,
      model: "claude-opus-5-6",
    });
    expect(statusEffortTag(status)).toBe("max");
    await latestStatus("Opus 5.6, max effort");

    // 2 + 4. Switch to custom OpenAI proxy: /effort works cleanly, zero unauthenticated Ollama/LMStudio/llama.cpp probes!
    expect(await controller.switchModel?.("oai-proxy", "local-coder-70b")).toMatchObject({
      ok: true,
      model: "local-coder-70b",
    });
    // Session has effortChosen=true from earlier /effort high, so local-coder-70b fits "high".
    controller.dispatchSlash?.("/effort off");
    await vi.waitFor(() => expect(statusEffortTag(status)).toBe("off"), 5000);
    controller.submit("ping off");
    await vi.waitFor(() => expect(messages.join("")).toContain("oai-reply-1"), 12000);
    expect(oaiBodies[0]).not.toHaveProperty("reasoning_effort");

    controller.dispatchSlash?.("/effort high");
    await vi.waitFor(() => expect(statusEffortTag(status)).toBe("high"), 5000);
    controller.submit("ping high");
    await vi.waitFor(() => expect(messages.join("")).toContain("oai-reply-2"), 12000);
    expect(oaiBodies[1]).toMatchObject({ model: "local-coder-70b", reasoning_effort: "high" });

    // 2 + 4 + 5. Switch to custom Anthropic proxy: clean display name, output_config.effort, /status proxy route host!
    expect(await controller.switchModel?.("ant-proxy", "claude-proxy-opus")).toMatchObject({
      ok: true,
      model: "claude-proxy-opus",
    });
    expect(modelOnScreen({ model: status.model ?? "" })).toBe("claude-proxy-opus");
    controller.dispatchSlash?.("/effort high");
    await vi.waitFor(() => expect(statusEffortTag(status)).toBe("high"), 5000);
    const proxyStatus = await latestStatus(`ant-proxy, custom proxy at 127.0.0.1:${antPort}`);
    expect(proxyStatus).toContain("claude-proxy-opus, high effort");
    expect(proxyStatus).toContain("3 connected accounts (2 proxies)");

    controller.submit("ping anthropic proxy");
    await vi.waitFor(() => expect(messages.join("")).toContain("ant-reply-1"), 12000);
    expect(antBodies[0]).toMatchObject({
      model: "claude-proxy-opus",
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
    });

    // Give background context probes a moment, then assert ZERO Ollama/LMStudio/llama.cpp probe noise!
    await new Promise((resolve) => setTimeout(resolve, 150));
    const noisy = /\/(?:api\/tags|api\/ps|api\/v0\/models|props)(?:\?|$)/u;
    expect(oaiRequests.filter((req) => noisy.test(req))).toEqual([]);
    expect(antRequests.filter((req) => noisy.test(req))).toEqual([]);
  } finally {
    await controller?.stop();
    oaiServer.closeAllConnections();
    antServer.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => oaiServer.close(() => resolve())),
      new Promise<void>((resolve) => antServer.close(() => resolve())),
    ]);
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

it("honors --effort off in full-screen TUI so no reasoning effort or adaptive thinking is sent on launch", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-tui-effort-off-"));
  const home = path.join(root, "home");
  mkdirSync(home);
  const bodies: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as Record<string, unknown>;
    bodies.push(body);
    const sse = [
      {
        type: "message_start",
        message: {
          id: "msg_off",
          type: "message",
          role: "assistant",
          content: [],
          model: body.model,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "off-reply" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]
      .map((ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
      .join("");
    return res.writeHead(200, { "content-type": "text/event-stream" }).end(sse);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    OMEGA_HOME: home,
    OMEGA_NO_UPDATE_CHECK: "1",
    ANTHROPIC_API_KEY: "test-key",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  };
  let controller: ReturnType<typeof createLiveTuiController> | undefined;
  try {
    controller = createLiveTuiController({
      workspaceRoot: root,
      io: { env },
      args: [
        "--no-society-auto",
        "--backend",
        "anthropic",
        "--model",
        "claude-opus-5-6",
        "--effort",
        "off",
        "--brain-dir",
        path.join(home, "brain"),
      ],
    });
    const status: Partial<TuiStatus> = {};
    const messages: string[] = [];
    await controller.start({
      onMessage: (m) => messages.push(m.text),
      onStreamDelta: (text) => messages.push(text),
      onStatus: (next) => Object.assign(status, next),
      onStreamEnd: () => {},
      onTool: () => {},
      onThinking: () => {},
      onApproval: () => {},
      onModelOptions: () => {},
      onExit: () => {},
    });
    expect(statusEffortTag(status)).toBe("off");
    controller.submit("hello off");
    await vi.waitFor(() => expect(messages.join("")).toContain("off-reply"), 12000);
    expect(bodies[0]).not.toHaveProperty("thinking");
    expect(bodies[0]).not.toHaveProperty("output_config");
  } finally {
    await controller?.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
