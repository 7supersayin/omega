import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryDurableRunStore, type ToolCall } from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DID_BEFORE } from "../request-lines.js";
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

/** Before each later message: what was done for the first one. */
const READ_IT = `${DID_BEFORE}\n- file_read "prices.txt": ok\n\n`;
const SIDE_AGENTS = [
  "harness-skeptic",
  "omega-executed-spec-verifier",
  "chat-model-skeptic-verifier",
];

describe("a message after a file that was read has changed", () => {
  let workspace: string;
  let controller: ChatTuiController | undefined;
  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), "omega-tui-changed-file-"));
    execFileSync("git", ["-C", workspace, "init", "--quiet"], { stdio: "ignore" });
    for (const [name, value] of Object.entries(env())) vi.stubEnv(name, value);
  });
  afterEach(async () => {
    if (controller?.shutdown !== undefined) await controller.shutdown();
    else controller?.stop();
    controller = undefined;
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  const env = () => ({
    HOME: workspace,
    OMEGA_HOME: path.join(workspace, ".omega"),
    OMEGA_BRAIN_DIR: path.join(workspace, "brain"),
  });

  /** One step after the other: "LOOK" has the model read prices.txt, "SAVE" saves it, a line with a slash is a command.
   *  "SLOW" is a message whose answer waits for "WAIT", and then reads prices.txt. */
  async function lastRequest(
    steps: readonly string[],
  ): Promise<{ readonly asked: unknown; readonly all: string }> {
    const file = path.join(workspace, "prices.txt");
    await writeFile(file, "tea 3\n");
    let clock = 1_800_000_000;
    const requests: {
      readonly messages: readonly { readonly role: string; readonly content: unknown }[];
    }[] = [];
    const look: ToolCall = { id: "read-1", name: "file_read", arguments: { path: "prices.txt" } };
    let goOn: () => void = () => {};
    const waits = new Promise<void>((resolve) => void (goOn = resolve));
    const provider = functionModel({
      id: "fixture",
      stream: true,
      async respond(request) {
        if (SIDE_AGENTS.includes(request.agent.id)) return "VERDICT: CORRECT";
        requests.push(request as never);
        const last = JSON.stringify(request.messages.at(-1));
        if (last.includes("SLOW")) await waits;
        return last.includes("LOOK") || last.includes("SLOW") ? { toolCalls: [look] } : "Tea.";
      },
    });
    const status: Partial<TuiStatus>[] = [];
    const said: string[] = [];
    const nothing = () => {};
    const handlers: TuiEventHandlers = {
      onMessage: (message) => said.push(message.text),
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: (item) => status.push(item),
      onApproval: (request) => controller?.resolveApproval(request.id, "once"),
      onModelOptions: nothing,
      onSocietyTree: nothing,
      onExit: nothing,
    };
    await controller?.shutdown?.();
    controller = createLiveTuiController({
      io: { provider, sessionStore: new InMemoryDurableRunStore(), workspace, env: env() },
      args: [
        "--model",
        "fixture",
        "--session",
        "first",
        "--brain-dir",
        path.join(workspace, "brain"),
        "--no-society-auto",
      ],
      workspaceRoot: workspace,
    });
    await controller.start(handlers);
    controller.setWorkflowMode?.("direct");
    const until = (check: () => void) => vi.waitFor(check, { timeout: 30_000 });
    const settled = () => status.filter((item) => item.settledTurn === true).length;
    for (const step of steps) {
      if (step === "SAVE") {
        await writeFile(file, `tea ${clock}\n`);
        await utimes(file, (clock += 5), clock);
      } else if (step.startsWith("/")) {
        const chat = controller.currentSessionId?.();
        controller.dispatchSlash!(step);
        await until(() => expect(controller?.currentSessionId?.()).not.toBe(chat));
        await until(() => expect(said.length).toBeGreaterThan(0));
      } else if (step === "SLOW") {
        const before = requests.length;
        controller.submit(step);
        await until(() => expect(requests.length).toBeGreaterThan(before));
      } else if (step === "WAIT") {
        const before = settled();
        goOn();
        await until(() => expect(settled()).toBe(before + 1));
      } else {
        const before = settled();
        controller.submit(step);
        await until(() => expect(settled()).toBe(before + 1));
      }
    }
    const last = requests.at(-1)!;
    return {
      asked: last.messages.filter(({ role }) => role === "user").at(-1)?.content,
      all: JSON.stringify(last),
    };
  }

  it("names the file right before the person's words", async () => {
    const { asked } = await lastRequest(["LOOK", "SAVE", "And what is the cheapest thing now?"]);
    expect(asked).toBe(
      `${READ_IT}Changed since you read them in this chat: prices.txt. If your answer depends on them, read them again first; otherwise do not mention this.\n\nAnd what is the cheapest thing now?`,
    );
  }, 60_000);

  it("is sent as it was written when nothing changed", async () => {
    const { asked, all } = await lastRequest(["LOOK", "And what is the cheapest thing now?"]);
    expect(asked).toBe(`${READ_IT}And what is the cheapest thing now?`);
    expect(all).not.toContain("Changed since you read");
  }, 60_000);

  it.each([
    ["/new", ["LOOK", "SAVE", "/new"]],
    ["/resume", ["Hello", "/new", "LOOK", "SAVE", "/resume first"]],
  ])(
    "says nothing of it in another chat after %s",
    async (_name, steps) => {
      const { all } = await lastRequest([...steps, "What is cheapest?"]);
      expect(all).toContain("What is cheapest?");
      expect(all).not.toContain("prices.txt");
    },
    60_000,
  );

  it("still names it when the chat that read it is opened again", async () => {
    const steps = ["LOOK", "/new", "Hello", "SAVE", "/resume first", "And now?"];
    expect((await lastRequest(steps)).asked).toContain(
      `${READ_IT}Changed since you read them in this chat: prices.txt. `,
    );
  }, 60_000);

  it("goes on naming it in the branch after /fork", async () => {
    const { asked } = await lastRequest(["LOOK", "SAVE", "/fork", "What is cheapest?"]);
    expect(asked).toContain(`${READ_IT}Changed since you read them in this chat: prices.txt. `);
  }, 60_000);

  it("says nothing of a file that a turn of another chat reads after this one was opened", async () => {
    const steps = ["Hello", "/new", "SLOW", "/resume first", "WAIT", "SAVE", "What is cheapest?"];
    const { all } = await lastRequest(steps);
    expect(all).toContain("What is cheapest?");
    expect(all).not.toContain("prices.txt");
  }, 60_000);
});
