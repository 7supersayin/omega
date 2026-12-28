/** The full screen on a chat that another window works on: it looks on, and brings in what was written. It starts nothing. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanup, render } from "ink-testing-library";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { liveSessionsDir } from "../live-sessions.js";
import { bindLiveChatSession } from "../session-switch.js";
import { ChatApp } from "./App.js";
import { createMockTuiController } from "./mock-controller.js";
import type { TuiEventHandlers } from "./types.js";
import { otherWindowRow } from "./use-other-window.js";

afterEach(cleanup);

const STATUS = {
  model: "stand-in",
  branch: "main",
  statusLabel: "ready",
} as unknown as Parameters<typeof ChatApp>[0]["initialStatus"];
const AT_WORK = "At work in another window · Enter looks on";
const WAITS = "Waiting for your answer in another window · Enter looks on";
const DONE = "The other window has stopped · Enter brings in what it wrote";
const readable = () => new Promise((resolve) => setTimeout(resolve, 1_200));

it("says it above the box, looks on with Enter, starts nothing with /continue, and brings the answer in", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "omega-other-window-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const env = { OMEGA_HOME: home, HOME: home };
  const other = (state: string): void => {
    mkdirSync(liveSessionsDir(env), { recursive: true });
    const entry = {
      protocol: "omega-live-session/v1",
      pid: process.ppid,
      sessionId: "shared",
      workspace: home,
      surface: "fullscreen",
      startedAt: "",
      updatedAt: "",
      state,
      mergesSaves: true,
    };
    const file = path.join(liveSessionsDir(env), `${process.ppid}.json`);
    writeFileSync(file, JSON.stringify(entry), { mode: 0o600 });
  };
  other("working");
  bindLiveChatSession({}, { sessionId: "shared", recordId: "r" });
  let answer = "Step 3 of 8 is done.";
  let handlers: TuiEventHandlers | undefined;
  const base = createMockTuiController({ schedule: () => {} });
  const dispatchSlash = vi.fn(async (_line: string) => undefined);
  const submit = vi.fn();
  const listSessions = vi.fn(async () => []);
  const controller = {
    ...base,
    submit,
    dispatchSlash,
    listSessions,
    resumeInterrupted: vi.fn(() => false),
    loadSessionTranscript: vi.fn(async () => [
      { id: "o1", role: "user" as const, text: "deploy the shop" },
      { id: "o2", role: "assistant" as const, text: answer },
    ]),
    start(h: TuiEventHandlers) {
      handlers = h;
      base.start(h);
    },
  };
  const ui = render(
    <ChatApp
      controller={controller}
      initialStatus={STATUS}
      columns={100}
      rows={40}
      workspaceRoot={home}
      env={env}
      version="1.14.2"
    />,
  );
  const screen = (): string => ui.lastFrame() ?? "";
  handlers!.onMessage({ id: "u-1", role: "user", text: "deploy the shop" });
  await vi.waitFor(() => expect(screen()).toContain(AT_WORK));

  ui.stdin.write("/continue");
  await vi.waitFor(() => expect(screen()).toContain("❯ /continue"));
  ui.stdin.write("\r");
  await vi.waitFor(() =>
    expect(screen().replace(/\s+/gu, " ")).toContain(
      "This chat is at work in another window. It goes on there, and is not started a second time here.",
    ),
  );
  expect(listSessions).not.toHaveBeenCalled();

  await readable();
  ui.stdin.write("\r");
  await vi.waitFor(() => expect(screen()).toContain("Step 3 of 8 is done."));
  answer = "Step 5 of 8 is done.";
  await vi.waitFor(() => expect(screen()).toContain("Step 5 of 8 is done."), { timeout: 5_000 });
  ui.stdin.write("\u001b");
  await vi.waitFor(() => expect(screen()).toContain(AT_WORK));

  other("waiting-approval");
  await vi.waitFor(() => expect(screen()).toContain(WAITS), { timeout: 5_000 });
  ui.stdin.write("/continue");
  await vi.waitFor(() => expect(screen()).toContain("❯ /continue"));
  ui.stdin.write("\r");
  await vi.waitFor(() =>
    expect(screen().replace(/\s+/gu, " ")).toContain(
      "This chat is waiting for your answer in another window. Answer there, then the work goes on.",
    ),
  );
  other("working");
  await vi.waitFor(() => expect(screen()).toContain(AT_WORK), { timeout: 5_000 });

  answer = "The shop is deployed.";
  other("idle");
  await vi.waitFor(() => expect(screen()).toContain(DONE), { timeout: 5_000 });
  await readable();
  ui.stdin.write("\r");
  await vi.waitFor(() => expect(dispatchSlash).toHaveBeenCalledWith("/resume shared"));
  await vi.waitFor(() => expect(screen()).not.toContain(DONE));
  expect(submit).not.toHaveBeenCalled();
}, 30_000);

it("says for how long when the other window says it", () => {
  expect(otherWindowRow({ work: { lasts: "3m" } })).toBe(
    "At work in another window for 3m · Enter looks on",
  );
  expect(otherWindowRow({ work: {} })).toBe(AT_WORK);
  expect(otherWindowRow({ work: { lasts: "3m", waits: true } })).toBe(WAITS);
  expect(otherWindowRow({ work: undefined })).toBe(DONE);
});
