import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { loadModelRegistry } from "../../connect/model-registry-overlay.js";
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
