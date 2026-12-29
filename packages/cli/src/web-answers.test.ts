/** What `omega web` says of a failed turn, of its address and of its safety rules. A model stub on 127.0.0.1; no other network. */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createWebChatServer, type WebChatServerHandle } from "./web-command.js";

let endpoint: Server | undefined;
let handle: WebChatServerHandle | undefined;
afterEach(async () => {
  await handle?.close();
  endpoint?.closeAllConnections();
  endpoint?.close();
  handle = endpoint = undefined;
});

/** Whether this machine has an IPv6 loopback address (some containers do not). */
const hasIpv6Loopback = await new Promise<boolean>((resolve) => {
  const probe = createServer();
  probe.once("error", () => resolve(false));
  probe.listen(0, "::1", () => probe.close(() => resolve(true)));
});

async function start(reply: (res: ServerResponse) => void): Promise<void> {
  endpoint = createServer((req, res) => {
    req.resume();
    reply(res);
  });
  await new Promise<void>((resolve) => endpoint!.listen(0, "127.0.0.1", resolve));
  const { port } = endpoint.address() as AddressInfo;
  handle = await createWebChatServer({
    backend: "gateway",
    env: {
      OMEGA_MODEL_BASE_URL: `http://127.0.0.1:${String(port)}/v1`,
      OMEGA_MODEL: "m",
      OMEGA_MODEL_API_KEY: "k",
    },
  });
}

const call = (route: string, body?: unknown): Promise<Response> =>
  fetch(`${handle!.url}${route}`, {
    headers: { cookie: handle!.cookie },
    ...(body !== undefined ? { method: "POST", body: JSON.stringify(body) } : {}),
  });

describe("omega web: a turn that fails", () => {
  it("says why in plain words, keeps its status codes, and is in the traces", async () => {
    await start((res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "no such key", type: "invalid_request_error" } }));
    });
    const answer = await call("/api/chat", { message: "question 0", sessionId: "s" });
    expect(answer.status).toBe(500);
    const { error } = (await answer.json()) as { error: string };
    expect(error).not.toContain("{");
    expect(error).not.toMatch(/^Model provider/u);

    const stream = await call("/api/chat/stream", { message: "question 1", sessionId: "s" });
    expect(stream.status).toBe(200);
    expect(await stream.text()).toContain(`data: ${JSON.stringify({ error })}`);

    const { traces } = (await (await call("/api/traces")).json()) as {
      traces: Array<Record<string, unknown>>;
    };
    expect(traces).toMatchObject([
      { sessionId: "s", input: "question 1", reply: "", tools: [], error },
      { sessionId: "s", input: "question 0", reply: "", tools: [], error },
    ]);
    expect(new Set(traces.map((entry) => entry["runId"])).size).toBe(2);
  }, 30_000);
});

describe("omega web: what it says of itself", () => {
  it("names in /api/posture the commands that the gate runs", async () => {
    handle = await createWebChatServer({ backend: "echo" });
    const { posture } = (await (await call("/api/posture")).json()) as {
      posture: { approval: { policy: string; autoApprove: string[]; denied: string[] } };
    };
    expect(posture.approval.policy).toBe("fail-closed");
    expect(posture.approval.autoApprove).not.toContain("moderate");
    expect(posture.approval.denied).toEqual(
      expect.arrayContaining(["moderate", "high", "critical"]),
    );
  });

  it.runIf(hasIpv6Loopback).each(["::1", "[::1]"])(
    "serves on --host %s, at the address it prints",
    async (host) => {
      handle = await createWebChatServer({ backend: "echo", host });
      expect(handle.url).toBe(`http://[::1]:${String(handle.port)}`);
      expect((await fetch(handle.launchUrl, { redirect: "manual" })).status).toBe(303);
      expect((await call("/api/posture")).status).toBe(200);
    },
  );
});
