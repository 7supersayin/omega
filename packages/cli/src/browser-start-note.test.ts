import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolExecutionContext } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLocalSurfaceTools } from "./chat/local-surface-tools.js";
import { createWebChatServer, type WebChatServerHandle } from "./web-command.js";

/** The program that stands for the installed Chromium. */
const browser = vi.hoisted(() => ({ file: "" }));
vi.mock("@omega/browser-tools-provider", async (importOriginal) => {
  const real = await importOriginal<typeof import("@omega/browser-tools-provider")>();
  return {
    ...real,
    chromiumExecutableAvailable: () => true,
    createOmegaPlaywrightBrowserToolsProvider: (
      options: Parameters<typeof real.createOmegaPlaywrightBrowserToolsProvider>[0],
    ) =>
      real.createOmegaPlaywrightBrowserToolsProvider({
        ...options,
        launchOptions: { executablePath: browser.file },
      }),
  };
});
/** The tools a server got, so that a test can call one as a turn does. */
const served = vi.hoisted(() => ({ surface: undefined as unknown }));
vi.mock("./chat/local-surface-tools.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./chat/local-surface-tools.js")>();
  return {
    ...real,
    buildLocalSurfaceTools: async (...args: Parameters<typeof real.buildLocalSurfaceTools>) =>
      (served.surface = await real.buildLocalSurfaceTools(...args)),
  };
});

describe.skipIf(process.platform === "win32")("an installed browser that does not start", () => {
  let root: string;
  let handle: WebChatServerHandle;
  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), "omega-browser-note-"));
    browser.file = path.join(root, "chrome");
    says("$0: error while loading shared libraries: libnspr4.so: cannot open shared object file");
    handle = await createWebChatServer({ backend: "echo", workspace: root });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await handle.close();
    rmSync(root, { recursive: true, force: true });
  });
  /** The browser ends while it starts, with this on stderr; `$NAME` is its environment's value. */
  const says = (text: string): void => {
    writeFileSync(browser.file, `#!/bin/sh\nprintf '%b\\n' "${text}" >&2\nexit 127\n`);
    chmodSync(browser.file, 0o755);
  };
  const notes = async (): Promise<string[]> => {
    const answer = await fetch(`${handle.url}/api/tools`, { headers: { cookie: handle.cookie } });
    return ((await answer.json()) as { notes: string[] }).notes;
  };
  const open = async (): Promise<unknown> => {
    const { tools } = served.surface as Awaited<ReturnType<typeof buildLocalSurfaceTools>>;
    return tools
      .find(({ name }) => name === "browser_open")!
      .execute({ url: "http://127.0.0.1:9/" }, {} as ToolExecutionContext);
  };

  it("the Tools tab says so after the first try, in one line and without the launch log", async () => {
    expect(await notes()).toEqual([]);
    await expect(open()).rejects.toThrow("libnspr4.so");
    const [note, ...others] = await notes();
    expect(others).toEqual([]);
    expect(note).toMatch(
      /^browser: unavailable \(Target page, .+: libnspr4\.so: .+ install-deps chromium` \(it needs sudo\)\.\)$/u,
    );
    expect(note).not.toContain(root);
  });

  // "~" stands nowhere else, so a note without it holds no part of the key, not even its first character.
  const KEY = `~^${"Kq7".repeat(14)}`;
  const BEFORE = "Target page, context or browser has been closed. The browser did not start: "
    .length;
  it.each([
    ["in the line", "could not use $SERVICE_API_KEY here"],
    ["at its end", "could not use $SERVICE_API_KEY"],
    ["with colours in it", `could not use \\033[31m${KEY.slice(0, 9)}\\033[0m${KEY.slice(9)} here`],
    ...[1, 2, 7, 20, KEY.length - 1].map((kept) => [
      `cut after ${kept} of its characters`,
      `${"w".repeat(500 - BEFORE - kept - 1)} $SERVICE_API_KEY tail`,
    ]),
  ])("the note holds no part of a key that the browser printed %s", async (_where, text) => {
    vi.stubEnv("SERVICE_API_KEY", KEY);
    says(text);
    await expect(open()).rejects.toThrow("The browser did not start: ");
    const [note] = await notes();
    expect(note).toMatch(
      /^browser: unavailable \(Target page, .+ The browser did not start: [cw]/u,
    );
    expect(note).not.toContain("~");
  });

  it("the note holds no key that is known only by its form", async () => {
    const key = `sk-ant-${"Kq7".repeat(30)}`;
    says(`could not use ${key} here`);
    await expect(open()).rejects.toThrow("The browser did not start: ");
    expect((await notes())[0]).toMatch(/: could not use \[redacted\] here\.\)$/u);
  });
});

describe("watchBrowserStart", () => {
  it("takes the note back once a browser tool succeeds, and says nothing about other failures", async () => {
    const { watchBrowserStart } = await import("./browser-start-note.js");
    let run = (): string => "page";
    const tool = {
      name: "browser_open",
      description: "",
      inputSchema: {},
      risk: "low" as const,
      execute: () => run(),
    };
    const { tools, note } = watchBrowserStart([tool as never]);
    const call = () => tools[0]!.execute({}, {} as ToolExecutionContext);
    run = () => {
      throw new Error("page.goto: Timeout 30000ms exceeded.");
    };
    await expect(call()).rejects.toThrow("page.goto");
    expect(note()).toBeUndefined();
    run = () => {
      throw new Error("browserType.launch: \n╔════╗\n║ No X  ║\n╚════╝");
    };
    await expect(call()).rejects.toThrow("browserType.launch");
    expect(note()).toBe("browser: unavailable (No X)");
    run = () => "page";
    expect(await call()).toBe("page");
    expect(note()).toBeUndefined();
  });
});
