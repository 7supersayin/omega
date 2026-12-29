import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({
  client: undefined as (() => unknown) | undefined,
  live: undefined as { sessionId: string; recordId: string } | undefined,
}));
vi.mock("../../telemetry/index.js", async (original) => {
  const real = await original<typeof import("../../telemetry/index.js")>();
  const getTelemetryClient: typeof real.getTelemetryClient = (options) =>
    now.client === undefined
      ? real.getTelemetryClient(options)
      : (now.client() as ReturnType<typeof real.getTelemetryClient>);
  return { ...real, getTelemetryClient };
});
vi.mock("../session-switch.js", async (original) => ({
  ...(await original<typeof import("../session-switch.js")>()),
  currentLiveChatSessionRef: () => now.live,
}));

import { noteChatSaved } from "../session-saves.js";
import { crashWayBack } from "./components/TuiCrashBoundary.js";
import { prepareChatTuiLaunch } from "./entry.js";
import { registerTuiExitEpilogue } from "./exit-epilogue.js";

/** What the terminal is left with, and the exit code, when the chat had to close because its own body could not be drawn. */
const scratch = mkdtempSync(path.join(tmpdir(), "omega-crash-exit-"));
const tty = [process.stdout, process.stdin].map(
  (stream) => [stream, Object.getOwnPropertyDescriptor(stream, "isTTY")] as const,
);
afterEach(() => {
  now.client = undefined;
  now.live = undefined;
  vi.restoreAllMocks();
  for (const [stream, was] of tty) {
    if (was === undefined) Reflect.deleteProperty(stream, "isTTY");
    else Object.defineProperty(stream, "isTTY", was);
  }
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The closing text of a chat with a saved turn, as App.tsx writes it. */
const SAVED = "Saved. To go on with this chat: omega -c\n";
const THIS_CHAT = "To go on with this chat: omega chat --session chat-crash\n";

async function closeAfterCrash(
  args: readonly string[],
  epilogue: string | Error,
  client?: () => unknown,
) {
  const root = mkdtempSync(path.join(scratch, "case-"));
  const workspace = path.join(root, "work");
  mkdirSync(workspace);
  const env = {
    HOME: root,
    OMEGA_HOME: path.join(root, ".omega"),
    CI: "true",
    OMEGA_TELEMETRY: "0",
  };
  for (const stream of [process.stdout, process.stdin])
    Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
  const written: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => written.push(String(chunk)) > 0);
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  now.live = { sessionId: "chat-crash", recordId: "record-crash" };
  if (epilogue !== "") noteChatSaved("record-crash", undefined, 1);
  const launch = await prepareChatTuiLaunch(
    ["--demo", ...args, "--workspace", workspace],
    { env, workspace },
    { skipOsc11Probe: true },
  );
  now.client = client;
  const forget = registerTuiExitEpilogue(launch.appProps.controller, () => {
    if (epilogue instanceof Error) throw epilogue;
    return epilogue;
  });
  const onCard = crashWayBack();
  launch.exitOnCrash("the screen failed", new Error("the screen failed"), false);
  // React takes the broken chat down in the same moment: its clean-up withdraws the closing text and stops the chat.
  forget();
  launch.appProps.controller.stop();
  await vi.waitFor(() => expect(exit).toHaveBeenCalled(), { timeout: 5_000 });
  launch.disposeRejectionHandler();
  return { codes: exit.mock.calls.map(([code]) => code), text: written.join(""), onCard };
}

describe("a chat that closes because it cannot be drawn", () => {
  it("ends with code 1 and once with the command for this very chat", async () => {
    const { codes, text, onCard } = await closeAfterCrash([], SAVED);
    expect(codes).toEqual([1]);
    expect(`${onCard}\n`).toBe(THIS_CHAT);
    expect(text.split(THIS_CHAT)).toHaveLength(2);
    expect(text).not.toContain("omega -c");
  });

  it("full screen: says what happened once the screen, and the card on it, are gone, and then the command", async () => {
    const { codes, text } = await closeAfterCrash(["--fullscreen"], SAVED);
    expect(codes).toEqual([1]);
    expect(text.split("details: Error: the screen failed")).toHaveLength(2);
    expect(text.indexOf(THIS_CHAT)).toBeGreaterThan(
      text.indexOf("details: Error: the screen failed"),
    );
    expect(text).not.toContain("Start omega again.");
  });

  it("full screen, nothing saved: says to start again and names no chat", async () => {
    const { codes, text, onCard } = await closeAfterCrash(["--fullscreen"], "");
    expect(codes).toEqual([1]);
    expect(onCard).toBe("Start omega again.");
    expect(text).toContain("Start omega again.");
    expect(text).not.toMatch(/--session|omega -c|Saved/u);
  });

  it("ends with code 1 and the reason also when the broken chat cannot say its closing text", async () => {
    const { codes, text } = await closeAfterCrash(["--fullscreen"], new Error("no text"));
    expect(codes).toEqual([1]);
    expect(text).toContain("details: Error: the screen failed");
    expect(text).toContain("Start omega again.");
  });

  it.each([
    [
      "cannot be made",
      () => {
        throw new Error("no client");
      },
    ],
    [
      "fails",
      () => ({
        captureCrash: () => {
          throw new Error("no event");
        },
        flushDetached: async () => true,
      }),
    ],
    ["never ends", () => ({ captureCrash: () => {}, flushDetached: () => new Promise(() => {}) })],
  ])("closes the same way when the crash report %s", async (_name, client) => {
    const { codes, text } = await closeAfterCrash([], SAVED, client);
    expect(codes).toEqual([1]);
    expect(text).toContain(THIS_CHAT);
  });
});
