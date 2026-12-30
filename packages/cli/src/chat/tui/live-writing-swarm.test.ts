/**
 * End-to-end verification of Priority #1 (Section 3.1):
 *   1. A 12-agent writing swarm runs beside the full-screen chat without blocking user messages.
 *   2. When 2 agents fail mid-run and the user asks "why did few failed?" or "what is physics.js doing?",
 *      Omega receives an instant live board snapshot and answers accurately while the remaining 10 agents
 *      keep working and finish cleanly.
 *   3. Frozen BesideScope.writing invariants hold: switching to /mode full-access later NEVER skips the
 *      settlement approval card, while switching to /mode plan tightens to refused.
 *   4. Main-chat file_write cannot collide with files owned by a running beside writing swarm.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  InMemoryMemoryStore,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@omega/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamWatchEvent } from "../../society/member-watch.js";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
const notifiedDecisions: { readonly message: string; readonly title?: string }[] = [];
vi.mock("./notify.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./notify.js")>();
  return {
    ...actual,
    notifyTerminal: (decision: { readonly message: string; readonly title?: string }) => {
      notifiedDecisions.push(decision);
    },
  };
});
import { createLiveTuiController } from "./live-controller.js";
import type { ChatTuiController, TuiApprovalRequest, TuiEventHandlers } from "./types.js";

vi.setConfig({ testTimeout: 90_000 });

const MODULE_FILES = [
  "police.js",
  "weather.js",
  "physics.js",
  "player.js",
  "map.js",
  "audio.js",
  "hud.js",
  "ai.js",
  "traffic.js",
  "particles.js",
  "camera.js",
  "main.js",
] as const;

const textOf = (request: ModelRequest): string =>
  request.messages
    .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)))
    .join("\n");

class GatedWritingModel implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  readonly chatRequests: ModelRequest[] = [];
  readonly toolResults: string[] = [];
  readonly openGates = new Map<string, () => void>();
  private readonly released = new Set<string>();
  private readonly failFiles: ReadonlySet<string>;
  private readonly tryMainCollision: boolean;
  private readonly gateTurn1AfterStart: boolean;
  private readonly autoReleaseMembers: boolean;
  private readonly files: readonly string[];

  constructor(options: {
    readonly files: readonly string[];
    readonly failFiles?: readonly string[];
    readonly tryMainCollision?: boolean;
    readonly gateTurn1AfterStart?: boolean;
    readonly autoReleaseMembers?: boolean;
  }) {
    this.files = options.files;
    this.failFiles = new Set(options.failFiles ?? []);
    this.tryMainCollision = options.tryMainCollision === true;
    this.gateTurn1AfterStart = options.gateTurn1AfterStart === true;
    this.autoReleaseMembers = options.autoReleaseMembers === true;
  }

  release(...names: string[]): void {
    for (const name of names) {
      this.released.add(name);
      this.openGates.get(name)?.();
    }
  }

  private async gate(name: string, signal: AbortSignal | undefined): Promise<void> {
    if (this.released.has(name)) return;
    await new Promise<void>((resolve, reject) => {
      const finish = (fn: () => void) => () => {
        this.openGates.delete(name);
        fn();
      };
      this.openGates.set(name, finish(resolve));
      signal?.addEventListener(
        "abort",
        finish(() => reject(signal.reason)),
        { once: true },
      );
    });
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const all = textOf(request);
    const toolMsgs = request.messages.filter(({ role }) => role === "tool");

    if (request.agent.id === "chat-society-member") {
      const file = /Your files are ([\w./-]+)\. No other/u.exec(all)?.[1] ?? "unknown.js";
      const base = path.posix.basename(file);
      if (this.failFiles.has(base)) {
        // Non-retryable provider error so the 2 failing agents settle as failed immediately in the test.
        throw new Error("401 unauthorized: API key rejected for this endpoint");
      }
      if (toolMsgs.length === 0) {
        return {
          content: "",
          toolCalls: [
            {
              id: `w-${base}`,
              name: "file_write",
              arguments: {
                path: file,
                content: `// built ${base}\nexport const mod = "${base}";\n`,
              },
            },
          ],
        };
      }
      // Hold this writing agent open at a gate after writing in its copy so mid-swarm messages run while it works.
      if (!this.autoReleaseMembers) {
        await this.gate(`done:${base}`, request.signal);
      }
      return { content: `Wrote ${file}.` };
    }

    if (request.agent.id !== "omega-chat") {
      return { content: "VERDICT: CORRECT" };
    }

    this.chatRequests.push(request);
    const lastUser = [...request.messages].reverse().find(({ role }) => role === "user");
    const userText =
      typeof lastUser?.content === "string"
        ? lastUser.content
        : JSON.stringify(lastUser?.content ?? "");

    // Completion turn after beside swarm settles.
    if (all.includes("Swarms that worked beside the chat and have ended.")) {
      return { content: "All finished writing agents settled cleanly." };
    }

    // Mid-swarm collision test turn: attempt to edit claimed file + non-colliding file.
    if (this.tryMainCollision && userText.includes("edit physics and readme")) {
      if (toolMsgs.length === 0) {
        return {
          content: "",
          toolCalls: [
            {
              id: "col-1",
              name: "file_write",
              arguments: { path: "src/physics.js", content: "// conflict\n" },
            },
            {
              id: "ok-1",
              name: "file_write",
              arguments: { path: "README.md", content: "# Game\n" },
            },
          ],
        };
      }
      for (const msg of toolMsgs) this.toolResults.push(JSON.stringify(msg.content));
      return { content: "Handled collision safely." };
    }

    // Mid-swarm status / failure questions answered directly from live board snapshot!
    if (userText.includes("why did few failed")) {
      const failedLine = /Failed\/stopped:[^\n]+/u.exec(all)?.[0] ?? "";
      const hasPolice = failedLine.includes("police.js");
      const hasWeather = failedLine.includes("weather.js");
      const hasReason = /key|sign-in|rejected|unauthorized|401|failed/iu.test(failedLine);
      return {
        content: `Live board shows failures: police=${hasPolice}, weather=${hasWeather}, reason=${hasReason}.`,
      };
    }

    if (userText.includes("what is physics.js doing")) {
      const activeLine = /Active:[^\n]+/u.exec(all)?.[0] ?? "";
      const hasPhysics = activeLine.includes("physics.js");
      return { content: `Live status for physics.js visible=${hasPhysics}.` };
    }

    // Turn 1: launch writing swarm.
    if (toolMsgs.length === 0) {
      const teamCall: JsonObject = {
        task: "Build Neon District game modules",
        children: this.files.map((file) => ({
          goal: `Write src/${file}`,
          files: [`src/${file}`],
        })),
      };
      return {
        content: "",
        toolCalls: [{ id: "swarm-write-1", name: "delegate_to_society", arguments: teamCall }],
      };
    }

    const lastTool = JSON.stringify(toolMsgs.at(-1)!.content);
    this.toolResults.push(lastTool);
    if (this.gateTurn1AfterStart) {
      await this.gate("turn1:finish", request.signal);
    }
    return { content: "Writing swarm started beside the chat — keep talking meanwhile." };
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelStreamEvent> {
    const response = await this.generate(request);
    for (const toolCall of response.toolCalls ?? []) {
      yield { kind: "model.stream.tool_call", toolCall };
    }
    if (response.content !== "") {
      yield { kind: "model.stream.delta", content: String(response.content) };
    }
    yield { kind: "model.stream.completed", response };
  }
}

describe("Beside-chat writing swarms, live board Q&A, frozen scope, and collision guard", () => {
  let workspace = "";
  let omegaHome = "";
  let controller: ChatTuiController | undefined;

  beforeEach(() => {
    notifiedDecisions.length = 0;
    workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-live-write-")));
    omegaHome = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-live-home-")));
    mkdirSync(path.join(workspace, "src"), { recursive: true });
    writeFileSync(path.join(workspace, "package.json"), '{"name":"neon-district"}\n');
    vi.stubEnv("OMEGA_HOME", omegaHome);
    vi.stubEnv("OMEGA_BRAIN_DIR", path.join(omegaHome, "brain"));
    recordDirectoryTrustDecision({
      workspaceRoot: workspace,
      decision: "trusted",
      sessionId: "live-write",
      env: process.env,
    });
  });

  afterEach(async () => {
    await (controller?.shutdown?.() ?? controller?.stop());
    controller = undefined;
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    rmSync(omegaHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function boot(
    provider: GatedWritingModel,
    level: "default" | "auto-edit" = "default",
    approve: (req: TuiApprovalRequest) => boolean = () => true,
  ) {
    const cards: TuiApprovalRequest[] = [];
    const answers: string[] = [];
    const worktrees: Extract<TeamWatchEvent, { kind: "worktree" }>[] = [];
    let failedEvents = 0;
    let current = "";
    let busy = false;
    const handlers: TuiEventHandlers = {
      onMessage: () => {},
      onStreamDelta: (delta) => {
        current += delta;
      },
      onStreamEnd: () => {
        if (current !== "") answers.push(current);
        current = "";
      },
      onTool: () => {},
      onThinking: () => {},
      onStatus: (patch) => {
        if (patch.busy !== undefined) busy = patch.busy;
      },
      onModelOptions: () => {},
      onSocietyTree: () => {},
      onTeamWatch: (event) => {
        if (event.kind === "worktree") worktrees.push(event);
      },
      onSocietyBoardEvent: (ev) => {
        if (
          ev.kind === "agent.task.completed" &&
          (ev.metadata as { readonly ok?: boolean } | undefined)?.ok === false
        ) {
          failedEvents += 1;
        }
      },
      onExit: () => {},
      onApproval: (request) => {
        cards.push(request);
        void controller?.resolveApproval(request.id, approve(request) ? "once" : "deny");
      },
    };
    controller = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace },
      args: ["--model", "fixture"],
      workspaceRoot: workspace,
    });
    await controller.start(handlers);
    controller.setPermissionMode?.(level);
    return {
      cards,
      answers,
      worktrees,
      failedEvents: () => failedEvents,
      isBusy: () => busy,
    };
  }

  it("answers mid-swarm failure and status questions immediately while 10 of 12 writing agents keep working", async () => {
    const provider = new GatedWritingModel({
      files: MODULE_FILES,
      failFiles: ["police.js", "weather.js"],
    });
    const chat = await boot(provider, "default");

    // 1. Start 12-agent writing swarm — Turn 1 settles IMMEDIATELY while agents run beside!
    controller!.submit("Create neon district, use 12 agents");
    await vi.waitFor(
      () => {
        expect(chat.answers.some((a) => a.includes("Writing swarm started beside the chat"))).toBe(
          true,
        );
        expect(chat.isBusy()).toBe(false);
      },
      { timeout: 60_000 },
    );

    // Wait until the 10 healthy writing agents reach their gates AND the 2 failing agents have recorded failure!
    await vi.waitFor(
      () => {
        expect(provider.openGates.size).toBe(10);
        expect(chat.failedEvents()).toBeGreaterThanOrEqual(2);
      },
      { timeout: 60_000 },
    );

    // 2. Ask "why did few failed?" MID-SWARM while all 10 healthy agents are still working!
    controller!.submit("why did few failed?");
    await vi.waitFor(
      () => {
        expect(chat.answers.some((a) => a.includes("Live board shows failures:"))).toBe(true);
        expect(chat.isBusy()).toBe(false);
      },
      { timeout: 30_000 },
    );
    const failAnswer = chat.answers.find((a) => a.includes("Live board shows failures:"))!;
    expect(failAnswer).toBe("Live board shows failures: police=true, weather=true, reason=true.");
    // The 10 healthy agents are STILL working — we never waited for them!
    expect(provider.openGates.size).toBe(10);

    // 3. Ask "what is physics.js doing?" MID-SWARM — immediate accurate answer!
    controller!.submit("what is physics.js doing?");
    await vi.waitFor(
      () => {
        expect(chat.answers.some((a) => a.includes("Live status for physics.js"))).toBe(true);
        expect(chat.isBusy()).toBe(false);
      },
      { timeout: 30_000 },
    );
    expect(chat.answers).toContain("Live status for physics.js visible=true.");
    expect(provider.openGates.size).toBe(10);

    // 4. Release the remaining 10 writing agents -> settlement card appears -> 10 files land -> completion turn fires!
    provider.release(...MODULE_FILES.map((file) => `done:${file}`));
    await vi.waitFor(
      () => expect(chat.answers).toContain("All finished writing agents settled cleanly."),
      { timeout: 60_000 },
    );
    // Settlement approval card was shown in default mode.
    expect(chat.cards.some((c) => /put 10 new files/iu.test(c.yes?.title ?? c.command))).toBe(true);
    expect(existsSync(path.join(workspace, "src/physics.js"))).toBe(true);
    expect(readFileSync(path.join(workspace, "src/physics.js"), "utf8")).toContain(
      "built physics.js",
    );
    expect(existsSync(path.join(workspace, "src/police.js"))).toBe(false);
  });

  it("enforces frozen BesideScope.writing: /mode full-access later STILL shows settlement card; /mode plan tightens to refused", async () => {
    // Part A: start in default mode -> switch to full-access mid-swarm -> settlement card STILL asked!
    const providerA = new GatedWritingModel({ files: ["physics.js", "audio.js"] });
    const chatA = await boot(providerA, "default");
    controller!.submit("Build physics and audio, use 2 agents");
    await vi.waitFor(() => expect(providerA.openGates.size).toBe(2), { timeout: 60_000 });
    await vi.waitFor(() => expect(chatA.isBusy()).toBe(false), { timeout: 30_000 });

    // User switches to full-access while the writing swarm runs!
    controller!.setPermissionMode?.("full-access");
    providerA.release("done:physics.js", "done:audio.js");
    await vi.waitFor(
      () => expect(chatA.answers).toContain("All finished writing agents settled cleanly."),
      { timeout: 60_000 },
    );
    expect(chatA.cards.some((c) => /put 2 new files/iu.test(c.yes?.title ?? c.command))).toBe(true);

    // Reset for Part B: start in auto-edit -> switch to plan mid-swarm -> tightened to refused, workspace untouched!
    await (controller!.shutdown?.() ?? controller!.stop());
    controller = undefined;
    rmSync(path.join(workspace, "src/physics.js"), { force: true });
    rmSync(path.join(workspace, "src/audio.js"), { force: true });

    const providerB = new GatedWritingModel({ files: ["physics.js", "audio.js"] });
    const chatB = await boot(providerB, "auto-edit");
    controller!.submit("Build physics and audio, use 2 agents");
    await vi.waitFor(() => expect(providerB.openGates.size).toBe(2), { timeout: 60_000 });
    await vi.waitFor(() => expect(chatB.isBusy()).toBe(false), { timeout: 30_000 });

    controller!.setPermissionMode?.("plan");
    providerB.release("done:physics.js", "done:audio.js");
    await vi.waitFor(
      () => expect(chatB.answers).toContain("All finished writing agents settled cleanly."),
      { timeout: 60_000 },
    );
    // Plan mode tightened the running swarm: neither file was written into workspace!
    expect(existsSync(path.join(workspace, "src/physics.js"))).toBe(false);
    expect(existsSync(path.join(workspace, "src/audio.js"))).toBe(false);
  });

  it("blocks main-chat file_write on files owned by a running beside writing swarm while allowing other files", async () => {
    const provider = new GatedWritingModel({
      files: ["physics.js", "audio.js"],
      tryMainCollision: true,
    });
    const chat = await boot(provider, "auto-edit");

    controller!.submit("Build physics and audio, use 2 agents");
    await vi.waitFor(() => expect(provider.openGates.size).toBe(2), { timeout: 60_000 });
    await vi.waitFor(() => expect(chat.isBusy()).toBe(false), { timeout: 30_000 });

    // Main-chat turn tries to write src/physics.js (claimed!) AND README.md (free!).
    controller!.submit("edit physics and readme");
    await vi.waitFor(() => expect(chat.answers).toContain("Handled collision safely."), {
      timeout: 30_000,
    });
    const resultsJoined = provider.toolResults.join("\n");
    expect(resultsJoined).toContain("Cannot modify src/physics.js");
    expect(existsSync(path.join(workspace, "README.md"))).toBe(true);
    expect(existsSync(path.join(workspace, "src/physics.js"))).toBe(false);

    // Release writing swarm -> src/physics.js lands cleanly without collision.
    provider.release("done:physics.js", "done:audio.js");
    await vi.waitFor(
      () => expect(chat.answers).toContain("All finished writing agents settled cleanly."),
      { timeout: 60_000 },
    );
    expect(readFileSync(path.join(workspace, "src/physics.js"), "utf8")).toContain(
      "built physics.js",
    );
  });

  it("suppresses turn-complete even if a fast beside swarm finishes before Turn 1 settles, firing ONCE on SWARMS_HAVE_ENDED", async () => {
    const provider = new GatedWritingModel({
      files: ["physics.js", "audio.js"],
      autoReleaseMembers: true,
      gateTurn1AfterStart: true,
    });
    const chat = await boot(provider, "auto-edit");

    controller!.submit("Build physics and audio, use 2 agents");
    // Wait until Turn 1 is paused at its closing prose gate AND the fast beside swarm has ALREADY finished & landed its files!
    await vi.waitFor(
      () => {
        expect(provider.openGates.has("turn1:finish")).toBe(true);
        expect(existsSync(path.join(workspace, "src/physics.js"))).toBe(true);
        expect(existsSync(path.join(workspace, "src/audio.js"))).toBe(true);
      },
      { timeout: 60_000 },
    );

    // Release Turn 1 AFTER the fast swarm already ended (runningTeams is now 0, results are pending in SwarmResults!).
    provider.release("turn1:finish");
    await vi.waitFor(
      () =>
        expect(chat.answers.some((a) => a.includes("Writing swarm started beside the chat"))).toBe(
          true,
        ),
      { timeout: 30_000 },
    );
    // Turn 1 MUST NOT fire a premature "Omega — finished" notification!
    expect(notifiedDecisions.filter((d) => d.message.includes("finished"))).toHaveLength(0);

    // Once SWARMS_HAVE_ENDED settles, "Omega — finished" fires EXACTLY ONCE!
    await vi.waitFor(
      () => expect(chat.answers).toContain("All finished writing agents settled cleanly."),
      { timeout: 60_000 },
    );
    await vi.waitFor(
      () => expect(notifiedDecisions.filter((d) => d.message.includes("finished"))).toHaveLength(1),
      { timeout: 10_000 },
    );
  });

  describe("in a git repository", () => {
    beforeEach(() => {
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", workspace, ...args], { stdio: "ignore" });
      writeFileSync(path.join(workspace, ".gitignore"), ".omega\n");
      git("init", "-q", "-b", "main");
      git("config", "user.name", "Person");
      git("config", "user.email", "person@example.invalid");
      git("add", "-A");
      git("commit", "-qm", "first");
    });
    const swarm = async () => {
      const provider = new GatedWritingModel({
        files: ["physics.js", "audio.js"],
        autoReleaseMembers: true,
      });
      const chat = await boot(provider, "auto-edit");
      controller!.submit("Build physics and audio, use 2 agents");
      return { chat, provider };
    };

    it("tells the screen each agent's branch, and that it was joined", async () => {
      const { chat } = await swarm();
      await vi.waitFor(
        () => expect(chat.worktrees.filter(({ is }) => is === "merged")).toHaveLength(2),
        { timeout: 60_000 },
      );
      const working = chat.worktrees.filter(({ is }) => is === "working");
      expect(new Set(working.map(({ branch }) => branch)).size).toBe(2);
      for (const { branch, path: checkout, of } of working) {
        expect(branch).toMatch(/^omega\/chat\/swarm-/u);
        expect(checkout).toContain("omega-chat-worktrees");
        expect(of.memberId).not.toBe("");
      }
    });

    it("starts nobody who writes while the policy is wrong, and does after the file is put right", async () => {
      const settings = path.join(omegaHome, "config.json");
      writeFileSync(settings, JSON.stringify({ chat: { swarmWorktree: "yes please" } }));
      const { provider } = await swarm();
      await vi.waitFor(
        () => expect(provider.toolResults.join("")).toContain("must be auto, always or off"),
        { timeout: 60_000 },
      );
      expect(provider.toolResults.join("")).toContain("No agent was started");
      expect(existsSync(path.join(workspace, "src/physics.js"))).toBe(false);

      // The same chat, without a new start.
      writeFileSync(settings, JSON.stringify({ chat: { swarmWorktree: "off" } }));
      controller!.submit("Build physics and audio again, use 2 agents");
      await vi.waitFor(
        () => expect(existsSync(path.join(workspace, "src/physics.js"))).toBe(true),
        { timeout: 60_000 },
      );
    });
  });
});
