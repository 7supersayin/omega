import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUpdateWatch } from "../chat/update-watch.js";
import {
  persistUpdateCheckState,
  readUpdateCheckState,
  type UpdateCheckState,
} from "./start-notice.js";
import { maybeShowUpdateNotice } from "./update-command.js";

/** The line "omega 1.14.3 is available" is about the version that runs now, and says each version once. */
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const NPM = {
  kind: "npm-registry",
  packageName: "@future-agi/omega",
  version: "1.14.1",
  prefix: "/opt/n",
} as const;
const FOUND: UpdateCheckState = {
  lastCheck: Date.now(),
  latestVersion: "1.14.2",
  updateAvailable: true,
  installedBy: "npm",
};

function account(found: UpdateCheckState = FOUND) {
  const root = mkdtempSync(path.join(tmpdir(), "omega-named-once-"));
  roots.push(root);
  const env: NodeJS.ProcessEnv = { OMEGA_HOME: root };
  /** What a look for a new version writes. */
  const looked = (state: UpdateCheckState): unknown => persistUpdateCheckState(state, env);
  looked(found);
  /** What a start says, and the version that its open chat does not have to name. */
  const start = (
    running: string,
    interactive = true,
  ): readonly [said: string, named: string | undefined] => {
    let out = "";
    const io = { env, stdout: { write: (text: string) => ((out += text), true) } };
    const named = maybeShowUpdateNotice(io as never, root, env, {
      spawn: () => ({ unref: () => undefined }),
      detectMethod: () => NPM,
      interactive,
      running,
    });
    return [out, named];
  };
  const openChat = (announced?: string) =>
    createUpdateWatch({
      cwd: root,
      env,
      announced,
      running: "1.14.1",
      method: NPM,
      platform: "linux",
      startCheck: () => undefined,
      writable: () => true,
      installed: () => undefined,
    });
  return { env, looked, start, openChat };
}
const LINE = "↑ omega 1.14.2 is available — run `omega update`\n";

describe("the line about an update that ran by itself", () => {
  const MOVED = {
    ...FOUND,
    latestVersion: "1.14.2",
    updateAvailable: false,
    autoUpdatedFrom: "1.14.1",
    autoUpdatedTo: "1.14.2",
  };
  it("is said by the version that came", () => {
    expect(account(MOVED).start("1.14.2")[0]).toContain("omega updated itself 1.14.1 → 1.14.2");
  });
  it("is not said by the version before, to which the command went back", () => {
    expect(account(MOVED).start("1.14.1")[0]).toBe("");
  });
});

describe("the line about a newer version at the start", () => {
  it.each(["1.14.2", "1.14.3", "1.15.0"])("does not offer 1.14.2 to %s", (running) => {
    const { start } = account();
    expect([start(running), start(running)]).toEqual([
      ["", undefined],
      ["", undefined],
    ]);
  });

  it("still offers it to an older one, also when a newer Omega was started in the same home", () => {
    const { start } = account();
    expect(start("1.14.3")).toEqual(["", undefined]);
    expect(start("1.14.1")).toEqual([LINE, "1.14.2"]);
  });

  it("offers it to a build whose version says nothing", () => {
    expect(account().start("a local build")).toEqual([LINE, "1.14.2"]);
  });

  it("names a version once, also after the next look, and then the next version", () => {
    const { looked, start } = account();
    expect(start("1.14.1")[0]).toBe(LINE);
    expect(start("1.14.1")).toEqual(["", "1.14.2"]); // the open chat does not name it either
    looked({ ...FOUND, lastCheck: Date.now() + 1 });
    expect(start("1.14.1")[0]).toBe("");
    looked({ ...FOUND, latestVersion: "1.14.3" });
    expect(start("1.14.1")[0]).toBe(LINE.replace("1.14.2", "1.14.3"));
  });

  it("leaves the line to the person when only a script has got it", () => {
    const { start } = account();
    expect([start("1.14.1", false)[0], start("1.14.1", false)[0]]).toEqual([LINE, LINE]);
    expect(start("1.14.1")[0]).toBe(LINE);
    expect([start("1.14.1")[0], start("1.14.1", false)[0]]).toEqual(["", LINE]);
  });

  it("says once more what npm left out of it", () => {
    const { looked, start } = account();
    start("1.14.1");
    looked({ ...FOUND, missingPackage: "playwright" });
    expect(start("1.14.1")[0]).toContain("but npm left out playwright");
    expect(start("1.14.1")[0]).toBe("");
    looked(FOUND);
    expect(start("1.14.1")[0]).toBe("");
  });

  it("still says that it updated itself, when an old look is all there is", () => {
    const { start } = account({ ...FOUND, autoUpdatedFrom: "1.14.1", autoUpdatedTo: "1.14.2" });
    expect(start("1.14.2")[0]).toContain("omega updated itself 1.14.1 → 1.14.2");
    expect(start("1.14.2")[0]).toBe("");
  });
});

describe("an open chat and the starts after it", () => {
  /** npm could not install it in the background; else the chat says nothing before the version is ready. */
  const NOT_BY_ITSELF = { ...FOUND, failedAt: Date.now() };
  it("name a version once together", () => {
    const { env, start, openChat } = account(NOT_BY_ITSELF);
    const [first, second] = [openChat(), openChat()];
    const line = first.poll();
    // Nobody has read it yet: the chat says it when nothing else is going on.
    expect(readUpdateCheckState(env)?.named).toBeUndefined();
    expect(line?.("chat-7")).toContain("Omega 1.14.2 is available.");
    expect(second.poll()).toBeUndefined();
    expect(start("1.14.1")).toEqual(["", "1.14.2"]);
  });

  it("leave a version to the start that named it", () => {
    const { start, openChat } = account(NOT_BY_ITSELF);
    const [, named] = start("1.14.1");
    expect(openChat(named).poll()).toBeUndefined();
    expect(openChat().poll()).toBeUndefined();
  });
});
