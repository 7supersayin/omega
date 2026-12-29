/** `! npm run dev`: the chat goes on beside it, and what it prints stays with the chat that it was started in. The real sandbox. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelStreamEvent,
} from "@omega/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import { createQuickShellCancelRegistry, formatQuickShellLetGo } from "./quick-shell-cancel.js";
import type { TuiEventHandlers, TuiMessage, TuiStatus } from "./types.js";

const SERVER = `console.log("starting");
console.log("Local: http://localhost:5173/");
console.log("the quokka works");
process.on("SIGTERM", () => process.exit(0));
setInterval(() => undefined, 1_000);`;

async function chat() {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-own-line-"));
  const home = mkdtempSync(path.join(tmpdir(), "omega-home-"));
  vi.stubEnv("OMEGA_HOME", home);
  writeFileSync(path.join(dir, "server.mjs"), SERVER);
  const asked: string[] = [];
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: async () => ({ content: "x" }),
    async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
      asked.push(JSON.stringify(request.messages));
      yield { kind: "model.stream.completed", response: { content: "An answer." } };
    },
  };
  const messages: TuiMessage[] = [];
  const status: Partial<TuiStatus>[] = [];
  const nothing = (): void => undefined;
  const handlers: TuiEventHandlers = {
    onMessage: (message) => void messages.push(message),
    onStatus: (next) => void status.push(next),
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onApproval: nothing,
    onModelOptions: nothing,
    onSocietyTree: nothing,
    onExit: nothing,
  };
  const controller = createLiveTuiController({
    io: { provider, memory: new InMemoryMemoryStore(), workspace: dir },
    args: ["--model", "fixture"],
    workspaceRoot: dir,
  });
  onTestFinished(async () => {
    await controller.stop();
    vi.unstubAllEnvs();
    for (const folder of [dir, home])
      rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  await controller.start(handlers);
  const text = (): string => messages.map((message) => message.text).join("\n");
  const row = async () =>
    (await controller.listProcessesAsync!()).find(({ id }) => id.startsWith("qs-"));
  controller.runShell!("node server.mjs");
  await vi.waitFor(async () => expect((await row())?.output).toContain("localhost"), {
    timeout: 20_000,
  });
  // When it began and when it had something to say, the window is told to read its rows anew.
  expect(status.filter(({ rowsChanged }) => rowsChanged !== undefined).length).toBeGreaterThan(1);
  return { controller, asked, status, text, row };
}
const isFree = (status: readonly Partial<TuiStatus>[]): boolean =>
  status.filter(({ busy }) => busy !== undefined).at(-1)?.busy === false;

describe.skipIf(process.platform === "win32")("a line that stays", () => {
  it("shows its address, lets the chat go on, is out of reach of Esc, and stops on its row", async () => {
    const { controller, status, text, row } = await chat();
    const own = (await row())!;
    expect(own).toMatchObject({ output: "Local: http://localhost:5173/", holdsChat: true });
    expect(isFree(status)).toBe(false);
    controller.letGoProcess!(own.id);
    expect(isFree(status)).toBe(true);
    expect(text()).toContain("`node server.mjs` runs on beside the chat.");
    expect(text()).toContain("the quokka works");
    controller.interrupt();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const after = (await row())!;
    expect(after.status).toBe("running");
    expect(after.holdsChat).toBeUndefined(); // not offered a second time
    await controller.killProcess!(own.id);
    await vi.waitFor(async () => expect(await row()).toBeUndefined(), { timeout: 10_000 });
    await vi.waitFor(() => expect(text()).toContain("↳ exit"), { timeout: 10_000 });
  }, 60_000);

  it("prints nothing into another chat, and nothing of it goes to the model there", async () => {
    const { controller, asked, text, row } = await chat();
    const own = (await row())!;
    controller.letGoProcess!(own.id);
    void controller.dispatchSlash!("/new");
    await vi.waitFor(() => expect(text()).toMatch(/new chat/iu), { timeout: 10_000 });
    const before = text().length;
    await controller.killProcess!(own.id);
    const later = (): string => text().slice(before);
    await vi.waitFor(() => expect(later()).toContain("It was started before this chat"), {
      timeout: 10_000,
    });
    expect(later()).not.toContain("quokka");
    controller.submit("what did it print?");
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(asked.join("\n")).not.toContain("quokka");
  }, 60_000);
});

it("only a line that has started can be let go, and only once; Esc ends the others", () => {
  const registry = createQuickShellCancelRegistry();
  const first = registry.begin("npm run dev");
  expect(registry.letGo(first.id)).toBeUndefined(); // a question can still stand
  registry.started(first);
  expect(registry.prints(first, "ready at http://loc")).toBe(true);
  expect(registry.liveRuns()[0]!.printed).toBe("ready at http://loc");
  expect(registry.prints(first, "alhost:3000\nwatching\n")).toBe(true); // a whole address now
  expect(registry.prints(first, "again\n")).toBe(false);
  expect(registry.liveRuns()[0]).toMatchObject({
    printed: "ready at http://localhost:3000",
    holdsChat: true,
  });
  expect(registry.letGo(first.id)?.command).toBe("npm run dev");
  expect(registry.letGo(first.id)).toBeUndefined();
  const second = registry.begin("npm test");
  expect(registry.liveCommands()).toEqual(["npm test"]);
  expect(registry.cancelAll().commands).toEqual(["npm test"]);
  expect([first.signal.aborted, second.signal.aborted]).toEqual([false, true]);
  expect([registry.owns(first), registry.owns(second)]).toEqual([true, false]);
  registry.end(first);
  expect(registry.owns(first)).toBe(true); // it still says how it ended
});

it("says what it printed so far, the newest twelve lines", () => {
  const printed = Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n");
  const said = formatQuickShellLetGo("npm run dev", printed);
  expect(said).toContain("line 29");
  expect(said).not.toContain("line 17\n");
  expect(said).toContain(
    'It ends when Omega closes, also with /restart and /cd, or with "Stop it" under Down.',
  );
});
