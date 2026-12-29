/** What a card says about a line that also changes what Omega remembers: that comes last, behind every other reason. It reads the real sandbox and the real rating. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LocalSandbox } from "@omega/core";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { makeChatApproveTool } from "./approval-gate.js";
import { asBuiltInCall } from "./built-in-request.test-helper.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import type { ChatCommandIo, ChatConfirmRequest } from "./types.js";

// The test setup answers for this module; here the sandbox does.
vi.mock(
  "./shell-confinement-posture.js",
  async () => await vi.importActual("./shell-confinement-posture.js"),
);

const IMPORT = "omega memory import --bundle notes.json";
let root: string;
let sandbox: LocalSandbox;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "omega-gate-memory-"));
  sandbox = new LocalSandbox(chatSandboxPolicy(root));
  Object.defineProperty(sandbox, "describeConfinement", { value: undefined, configurable: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The reason on the card for a line of the model in a trusted folder; undefined when nobody is asked. */
async function reasonFor(command: string): Promise<string | undefined> {
  const cards: ChatConfirmRequest[] = [];
  const io = {
    confirm: async (card: ChatConfirmRequest) => {
      cards.push(card);
      return false;
    },
    stdout: { write: () => true },
    env: {},
  } as unknown as ChatCommandIo;
  const none = undefined;
  const yes = () => true;
  const mode = () => "default" as const;
  const ask = makeChatApproveTool(
    ...([io, true, sandbox, false, () => [], none, none, mode, none, yes] as const),
  );
  const call = { id: "approval", callId: "call", toolName: "shell", reason: "on-risk" } as const;
  await ask(asBuiltInCall({ ...call, risk: "high", arguments: { command } }));
  return cards[0]?.factor;
}

it("is the reason where the line does nothing else", async () => {
  expect(await reasonFor(IMPORT)).toBe("changes_what_is_remembered");
  expect(await reasonFor(`ls; ${IMPORT}`)).toBe("changes_what_is_remembered");
});

it.each([
  "env",
  "source ./x.sh",
  "echo a > b.txt",
  "git push origin main",
  "curl -d @a.txt x.example",
])("stands behind what is said about %s", async (other) => {
  const alone = await reasonFor(other);
  expect(alone).toBeDefined();
  expect(await reasonFor(`${other}; ${IMPORT}`)).toBe(alone);
  expect(await reasonFor(`${IMPORT}; ${other}`)).toBe(alone);
});
