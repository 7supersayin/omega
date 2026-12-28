/** One chat in two windows: work that one of them began or stopped, and the other finished, is not done a second time. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelRequest,
  type ModelResponse,
  type ToolCall,
} from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { afterEach, expect, it, vi } from "vitest";
import { liveSessionsDir } from "../live-sessions.js";
import { GOES_ON_ELSEWHERE } from "../turn-work.js";
import type { TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

const folders: string[] = [];
const open: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0))
    await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
});

const WORK = "please do the steps";
const DONE = "All steps are done, the shop is open.";

/** A chat whose first message reads a file and then waits until `finish` lets the model go on. */
async function world() {
  const workspace = await mkdtemp(path.join(tmpdir(), "omega-two-windows-"));
  folders.push(workspace);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  await writeFile(path.join(workspace, "notes.txt"), "the note");
  const env = {
    HOME: workspace,
    OMEGA_HOME: path.join(workspace, ".omega"),
    OMEGA_BRAIN_DIR: path.join(workspace, "brain"),
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const requests: ModelRequest[] = [];
  let finish = (): void => undefined;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const provider = functionModel({
    id: "fixture",
    stream: true,
    async respond(request): Promise<string | Partial<ModelResponse>> {
      if (request.agent.id === "chat-sort-said") return '["fact"]';
      const at = requests.push(request);
      if (at === 1)
        return {
          toolCalls: [
            {
              id: "read-1",
              name: "file_read" as ToolCall["name"],
              arguments: { path: "notes.txt" },
            },
          ],
        };
      if (at === 2) await finished;
      return at === 2 ? DONE : `answer ${at}`;
    },
  });
  const window = async () => {
    const statuses: Partial<TuiStatus>[] = [];
    const rows: TuiMessage[] = [];
    const loaded: (readonly TuiMessage[])[] = [];
    const { createLiveTuiController } = await import("./live-controller.js");
    const controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace, env },
      args: [
        ...["--model", "fixture", "--dangerously-allow-all-tools", "--no-society-auto"],
        ...["--session", "s1"],
      ],
      workspaceRoot: workspace,
    });
    const nothing = (): void => undefined;
    const handlers: TuiEventHandlers = {
      onMessage: (row) => void rows.push(row),
      onTranscriptLoad: (all) => void loaded.push(all),
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: (status) => void statuses.push(status),
      onApproval: (request) => controller.resolveApproval(request.id, "once"),
      onModelOptions: nothing,
      onExit: nothing,
    };
    await controller.start(handlers);
    controller.setWorkflowMode?.("direct");
    open.push(() => controller.shutdown?.() ?? controller.stop());
    const settled = async (): Promise<void> =>
      vi.waitFor(
        () => expect(statuses.some((one) => one.busy === false && one.settledTurn)).toBe(true),
        20_000,
      );
    const ask = async (text: string): Promise<void> => {
      statuses.length = 0;
      controller.submit(text);
      await settled();
    };
    const screen = (): string => (loaded.at(-1) ?? []).map(({ text }) => text).join("\n");
    return { controller, ask, settled, screen, loaded, rows };
  };
  const words = (request: ModelRequest): string =>
    request.messages.map(({ content }) => String(content)).join("\n");
  /** What another process says of itself: here it is the one that runs the tests. */
  const other = (state: string): void => {
    mkdirSync(liveSessionsDir(env), { recursive: true });
    const entry = {
      protocol: "omega-live-session/v1",
      pid: process.ppid,
      sessionId: "s1",
      workspace,
      surface: "fullscreen",
      startedAt: "",
      updatedAt: "",
      state,
      mergesSaves: true,
    };
    const file = path.join(liveSessionsDir(env), `${process.ppid}.json`);
    writeFileSync(file, JSON.stringify(entry), { mode: 0o600 });
  };
  /** The saved chat names the files with the steps of the turn that runs. */
  const savedWithSteps = (): boolean => {
    const records = path.join(workspace, ".omega/chat-sessions.v2/records");
    return readdirSync(records).some((name) =>
      readFileSync(path.join(records, name), "utf8").includes('"steps-'),
    );
  };
  return { requests, finish: () => finish(), window, words, other, savedWithSteps };
}

/** The first window works, and the second one is opened beside it. */
async function openedBeside() {
  const at = await world();
  const first = await at.window();
  first.controller.submit(WORK);
  await vi.waitFor(() => expect(at.requests).toHaveLength(2), 20_000);
  await vi.waitFor(() => expect(at.savedWithSteps()).toBe(true), 20_000);
  const second = await at.window();
  expect(second.controller.hasInterruptedTurn?.()).toBe(true);
  at.other("idle"); // the first one stays open once its turn has ended
  return { ...at, first, second };
}

it("a message in the second window goes on from the end that the first one reached", async () => {
  const { requests, finish, first, second, words } = await openedBeside();
  finish();
  await first.settled();
  await second.ask("go on");
  expect(requests).toHaveLength(3);
  expect(words(requests[2]!)).toContain(DONE);
  expect(words(requests[2]!)).not.toContain("before it was finished");
  expect(second.screen()).toMatch(
    /All steps are done, the shop is open\.[\s\S]*Another window went on with this chat\.[\s\S]*go on$/u,
  );
  const ids = second.loaded.at(-1)!.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length); // the screen keeps one row for each
  expect(second.controller.hasInterruptedTurn?.()).toBe(false);
}, 60_000);

it("/continue in the second window starts nothing of what the first one finished", async () => {
  const { requests, finish, first, second } = await openedBeside();
  finish();
  await first.settled();
  expect(second.controller.resumeInterrupted?.()).toBe(true);
  expect(second.controller.resumeInterrupted?.()).toBe(false); // one look at a time
  await vi.waitFor(() => expect(second.screen()).toContain(DONE), 20_000);
  expect(second.screen()).toContain("nothing was started a second time");
  expect(second.controller.hasInterruptedTurn?.()).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(requests).toHaveLength(2);
}, 60_000);

it("a question asked beside the work does not keep it open once it is done", async () => {
  const { requests, finish, first, second, words, other } = await openedBeside();
  other("working");
  await second.ask("what is the shop called?");
  other("idle");
  finish();
  await first.settled();
  const sent = requests.length;
  expect(second.controller.resumeInterrupted?.()).toBe(true);
  await vi.waitFor(() => expect(second.screen()).toContain("nothing was started"), 20_000);
  expect(second.controller.hasInterruptedTurn?.()).toBe(false);
  expect(requests).toHaveLength(sent);
  await second.ask("go on");
  expect(words(requests.at(-1)!)).toContain(DONE);
}, 60_000);

it("the window that stopped the work goes on from where the other one brought it", async () => {
  const { requests, first, second, words } = await openedBeside();
  first.controller.interrupt();
  await vi.waitFor(() => expect(first.controller.hasInterruptedTurn?.()).toBe(true));
  await second.ask("go on"); // the second one reads first that it was stopped
  expect(second.loaded).toHaveLength(1);
  const sent = requests.length;

  expect(first.controller.resumeInterrupted?.()).toBe(true);
  await vi.waitFor(() => expect(first.screen()).toContain(`answer ${sent}`), 20_000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(requests).toHaveLength(sent);

  await first.ask("and now the prices");
  expect(words(requests.at(-1)!)).toContain(`answer ${sent}`);
  expect(first.loaded).toHaveLength(1); // read once, then this window has a turn of its own again
}, 60_000);

it("the window that stopped the work leaves it to the one that goes on with it", async () => {
  const { requests, first, words, other } = await openedBeside();
  first.controller.interrupt();
  await vi.waitFor(() => expect(first.controller.hasInterruptedTurn?.()).toBe(true));
  other("working");
  expect(first.controller.resumeInterrupted?.()).toBe(false);
  await first.ask("go on");
  expect(words(requests.at(-1)!).split(String(GOES_ON_ELSEWHERE.content))).toHaveLength(2);
  other("idle");
  await first.ask("go on");
  expect(words(requests.at(-1)!)).not.toContain(String(GOES_ON_ELSEWHERE.content));
}, 60_000);

it("says why /continue starts nothing when the other window went on in the same moment", async () => {
  const { requests, first, other } = await openedBeside();
  first.controller.interrupt();
  await vi.waitFor(() => expect(first.controller.hasInterruptedTurn?.()).toBe(true));
  const sent = requests.length;
  expect(first.controller.resumeInterrupted?.()).toBe(true);
  other("working");
  await vi.waitFor(
    () =>
      expect(first.rows.map(({ text }) => text)).toContain(
        "This chat is at work in another window. It goes on there, and is not started a second time here.",
      ),
    20_000,
  );
  expect(requests).toHaveLength(sent);
  expect(first.controller.hasInterruptedTurn?.()).toBe(true);
}, 60_000);

it("goes on by itself where no other window did anything", async () => {
  const { requests, first, second } = await openedBeside();
  await second.controller.shutdown?.();
  first.controller.interrupt();
  await vi.waitFor(() => expect(first.controller.hasInterruptedTurn?.()).toBe(true));
  const sent = requests.length;
  expect(first.controller.resumeInterrupted?.()).toBe(true);
  await vi.waitFor(() => expect(requests).toHaveLength(sent + 1), 20_000);
  expect(first.loaded).toHaveLength(0);
}, 60_000);
