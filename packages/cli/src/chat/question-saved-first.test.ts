/** The message of a person is in the saved chat while its answer is waited for, so a process that ends hard loses the answer alone. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  ModelProviderHttpError,
  type ModelRequest,
} from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { unansweredMessage } from "../chat-steering.js";
import { withLocalServerPatience } from "../connect/local-server-patience.js";
import { attachmentHistoryText } from "./image-input.js";
import { LIVE_SESSION_PROTOCOL, liveSessionsDir } from "./live-sessions.js";
import { openAgainLine, resumedTranscriptMessages, resumedTurnCount } from "./transcript-turns.js";
import type { TuiEventHandlers, TuiStatus } from "./tui/types.js";

const folders: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0))
    await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

type Row = { readonly role: string; readonly content: string };

/** A project, and a model that looks into the saved chat at the moment in which it is asked. */
async function world(
  answer: (request: ModelRequest, nth: number) => string | Error,
  provided = (provider: ModelProvider): ModelProvider => provider,
) {
  const workspace = await mkdtemp(path.join(tmpdir(), "omega-saved-first-"));
  folders.push(workspace);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  const env = {
    HOME: workspace,
    OMEGA_HOME: path.join(workspace, ".omega"),
    OMEGA_BRAIN_DIR: path.join(workspace, "brain"),
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const rows = async (): Promise<string[]> => {
    const folder = path.join(workspace, ".omega/chat-sessions.v2/records");
    const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".json"));
    if (names.length === 0) return [];
    const saved = JSON.parse(await readFile(path.join(folder, names[0]!), "utf8")) as {
      readonly metadata: { readonly transcript?: readonly Row[] };
    };
    return (saved.metadata.transcript ?? []).map(({ role, content }) => `${role}: ${content}`);
  };
  /** What the file held at each request, and what the person had said in it. */
  const atRequest: string[][] = [];
  const asked: string[][] = [];
  let letGo = (): void => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const provider = functionModel({
    id: "fixture",
    stream: true,
    async respond(request) {
      if (request.agent.id !== "chat" && request.agent.id !== "omega-chat") return "";
      atRequest.push(await rows());
      asked.push(
        request.messages
          .filter(({ role }) => role === "user")
          .map(({ content }) => String(content)),
      );
      const said = answer(request, atRequest.length);
      if (said === "HANG") await held;
      if (said instanceof Error) throw said;
      return said;
    },
  });
  return {
    workspace,
    env,
    provider: provided(provider),
    rows,
    atRequest,
    asked,
    letGo: () => letGo(),
  };
}

async function fullScreen(at: Awaited<ReturnType<typeof world>>, args: readonly string[] = []) {
  const statuses: Partial<TuiStatus>[] = [];
  const { createLiveTuiController } = await import("./tui/live-controller.js");
  const controller = createLiveTuiController({
    io: {
      provider: at.provider,
      memory: new InMemoryMemoryStore(),
      workspace: at.workspace,
      env: at.env,
    },
    args: ["--model", "fixture", "--no-society-auto", "--session", "s1", ...args],
    workspaceRoot: at.workspace,
  });
  const nothing = () => {};
  const handlers: TuiEventHandlers = {
    onMessage: nothing,
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onStatus: (status) => void statuses.push(status),
    onApproval: nothing,
    onModelOptions: nothing,
    onExit: nothing,
  };
  await controller.start(handlers);
  controller.setWorkflowMode?.("direct");
  const settles = async (begin: () => void): Promise<void> => {
    statuses.length = 0;
    begin();
    await vi.waitFor(
      () =>
        expect(statuses.some(({ busy, settledTurn }) => busy === false && settledTurn)).toBe(true),
      { timeout: 20_000 },
    );
  };
  const submit = (text: string): void => void controller.submit(text);
  const ask = (text: string): Promise<void> => settles(() => submit(text));
  return {
    controller,
    submit,
    settles,
    ask,
    close: () => controller.shutdown?.() ?? Promise.resolve(controller.stop()),
  };
}

/** The chat goes other ways around a model on this computer, whose first word can take minutes. */
const PROVIDERS: readonly (readonly [string, (provider: ModelProvider) => ModelProvider])[] = [
  ["a provider on the net", (provider) => provider],
  [
    "a model on this computer",
    (provider) =>
      withLocalServerPatience(provider, {
        vendor: "ollama",
        model: "fixture",
        baseUrl: "http://127.0.0.1:9",
      }),
  ],
];

describe("the message of a person", () => {
  it.each(PROVIDERS)(
    "is saved while the answer is waited for, in the full screen, does not hold up the request, and stands there once (%s)",
    async (_where, provided) => {
      const at = await world((_request, nth) => (nth === 2 ? "HANG" : `answer ${nth}`), provided);
      const chat = await fullScreen(at);
      const first = ["user: what is a crane?", "assistant: answer 1"];
      const second = [...first, "user: and a forklift?"];
      try {
        await chat.ask("what is a crane?");
        let whileWaiting: Promise<unknown> | undefined;
        await chat.settles(() => {
          chat.submit("and a forklift?");
          whileWaiting = vi
            .waitFor(async () => expect(await at.rows()).toEqual(second), { timeout: 15_000 })
            .then(
              () => "saved",
              () => "not saved",
            )
            .finally(at.letGo);
        });
        expect(await whileWaiting).toBe("saved");
      } finally {
        at.letGo();
        await chat.close();
      }
      expect(at.atRequest).toEqual([[], first]);
      expect(await at.rows()).toEqual([...second, "assistant: HANG"]);
    },
    60_000,
  );

  it("is saved while the answer is waited for in a single question as well", async () => {
    const at = await world(() => "HANG");
    const run = chatCommand(["-p", "what is a crane?", "--model", "fixture", "--session", "s1"], {
      provider: at.provider,
      memory: new InMemoryMemoryStore(),
      workspace: at.workspace,
      env: at.env,
      stdout: { write: () => true },
      stderr: { write: () => true },
    } as unknown as Parameters<typeof chatCommand>[1]);
    try {
      await vi.waitFor(async () => expect(await at.rows()).toEqual(["user: what is a crane?"]), {
        timeout: 15_000,
      });
    } finally {
      at.letGo();
      await run;
    }
    expect(at.atRequest).toEqual([[]]);
    expect(await at.rows()).toEqual(["user: what is a crane?", "assistant: HANG"]);
  }, 60_000);

  it("stands there once for each time it was sent, after a turn that failed too", async () => {
    const at = await world((_request, nth) =>
      nth === 1 ? new ModelProviderHttpError("fixture failed: 400 no", 400) : "a machine",
    );
    const chat = await fullScreen(at, ["--max-retries", "0"]);
    try {
      await chat.ask("what is a crane?");
      await chat.ask("what is a crane?");
    } finally {
      await chat.close();
    }
    const asked = (await at.rows()).filter((row) => row === "user: what is a crane?");
    // The person sent it twice, and each time is there once.
    expect([asked.length, (await at.rows()).at(-1)]).toEqual([2, "assistant: a machine"]);
  }, 60_000);

  it.each(PROVIDERS)(
    "is asked again by /continue in the chat opened again, and stands there once (%s)",
    async (_where, provided) => {
      const at = await world((_request, nth) => (nth === 1 ? "HANG" : "a machine"), provided);
      const lost = await fullScreen(at);
      lost.submit("what is a crane?");
      await vi.waitFor(async () => expect(await at.rows()).toHaveLength(1), { timeout: 20_000 });
      // Nothing of the first chat is ended or asked: it stands for one whose process is gone.
      const again = await fullScreen(at);
      const window = path.join(liveSessionsDir(), `${process.ppid}.json`);
      const now = new Date().toISOString();
      try {
        // As long as another window has the chat open, the answer can be on its way there.
        await mkdir(path.dirname(window), { recursive: true });
        await writeFile(
          window,
          JSON.stringify({
            protocol: LIVE_SESSION_PROTOCOL,
            pid: process.ppid,
            sessionId: "s1",
            workspace: at.workspace,
            startedAt: now,
            updatedAt: now,
          }),
        );
        expect(again.controller.hasInterruptedTurn?.()).toBe(false);
        await rm(window);
        expect(again.controller.hasInterruptedTurn?.()).toBe(true);
        await again.settles(() => expect(again.controller.resumeInterrupted?.()).toBe(true));
        expect(at.atRequest).toEqual([[], ["user: what is a crane?"]]);
        await vi.waitFor(async () =>
          expect(await at.rows()).toEqual(["user: what is a crane?", "assistant: a machine"]),
        );
        expect(at.asked.at(-1)).toEqual(["what is a crane?"]);
      } finally {
        at.letGo();
        await again.close();
        await lost.close();
      }
    },
    60_000,
  );

  it("is shown as one without an answer when the chat is opened again, and not counted as answered", () => {
    const shown = resumedTranscriptMessages([
      { role: "user", content: "what is a crane?" },
      { role: "assistant", content: "a machine" },
      { role: "user", content: "and a forklift?" },
    ]);
    expect(shown.map(({ role, text }) => `${role}: ${text}`).slice(-2)).toEqual([
      "user: and a forklift?",
      "system: No answer came to this message. /continue asks it again.",
    ]);
    expect(openAgainLine(resumedTurnCount(shown))).toBe(
      "Your chat is open again: 1 message answered.",
    );
    const answered = resumedTranscriptMessages([
      { role: "user", content: "what is a crane?" },
      { role: "assistant", content: "a machine" },
    ]);
    expect(answered.at(-1)?.text).toBe("a machine");
  });

  it("is not called one without an answer while another window has the chat open, and not asked again without its files", () => {
    const asked = [{ role: "user" as const, content: "what is a crane?" }];
    expect(resumedTranscriptMessages(asked, false, true)).toHaveLength(1);
    const picture = [
      { role: "user" as const, content: attachmentHistoryText("what is this?", ["crane.png"]) },
    ];
    expect(resumedTranscriptMessages(picture).at(-1)?.text).toBe(
      "No answer came to this message. Send it again with its files: the chat does not keep them.",
    );
    expect([unansweredMessage(asked), unansweredMessage(picture)]).toEqual([
      "what is a crane?",
      undefined,
    ]);
  });
});
