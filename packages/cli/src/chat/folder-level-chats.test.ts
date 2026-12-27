/** The level that a folder sets, in both chats: a "Not now" to the folder ends it before the next step (folder-level.ts). */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCommand } from "../chat-command.js";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import { createLiveTuiController } from "./tui/live-controller.js";
import type { ChatTuiController, TuiEventHandlers } from "./tui/types.js";

let root: string;
let folder: string;
let env: NodeJS.ProcessEnv;
let controller: ChatTuiController | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "omega-folder-level-chats-")));
  folder = path.join(root, "shop");
  mkdirSync(path.join(folder, ".omega"), { recursive: true });
  mkdirSync(path.join(root, "home"));
  writeFileSync(
    path.join(folder, ".omega/chat.config.json"),
    JSON.stringify({ permissionMode: "full-access" }),
  );
  env = { ...process.env, CI: "", HOME: root, OMEGA_HOME: path.join(root, "home") };
  answer("trusted");
});
afterEach(async () => {
  await controller?.shutdown?.();
  controller = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** As another window or a command gives it. */
const answer = (decision: "trusted" | "reduced"): void =>
  void recordDirectoryTrustDecision({ workspaceRoot: folder, decision, sessionId: "other", env });
const isThere = (file: string): boolean => existsSync(path.join(folder, file));
const ENDED = "This folder had set that Omega rarely asks.";
const longerThanALook = (): Promise<void> => new Promise((done) => setTimeout(done, 2_400));

/** Writes the file that the last message names, and calls `after` when it was told how that went. */
class Writer implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  constructor(private readonly after: (file: string) => void = () => undefined) {}
  async generate({ messages, tools }: ModelRequest): Promise<ModelResponse> {
    const asked = messages
      .filter(({ role }) => role === "user")
      .map(({ content }) => String(content));
    const file = [...asked.join("\n").matchAll(/write (\w+\.txt)/gu)].at(-1)?.[1];
    if (file === undefined || !(tools ?? []).some(({ name }) => name === "file_write"))
      return { content: "ok" };
    if (messages.some(({ role, toolCallId }) => role === "tool" && toolCallId === file)) {
      this.after(file);
      return { content: "done" };
    }
    const call = { id: file, name: "file_write", arguments: { path: file, content: "x" } };
    return { content: "", toolCalls: [call] };
  }
}

let screen = "";
const shown = (): string => screen.replace(/\s+/gu, " ");
async function lineChat(
  lines: readonly string[],
  given: { readonly args?: string[]; readonly after?: () => void } = {},
): Promise<string> {
  screen = "";
  await chatCommand(["--model", "fixture", "--plain", "--no-society-auto", ...(given.args ?? [])], {
    stdout: { write: (text: string) => ((screen += text), true) },
    isTty: true,
    stdinIsTty: true,
    provider: new Writer(given.after),
    memory: new InMemoryMemoryStore(),
    workspace: folder,
    env,
    stdin: (async function* () {
      for (const line of [...lines, "/exit"]) yield `${line}\n`;
    })(),
  });
  return shown();
}

describe("the line chat", () => {
  it("asks before the next step when another window took the trust back, and says so", async () => {
    const screen = await lineChat(["write one.txt", "write two.txt", "n"], {
      after: () => answer("reduced"),
    });
    expect([isThere("one.txt"), isThere("two.txt")]).toEqual([true, false]);
    expect(screen.split(ENDED)).toHaveLength(2);
    expect(screen).toContain("Omega now asks first. /mode changes it.");
  }, 90_000);

  it("asks after `/trust` and d, and nothing says that the level is the person's own", async () => {
    const screen = await lineChat(["write one.txt", "/trust", "d", "write two.txt", "n"]);
    expect([isThere("one.txt"), isThere("two.txt")]).toEqual([true, false]);
    expect(screen).toContain("Not trusted from now on.");
    expect(screen).toContain(ENDED);
    expect(screen).not.toContain("The level is your own");
  }, 90_000);

  it("keeps the same level when the person typed it", async () => {
    await lineChat(["/mode full-access", "/trust", "d", "write two.txt"]);
    expect(isThere("two.txt")).toBe(true);
  }, 90_000);

  it("keeps the level that the person started with, and says that it stays", async () => {
    const screen = await lineChat(["/trust", "d", "write two.txt"], {
      args: ["--full-access"],
    });
    expect(isThere("two.txt")).toBe(true);
    expect(screen).toContain("The level is your own and stays: Omega rarely asks.");
    expect(screen).not.toContain(ENDED);
  }, 90_000);

  it("says nothing any more when it has ended", async () => {
    await lineChat(["hello"]);
    answer("reduced");
    await longerThanALook();
    expect(shown()).toContain("hello");
    expect(shown()).not.toContain(ENDED);
  }, 90_000);
});

describe("the full-screen chat", () => {
  const start = async (
    args: readonly string[] = [],
    whileItStarts?: (chat: ChatTuiController) => void,
  ) => {
    const messages: string[] = [];
    const levels: (string | undefined)[] = [];
    const nothing = (): void => undefined;
    const handlers: TuiEventHandlers = {
      onMessage: ({ text }) => messages.push(text),
      onStatus: ({ mode }) => void (mode !== undefined && levels.push(mode)),
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onApproval: nothing,
      onModelOptions: nothing,
      onExit: nothing,
    };
    controller = createLiveTuiController({
      io: { provider: new Writer(), memory: new InMemoryMemoryStore(), workspace: folder, env },
      args: ["--model", "fixture", "--no-society-auto", ...args],
      workspaceRoot: folder,
    });
    const isUp = controller.start(handlers);
    whileItStarts?.(controller);
    await isUp;
    return { chat: controller, messages, levels };
  };

  it("shows the level that holds in an open window in which nobody does anything", async () => {
    const { chat, messages, levels } = await start();
    expect(chat.permissionMode?.()).toBe("full-access");
    answer("reduced");
    await vi.waitFor(() => expect(levels.at(-1)).toBe("default"), { timeout: 10_000 });
    expect(messages.filter((text) => text.startsWith(ENDED))).toHaveLength(1);
    expect(chat.permissionMode?.()).toBe("default");
  }, 90_000);

  it("asks before the next step, however soon it comes", async () => {
    const { chat } = await start();
    answer("reduced");
    expect(chat.permissionMode?.()).toBe("default");
  }, 90_000);

  it("asks again after a task with full access, also when the answer came during it", async () => {
    writeFileSync(
      path.join(folder, ".omega/chat.config.json"),
      JSON.stringify({ permissionMode: "auto-edit" }),
    );
    answer("trusted");
    for (const isDuring of [false, true]) {
      const { chat, messages, levels } = await start();
      expect(chat.setTaskPermissionMode?.("full-access")).toEqual({ ok: true });
      if (isDuring) answer("reduced");
      expect(chat.permissionMode?.()).toBe("full-access");
      chat.submit("hello");
      const done = isDuring ? "Omega now asks first." : "Omega now edits without asking.";
      await vi.waitFor(() => expect(messages).toContain(`The task is done. ${done}`), {
        timeout: 20_000,
      });
      if (!isDuring) answer("reduced");
      expect(chat.permissionMode?.()).toBe("default");
      await vi.waitFor(() => expect(levels.at(-1)).toBe("default"), { timeout: 10_000 });
      await chat.shutdown?.();
      answer("trusted");
    }
  }, 120_000);

  it("is not the person's because they typed a command about something else while the chat started", async () => {
    const { chat, messages } = await start([], (starting) =>
      starting.setBrowserAutonomy?.("approve"),
    );
    expect(chat.browserAutonomy?.()).toBe("approve");
    expect(chat.permissionMode?.()).toBe("full-access");
    answer("reduced");
    expect(chat.permissionMode?.()).toBe("default");
    expect(messages.join("\n")).not.toContain("undefined");
  }, 90_000);

  it("is the folder's each time a profile of the folder is chosen, also while the chat starts", async () => {
    writeFileSync(
      path.join(folder, ".omega/permission-profiles.json"),
      JSON.stringify({ ours: { mode: "full-access" } }),
    );
    writeFileSync(path.join(folder, ".omega/chat.config.json"), "{}"); // no other level of the folder's
    answer("trusted");
    const use = (chat: ChatTuiController) => chat.dispatchSlash?.("/permission-profile use ours");
    for (const when of ["while it starts", "later", "twice"]) {
      const { chat } = await start([], when === "while it starts" ? use : undefined);
      if (when !== "while it starts") await use(chat);
      if (when === "twice") await use(chat);
      await vi.waitFor(() => expect(chat.permissionMode?.()).toBe("full-access"), {
        timeout: 10_000,
      });
      answer("reduced");
      expect([when, chat.permissionMode?.()]).toEqual([when, "default"]);
      await chat.shutdown?.();
      answer("trusted");
    }
  }, 120_000);

  it("is the person's when they typed the same level", async () => {
    for (const isAtStart of [true, false]) {
      const type = (chat: ChatTuiController): void => chat.setPermissionMode?.("full-access");
      const { chat } = await start([], isAtStart ? type : undefined);
      if (!isAtStart) type(chat);
      answer("reduced");
      expect(chat.permissionMode?.()).toBe("full-access");
      await chat.shutdown?.();
      answer("trusted");
    }
  }, 120_000);

  it("keeps the level that the person started with", async () => {
    const { chat, messages } = await start(["--full-access"]);
    answer("reduced");
    await longerThanALook();
    expect(chat.permissionMode?.()).toBe("full-access");
    expect(messages.join("\n")).not.toContain(ENDED);
  }, 90_000);

  it("says nothing any more when it has ended", async () => {
    const { chat, messages } = await start();
    await chat.shutdown?.();
    answer("reduced");
    await longerThanALook();
    expect(messages.join("\n")).not.toContain(ENDED);
  }, 90_000);
});
