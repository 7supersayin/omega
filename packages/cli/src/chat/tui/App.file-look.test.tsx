/** Down, "Files of this chat", Enter: the file itself, and the same line of it after Omega has asked something. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Box } from "ink";
import { cleanup, render } from "ink-testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ChatApp } from "./App.js";
import { lookForFilesIn } from "./answer-files.js";
import { createMockTuiController } from "./mock-controller.js";
import type { ChatTuiController, TuiEventHandlers, TuiStatus } from "./types.js";

vi.mock("../reusable-login.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reusable-login.js")>()),
  detectReusableLogins: () => [],
  detectReusableLoginEntries: () => [],
}));

const DOWN = "\u001b[B";
const ESC = "\u001b";
const ENTER = "\r";
const STATUS = {
  model: "stub-model",
  workspacePath: "/work/shop",
  branch: "main",
  mode: "default",
  sandbox: true,
  turn: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  costPriced: false,
  bgTasks: 0,
  busy: false,
  statusLabel: "ready",
} satisfies TuiStatus;

let shop: string | undefined;
afterEach(() => {
  cleanup();
  lookForFilesIn(undefined);
  if (shop !== undefined) rmSync(shop, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32").each([false, true])(
  "looks into a file, and stands on the same line after a question (box at the bottom: %s)",
  async (fullscreen) => {
    shop = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-file-look-")));
    const lines = Array.from({ length: 200 }, (_, at) => `line ${at + 1}\n`).join("");
    writeFileSync(path.join(shop, "notes.txt"), lines);
    mkdirSync(path.join(shop, "secrets"));
    writeFileSync(path.join(shop, "secrets", "key.txt"), "nobody may see this\n");
    let handlers: TuiEventHandlers | undefined;
    const sent: string[] = [];
    const controller: ChatTuiController = {
      ...createMockTuiController({ schedule: () => {} }),
      start: (given) => {
        handlers = given;
        given.onStatus({ statusLabel: "ready", busy: false });
      },
      submit: (text) => void sent.push(text),
    };
    const view = render(
      <Box width={100}>
        <ChatApp
          controller={controller}
          initialStatus={STATUS}
          columns={100}
          rows={40}
          fullscreen={fullscreen}
          env={{ HOME: shop, OMEGA_HOME: path.join(shop, ".omega"), SSH_TTY: "/dev/pts/1" }}
          workspaceRoot={shop}
        />
      </Box>,
    );
    const screen = (): string => stripVTControlCharacters(view.lastFrame() ?? "");
    const press = async (...keys: string[]): Promise<void> => {
      for (const key of keys) {
        view.stdin.write(key);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    };
    const enter = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 320));
      await press(ENTER);
    };
    await vi.waitFor(() => expect(handlers).toBeDefined());
    handlers!.onMessage({ id: "u-1", role: "user", text: "write it down" });
    handlers!.onMessage({
      id: "a-1",
      role: "assistant",
      text: "It is in notes.txt and secrets/key.txt.",
    });
    await vi.waitFor(() => expect(screen()).toContain("It is in notes.txt"));
    await press(DOWN);
    await vi.waitFor(() => expect(screen()).toContain("Files of this chat"));
    while (!/❯ Files of this chat/u.test(screen())) await press(DOWN);
    await press(ENTER);
    await vi.waitFor(() => expect(screen()).toContain("❯ notes.txt"));

    // A protected file has its card as before, and nothing of what stands in it.
    await press(DOWN, ENTER);
    await vi.waitFor(() => expect(screen()).toContain("❯ Copy the path"));
    expect(screen()).not.toContain("nobody may see this");
    await press(ESC);
    await vi.waitFor(() => expect(screen()).toContain("❯ secrets/key.txt"));

    await press("\u001b[A", ENTER);
    await vi.waitFor(() => expect(screen()).toMatch(/notes\.txt {3}200 lines · 1\.7 kB/u));
    await press("\u001b[6~", "\u001b[6~", DOWN);
    const top = (): string | undefined =>
      /^ +(\d+) {2}line \1$/mu.exec(screen().replace(/ +$/gmu, ""))?.[1];
    const before = top();
    expect(Number(before)).toBeGreaterThan(50);

    // What Omega does meanwhile stands in the last row of the page, and moves no line of it.
    const page = screen();
    const last = "Up and Down read · Type to search · Enter: more · Esc back";
    const works = (): string => new RegExp(`${last}(.*)`, "u").exec(screen())?.[1]?.trim() ?? "-";
    expect(works()).toBe("");
    handlers!.onStatus({ busy: true, statusLabel: "thinking" });
    handlers!.onTool({ id: "t-1", name: "shell", detail: "npm test", state: "running" });
    await vi.waitFor(() => expect(works()).toMatch(/^Running npm test · \d+s$/u), 6_000);
    handlers!.onTool({
      id: "t-1",
      name: "shell",
      detail: "npm test",
      state: "ok",
      output: "fine\n",
    });
    handlers!.onStatus({ busy: false, statusLabel: "ready" });
    await vi.waitFor(() => expect(works()).toBe("Omega is done"), 5_000);
    handlers!.onStatus({ busy: true, statusLabel: "thinking" });
    await vi.waitFor(() => expect(works()).toMatch(/^(?:Thinking|Asking|Waiting for|Omega works)/u), 5_000);
    handlers!.onStatus({ busy: false, statusLabel: "failed" });
    await vi.waitFor(() => expect(works()).toMatch(/^Omega stopped/u), 5_000);
    if (fullscreen)
      expect(screen().split("\n").slice(0, 37)).toEqual(page.split("\n").slice(0, 37));
    expect(top()).toBe(before);

    // Omega asks something: its question is all there is, with the mark where it always is.
    handlers!.onApproval({ id: "p1", command: "npm install", risk: "high", factor: "network" });
    await vi.waitFor(() => expect(screen()).toContain("npm install"));
    expect(top()).toBeUndefined();
    handlers!.onApprovalResolved?.("p1");
    await vi.waitFor(() => expect(top()).toBe(before));

    // The first thing over SSH is the path; a question about the lines goes into the message box, and nothing was sent.
    await enter();
    await vi.waitFor(() => expect(screen()).toContain("❯ Copy the path"));
    await press(DOWN);
    await enter();
    await vi.waitFor(() => expect(screen()).toMatch(/@notes\.txt:\d+-\d+/u));
    expect(sent).toEqual([]);

    // With words in the box the page gives a row to them, and the rows at the bottom stay whole.
    await press(DOWN);
    while (!/❯ Files of this chat/u.test(screen())) await press(DOWN);
    await press(ENTER);
    await vi.waitFor(() => expect(screen()).toContain("❯ notes.txt"));
    await press(ENTER);
    await vi.waitFor(() => expect(screen()).toMatch(/back in the box after this[^]*stub-model/u));
    expect(screen()).toMatch(/notes\.txt {3}200 lines/u);
    if (fullscreen) expect(screen().split("\n")).toHaveLength(40);
  },
  60_000,
);
