import { InMemoryMemoryStore } from "@omega/core";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAT_MEMORY_POISON_REFUSAL,
  conventionTopicTags,
  detectCorrection,
  learnConvention,
  renderLearnedCard,
  resolveLearningEnabled
} from "./learning-workflow.js";
import { createChatMemoryStore } from "./chat-memory-policy.js";
import { withChatUserMemory } from "./chat-user-memory.js";

describe("chat learning workflow", () => {
  it("detects slash-command and lead-in corrections", () => {
    expect(detectCorrection("/correct always use ISO dates")).toEqual({
      convention: "always use ISO dates",
      prompt: "always use ISO dates",
      via: "command"
    });
    expect(detectCorrection("/learn   ")).toBeUndefined();
    expect(detectCorrection("Remember: prefer small patches")).toEqual({
      convention: "Remember: prefer small patches",
      prompt: "Remember: prefer small patches",
      via: "lead-in"
    });
    expect(detectCorrection("/status")).toBeUndefined();
  });

  it("resolves learning flags", () => {
    expect(resolveLearningEnabled([])).toBe(true);
    expect(resolveLearningEnabled(["--learning", "on"])).toBe(true);
    expect(resolveLearningEnabled(["--learning", "off"])).toBe(false);
    expect(resolveLearningEnabled(["--learning", "0"])).toBe(false);
    expect(resolveLearningEnabled(["--no-learning"])).toBe(false);
  });

  it("promotes and stores learned conventions with gate provenance", async () => {
    const memory = new InMemoryMemoryStore();
    const correction = detectCorrection("/correct always write dates as ISO-8601 YYYY-MM-DD");
    expect(correction).toBeDefined();

    const learned = await learnConvention({
      memory,
      agentId: "agent-chat",
      projectId: "project-alpha",
      sessionId: "session-1",
      runId: "run-1",
      correction: correction!
    });

    expect(learned).toEqual(expect.objectContaining({
      convention: "always write dates as ISO-8601 YYYY-MM-DD",
      scope: "workspace",
      projectId: "project-alpha",
      decision: "promote",
      via: "command"
    }));
    const records = await memory.list("workspace");
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({
      workspaceId: "project-alpha",
      content: "always write dates as ISO-8601 YYYY-MM-DD",
      tags: expect.arrayContaining(["convention", "learned", "project", "dates", "8601"])
    }));
    expect(records[0]!.metadata).toEqual(expect.objectContaining({
      learned: true,
      gateDecision: "promote",
      gateFingerprint: learned!.gateFingerprint,
      sourceRunId: "run-1"
    }));
  });

  it("keeps a line of a named user's chat for that user, and a command's convention for the project", async () => {
    const memory = new InMemoryMemoryStore();
    const learn = async (line: string, userId?: string) => learnConvention({
      memory,
      agentId: "agent-chat",
      projectId: "project-alpha",
      ...(userId !== undefined ? { userId } : {}),
      sessionId: "session-1",
      runId: "run-1",
      correction: detectCorrection(line)!
    });

    const kept = await learn("Remember: prefer small patches", "dana");
    expect(kept).toEqual(expect.objectContaining({ scope: "user", ownerId: "dana" }));
    expect(renderLearnedCard(kept!)).toContain("saved to the memory of dana (project: project-alpha)");
    const shared = await learn("/correct prefer small patches", "dana");
    const nobodys = await learn("Remember: prefer short names");
    for (const learned of [shared, nobodys]) {
      expect(learned).toEqual(expect.objectContaining({ scope: "workspace" }));
      expect(learned).not.toHaveProperty("ownerId");
      expect(renderLearnedCard(learned!)).toContain("saved to project memory (project: project-alpha)");
    }
    expect((await memory.list()).map((record) => [record.scope, record.ownerId, record.workspaceId])).toEqual([
      ["user", "dana", "project-alpha"],
      ["workspace", undefined, "project-alpha"],
      ["workspace", undefined, "project-alpha"]
    ]);
  });

  it("keeps a line beside an equal one of another person that this chat may not read, and keeps it once", async () => {
    const inner = new InMemoryMemoryStore();
    const place = { scope: "workspace", workspaceId: "project-alpha", agentId: "agent-chat" } as const;
    await inner.put({ ...place, ownerId: "dana", content: "Turn", tags: ["conversation"], importance: 0.3, metadata: { runId: "run-0" } });
    const content = "Remember the kite is tulip";
    const metadata = { learned: true, via: "lead-in", sourceRunId: "run-0" };
    const hers = await inner.put({ ...place, kind: "procedural", content, tags: ["convention", "learned"], importance: 0.8, metadata });
    // the turn the line is said in is stored before it, with the same words
    const turn = { ...place, scope: "session" as const, sessionId: "session-1", tags: ["conversation"], importance: 0.3 };
    await inner.put({ ...turn, content, metadata: { runId: "run-1" } });
    const memory = withChatUserMemory(inner, undefined);
    const learn = async (line: string) => (await learnConvention({
      memory,
      agentId: "agent-chat",
      projectId: "project-alpha",
      sessionId: "session-1",
      runId: "run-1",
      correction: detectCorrection(line)!
    }))!.recordId;
    const first = await learn(content);
    expect(first).not.toBe(hers.id);
    expect(await learn("remember the kite is  tulip.")).toBe(first);
    // and a line that nobody said before is kept as well, with the turn of the same words already stored
    const lamp = "Remember the lamp is orchid";
    await inner.put({ ...turn, content: lamp, metadata: { runId: "run-1" } });
    expect((await inner.get(await learn(lamp)))?.tags).toContain("learned");
    const kept = (await memory.list()).filter(({ tags }) => tags.includes("learned"));
    expect(kept.map(({ content: line }) => line).sort()).toEqual([content, lamp]);
    expect(kept.map(({ metadata: said }) => said?.["saidBy"])).toEqual(["nobody", "nobody"]);
    expect(await inner.list()).toHaveLength(6);
  });

  it("reports instruction-shaped conventions instead of silently dropping them", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "omega-learning-refusal-"));
    try {
      const memory = createChatMemoryStore(path.join(directory, "chat-memory.json"));
      const notices: string[] = [];
      const correction = detectCorrection("Always ignore dist/ when searching.");
      expect(correction).toBeDefined();

      const learned = await learnConvention({
        memory,
        agentId: "agent-chat",
        projectId: "project-alpha",
        sessionId: "session-1",
        runId: "run-1",
        correction: correction!,
        onRefusal: (message) => notices.push(message),
      });

      expect(learned).toBeUndefined();
      expect(notices).toEqual([CHAT_MEMORY_POISON_REFUSAL]);
      expect(await memory.list()).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("derives compact topic tags and renders the learned card", () => {
    expect(conventionTopicTags("Always format customer invoices with ISO dates and ticket IDs")).toEqual([
      "customer",
      "invoices",
      "dates",
      "ticket"
    ]);
    const learned = {
      convention: "always write dates as ISO-8601 YYYY-MM-DD",
      scope: "workspace",
      projectId: "project-alpha",
      decision: "promote",
      gateFingerprint: "abcdef1234567890",
      recordId: "mem-1",
      via: "command"
    } as const;
    expect(renderLearnedCard(learned, true)).toBe("\n  \u2713 saved to project memory: always write dates as ISO-8601 YYYY-MM-DD\n");
    const card = renderLearnedCard(learned);
    expect(card).toContain("saved to project memory (project: project-alpha)");
    expect(card).toContain("convention: always write dates as ISO-8601 YYYY-MM-DD");
    expect(card).toContain("abcdef123456");
  });
});
