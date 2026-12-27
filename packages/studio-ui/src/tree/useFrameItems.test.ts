// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  STUDIO_CUSTOM_EVENT_KIND,
  STUDIO_SOCIETY_EVENT_NAME,
  STUDIO_SOCIETY_PROTOCOL,
  studioAgentRunOfFrame,
  studioSocietyFrameOfFrame,
  type StudioSseFrame,
  type StudioStreamHandlers,
} from "@omega/studio-protocol/client";
import { FrameItemAccumulator, useFrameItems } from "./useFrameItems.js";

const mockConn = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("../connection/ConnectionProvider.js", () => ({
  useConnection: () => mockConn.value,
  useOptionalConnection: () => mockConn.value,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mockConn.value = undefined;
  document.body.innerHTML = "";
});

describe("FrameItemAccumulator", () => {
  it("replays 300k indexed frames without scanning the accumulated list", () => {
    const frames = 300_000;
    let keyCalls = 0;
    let sameCalls = 0;
    const accumulator = new FrameItemAccumulator<{ sequence: number }>(
      () => {
        sameCalls += 1;
        return false;
      },
      (item) => {
        keyCalls += 1;
        return item.sequence;
      },
    );

    for (let sequence = 0; sequence < frames; sequence += 1) accumulator.add({ sequence });
    for (let sequence = 0; sequence < frames; sequence += 1) accumulator.add({ sequence });

    document.body.dataset.replayedFrames = String(accumulator.items.length);
    expect(accumulator.items).toHaveLength(frames);
    expect(keyCalls).toBe(frames * 2);
    expect(sameCalls).toBe(0);
    expect(document.body.dataset.replayedFrames).toBe("300000");
  });
});

describe("useFrameItems live multi-agent streaming over one shared followRun stream", () => {
  it("delivers nested multi-agent studio.agent_run and custom society frames over one streamRun connection", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let push!: (frame: StudioSseFrame) => void;
    let resolveDone!: () => void;
    const streamRun = vi.fn((_runId: string, handlers: StudioStreamHandlers) => {
      push = handlers.onFrame;
      return { done: new Promise<void>((r) => { resolveDone = r; }), close: () => undefined, lastEventId: () => undefined };
    });
    const streamRunModes = vi.fn();
    mockConn.value = {
      connection: { api: { streamRun, streamRunModes }, report: vi.fn() },
      gate: { kind: "ready" },
      epoch: 0,
    };

    let agentState: { items: readonly unknown[]; state: string } = { items: [], state: "idle" };
    let societyState: { items: readonly unknown[]; state: string } = { items: [], state: "idle" };

    function Probe() {
      agentState = useFrameItems({
        runId: "run_multi",
        mode: "events",
        read: studioAgentRunOfFrame,
        same: () => false,
      });
      societyState = useFrameItems({
        runId: "run_multi",
        mode: "custom",
        read: studioSocietyFrameOfFrame,
        key: (item) => `${item.society}:${item.frame}`,
        same: (a, b) => a.society === b.society && a.frame === b.frame,
      });
      return null;
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(Probe));
    });

    // Both events and custom hooks share ONE streamRun call; zero streamRunModes calls.
    expect(streamRun).toHaveBeenCalledTimes(1);
    expect(streamRunModes).not.toHaveBeenCalled();

    await act(async () => {
      push({ id: undefined, event: "studio.replayed", data: "{}" });
      push({
        id: "1",
        event: STUDIO_CUSTOM_EVENT_KIND,
        data: JSON.stringify({
          kind: STUDIO_CUSTOM_EVENT_KIND,
          metadata: {
            name: STUDIO_SOCIETY_EVENT_NAME,
            data: {
              protocol: STUDIO_SOCIETY_PROTOCOL,
              society: "neon-team",
              frame: 1,
              after: 0,
              type: "start",
              goal: "Build Neon District",
              rootNodeId: "lead",
              candidates: [{ id: "physics", name: "Physics" }, { id: "audio", name: "Audio" }],
            },
          },
        }),
      });
      for (let i = 1; i <= 12; i += 1) {
        const inner = {
          kind: "studio.agent_run",
          metadata: {
            protocol: "studio-agent-runs/1",
            runId: `ar_${String(i)}`,
            agentId: `agent-${String(i)}`,
            agentName: `Agent ${String(i)}`,
            nodeId: "team",
            status: "succeeded",
            startedAt: "2026-12-27T20:00:00.000Z",
            endedAt: "2026-12-27T20:00:01.000Z",
          },
        };
        const payload = i % 2 === 0
          ? { kind: "studio.subgraph", metadata: { ns: ["outer"], event: { kind: "studio.subgraph", metadata: { ns: ["outer", "inner"], event: inner } } } }
          : inner;
        push({ id: String(i + 1), event: payload.kind, data: JSON.stringify(payload) });
      }
      push({ id: undefined, event: "studio.end", data: "{}" });
      resolveDone();
    });

    expect(societyState.items).toHaveLength(1);
    expect(societyState.state).toBe("ended");
    expect(agentState.items).toHaveLength(12);
    expect(agentState.state).toBe("ended");

    await act(async () => { root.unmount(); });
  });
});
