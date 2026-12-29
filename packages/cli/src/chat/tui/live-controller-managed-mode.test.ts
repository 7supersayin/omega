/** A chat shows a permission mode only while its steps are asked about in that mode. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EchoModelProvider, InMemoryMemoryStore, type ModelProvider } from "@omega/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordDirectoryTrustDecision } from "../directory-trust.js";
import { setManagedSettingsSystemPathForTests } from "../managed-settings.js";
import { createLiveTuiController } from "./live-controller.js";
import type {
  ChatTuiController,
  TuiApprovalRequest,
  TuiEventHandlers,
  TuiStatus,
} from "./types.js";

/** Writes a new file for each message, then answers. */
class Writes implements ModelProvider {
  readonly id = "fixture";
  readonly supports = ["text"] as const;
  private written = 0;
  async generate({ messages, agent }: Parameters<ModelProvider["generate"]>[0]) {
    if (agent.id !== "omega-chat" || messages.at(-1)?.role === "tool") return { content: "done" };
    this.written += 1;
    const args = { path: `${this.written}.txt`, content: "x\n" };
    return {
      content: "",
      toolCalls: [{ id: `w${this.written}`, name: "file_write", arguments: args }],
    };
  }
}

const NO_EDITS = { disableAutoEditMode: true, disableFullAccessMode: true };

describe("a permission mode that the managed settings do not allow", { timeout: 60_000 }, () => {
  let root: string | undefined;
  let controller: ChatTuiController | undefined;
  afterEach(async () => {
    await controller?.shutdown?.();
    controller = undefined;
    setManagedSettingsSystemPathForTests(undefined);
    vi.unstubAllEnvs();
    if (root !== undefined)
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
    root = undefined;
  });

  async function start(modes?: object, provider: ModelProvider = new EchoModelProvider()) {
    const folder = await mkdtemp(path.join(tmpdir(), "omega-managed-mode-"));
    root = folder;
    vi.stubEnv("OMEGA_HOME", path.join(folder, "home"));
    recordDirectoryTrustDecision({
      workspaceRoot: folder,
      decision: "trusted",
      sessionId: "fixture-trusted",
      env: process.env,
    });
    const file = path.join(folder, "managed.json");
    const rule = (next: object) => writeFile(file, JSON.stringify({ modes: next }));
    if (modes !== undefined) await rule(modes);
    setManagedSettingsSystemPathForTests(file);
    const status: Partial<TuiStatus>[] = [];
    const said: string[] = [];
    const cards: TuiApprovalRequest[] = [];
    const nothing = (): void => {};
    const live = createLiveTuiController({
      io: { provider, memory: new InMemoryMemoryStore(), workspace: folder },
      args: ["--model", "fixture", "--no-society-auto"],
      workspaceRoot: folder,
    });
    controller = live;
    await live.start({
      onMessage: ({ text }) => said.push(text),
      onStreamDelta: nothing,
      onStreamEnd: nothing,
      onTool: nothing,
      onThinking: nothing,
      onStatus: (next) => status.push(next),
      onApproval: (card) => {
        cards.push(card);
        void live.resolveApproval(card.id, "once");
      },
      onModelOptions: nothing,
      onSocietyTree: nothing,
      onExit: nothing,
    } as TuiEventHandlers);
    live.setWorkflowMode?.("direct");
    status.length = 0;
    const modesShown = () => status.flatMap(({ mode }) => (mode === undefined ? [] : [mode]));
    const send = async (text: string) => {
      const from = status.length;
      live.submit(text);
      await vi.waitFor(
        () => expect(status.slice(from).some((one) => one.settledTurn === true)).toBe(true),
        { timeout: 20_000 },
      );
    };
    return { live, said, cards, rule, modesShown, send };
  }

  it("is stepped over by Shift+Tab, and /mode says why it is not taken over", async () => {
    const { live, said, modesShown } = await start(NO_EDITS);
    expect([live.cyclePermissionMode?.(), live.cyclePermissionMode?.()]).toEqual([
      "plan",
      "default",
    ]);
    for (const mode of ["auto-edit", "full-access"] as const) {
      expect(live.permissionModeRefusal?.(mode)).toContain("disabled by managed policy");
      said.length = 0;
      live.setPermissionMode?.(mode);
      expect(live.permissionMode?.()).toBe("default");
      expect(said.join("\n")).toMatch(/^Not applied: .*disabled by managed policy/u);
    }
    expect(modesShown()).not.toContain("auto-edit");
    expect(modesShown()).not.toContain("full-access");
    expect(live.permissionModeRefusal?.("plan")).toBeUndefined();
  });

  it("a refused choice changes nothing: full access for one task stays as it was", async () => {
    const { live, modesShown } = await start({ disableAutoEditMode: true });
    expect(live.setTaskPermissionMode?.("full-access")).toEqual({ ok: true });
    live.setPermissionMode?.("auto-edit");
    expect(live.permissionMode?.()).toBe("full-access");
    expect(modesShown().at(-1)).toBe("full-access");
  });

  it("the mode shown follows a rule that comes while the chat runs, and so do the questions", async () => {
    const { live, cards, rule, modesShown, send } = await start(undefined, new Writes());
    live.setPermissionMode?.("full-access");
    await send("write a file");
    expect(cards).toEqual([]);
    await rule(NO_EDITS);
    expect(live.permissionMode?.()).toBe("default");
    expect(live.setTaskPermissionMode?.("full-access")).toMatchObject({ ok: false });
    await send("write another one");
    expect(cards).toHaveLength(1);
    expect(modesShown().at(-1)).toBe("default");
    // What the person chose is in force again when the rule goes.
    await rule({});
    expect(live.permissionMode?.()).toBe("full-access");
  });

  it("changes nothing where every mode is allowed", async () => {
    const { live, said } = await start();
    expect([
      live.cyclePermissionMode?.(),
      live.cyclePermissionMode?.(),
      live.cyclePermissionMode?.(),
    ]).toEqual(["auto-edit", "plan", "default"]);
    live.setPermissionMode?.("full-access");
    expect(live.permissionMode?.()).toBe("full-access");
    expect(said.join("\n")).not.toContain("Not applied");
  });
});
