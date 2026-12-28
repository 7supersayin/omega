/** A long output of the person's own line is kept beside the chat, but no copy is made of a file that holds passwords. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { createLiveTuiController } from "./live-controller.js";
import type { TuiEventHandlers, TuiMessage } from "./types.js";

const LINES = 6_000;
const PASSWORDS = Array.from({ length: LINES }, (_, n) => `host${n}:5432:shop:anna:tulip${n}`);

const filesBelow = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) =>
        path.basename(name).startsWith("own-"),
      )
    : [];

it.skipIf(process.platform === "win32").each([
  ["! cat log.txt", 1, "opens all"],
  ["! cat .pgpass", 0, "more lines, not kept"],
  ["! cat log.txt .netrc", 0, "more lines, not kept"],
  ["! cat config/secrets.txt", 0, "Omega does not see this"],
  ["! cat many.txt", 0, "Omega does not see this"], // the name of the file stands in the middle
  ["! cat log.txt", 1, "Omega sees this output"],
  ["/run cat .pgpass", 0, "more lines, not kept"],
  ["/run cat log.txt", 1, "all of it is in "],
])(
  "%s leaves %d file",
  async (line, files, says) => {
    const dir = mkdtempSync(path.join(tmpdir(), "omega-own-output-"));
    for (const name of ["log.txt", ".pgpass", ".netrc"])
      writeFileSync(path.join(dir, name), `${PASSWORDS.join("\n")}\n`, { mode: 0o600 });
    mkdirSync(path.join(dir, "config"));
    writeFileSync(path.join(dir, "config", "secrets.txt"), `${PASSWORDS.join("\n")}\n`);
    const before = Array.from({ length: LINES }, (_, n) => `line ${n} of a page`);
    writeFileSync(
      path.join(dir, "many.txt"),
      `${[...before, "", "==> config/secrets.txt <==", ...PASSWORDS].join("\n")}\n`,
    );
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
      rmSync(dir, { recursive: true, force: true });
    });
    await controller.start(handlers);
    if (line.startsWith("!")) controller.runShell!(line.slice(2));
    else void controller.dispatchSlash!(line);
    const said = (): string => messages.map(({ text }) => text).join("\n");
    await vi.waitFor(() => expect(said()).toContain("exit 0"), { timeout: 20_000 });
    expect(said()).toContain(says);
    expect(said()).toContain(PASSWORDS.at(-1)!); // the person sees it, as before
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(filesBelow(path.join(dir, ".omega"))).toHaveLength(files);
  },
  60_000,
);
