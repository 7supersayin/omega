import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assessModelSwitchCost, persistSwitchOutcome, saveKeptModel, startTuiModelSwitch, typedModelName } from "./model-switch-action.js";
import type { UsageVolume } from "../model-cost.js";
import { askGatewayFor, isIdForGatewayInUse, notListedLine, resolveTypedModelTarget } from "./model-query.js";

describe("startTuiModelSwitch", () => {
  it("prefers the live cross-vendor controller switch", async () => {
    const switchModel = vi.fn(async () => ({
      ok: true as const,
      vendor: "openai",
      model: "gpt-4o",
      providerId: "gpt-4o",
    }));
    const selectModel = vi.fn();
    const dispatchSlash = vi.fn();

    const action = startTuiModelSwitch({ switchModel, selectModel, dispatchSlash }, "openai", "gpt-4o");

    expect(action.kind).toBe("controller-switch");
    if (action.kind === "controller-switch") {
      await expect(action.result).resolves.toMatchObject({ ok: true, providerId: "gpt-4o" });
    }
    expect(switchModel).toHaveBeenCalledWith("openai", "gpt-4o");
    expect(selectModel).not.toHaveBeenCalled();
    expect(dispatchSlash).not.toHaveBeenCalled();
  });

  it("falls back to backend /model only when no cross-vendor switch exists", () => {
    expect(startTuiModelSwitch({ dispatchSlash: vi.fn() }, "anthropic", "claude-sonnet-4-6")).toEqual({
      kind: "backend-slash",
      line: "/model claude-sonnet-4-6",
    });
  });

  it("falls back to selectModel for old vendor-only controllers", () => {
    const selectModel = vi.fn();

    expect(startTuiModelSwitch({ selectModel }, "anthropic")).toEqual({ kind: "select-model" });
    expect(selectModel).toHaveBeenCalledWith("anthropic");
  });

  it("lead ruling 266: hands the controller the name typed, and only then", async () => {
    const switchModel = vi.fn(async () => ({ ok: true as const, vendor: "anthropic", model: "claude-fable-5-1", providerId: "claude-fable-5-1" }));
    const action = startTuiModelSwitch({ switchModel }, "anthropic", "claude-fable-5-1", {}, "fable");
    if (action.kind === "controller-switch") await action.result;
    expect(switchModel).toHaveBeenCalledWith("anthropic", "claude-fable-5-1", "fable");
    startTuiModelSwitch({ switchModel }, "anthropic", "claude-fable-5-1");
    expect(switchModel).toHaveBeenLastCalledWith("anthropic", "claude-fable-5-1");
  });
});

describe("typedModelName", () => {
  it("is the model name typed when the switch goes to another id", () => {
    expect(typedModelName("fable", "claude-fable-5-1")).toBe("fable");
    expect(typedModelName("  FABLE ", "claude-fable-5-1")).toBe("FABLE");
    expect(typedModelName("GPT-5.5-MINI", "gpt-5.5-mini")).toBe("GPT-5.5-MINI");
  });

  it("is undefined for a name that is the id, a backend's default, or nothing typed", () => {
    expect(typedModelName("anthropic claude-next-preview", "claude-next-preview")).toBeUndefined();
    expect(typedModelName("claude-opus-4-8", "claude-opus-4-8")).toBeUndefined();
    expect(typedModelName("anthropic", undefined)).toBeUndefined();
    expect(typedModelName(undefined, "claude-opus-4-8")).toBeUndefined();
  });
});

describe("startTuiModelSwitch — durable project model choice (W1-06)", () => {
  const okSwitch = vi.fn(async () => ({
    ok: true as const,
    vendor: "openai",
    model: "gpt-4o",
    providerId: "gpt-4o",
  }));

  it("persists a successful switch to the project chat config and marks the outcome saved", async () => {
    const persisted: Array<readonly [string, string, string]> = [];
    const action = startTuiModelSwitch({ switchModel: okSwitch }, "openai", "gpt-4o", {
      workspaceRoot: "/ws/project",
      persistModelChoice: (root, backend, model) => { persisted.push([root, backend, model]); },
    });

    expect(action.kind).toBe("controller-switch");
    if (action.kind === "controller-switch") {
      await expect(action.result).resolves.toMatchObject({ ok: true, savedForProject: true });
    }
    expect(persisted).toEqual([["/ws/project", "openai", "gpt-4o"]]);
  });

  it("never persists a failed switch", async () => {
    const persistModelChoice = vi.fn();
    const action = startTuiModelSwitch(
      { switchModel: async () => ({ ok: false as const, reason: "not configured" }) },
      "openai",
      "gpt-4o",
      { workspaceRoot: "/ws/project", persistModelChoice },
    );

    if (action.kind === "controller-switch") {
      await expect(action.result).resolves.toEqual({ ok: false, reason: "not configured" });
    }
    expect(persistModelChoice).not.toHaveBeenCalled();
  });

  it("without a workspaceRoot the switch stays session-only (no save, no saved claim)", async () => {
    const persistModelChoice = vi.fn();
    const action = startTuiModelSwitch({ switchModel: okSwitch }, "openai", "gpt-4o", { persistModelChoice });

    if (action.kind === "controller-switch") {
      const outcome = await action.result;
      expect(outcome.ok).toBe(true);
      expect(outcome.savedForProject).toBeUndefined();
    }
    expect(persistModelChoice).not.toHaveBeenCalled();
  });

  it("a persistence failure is fail-soft: the switch succeeds but never claims it saved", async () => {
    const action = startTuiModelSwitch({ switchModel: okSwitch }, "openai", "gpt-4o", {
      workspaceRoot: "/ws/project",
      persistModelChoice: () => { throw new Error("disk full"); },
    });

    if (action.kind === "controller-switch") {
      const outcome = await action.result;
      expect(outcome.ok).toBe(true);
      expect(outcome.savedForProject).toBeUndefined();
    }
  });
});

describe("assessModelSwitchCost — expensive-pick confirm (W3-10)", () => {
  // 100M tokens over 7 days at list prices: flash (0.8*1.50 + 0.2*9) ≈ $42.86/day, Claude Fable 5
  // (0.8*10 + 0.2*50) ≈ $257.14/day.
  const volume: UsageVolume = { totalTokens: 100_000_000 };
  const candidates = ["gemini-3.5-flash", "claude-fable-5"];

  it("stays silent with no metered volume (never quotes list prices)", () => {
    expect(assessModelSwitchCost({ targetModelId: "claude-fable-5" })).toEqual({ expensive: false });
    expect(assessModelSwitchCost({ targetModelId: "claude-fable-5", volume: {} })).toEqual({ expensive: false });
  });

  it("stays silent for an unpriced target even with volume", () => {
    expect(assessModelSwitchCost({ targetModelId: "gemini-3.5-pro", volume })).toEqual({ expensive: false });
  });

  it("flags an expensive pick and quotes your own $/day with a N× comparison", () => {
    const a = assessModelSwitchCost({
      targetModelId: "claude-fable-5",
      currentModelId: "gemini-3.5-flash",
      volume,
      candidates
    });
    expect(a.expensive).toBe(true);
    expect(a.target?.label).toBe("≈ $257.14/day");
    expect(a.current?.label).toBe("≈ $42.86/day");
    expect(a.prompt).toContain("switch to claude-fable-5? ≈ $257.14/day at your last-7-day volume");
    expect(a.prompt).toContain("× gemini-3.5-flash at ≈ $42.86/day");
  });

  it("attaches a did-you-mean cheaper suggestion when one clears the margin", () => {
    const a = assessModelSwitchCost({
      targetModelId: "claude-fable-5",
      currentModelId: "gemini-3.5-flash",
      volume,
      candidates
    });
    expect(a.cheaper?.modelId).toBe("gemini-3.5-flash");
    expect(a.suggestion).toContain("cheaper: gemini-3.5-flash ≈ $42.86/day — saves");
    expect(a.suggestion).toContain("at your volume");
  });

  it("does NOT flag a cheap-to-cheap switch (no nag when both cost pennies)", () => {
    // 10,000 tokens a week: fable ≈ $0.03/day, under both the $10 absolute and the $1 relative floor.
    const small: UsageVolume = { totalTokens: 10_000 };
    const a = assessModelSwitchCost({
      targetModelId: "claude-fable-5",
      currentModelId: "gemini-3.5-flash",
      volume: small,
      candidates
    });
    expect(a.expensive).toBe(false);
  });

  it("flags on the absolute threshold even without a current model", () => {
    const a = assessModelSwitchCost({ targetModelId: "claude-fable-5", volume, candidates });
    expect(a.expensive).toBe(true);
    expect(a.prompt).toBe("switch to claude-fable-5? ≈ $257.14/day at your last-7-day volume");
  });
});

describe("the model that is chosen while none is in use", () => {
  it("is the person's in every folder, in place of a provider without a way in, never of one that works", () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-first-choice-"));
    try {
      const file = path.join(home, "config.json");
      const chosen = { ok: true as const, vendor: "groq", model: "compound", providerId: "groq" };
      const saved = (works: (backend: string) => boolean): unknown => {
        const outcome = persistSwitchOutcome(chosen, { workspaceRoot: path.join(home, "folder"), persistModelChoice: () => undefined, savesFor: "person", env: { OMEGA_HOME: home } as NodeJS.ProcessEnv, works }, true);
        return [outcome.ok && outcome.savedForPerson === true, JSON.parse(readFileSync(file, "utf8"))];
      };
      expect(saved(() => false)).toEqual([true, expect.objectContaining({ backend: "groq", model: "compound" })]);
      writeFileSync(file, JSON.stringify({ backend: "ollama", model: "qwen3:8b" }));
      expect(saved((backend) => backend === "ollama")).toEqual([false, { backend: "ollama", model: "qwen3:8b" }]);
      expect(saved(() => false)).toEqual([true, expect.objectContaining({ backend: "groq", model: "compound" })]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("saveKeptModel", () => {
  const switchModel = vi.fn(async () => ({ ok: true as const, vendor: "openai", model: "gpt-4o", providerId: "gpt-4o" }));
  const inUse = { vendor: "openai", providerId: "gpt-4o" };
  type Args = Parameters<typeof saveKeptModel>;
  const saved = (controller: Args[0], status: Args[1], vendor: string, isTaken = false) => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-kept-model-"));
    const read = (file: string): unknown => {
      if (!existsSync(file)) return undefined;
      const { backend, model } = JSON.parse(readFileSync(file, "utf8")) as { backend?: string; model?: string };
      return `${backend} ${model}`;
    };
    try {
      const home = path.join(root, "home");
      const persist = { workspaceRoot: path.join(root, "ws"), ...(isTaken ? { savesFor: "person" as const, env: { OMEGA_HOME: home } } : {}) };
      const isSaved = saveKeptModel(controller, status, vendor, "gpt-4o", persist);
      return { isSaved, project: read(path.join(root, "ws", ".omega", "chat.config.json")), person: read(path.join(home, "config.json")) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const nothing = { isSaved: false, project: undefined, person: undefined };

  it("saves the model in use without a switch, and turns automatic model choice off as a switch does", () => {
    const setAutoModel = vi.fn();
    expect(saved({ switchModel, setAutoModel }, inUse, "openai")).toEqual({ isSaved: true, project: "openai gpt-4o", person: undefined });
    expect(setAutoModel).not.toHaveBeenCalled();
    expect(saved({ switchModel, setAutoModel }, { ...inUse, autoModel: true }, "openai").isSaved).toBe(true);
    expect(setAutoModel).toHaveBeenCalledWith(false);
    expect(switchModel).not.toHaveBeenCalled();
  });

  it("saves a model that Omega had taken by itself for the person's other folders too", () => {
    expect(saved({ switchModel }, inUse, "openai", true)).toEqual({ isSaved: true, project: "openai gpt-4o", person: "openai gpt-4o" });
  });

  it("writes nothing in a demo, without a switch, with no model connected, for another provider's line or without a folder", () => {
    expect(saved({ switchModel, signInRefusal: "demo" }, inUse, "openai")).toEqual(nothing);
    expect(saved({}, inUse, "openai")).toEqual(nothing);
    expect(saved({ switchModel }, { ...inUse, keylessFallback: true }, "openai")).toEqual(nothing);
    expect(saved({ switchModel }, inUse, "openrouter")).toEqual(nothing);
    expect(saveKeptModel({ switchModel }, inUse, "openai", "gpt-4o", {})).toBe(false);
  });
});

describe("an id typed alone on the gateway", () => {
  const options = [
    { vendor: "gateway", label: "Future AGI", defaultModel: "omega-default", configured: true, via: "env" as const },
    { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5.5", configured: false, via: "none" as const },
  ];
  const typed = (query: string) => resolveTypedModelTarget(query, options, () => [], "gateway");
  const list = async () => [{ id: "openai/gpt-5.5" }, { id: "Qwen4-35b" }];
  const never = new Promise<undefined>(() => {});

  it("is to be looked up, and the id behind the name of the gateway is not", () => {
    const isAlone = (query: string, active = "gateway"): boolean =>
      isIdForGatewayInUse(query, resolveTypedModelTarget(query, options, () => [], active), active);
    expect(typed("no-such-model")).toEqual({ kind: "switch", vendor: "gateway", modelId: "no-such-model" });
    expect(isAlone(" no-such-model ")).toBe(true);
    for (const named of ["gateway no-such-model", "gateway/no-such-model", "gateway:no-such-model", "gateway", "openai gpt-5.5", ""]) expect([named, isAlone(named)]).toEqual([named, false]);
    expect(isAlone("no-such-model", "openai")).toBe(false);
  });

  it("is looked up in the list of the gateway, in the gateway's own spelling", async () => {
    expect(await askGatewayFor("openai/gpt-5.5", list, never)).toEqual({ kind: "listed", id: "openai/gpt-5.5" });
    expect(await askGatewayFor("qwen4-35B", list, never)).toEqual({ kind: "listed", id: "Qwen4-35b" });
    expect(await askGatewayFor("gpt-5.5", list, never)).toEqual({ kind: "unlisted", instead: "openai/gpt-5.5" });
    expect(await askGatewayFor("no-such-model", list, never)).toEqual({ kind: "unlisted" });
  });

  it("is not refused by a list that is empty, broken or late", async () => {
    expect(await askGatewayFor("x", async () => [], never)).toEqual({ kind: "unread" });
    expect(await askGatewayFor("x", async () => { throw new Error("HTTP 404"); }, never)).toEqual({ kind: "unread" });
    expect(await askGatewayFor("x", () => { throw new Error("not signed in"); }, never)).toEqual({ kind: "unread" });
    expect(await askGatewayFor("x", () => new Promise(() => {}), Promise.resolve(undefined))).toEqual({ kind: "unread" });
  });

  it("has a line that says what stays and how to force it", () => {
    expect(notListedLine("gpt-5.5", "Qwen", "openai/gpt-5.5")).toBe(
      "The model list of the gateway has no gpt-5.5, so Qwen stays. It has openai/gpt-5.5: /model gateway openai/gpt-5.5. To use gpt-5.5 all the same: /model gateway gpt-5.5",
    );
  });
});
