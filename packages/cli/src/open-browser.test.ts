import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(() => ({
    on: vi.fn(),
    unref: vi.fn(),
  })),
}));

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import { defaultOpenBrowser, isSafeBrowserUrl } from "./open-browser.js";

describe("open-browser scheme validation", () => {
  afterEach(() => {
    spawnMock.mockClear();
    vi.unstubAllEnvs();
  });

  it("allows only http: and https: URLs without control characters", () => {
    expect(isSafeBrowserUrl("https://auth.example.com/oauth/authorize?state=abc")).toBe(true);
    expect(isSafeBrowserUrl("http://127.0.0.1:1455/callback")).toBe(true);
    expect(isSafeBrowserUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeBrowserUrl("smb://attacker.example/share")).toBe(false);
    expect(isSafeBrowserUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeBrowserUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeBrowserUrl("https://auth.example.com/a\nb")).toBe(false);
    expect(isSafeBrowserUrl("not-a-url")).toBe(false);
  });

  it("refuses to invoke the OS browser opener for non-http(s) URLs", () => {
    defaultOpenBrowser("file:///etc/passwd");
    defaultOpenBrowser("smb://attacker.example/share");
    defaultOpenBrowser("javascript:alert(1)");
    expect(spawnMock).not.toHaveBeenCalled();

    defaultOpenBrowser("https://auth.example.com/authorize");
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("normalizes URLs and passes them directly to each platform opener", () => {
    // No folder of the project is on this PATH, so the system finds the opener by its name.
    vi.stubEnv("PATH", "/usr/bin:/bin");
    const rawUrl = 'https://auth.example.com/oauth/authorize?client_id=abc&scope=read write&quote="x"&state=a|b^c';
    const expectedUrl = new URL(rawUrl).href;
    expect(expectedUrl).toContain("%20");
    expect(expectedUrl).toContain("%22");
    const expectedOpts = {
      stdio: "ignore",
      detached: true,
      shell: false,
    };

    defaultOpenBrowser(rawUrl, "win32", {});
    expect(spawnMock).toHaveBeenLastCalledWith(
      "C:\\Windows\\System32\\rundll32.exe",
      ["url.dll,FileProtocolHandler", expectedUrl],
      expectedOpts,
    );
    expect(spawnMock.mock.lastCall?.at(2)).not.toHaveProperty("windowsHide", true);

    defaultOpenBrowser(rawUrl, "win32", { SystemRoot: "D:\\Win\\" });
    expect(spawnMock).toHaveBeenLastCalledWith(
      "D:\\Win\\System32\\rundll32.exe",
      ["url.dll,FileProtocolHandler", expectedUrl],
      expectedOpts,
    );

    defaultOpenBrowser(rawUrl, "darwin", {});
    expect(spawnMock).toHaveBeenLastCalledWith("open", [expectedUrl], expectedOpts);

    defaultOpenBrowser(rawUrl, "linux", {});
    expect(spawnMock).toHaveBeenLastCalledWith("xdg-open", [expectedUrl], expectedOpts);

    expect(spawnMock).toHaveBeenCalledTimes(4);
  });

  it.skipIf(process.platform === "win32").each([
    ["darwin", "open"],
    ["linux", "xdg-open"],
  ] as const)("on %s takes the opener outside the project where PATH names a folder of the project", (platform, name) => {
    const folder = mkdtempSync(path.join(tmpdir(), "omega-opener-"));
    try {
      const opener = path.join(folder, name);
      writeFileSync(opener, "", { mode: 0o755 });
      // As `npx` and `npm run` set it: the programs of the project's packages first.
      vi.stubEnv("PATH", `${path.resolve("node_modules", ".bin")}:${folder}`);
      defaultOpenBrowser("https://auth.example.com/", platform, {});
      expect(spawnMock).toHaveBeenLastCalledWith(
        opener,
        ["https://auth.example.com/"],
        {
          argv0: name,
          stdio: "ignore",
          detached: true,
          shell: false,
          env: expect.objectContaining({ PATH: folder }),
        },
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
