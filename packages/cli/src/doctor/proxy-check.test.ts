import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { proxyDoctorChecks } from "./proxy-check.js";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("discovers both tool configs, probes a local stub, and never prints credentials", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "omega-doctor-proxy-"));
  roots.push(root);
  mkdirSync(path.join(root, ".claude"));
  mkdirSync(path.join(root, ".codex"));
  const server = createServer((request, response) => {
    expect(request.url).toBe("/v1/models");
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "missing auth" }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("stub did not bind");
  const base = `http://127.0.0.1:${address.port}/v1`;
  const secret = "doctor-proxy-secret-never-print";
  writeFileSync(
    path.join(root, ".claude/settings.json"),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: base, ANTHROPIC_AUTH_TOKEN: secret } }),
  );
  writeFileSync(
    path.join(root, ".codex/config.toml"),
    `model_provider = "local"\n[model_providers.local]\nbase_url = "${base}"\nenv_key = "PROXY_KEY"\n`,
  );
  const rows = await proxyDoctorChecks({
    HOME: root,
    PROXY_KEY: "set-but-never-shown",
  } as NodeJS.ProcessEnv);
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.status === "ok")).toBe(true);
  const text = JSON.stringify(rows);
  expect(text).toContain("HTTP 401");
  expect(text).toContain("PROXY_KEY (present)");
  expect(text).toContain("configured key (present)");
  expect(text).not.toContain(secret);
  expect(text).not.toContain("set-but-never-shown");
});
