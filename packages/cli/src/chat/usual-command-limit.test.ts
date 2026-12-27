import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EchoModelProvider, type ToolDefinition, type ToolExecutionContext } from "@omega/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChatToolRuntime } from "./tool-runtime.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-usual-limit-")));
  vi.stubEnv("OMEGA_HOME", path.join(root, "home"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** The limits that the sandbox gets when the model names these ones. */
async function limits(
  chat: { readonly json: boolean; readonly isTty: boolean; readonly oneShot?: boolean },
  named: readonly (number | undefined)[],
): Promise<(number | undefined)[]> {
  const got: (number | undefined)[] = [];
  const sandbox = {
    mode: "local",
    run: async ({ timeoutMs }: { readonly timeoutMs?: number }) => {
      got.push(timeoutMs);
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, timeoutMs };
    },
  };
  const { json, isTty, oneShot } = chat;
  const runtime = await createChatToolRuntime({
    provider: new EchoModelProvider(),
    config: {},
    workspaceRoot: root,
    io: { env: process.env, ...(oneShot === undefined ? {} : { oneShot }) },
    json,
    isTty,
    loadMcpTools: async () => ({ tools: [], notes: [], diagnostics: [] }),
  });
  try {
    for (const name of ["shell", "terminal_exec"]) {
      const tool = runtime.tools.find((one: ToolDefinition) => one.name === name)!;
      for (const timeoutMs of named) {
        const input = { command: "ls", ...(timeoutMs === undefined ? {} : { timeoutMs }) };
        await tool.execute(input, { sandbox } as unknown as ToolExecutionContext);
      }
    }
  } finally {
    await runtime.dispose();
  }
  return got;
}

it.each([
  ["--json", { json: true, isTty: true }],
  ["-p at a terminal", { json: false, isTty: true, oneShot: true }],
  ["a pipe", { json: false, isTty: false }],
])("ends a command that the model starts without a limit: %s", async (_name, chat) => {
  const [usual, ...rest] = await limits(chat, [undefined, 0, 5, 3_600_000]);
  expect(usual).toBeGreaterThan(0);
  expect(rest).toEqual([usual, 5, 3_600_000, usual, usual, 5, 3_600_000]);
});

it("leaves the model's 0 to a person at a terminal", async () => {
  expect(await limits({ json: false, isTty: true }, [0])).toEqual([0, 0]);
});
