import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolExecutionContext } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createBrowserToolsForProvider,
  createOmegaPlaywrightBrowserToolsProvider,
  type OmegaBrowserToolsProviderOptions,
} from "./index.js";

const CLOSED = "browserType.launch: Target page, context or browser has been closed";

/** Playwright's real errors: each program stands for a browser that ends while it starts, and prints what a browser prints. */
describe.skipIf(process.platform === "win32")("a browser that does not start", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "omega-launch-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const program = (body: string, mode = 0o755): string => {
    const file = path.join(root, "chrome");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, mode);
    return file;
  };
  const failure = async (
    executablePath: string,
    options: OmegaBrowserToolsProviderOptions = {},
  ): Promise<Error> => {
    const provider = createOmegaPlaywrightBrowserToolsProvider({
      screenshot: false,
      ...options,
      launchOptions: { executablePath, ...options.launchOptions },
    });
    const open = createBrowserToolsForProvider(provider).find(
      ({ name }) => name === "browser_open",
    )!;
    try {
      await open.execute({ url: "http://127.0.0.1:9/" }, {} as ToolExecutionContext);
    } catch (error) {
      return error as Error;
    } finally {
      await provider.close();
    }
    throw new Error("the browser started");
  };
  /** Nothing of the launch log: no command line, process id or temporary folder. */
  const expectNoLog = (message: string): void => {
    expect(message).not.toMatch(/<launch|pid=|--[a-z]+-|user-data-dir|Call log|Browser logs/u);
    expect(message).not.toContain(root);
  };

  it("names the missing library and the command that installs it, in one line", async () => {
    const file = program(
      `echo "$0: error while loading shared libraries: libnspr4.so: cannot open shared object file: No such file or directory" >&2; exit 127`,
    );
    const { message } = await failure(file);
    expect(message).toBe(
      `${CLOSED}. The browser did not start: error while loading shared libraries: libnspr4.so: cannot open shared object file: No such file or directory. ` +
        "It is installed, but system libraries it needs are not. Install them with `npx -y playwright@1.65.1 install-deps chromium` (it needs sudo).",
    );
  });

  it("keeps Playwright's own words for a missing X server and a refused sandbox", async () => {
    const display = await failure(program(`echo 'Missing X server or $DISPLAY' >&2; exit 1`), {
      headless: false,
    });
    expect(display.message).toContain("headed browser without having a XServer running");
    expect(display.message).toContain("xvfb-run");
    expectNoLog(display.message);
    const sandbox = await failure(
      program(`echo '[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox!' >&2; exit 1`),
    );
    expect(sandbox.message).toContain("Chromium sandboxing failed!");
    expect(sandbox.message).toContain("Configure your environment to support sandboxing");
    expectNoLog(sandbox.message);
    const root = await failure(
      program(
        `echo '[1:1:1224/051020.123456:ERROR:zygote_host_impl_linux.cc(90)] Running as root without --no-sandbox is not supported. See https://crbug.com/638180.' >&2; exit 1`,
      ),
    );
    expect(root.message).toMatch(
      /^browserType\.launch: .+ The browser did not start: Running as root without --no-sandbox is not supported\.\nChromium sandboxing failed!/u,
    );
  });

  it("gives what the browser said for any other early end, the fatal line first", async () => {
    const said = async (...lines: string[]): Promise<string> => {
      const { message } = await failure(
        program([...lines.map((line) => `echo '${line}' >&2`), "exit 1"].join("\n")),
      );
      expectNoLog(message);
      return message;
    };
    expect(await said("[1:1:ERROR:disk_cache.cc(12)] write failed: No space left on device")).toBe(
      `${CLOSED}. The browser did not start: write failed: No space left on device.`,
    );
    expect(
      await said(
        "[1:1:ERROR:bus.cc(407)] Failed to connect to the bus",
        "[1:1:FATAL:components/viz/service/display/skia_renderer.cc(12)] GPU out of memory",
        "#0 0x55d0",
      ),
    ).toBe(`${CLOSED}. The browser did not start: GPU out of memory.`);
    expect(await said("/opt/chrome: symbol lookup error: undefined symbol: gbm_bo_map")).toBe(
      `${CLOSED}. The browser did not start: symbol lookup error: undefined symbol: gbm_bo_map.`,
    );
    expect(await said()).toBe(
      `${CLOSED}. The browser ended before it was ready and did not say why.`,
    );
  });

  it("gives a long line whole and without colours, so that a key in it can still be found", async () => {
    const key = `ORCHID${"Kq7".repeat(12)}`;
    const line = `${"word ".repeat(58)}\\033[31m${key.slice(0, 20)}\\033[0m${key.slice(20)} tail`;
    const { message } = await failure(program(`printf '%b\\n' '${line}' >&2; exit 1`));
    expect(message).toBe(`${CLOSED}. The browser did not start: ${"word ".repeat(58)}${key} tail.`);
  });

  it("leaves out what is a secret only together with the text around it", async () => {
    const body = ["Tq5Wn8Yb2Kd6Rf9Pz3Lm7", "Gh4Jx7Cv1Bn5Ms8Qk2Dt6"].map((part) => part.repeat(3));
    const begin = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
    const said = [[begin, ...body], [`/opt/client_secret: ${body[0]}`]];
    for (const lines of said) {
      const { message } = await failure(
        program(`${lines.map((line) => `echo '${line}' >&2`).join("\n")}\nexit 1`),
      );
      expect(message).toBe(
        `${CLOSED}. The browser did not start: what it said is left out, because it holds a secret.`,
      );
    }
  });

  it("keeps a reason that is not in the log: a wrong or unusable executablePath, a time limit", async () => {
    const missing = path.join(root, "no browser", "chrome");
    expect((await failure(missing)).message).toBe(
      `browserType.launch: Failed to launch chromium because executable doesn't exist at ${missing}`,
    );
    const file = program("exit 1", 0o644);
    expect((await failure(file)).message).toBe(
      `browserType.launch: Failed to launch: Error: spawn ${file} EACCES`,
    );
    const late = await failure(program("exec sleep 20"), { launchOptions: { timeout: 500 } });
    expect(late.name).toBe("TimeoutError");
    expect(late.message).toBe("browserType.launch: Timeout 500ms exceeded.");
  });
});
