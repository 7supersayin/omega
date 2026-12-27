import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "./directory-trust.js";
import {
  endFolderLevelWithTrust,
  levelIsOfPerson,
  levelIsOfProfile,
  ownLevelStays,
  rememberLevelOwner,
} from "./folder-level.js";
import { setManagedSettingsSystemPathForTests } from "./managed-settings.js";
import {
  type ChatOperatorState,
  type ChatPermissionMode,
  createDefaultChatOperatorState,
} from "./operator-state.js";

let root: string;
let env: NodeJS.ProcessEnv;
let folder: string;
let said: string[];
const stops: (() => void)[] = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "omega-folder-level-")));
  folder = path.join(root, "shop");
  mkdirSync(path.join(folder, ".omega"), { recursive: true });
  mkdirSync(path.join(root, "home"));
  env = { HOME: root, OMEGA_HOME: path.join(root, "home") };
  said = [];
  setManagedSettingsSystemPathForTests(path.join(root, "managed.json"));
  answer("trusted");
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  setManagedSettingsSystemPathForTests(undefined);
  rmSync(root, { recursive: true, force: true });
});

/** As the person answers it in another window: this chat holds nothing of it. */
const answer = (decision: "trusted" | "reduced"): void =>
  void recordDirectoryTrustDecision({ workspaceRoot: folder, decision, sessionId: "other", env });
const write = (file: string, value: unknown): void =>
  writeFileSync(path.join(root, file), JSON.stringify(value));
const folderSets = (permissionMode: ChatPermissionMode): void =>
  write("shop/.omega/chat.config.json", { permissionMode });

function start(level: ChatPermissionMode, ...args: string[]): ChatOperatorState {
  const state = createDefaultChatOperatorState();
  state.permissionMode = level;
  const at = args.indexOf("--permission-profile");
  if (at >= 0) state.permissionProfile = args[at + 1];
  const here = said;
  stops.push(
    endFolderLevelWithTrust(state, {
      workspaceRoot: folder,
      env,
      args,
      onEnd: (line) => here.push(`${state.permissionMode}: ${line}`),
    }),
  );
  return state;
}
const soon = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("the level that a folder sets for its chat", () => {
  it.each(["full-access", "auto-edit"] as const)(
    "%s ends with a no to the folder that another window gave, and one line names the new level",
    async (level) => {
      folderSets(level);
      const state = start(level);
      expect(state.permissionMode).toBe(level);
      answer("reduced");
      expect(state.permissionMode).toBe("default");
      expect({ ...state }.permissionMode).toBe("default");
      await soon();
      expect(said).toEqual([
        `default: This folder had set that Omega ${level === "full-access" ? "rarely asks" : "edits without asking"}. You do not trust it any more, so that is over: Omega now asks first. /mode changes it.`,
      ]);
      answer("trusted");
      expect(state.permissionMode).toBe("default"); // a yes later starts with the next chat
    },
  );

  it("ends while nobody reads it, so that an open window shows the true one", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setImmediate"] });
    folderSets("full-access");
    start("full-access");
    vi.advanceTimersByTime(10_000);
    expect(said).toEqual([]);
    answer("reduced");
    vi.advanceTimersByTime(2_001);
    expect(said).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect(said).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not looked at any more when the chat has ended", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setImmediate"] });
    folderSets("full-access");
    start("full-access");
    expect(vi.getTimerCount()).toBe(1);
    stops.pop()!();
    answer("reduced");
    vi.advanceTimersByTime(10_000);
    expect(said).toEqual([]);
  });

  it("goes back to what the person set for all chats, and says nothing where that is the same", async () => {
    folderSets("full-access");
    write("home/config.json", { permissionMode: "auto-edit" });
    const looser = start("full-access");
    folderSets("auto-edit");
    const same = start("auto-edit");
    answer("reduced");
    expect([looser.permissionMode, same.permissionMode]).toEqual(["auto-edit", "auto-edit"]);
    await soon();
    expect(said).toEqual([expect.stringContaining("Omega now edits without asking.")]);
  });

  it("goes back to the company's level, and never to one that the company forbids", () => {
    folderSets("full-access");
    const levelAfterNo = (modes: object, own: object = {}): ChatPermissionMode => {
      answer("trusted");
      write("managed.json", { modes });
      write("home/config.json", own);
      const state = start("full-access");
      answer("reduced");
      return state.permissionMode;
    };
    const own = { permissionMode: "auto-edit" };
    expect([
      levelAfterNo({ defaultMode: "auto-edit" }),
      levelAfterNo({ disableAutoEditMode: true }, own),
      levelAfterNo({ allowedModes: ["full-access", "plan"] }, own),
    ]).toEqual(["auto-edit", "default", "plan"]);
  });

  it.each([["--mode", "full-access"], ["--mode=full-access"], ["--yolo"], ["--full-access"]])(
    "stays when the person named it at the start: %s %s",
    async (...args) => {
      folderSets("full-access");
      const state = start("full-access", ...args.filter((arg) => arg !== undefined));
      answer("reduced");
      expect(state.permissionMode).toBe("full-access");
      await soon();
      expect(said).toEqual([]);
    },
  );

  it("stays when the person set it in the chat, or for all chats, or when the folder sets none", () => {
    folderSets("full-access");
    const chosen = start("full-access");
    levelIsOfPerson(chosen);
    write("home/config.json", { permissionMode: "full-access" });
    const everywhere = start("full-access");
    folderSets("default");
    write("home/config.json", {});
    const elsewhere = start("full-access");
    answer("reduced");
    expect([chosen, everywhere, elsewhere].map((state) => state.permissionMode)).toEqual([
      "full-access",
      "full-access",
      "full-access",
    ]);
  });

  it("another level is the person's, however it was set", () => {
    folderSets("full-access");
    const state = start("full-access");
    state.permissionMode = "auto-edit";
    answer("reduced");
    expect(state.permissionMode).toBe("auto-edit");
  });

  it("stays the folder's when a command about something else sets the same one again", () => {
    folderSets("full-access");
    const state = start("full-access");
    state.permissionMode = "full-access";
    answer("reduced");
    expect(state.permissionMode).toBe("default");
  });

  it("a level for one task gives the folder's back to the folder, and the person's to the person", async () => {
    folderSets("auto-edit");
    const task = (state: ChatOperatorState, during: () => void = () => undefined): void => {
      const giveBack = rememberLevelOwner(state);
      const before = state.permissionMode;
      state.permissionMode = "full-access";
      levelIsOfPerson(state);
      during();
      expect(state.permissionMode).toBe("full-access");
      state.permissionMode = before;
      giveBack();
    };
    const after = start("auto-edit");
    const meanwhile = start("auto-edit");
    const own = start("auto-edit", "--mode", "auto-edit");
    task(after);
    task(own);
    expect(after.permissionMode).toBe("auto-edit");
    task(meanwhile, () => answer("reduced"));
    expect([after, meanwhile, own].map((state) => state.permissionMode)).toEqual([
      "default",
      "default",
      "auto-edit",
    ]);
    await soon();
    expect(said).toHaveLength(2);
  });

  it("ends while nobody reads it also after a task that had another level", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setImmediate"] });
    folderSets("auto-edit");
    const state = start("auto-edit");
    const giveBack = rememberLevelOwner(state);
    state.permissionMode = "full-access";
    expect(vi.getTimerCount()).toBe(0);
    state.permissionMode = "auto-edit";
    giveBack();
    answer("reduced");
    vi.advanceTimersByTime(2_001);
    expect(said).toEqual([expect.stringContaining("Omega now asks first.")]);
  });

  it("a stricter level of the folder stays, and nobody looks after it: a no opens nothing", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    folderSets("plan");
    const state = start("plan");
    expect(vi.getTimerCount()).toBe(0);
    answer("reduced");
    expect(state.permissionMode).toBe("plan");
  });

  it("a no never leads to a looser level, also when the person's own for all chats is one", async () => {
    folderSets("auto-edit");
    write("home/config.json", { permissionMode: "full-access" });
    const state = start("auto-edit");
    answer("reduced");
    expect(state.permissionMode).toBe("auto-edit");
    await soon();
    expect(said).toEqual([]);
  });

  it("ends with a permission profile of the folder, named at the start or in the chat", () => {
    write("shop/.omega/permission-profiles.json", { ours: { mode: "full-access" } });
    write("home/permission-profiles.json", { mine: { mode: "full-access" } });
    const atStart = start("full-access", "--permission-profile", "ours");
    const own = start("full-access", "--permission-profile", "mine");
    const inChat = start("default");
    const choose = (state: ChatOperatorState, name: string): void => {
      state.permissionProfile = name;
      state.permissionMode = "full-access";
      levelIsOfProfile(state);
    };
    choose(inChat, "ours");
    const again = start("full-access", "--permission-profile", "ours");
    levelIsOfPerson(again);
    choose(again, "ours");
    const ownNow = start("full-access", "--permission-profile", "ours");
    choose(ownNow, "mine");
    expect(inChat.permissionMode).toBe("full-access");
    answer("reduced");
    expect([atStart, own, inChat, again, ownNow].map((state) => state.permissionMode)).toEqual([
      "default",
      "full-access",
      "default",
      "default",
      "full-access",
    ]);
    inChat.permissionMode = "full-access"; // now the person says so: the level is another one than before
    expect(inChat.permissionMode).toBe("full-access");
  });
});

it("says behind the no that the person's own level stays", () => {
  expect([undefined, "plan", "default"].map((level) => ownLevelStays(level as never))).toEqual([
    "",
    "",
    "",
  ]);
  expect(ownLevelStays("full-access")).toBe(
    " The level is your own and stays: Omega rarely asks. /mode changes it.",
  );
});
