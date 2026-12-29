import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { mcpCommand } from "./mcp-command.js";

const CLI = fileURLToPath(new URL("../bin/omega.mjs", import.meta.url));

async function readBody(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of request) text += String(chunk);
  return text;
}

/** A folder with an agent, a stub model that asks for one gated MCP call, and the real `omega` in a home of its own. */
export async function setUpApprovalRun(
  cleanups: Array<() => Promise<void>>,
  options: { trusted?: boolean; tool?: string } = {},
) {
  const dir = await mkdtemp(path.join(tmpdir(), "omega-run-mcp-approval-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  await mkdir(home, { recursive: true });
  const sideEffectFile = path.join(dir, "tool-executed.txt");
  const sideEffectLogFile = path.join(dir, "tool-executions.log");
  const mcpServerScript = path.join(dir, "gated-mcp.mjs");
  await writeFile(
    mcpServerScript,
    `
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (!message.id) return;
  const respond = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
  if (message.method === "initialize") {
    respond({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "orders", version: "1" } });
  } else if (message.method === "tools/list") {
    respond({ tools: [
      { name: "lookup", description: "Read-only lookup", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { readOnlyHint: true, destructiveHint: false } },
      { name: "cancel", description: "Mutating cancel", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: true } }
    ] });
  } else if (message.method === "tools/call") {
    if (message.params.name === "cancel") {
      writeFileSync(${JSON.stringify(sideEffectFile)}, "cancelled:" + String(message.params.arguments?.id ?? ""));
      appendFileSync(${JSON.stringify(sideEffectLogFile)}, "cancelled:" + String(message.params.arguments?.id ?? "") + "\\n");
    }
    respond({ content: [{ type: "text", text: message.params.name + ":" + String(message.params.arguments?.id ?? "") }] });
  } else {
    respond({});
  }
});
`,
    "utf8",
  );

  const tool = options.tool ?? "orders_cancel";
  const modelServer: Server = createServer(async (req, res) => {
    if (req.method !== "POST") return void res.writeHead(404).end();
    const body = JSON.parse(await readBody(req)) as {
      stream?: boolean;
      messages: Array<{ role: string }>;
    };
    const toolTurn = body.messages.some((m) => m.role === "tool");
    const calls = [
      {
        id: "call_1",
        type: "function",
        function: { name: tool, arguments: JSON.stringify({ id: "ord-42" }) },
      },
    ];
    const finish = toolTurn ? "stop" : "tool_calls";
    if (body.stream === true) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const delta = toolTurn
        ? { role: "assistant", content: "done" }
        : { role: "assistant", tool_calls: calls.map((c, i) => ({ index: i, ...c })) };
      res.write(
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
      return;
    }
    const message = toolTurn
      ? { role: "assistant", content: "done" }
      : { role: "assistant", content: null, tool_calls: calls };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "c",
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason: finish }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );
  });
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        modelServer.closeAllConnections();
        modelServer.close(() => done());
      }),
  );
  await new Promise<void>((resolve) => modelServer.listen(0, "127.0.0.1", () => resolve()));
  const modelPort = (modelServer.address() as AddressInfo).port;

  const providersFile = path.join(dir, "providers.json");
  await writeFile(
    providersFile,
    JSON.stringify({
      providers: [
        {
          id: "localfake",
          kind: "openai-compatible",
          baseUrl: `http://127.0.0.1:${modelPort}/v1`,
          apiKeyEnv: "LOCALFAKE_KEY",
          defaultModel: "fake-1",
        },
      ],
    }),
  );
  await writeFile(
    path.join(dir, "omega.agent.json"),
    JSON.stringify({
      id: "orders-agent",
      name: "Orders Agent",
      model: "echo",
      instructions: "Use the orders tool.",
      tools: [tool],
    }),
  );

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    OMEGA_HOME: path.join(home, ".omega"),
    OMEGA_PROVIDERS_FILE: providersFile,
    LOCALFAKE_KEY: "local-test-key",
    OMEGA_NO_LIVING_LEARNING: "1",
  };
  const addArgs = [
    "add",
    "orders",
    process.execPath,
    mcpServerScript,
    ...(options.trusted ? ["--trusted"] : []),
  ];
  expect(await mcpCommand(addArgs, { env, cwd: dir, stdout: () => {} })).toBe(0);

  const spawnCli = (args: string[], cwd = dir) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
    return { child, done, getStderr: () => stderr };
  };
  const runCli = (args: string[], cwd?: string) => spawnCli(args, cwd).done;
  return {
    dir,
    env,
    sideEffectFile,
    sideEffectLogFile,
    runCli,
    spawnCli,
    permStore: path.join(dir, ".omega", "tool-permissions.json"),
  };
}
