// @vitest-environment jsdom
// Step-call reads are capped at 2 concurrent fetches so Stop never queues behind 40+ finished steps.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const getRunCalls = vi.hoisted(() => vi.fn());
const mockConn = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("@omega/studio-protocol/client", async () => {
  const actual = await vi.importActual<typeof import("@omega/studio-protocol/client")>(
    "@omega/studio-protocol/client",
  );
  return { ...actual, getRunCalls };
});
vi.mock("../connection/ConnectionProvider.js", () => ({
  useConnection: () => mockConn.value,
}));

import { useStepCalls } from "./useStepCalls.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  getRunCalls.mockReset();
  mockConn.value = undefined;
  document.body.innerHTML = "";
});

describe("useStepCalls concurrency cap", () => {
  it("keeps at most 2 step-call reads in flight across 40 steps and stops issuing reads on unmount", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let inFlight = 0;
    let peak = 0;
    const waiters: Array<() => void> = [];
    getRunCalls.mockImplementation((_api: unknown, runId: string, nodeId: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise((resolve) => {
        waiters.push(() => {
          inFlight -= 1;
          resolve({
            runId,
            nodeId,
            contentLane: "local",
            throughSeq: 1,
            streaming: null,
            calls: [],
          });
        });
      });
    });
    mockConn.value = {
      connection: { call: (fn: (api: unknown) => unknown) => fn({}) },
      gate: { kind: "ready" },
      epoch: 0,
    };
    const nodes = Array.from({ length: 40 }, (_, i) => `step_${String(i).padStart(2, "0")}`);
    let latest: ReadonlyMap<string, readonly unknown[]> = new Map();
    function Probe() {
      latest = useStepCalls("run_90", nodes, true, "running");
      return null;
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(Probe));
    });
    expect(peak).toBe(2);
    expect(getRunCalls).toHaveBeenCalledTimes(2);

    while (waiters.length > 0) {
      await act(async () => {
        const next = waiters.shift()!;
        next();
        await Promise.resolve();
      });
    }
    expect(peak).toBe(2);
    expect(getRunCalls).toHaveBeenCalledTimes(40);
    expect(latest.size).toBe(40);
    await act(async () => {
      root.unmount();
    });

    getRunCalls.mockClear();
    waiters.length = 0;
    inFlight = 0;
    const root2 = createRoot(host);
    await act(async () => {
      root2.render(createElement(Probe));
    });
    expect(getRunCalls).toHaveBeenCalledTimes(2);
    await act(async () => {
      root2.unmount();
    });
    while (waiters.length > 0) waiters.shift()!();
    await Promise.resolve();
    expect(getRunCalls).toHaveBeenCalledTimes(2);
  });
});
