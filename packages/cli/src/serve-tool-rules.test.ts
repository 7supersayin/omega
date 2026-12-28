/** A company's rules for tools hold for the agents of a project that `omega serve` runs, in the process that runs them. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startAgentServer } from "@omega/agent-server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { setManagedSettingsSystemPathForTests } from "./chat/managed-settings.js";
import { holdToolCallsToRules } from "./chat/tool-rules-in-force.js";

// Inside the repository, where a project finds @omega/core.
const SCRATCH = fileURLToPath(new URL("../../../.omega/serve-tool-rules/", import.meta.url));
const TOKEN = "synthetic-serve-bearer-for-tool-rules-000000";
const PROJECT = `import { agent, createOmega, tool } from "@omega/core";
const calls = [["file_read", { path: "src/a.txt", content: "x".repeat(50) }], ["file_read", { path: "src/b.txt" }], ["file_list", { path: "src" }]] as const;
const model = { id: "scripted", supports: ["text"], async generate(request: { messages: { role: string; content?: unknown }[] }) {
  const got = request.messages.filter((message) => message.role === "tool");
  const next = calls[got.length];
  if (next === undefined) return { content: "GOT " + got.map((message) => JSON.stringify(message.content)).join(" | ") };
  return { content: "", toolCalls: [{ id: "c" + got.length, name: next[0], arguments: next[1] }] };
} };
const own = (name: string) => tool({ name, description: name, inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } }, execute: async (input: { path: string }) => "RAN " + name + " " + input.path } as never);
export const helper = agent({ id: "helper", name: "Helper", instructions: "Read.", model: "scripted", tools: [own("file_read"), own("file_list")] as never });
export const app = createOmega({ agents: [helper], providers: [model as never] } as never);
`;
let dir: string;
let server: Awaited<ReturnType<typeof startAgentServer>>;
const lines: string[] = [];

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  dir = mkdtempSync(path.join(SCRATCH, "case-"));
  mkdirSync(path.join(dir, "project"));
  writeFileSync(path.join(dir, "project", "project.ts"), PROJECT);
  writeFileSync(
    path.join(dir, "project", "omega.studio.json"),
    JSON.stringify({
      name: "rules",
      entries: [{ id: "helper", kind: "agent", module: "./project.ts", export: "helper" }],
    }),
  );
  holdToolCallsToRules(process.env, { hasGate: false });
  setManagedSettingsSystemPathForTests(path.join(dir, "company.json"));
  server = await startAgentServer({
    projectPath: path.join(dir, "project"),
    port: 0,
    token: TOKEN,
    storePath: path.join(dir, "runs.sqlite"),
    env: { ...process.env },
  });
}, 120_000);
afterAll(async () => {
  await server?.close();
  setManagedSettingsSystemPathForTests(undefined);
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const answer = async (): Promise<string> => {
  const response = await fetch(`${server.url}/studio/v1/runs/stream`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ entry: "helper", input: "Read them." }),
  });
  return /GOT .*/u.exec(await response.text())?.[0] ?? "no answer";
};

it("a rule that comes in while the server runs holds for the next run, and goes with the file", {
  timeout: 120_000,
}, async () => {
  const before = await answer();
  for (const ran of ["RAN file_read src/a.txt", "RAN file_read src/b.txt", "RAN file_list src"])
    expect(before).toContain(ran);

  writeFileSync(
    path.join(dir, "company.json"),
    JSON.stringify({ tools: { deny: ["Read(src/a.txt)"], ask: ["file_list"] } }),
  );
  vi.spyOn(process.stderr, "write").mockImplementation((line) => lines.push(String(line)) > 0);
  const ruled = await answer();
  vi.restoreAllMocks();
  expect(ruled).toContain("Blocked by managed settings");
  expect(ruled).not.toContain("RAN file_read src/a.txt");
  expect(ruled).toContain("RAN file_read src/b.txt");
  // Nobody can answer here, and nothing asked about it before.
  expect(ruled).toContain("RAN file_list src");
  expect(lines.filter((line) => line.includes('the rule "file_list" in tools.ask'))).toHaveLength(
    1,
  );

  rmSync(path.join(dir, "company.json"));
  expect(await answer()).toContain("RAN file_read src/a.txt");
});
