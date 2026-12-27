/** How long a line of the person may run: where they can stop it, as long as it takes. */
import type { LocalSandbox, SandboxRunCommand } from "@omega/core";
import { expect, it, vi } from "vitest";
import { handleQuickShell, UNTIL_IT_ENDS_MS } from "./input-workflow.js";

async function run(timeoutMs?: number, isCutOff = false) {
  const seen: SandboxRunCommand[] = [];
  const sandbox = {
    run: async (command: SandboxRunCommand) => {
      seen.push(command);
      if (isCutOff) vi.advanceTimersByTime(30_000);
      return { exitCode: isCutOff ? 1 : 0, stdout: "", stderr: "", timedOut: isCutOff };
    },
  } as unknown as LocalSandbox;
  let out = "";
  await handleQuickShell({
    command: "npm test",
    sandbox,
    io: { stdout: { write: (text: string) => ((out += text), true) } } as never,
    json: false,
    escalation: () => undefined,
    confirm: async () => true,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { limit: seen[0]?.timeoutMs, out };
}

it("hands the limit of the full screen to the sandbox, and none without it", async () => {
  expect((await run(UNTIL_IT_ENDS_MS)).limit).toBe(2_147_483_647);
  expect((await run()).limit).toBeUndefined();
});

it("says that Omega ended the line, and after how long", async () => {
  vi.useFakeTimers();
  try {
    const { out } = await run(undefined, true);
    expect(out).toContain("exit 1 (Omega ended it after 30 s)");
  } finally {
    vi.useRealTimers();
  }
});
