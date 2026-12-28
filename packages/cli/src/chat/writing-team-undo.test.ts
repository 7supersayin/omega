/** End-to-end proof that /undo cleanly and atomically restores every modified file and removes every newly created file written by a 12-agent writing team in ~/neon-district. */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonObject } from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsHook = vi.hoisted(() => ({
  onRename: undefined as ((oldPath: string, newPath: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof actual.renameSync = (oldPath, newPath) => {
    fsHook.onRename?.(String(oldPath), String(newPath));
    return actual.renameSync(oldPath, newPath);
  };
  return { ...actual, default: { ...actual, renameSync }, renameSync };
});
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import {
  beginReply,
  editBatchOf,
  forgetOldContent,
  noteFilesThatCome,
} from "./edit-history-recorder.js";
import { createEditHistorySlashCommands } from "./edit-history-surface.js";
import { TeamPlaces } from "./team-folder.js";
import type { ChatEditDelta } from "./types.js";
import { describeEditStep, putWorkspaceSafe, stepEditHistory } from "./edit-history-step.js";
import { rewindFiles } from "./rewind-list.js";
import { planUndo } from "./undo-plan.js";
import {
  type AgentSpec,
  LocalSandbox,
  type ModelRequest,
  OmegaRuntime,
  ProviderRegistry,
  type ToolExecutionContext,
  ToolRegistry,
} from "@omega/core";
import { functionModel } from "@omega/core/testing";
import { chatTools } from "./agent-runtime.js";
import { makeChatApproveTool } from "./approval-gate.js";
import {
  createCooperativeDelegateSocietyTool,
  createDelegateSocietyWiring,
} from "./delegate-society-wiring.js";
import { copyPathMiddleware, levelInTheCopy } from "./in-the-copy.js";
import type { ChatPermissionMode } from "./operator-state.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";
import { teamWriting } from "./society-member-copies.js";
import type { ChatConfirmRequest, ChatEditReply } from "./types.js";
import { write, type Step } from "./writing-team.test-helper.js";

function chatIn(
  folder: string,
  {
    steps,
    answers = () => true,
    level = "default",
    places,
    reply,
  }: {
    readonly steps: (part: string, request: ModelRequest) => readonly Step[];
    readonly answers?: (request: ChatConfirmRequest) => boolean;
    readonly level?: ChatPermissionMode;
    readonly places: TeamPlaces;
    readonly reply: ChatEditReply;
  },
) {
  const cards: ChatConfirmRequest[] = [];
  const undoStack: ChatEditDelta[] = [];
  const redoStack: ChatEditDelta[] = [];
  const history = { undoStack, redoStack, reply: () => reply };
  const model = functionModel({
    id: "writers-undo",
    async respond(request) {
      await new Promise((done) => setTimeout(done, 10));
      const text = JSON.stringify(request.messages);
      const part = /Subtask contract:\\nid: ([\w-]+)/u.exec(text)?.[1] ?? "";
      const seen = request.messages.filter(({ role }) => role === "tool");
      const step = steps(part, request)[seen.length];
      return step === undefined
        ? "It is written."
        : { content: "", toolCalls: [{ id: part + "-" + seen.length, ...step }] };
    },
  });
  const sandbox = new LocalSandbox(chatSandboxPolicy(folder));
  const levelNow = (): ChatPermissionMode => levelInTheCopy(level);
  const confirm = async (request: ChatConfirmRequest): Promise<boolean> => {
    cards.push(request);
    return answers(request);
  };
  const tools = chatTools(model);
  const registry = new ToolRegistry();
  for (const t of tools) registry.register(t);
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(model),
    tools: registry,
    middleware: [copyPathMiddleware(tools)],
    sandboxFactory: () => new LocalSandbox(chatSandboxPolicy(folder)),
    approveTool: makeChatApproveTool(
      { confirm },
      true,
      sandbox,
      false,
      () => [],
      undefined,
      undefined,
      levelNow,
      () => [],
      () => true,
    ),
  });
  const baseAgent: AgentSpec = {
    id: "omega-chat",
    name: "Omega",
    instructions: "base",
    model: "writers-undo",
    tools: [],
  };
  const wiring = createDelegateSocietyWiring();
  wiring.attachMemberBinding({
    runtime,
    baseAgent,
    tools,
    sessionId: "s-undo",
    workspaceId: "w-undo",
    writing: teamWriting({
      workspaceRoot: folder,
      tools,
      level: levelNow,
      history,
      places,
      confirm,
      say: () => {},
    }),
  });
  const tool = createCooperativeDelegateSocietyTool({ provider: model, wiring });
  const callWith = async (args: JsonObject): Promise<JsonObject> =>
    (await tool.execute(args, {} as ToolExecutionContext)) as JsonObject;
  return { callWith, cards, undoStack, redoStack };
}

const MODIFIED_FILES = [
  "index.html",
  "game.js",
  "style.css",
  "physics.js",
  "input.js",
  "audio.js",
] as const;

const NEW_FILES = [
  "src/vehicles.js",
  "src/pedestrians.js",
  "src/police.js",
  "src/weather.js",
  "src/lighting.js",
  "src/hud.js",
] as const;

function seedNeonDistrict(home: string): Record<string, string> {
  const neon = path.join(home, "neon-district");
  mkdirSync(neon, { recursive: true });
  writeFileSync(path.join(home, ".zshrc"), "export PATH=$PATH\n");
  writeFileSync(path.join(neon, "README.md"), "# Neon District original readme\n");
  const originals: Record<string, string> = {};
  for (const name of MODIFIED_FILES) {
    const content = `// original ${name} v1\nexport const file = ${JSON.stringify(name)};\n`;
    originals[name] = content;
    writeFileSync(path.join(neon, name), content);
  }
  return originals;
}

function twelveParts() {
  return [
    ...MODIFIED_FILES.map((file, idx) => ({
      id: `mod-${idx + 1}`,
      goal: `Upgrade ${file}`,
      files: [file],
    })),
    ...NEW_FILES.map((file, idx) => ({
      id: `new-${idx + 1}`,
      goal: `Create ${file}`,
      files: [file],
    })),
  ];
}

function placesNamingNeon(home: string): TeamPlaces {
  const places = new TeamPlaces(() => "Upgrade ~/neon-district with 12 agents");
  places.open = home;
  return places;
}

function runSlash(
  workspaceRoot: string,
  undoStack: ChatEditDelta[],
  redoStack: ChatEditDelta[],
  lastMessage: ReturnType<typeof beginReply>,
  command: string,
  answer = "1",
): Promise<{ readonly out: string; readonly asked: string[] }> {
  let out = "";
  const asked: string[] = [];
  const registry = new ChatSlashRegistry<undefined>();
  for (const cmd of createEditHistorySlashCommands({
    workspaceRoot,
    undoStack,
    redoStack,
    getLastMessage: () => lastMessage,
    ask: async (prompt) => {
      asked.push(prompt);
      return answer;
    },
    io: {
      stdout: {
        write: (chunk: string) => {
          out += chunk;
          return true;
        },
      } as NodeJS.WriteStream,
    },
    json: false,
  })) {
    registry.register(cmd);
  }
  return registry.dispatch(command, undefined).then(() => ({ out, asked }));
}

describe("12-agent writing team /undo in ~/neon-district", () => {
  let home = "";
  let state = "";

  beforeEach(() => {
    home = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-team-undo-home-")));
    state = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-team-undo-state-")));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("OMEGA_HOME", state);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  });

  it("atomically restores all 6 modified files and removes all 6 newly created files after a 12-agent team run (default mode)", async () => {
    const originals = seedNeonDistrict(home);
    const neon = path.join(home, "neon-district");
    const parts = twelveParts();
    const reply = beginReply(1, "Upgrade ~/neon-district with 12 agents");

    const { callWith, cards, undoStack, redoStack } = chatIn(home, {
      places: placesNamingNeon(home),
      reply,
      steps: (id) => {
        const part = parts.find((p) => p.id === id)!;
        const target = part.files[0]!;
        return [
          write(
            target,
            `// upgraded by ${id}\nexport const upgraded = ${JSON.stringify(target)};\n`,
          ),
        ];
      },
    });

    const res = await callWith({
      task: "Upgrade neon-district with 12 agents",
      folder: "neon-district",
      children: parts,
    } as unknown as JsonObject);

    expect(res).toMatchObject({
      ok: true,
      files: { folder: "~/neon-district", inTheFolder: 12 },
      parts: { asked: 12, done: 12 },
    });
    expect(cards).toHaveLength(1);

    for (const file of MODIFIED_FILES) {
      expect(readFileSync(path.join(neon, file), "utf8")).toContain("upgraded by");
    }
    for (const file of NEW_FILES) {
      expect(existsSync(path.join(neon, file))).toBe(true);
    }

    // Confirm planUndo sees all 12 files cleanly with zero directory/cannotUndo errors
    const plan = planUndo(
      { undoStack },
      { workspaceRoot: home, lastMessage: reply, replies: [reply] },
    );
    expect(plan).toBeDefined();
    expect(plan!.takes).toBe(true);
    expect(plan!.asks).toBe(true);
    expect(plan!.question).toBe("Take back 12 files of your last message: 6 changed, 6 new?");
    expect(plan!.notes.join("\n")).not.toContain("it is a folder");

    // Run real /undo command and confirm yes
    const undone = await runSlash(home, undoStack, redoStack, reply, "/undo", "yes");
    expect(undone.asked).toHaveLength(1);
    expect(undone.out).not.toContain("it is a folder");

    // Every modified file is restored byte-for-byte
    for (const file of MODIFIED_FILES) {
      expect(readFileSync(path.join(neon, file), "utf8")).toBe(originals[file]);
    }
    // Every newly created file is completely removed
    for (const file of NEW_FILES) {
      expect(existsSync(path.join(neon, file))).toBe(false);
    }
    // Untouched files in ~/neon-district and HOME stay intact
    expect(readFileSync(path.join(neon, "README.md"), "utf8")).toBe(
      "# Neon District original readme\n",
    );
    expect(readFileSync(path.join(home, ".zshrc"), "utf8")).toBe("export PATH=$PATH\n");

    // /redo brings all 12 files back cleanly
    const redone = await runSlash(home, undoStack, redoStack, reply, "/redo");
    expect(redone.out).not.toContain("nothing to redo");
    for (const file of MODIFIED_FILES) {
      expect(readFileSync(path.join(neon, file), "utf8")).toContain("upgraded by");
    }
    for (const file of NEW_FILES) {
      expect(existsSync(path.join(neon, file))).toBe(true);
    }
  });

  it("works identically in auto-edit mode (no arrival card) with 12 agents writing into ~/neon-district", async () => {
    const originals = seedNeonDistrict(home);
    const neon = path.join(home, "neon-district");
    const parts = twelveParts();
    const reply = beginReply(2, "Build ~/neon-district fast");

    const { callWith, cards, undoStack, redoStack } = chatIn(home, {
      level: "auto-edit",
      places: placesNamingNeon(home),
      reply,
      steps: (id) => {
        const part = parts.find((p) => p.id === id)!;
        const target = part.files[0]!;
        return [write(target, `// auto-edit ${id}\n`)];
      },
    });

    const res = await callWith({
      task: "Build neon-district fast",
      folder: "neon-district",
      children: parts,
    } as unknown as JsonObject);
    expect(res).toMatchObject({ ok: true, files: { inTheFolder: 12 }, parts: { done: 12 } });
    expect(cards).toHaveLength(0);

    await runSlash(home, undoStack, redoStack, reply, "/undo", "1");
    for (const file of MODIFIED_FILES) {
      expect(readFileSync(path.join(neon, file), "utf8")).toBe(originals[file]);
    }
    for (const file of NEW_FILES) {
      expect(existsSync(path.join(neon, file))).toBe(false);
    }
  });

  it("restores kept files brought in later via bringIn and ignores pure directory entries in noteFilesThatCome", async () => {
    const originals = seedNeonDistrict(home);
    const neon = path.join(home, "neon-district");
    const reply = beginReply(3, "Bring in kept team files for ~/neon-district");

    let approve = false;
    const places = placesNamingNeon(home);
    const { callWith, undoStack, redoStack } = chatIn(home, {
      places,
      reply,
      answers: () => approve,
      steps: (id) => [write(id === "part1" ? "game.js" : "src/new-feature.js", `// from ${id}\n`)],
    });

    const declined = await callWith({
      task: "Update game",
      folder: "neon-district",
      children: [
        { id: "part1", goal: "Update game.js", files: ["game.js"] },
        { id: "part2", goal: "Create new feature", files: ["src/new-feature.js"] },
      ],
    } as unknown as JsonObject);
    const { bringIn } = (declined["files"] ?? {}) as { bringIn?: string };
    expect(bringIn).toBeDefined();
    expect(undoStack).toHaveLength(0);

    approve = true;
    places.resetBringInRefusal();
    const brought = await callWith({ bringIn: bringIn! });
    expect(brought).toMatchObject({ ok: true, files: { inTheFolder: 2 } });
    expect(readFileSync(path.join(neon, "game.js"), "utf8")).toBe("// from part1\n");
    expect(existsSync(path.join(neon, "src/new-feature.js"))).toBe(true);

    // Also test noteFilesThatCome ignores newly created empty directories and duplicate names
    const finishDir = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, home, [
      "neon-district/empty-dir",
      "neon-district/empty-dir",
    ]);
    mkdirSync(path.join(neon, "empty-dir"), { recursive: true });
    finishDir();
    expect(undoStack.some((d) => d.cannotUndo !== undefined)).toBe(false);

    await runSlash(home, undoStack, redoStack, reply, "/undo", "yes");
    expect(readFileSync(path.join(neon, "game.js"), "utf8")).toBe(originals["game.js"]);
    expect(existsSync(path.join(neon, "src/new-feature.js"))).toBe(false);
  });

  it("preflights all 12 team files atomically: mutating 1 file after team settles leaves ALL 12 files untouched and keeps undo retryable", async () => {
    const originals = seedNeonDistrict(home);
    const neon = path.join(home, "neon-district");
    const ALL_FILES = [...MODIFIED_FILES, ...NEW_FILES];
    const reply = beginReply(4, "Atomic 12-agent conflict check in ~/neon-district");

    const { callWith, undoStack, redoStack } = chatIn(home, {
      places: placesNamingNeon(home),
      reply,
      level: "auto-edit",
      steps: (id) => {
        const idx = Number(id.replace("part", "")) - 1;
        const file = ALL_FILES[idx]!;
        return [write(file, `// written by ${id} for ${file}\n`)];
      },
    });
    const parts = ALL_FILES.map((file, idx) => ({
      id: `part${idx + 1}`,
      goal: `Write ${file}`,
      files: [file],
    }));

    const res = await callWith({
      task: "Build neon-district atomically",
      folder: "neon-district",
      children: parts,
    } as unknown as JsonObject);
    expect(res).toMatchObject({ ok: true, files: { inTheFolder: 12 }, parts: { done: 12 } });
    expect(undoStack).toHaveLength(12);

    // Mutate 1 of the 12 files after the team settled
    writeFileSync(path.join(neon, "audio.js"), "// hand-edited after swarm\n");

    // 1. Direct stepEditHistory (non-interactive /undo) leaves ALL 12 files untouched and keeps all 12 deltas retryable
    const direct = stepEditHistory(
      "undo",
      { undoStack, redoStack },
      { workspaceRoot: home, wholeReply: true, force: false },
    );
    expect(direct?.written).toEqual([]);
    expect(direct?.removed).toEqual([]);
    expect(direct?.left[0]?.at).toContain("audio.js");
    expect(direct?.left[0]?.force).toBe(true);
    expect(undoStack).toHaveLength(12);
    expect(redoStack).toHaveLength(0);

    // 2. Interactive /undo asks about audio.js with safe default No (leaves all 12 untouched)
    const { out: refused, asked } = await runSlash(home, undoStack, redoStack, reply, "/undo", "1");
    expect(asked.join("\n")).toContain("audio.js");
    expect(refused).toContain("Nothing was taken back");
    expect(undoStack).toHaveLength(12);
    expect(redoStack).toHaveLength(0);
    for (const [idx, file] of ALL_FILES.entries()) {
      const expected =
        file === "audio.js"
          ? "// hand-edited after swarm\n"
          : `// written by part${idx + 1} for ${file}\n`;
      expect(readFileSync(path.join(neon, file), "utf8")).toBe(expected);
    }

    // /undo --force backs up the hand-edited file and cleanly restores/removes all 12 files atomically
    await runSlash(home, undoStack, redoStack, reply, "/undo --force");
    for (const file of MODIFIED_FILES) {
      expect(readFileSync(path.join(neon, file), "utf8")).toBe(originals[file]);
    }
    for (const file of NEW_FILES) {
      expect(existsSync(path.join(neon, file))).toBe(false);
    }
  });

  it("rolls back already-restored files if a mid-apply write fails during multi-file /undo", async () => {
    const originals = seedNeonDistrict(home);
    const neon = path.join(home, "neon-district");
    const reply = beginReply(5, "Mid-apply rollback test");

    const undoStack: ChatEditDelta[] = [];
    const redoStack: ChatEditDelta[] = [];
    const finish = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, home, [
      "neon-district/game.js",
      "neon-district/src/locked/mod.js",
    ]);
    writeFileSync(path.join(neon, "game.js"), "// team game.js\n");
    mkdirSync(path.join(neon, "src/locked"), { recursive: true });
    writeFileSync(path.join(neon, "src/locked/mod.js"), "// team mod.js\n");
    finish();
    expect(undoStack).toHaveLength(2);

    // Lock parent dir of mod.js so unlink fails mid-apply AFTER game.js has already been restored
    const { chmodSync } = await import("node:fs");
    const lockedDir = path.join(neon, "src/locked");
    chmodSync(lockedDir, 0o555);
    try {
      const { out } = await runSlash(home, undoStack, redoStack, reply, "/undo", "1");
      if (process.getuid?.() !== 0) {
        // On non-root Linux, unlink fails -> game.js must be rolled back to team version and both deltas stay retryable!
        expect(out).toContain("could not");
        expect(readFileSync(path.join(neon, "game.js"), "utf8")).toBe("// team game.js\n");
        expect(existsSync(path.join(neon, "src/locked/mod.js"))).toBe(true);
        expect(undoStack).toHaveLength(2);
      } else {
        expect(readFileSync(path.join(neon, "game.js"), "utf8")).toBe(originals["game.js"]);
      }
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });

  it("rejects symlink target and symlink parent swaps without writing outside workspace", async () => {
    const { symlinkSync } = await import("node:fs");
    const neon = path.join(home, "neon-district");
    mkdirSync(path.join(neon, "sub"), { recursive: true });
    const outsideDir = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-outside-victim-")));
    const victimFile = path.join(outsideDir, "victim.txt");
    writeFileSync(victimFile, "SECRET_INTACT\n");
    try {
      const linkTarget = path.join(neon, "sub/swap.js");
      symlinkSync(victimFile, linkTarget);
      expect(() => putWorkspaceSafe(home, linkTarget, { bytes: "OVERWRITTEN\n" }, false)).toThrow(
        /link|outside/u,
      );
      expect(readFileSync(victimFile, "utf8")).toBe("SECRET_INTACT\n");

      const linkParent = path.join(neon, "escaped");
      symlinkSync(outsideDir, linkParent);
      expect(() =>
        putWorkspaceSafe(home, path.join(linkParent, "new.txt"), { bytes: "ESCAPED\n" }, false),
      ).toThrow(/link|outside/u);
      expect(existsSync(path.join(outsideDir, "new.txt"))).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("preserves exact file permissions on rollback when a later batch file cannot be written", async () => {
    const neon = path.join(home, "neon-district");
    mkdirSync(path.join(neon, "src/locked"), { recursive: true });
    writeFileSync(path.join(neon, "run.sh"), "#!/bin/sh\necho v1\n");
    chmodSync(path.join(neon, "run.sh"), 0o644);
    const reply = beginReply(6, "Mode-preserving rollback test");
    const undoStack: ChatEditDelta[] = [];
    const redoStack: ChatEditDelta[] = [];

    const finish = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, home, [
      "neon-district/run.sh",
      "neon-district/src/locked/mod.js",
    ]);
    writeFileSync(path.join(neon, "run.sh"), "#!/bin/sh\necho v2\n");
    chmodSync(path.join(neon, "run.sh"), 0o750);
    writeFileSync(path.join(neon, "src/locked/mod.js"), "// mod\n");
    finish();

    const lockedDir = path.join(neon, "src/locked");
    chmodSync(lockedDir, 0o555);
    try {
      const step = stepEditHistory(
        "undo",
        { undoStack, redoStack },
        { workspaceRoot: home, wholeReply: true, force: false },
      );
      if (process.getuid?.() !== 0) {
        expect(step?.left.length).toBeGreaterThan(0);
        expect(readFileSync(path.join(neon, "run.sh"), "utf8")).toBe("#!/bin/sh\necho v2\n");
        expect(statSync(path.join(neon, "run.sh")).mode & 0o777).toBe(0o750);
      }
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });

  it("lists every file that failed rollback without truncation and omits Nothing was changed", async () => {
    const neon = path.join(home, "neon-district");
    mkdirSync(neon, { recursive: true });
    const names = ["a.js", "b.js", "c.js", "d.js", "e.js"];
    for (const name of names) writeFileSync(path.join(neon, name), `${name}:v0\n`);

    const reply = beginReply(9, "Rollback failure reporting test");
    const undoStack: ChatEditDelta[] = [];
    const redoStack: ChatEditDelta[] = [];
    const relPaths = names.map((name) => `neon-district/${name}`);
    const finish = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, home, relPaths);
    for (const name of names) writeFileSync(path.join(neon, name), `${name}:v1\n`);
    finish();

    let triggered = false;
    fsHook.onRename = (_oldPath, newPath) => {
      if (!triggered && newPath.endsWith("/a.js")) {
        triggered = true;
        throw new Error("EIO: disk write failed");
      }
      if (triggered) {
        throw new Error("EIO: rollback write failed");
      }
    };
    try {
      const step = stepEditHistory(
        "undo",
        { undoStack, redoStack },
        { workspaceRoot: home, wholeReply: true, force: false },
      );
      expect(step).toBeDefined();
      expect(step!.written).toEqual([]);
      expect(step!.removed).toEqual([]);
      expect(step!.left).toHaveLength(1);
      expect(step!.left[0]!.rollbackFailed).toEqual([
        "neon-district/b.js",
        "neon-district/c.js",
        "neon-district/d.js",
        "neon-district/e.js",
      ]);

      const message = describeEditStep("undo", step!);
      for (const failed of [
        "neon-district/b.js",
        "neon-district/c.js",
        "neon-district/d.js",
        "neon-district/e.js",
      ]) {
        expect(message).toContain(failed);
      }
      expect(message).toContain(
        "could not roll back: neon-district/b.js, neon-district/c.js, neon-district/d.js, neon-district/e.js",
      );
      expect(message.toLowerCase()).not.toContain("nothing was changed");
    } finally {
      fsHook.onRename = undefined;
    }

    // Also verify /undo --json receipt does not claim "nothing was changed" on rollback failure
    for (const name of names) writeFileSync(path.join(neon, name), `${name}:v1\n`);
    const uStep: ChatEditDelta[] = [];
    const rStep: ChatEditDelta[] = [];
    const finishStep = noteFilesThatCome(
      { undoStack: uStep, redoStack: rStep, reply: () => reply },
      home,
      relPaths,
    );
    for (const name of names) writeFileSync(path.join(neon, name), `${name}:v2\n`);
    finishStep();

    let stepTriggered = false;
    fsHook.onRename = (_oldPath, newPath) => {
      if (!stepTriggered && newPath.endsWith("/a.js")) {
        stepTriggered = true;
        throw new Error("EIO: disk write failed");
      }
      if (stepTriggered) {
        throw new Error("EIO: rollback write failed");
      }
    };
    try {
      const { out } = await runSlash(home, uStep, rStep, reply, "/undo --json");
      for (const failed of [
        "neon-district/b.js",
        "neon-district/c.js",
        "neon-district/d.js",
        "neon-district/e.js",
      ]) {
        expect(out).toContain(failed);
      }
      expect(out.toLowerCase()).not.toContain("nothing was changed");
    } finally {
      fsHook.onRename = undefined;
    }
  });

  it("keeps batch links across forgetOldContent, /rewind --files, overlapping teams, and un-undoable siblings", () => {
    const neon = path.join(home, "neon-district");
    mkdirSync(neon, { recursive: true });
    writeFileSync(path.join(neon, "shared.js"), "v0\n");
    writeFileSync(path.join(neon, "a.js"), "a0\n");
    writeFileSync(path.join(neon, "b.js"), "b0\n");
    const reply = beginReply(7, "Overlapping teams");
    const undoStack: ChatEditDelta[] = [];
    const redoStack: ChatEditDelta[] = [];

    const f1 = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, home, [
      "neon-district/a.js",
      "neon-district/shared.js",
    ]);
    writeFileSync(path.join(neon, "a.js"), "a1\n");
    writeFileSync(path.join(neon, "shared.js"), "v1\n");
    f1();

    const f2 = noteFilesThatCome({ undoStack, redoStack, reply: () => reply }, home, [
      "neon-district/shared.js",
      "neon-district/b.js",
    ]);
    writeFileSync(path.join(neon, "shared.js"), "v2\n");
    writeFileSync(path.join(neon, "b.js"), "b2\n");
    f2();

    // Mutate b.js (Team 2) -> unioned component leaves Team 1 a.js untouched too
    writeFileSync(path.join(neon, "b.js"), "hand-edit\n");
    const conflict = stepEditHistory(
      "undo",
      { undoStack, redoStack },
      { workspaceRoot: home, wholeReply: true, force: false },
    );
    expect(conflict?.written).toEqual([]);
    expect(readFileSync(path.join(neon, "a.js"), "utf8")).toBe("a1\n");
    expect(readFileSync(path.join(neon, "shared.js"), "utf8")).toBe("v2\n");

    writeFileSync(path.join(neon, "b.js"), "b2\n");
    rewindFiles(
      { undoStack, redoStack },
      { since: 0, workspaceRoot: home, replies: [reply], byCommands: [], isOlder: false },
      reply,
    );
    expect(redoStack.length).toBeGreaterThan(0);
    expect(redoStack.every((d) => editBatchOf(d) !== undefined)).toBe(true);

    const batchBefore = editBatchOf(redoStack[0]!);
    forgetOldContent(redoStack, 1);
    expect(editBatchOf(redoStack[0]!)).toBe(batchBefore);

    const reply2 = beginReply(8, "Mixed batch with un-undoable");
    const u2: ChatEditDelta[] = [];
    const r2: ChatEditDelta[] = [];
    const f3 = noteFilesThatCome({ undoStack: u2, redoStack: r2, reply: () => reply2 }, home, [
      "neon-district/clean1.js",
      "neon-district/clean2.js",
    ]);
    writeFileSync(path.join(neon, "clean1.js"), "c1\n");
    writeFileSync(path.join(neon, "clean2.js"), "c2\n");
    f3();
    forgetOldContent(u2, 1);
    const stepMixed = stepEditHistory(
      "undo",
      { undoStack: u2, redoStack: r2 },
      { workspaceRoot: home, wholeReply: true, force: false },
    );
    expect(stepMixed?.left.some((l) => l.retry === false)).toBe(true);
    expect(stepMixed?.removed).toContain("neon-district/clean2.js");
    expect(u2).toHaveLength(0);
  });
});
