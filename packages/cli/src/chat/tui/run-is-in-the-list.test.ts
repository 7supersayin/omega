/** `/run node server.mjs` is a command that runs beside the chat's words: one row with its name, until it has ended. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { trayEntriesFromProcesses } from "./background-tray.js";
import { createLiveTuiController } from "./live-controller.js";
import type { TuiEventHandlers, TuiMessage } from "./types.js";

async function chat() {
  const dir = mkdtempSync(path.join(tmpdir(), "omega-run-row-"));
  const home = mkdtempSync(path.join(tmpdir(), "omega-home-"));
  vi.stubEnv("OMEGA_HOME", home);
  writeFileSync(path.join(dir, "server.mjs"), "setTimeout(() => console.log('done'), 6_000);");
  const messages: TuiMessage[] = [];
  const nothing = (): void => undefined;
  const handlers = {
    onMessage: (message: TuiMessage) => void messages.push(message),
    onStatus: nothing,
    onStreamDelta: nothing,
    onStreamEnd: nothing,
    onTool: nothing,
    onThinking: nothing,
    onApproval: nothing,
    onModelOptions: nothing,
    onSocietyTree: nothing,
    onExit: nothing,
  } satisfies TuiEventHandlers;
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate: async () => ({ content: "x" }),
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
  // As the window lists them: a step of an answer would be left out here.
  const rows = async () =>
    trayEntriesFromProcesses(await controller.listProcessesAsync!(), Date.now()).filter(
      ({ kind, label, status }) =>
        kind === "shell" && status === "running" && label.includes("server.mjs"),
    );
  const said = (): string => messages.map(({ text }) => text).join("\n");
  return { controller, rows, said };
}

it
  .skipIf(process.platform === "win32")
  .each(["/run node server.mjs", "! node server.mjs", "! PORT=3000 node server.mjs"])(
  "%s has one row, which goes when it ends",
  async (line) => {
    const { controller, rows, said } = await chat();
    if (line.startsWith("!")) controller.runShell!(line.slice(2));
    else void controller.dispatchSlash!(line);
    await vi.waitFor(async () => expect(await rows()).toHaveLength(1), { timeout: 3_500 });
    await new Promise((resolve) => setTimeout(resolve, 1_000)); // its process can be found by now
    expect(await rows()).toHaveLength(1);
    await vi.waitFor(() => expect(said()).toContain("exit 0"), {
      timeout: 15_000,
    });
    await vi.waitFor(async () => expect(await rows()).toHaveLength(0), { timeout: 5_000 });
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "a command started with /run ends on its row",
  async () => {
    const { controller, rows, said } = await chat();
    void controller.dispatchSlash!("/run node server.mjs");
    await vi.waitFor(async () => expect(await rows()).toHaveLength(1), { timeout: 3_500 });
    const [row] = await rows();
    const id = row!.id.replace(/^shell:/u, "");
    expect(row).toMatchObject({ label: "node server.mjs" });
    const begun = Date.now();
    expect(await controller.killProcess!(id)).toEqual({
      ok: true,
      note: "stopping node server.mjs — its output shows how it ended.",
    });
    // On a slow machine the sandbox is still getting ready.
    await vi.waitFor(() => expect(said()).toMatch(/↳ (?:exit|stopped)/u), { timeout: 5_000 });
    expect(Date.now() - begun).toBeLessThan(5_000);
    expect(said()).not.toContain("done");
    expect(await rows()).toHaveLength(0);
    expect((await controller.killProcess!(id)).ok).toBe(false);
  },
  60_000,
);
